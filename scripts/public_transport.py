"""Network paths for submitted links that can only reach public addresses.

``PublicSession`` is for plain fetches and ``PublicProxy`` is for the headless
browser. Both open every connection with ``connect_public``, which connects to
the address it checked, and both stop at a time limit.
"""

from __future__ import annotations

import select
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter
from urllib3.connection import HTTPConnection, HTTPSConnection
from urllib3.connectionpool import HTTPConnectionPool, HTTPSConnectionPool
from urllib3.exceptions import ConnectTimeoutError, NewConnectionError

from scripts.url_safety import UnsafeURLError, connect_public

CONNECT_SECONDS = 15


def _shut_down(sock):
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass  # already closed


class PublicSession(requests.Session):
    """A requests session limited to public hosts and to ``seconds`` in total.

    A read timeout restarts with every byte, so it can't stop a server that
    sends slowly. Here a timer cuts the connections instead, whether they are
    in the TLS handshake, the headers or the body. A cut body can look like a
    complete one: check ``expired`` before using a response.
    """

    def __init__(self, seconds):
        super().__init__()
        self.trust_env = False  # a proxy from the environment would skip the check
        self.expired = False
        self._deadline = time.monotonic() + seconds
        self._lock = threading.Lock()
        self._handles = []
        adapter = _PublicAdapter(self._open)
        self.mount("http://", adapter)
        self.mount("https://", adapter)
        self._timer = threading.Timer(max(seconds, 0), self._expire)
        self._timer.daemon = True
        self._timer.start()

    def _open(self, host, port, timeout):
        sock = connect_public(host, port, timeout, self._deadline)
        with self._lock:
            # TLS takes over the original socket object, so keep a duplicate.
            self._handles.append(sock.dup())
            if self.expired:
                _shut_down(sock)
        return sock

    def _expire(self):
        with self._lock:
            self.expired = True
            for handle in self._handles:
                _shut_down(handle)

    def close(self):
        self._timer.cancel()
        super().close()
        with self._lock:
            for handle in self._handles:
                _shut_down(handle)
                handle.close()
            self._handles.clear()


class _PublicAdapter(HTTPAdapter):
    def __init__(self, open_socket):
        self._open_socket = open_socket
        super().__init__()

    def init_poolmanager(self, *args, **kwargs):
        super().init_poolmanager(*args, **kwargs)
        open_socket = self._open_socket

        class Checked:
            def _new_conn(self):
                try:
                    return open_socket(self.host.strip("[]"), self.port, self.timeout)
                except TimeoutError as e:
                    raise ConnectTimeoutError(self, f"Connection to {self.host} timed out.") from e
                except OSError as e:
                    raise NewConnectionError(self, f"Could not connect: {e}") from e

        class Plain(Checked, HTTPConnection):
            pass

        class Secure(Checked, HTTPSConnection):
            pass

        class PlainPool(HTTPConnectionPool):
            ConnectionCls = Plain

        class SecurePool(HTTPSConnectionPool):
            ConnectionCls = Secure

        self.poolmanager.pool_classes_by_scheme = {"http": PlainPool, "https": SecurePool}


class PublicProxy(ThreadingHTTPServer):
    """A forward proxy on loopback that only connects to public hosts.

    Filtering requests inside the browser misses popups, WebSockets and later
    redirect hops. With this as the browser's only way out, each of those is a
    new connection and gets the same check. It stops passing data at
    ``deadline`` (a ``time.monotonic`` value) or after ``max_bytes``.
    """

    daemon_threads = True

    def __init__(self, deadline, max_bytes):
        super().__init__(("127.0.0.1", 0), _ProxyHandler)
        self.deadline = deadline
        self._bytes_left = max_bytes
        self._lock = threading.Lock()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_port}"

    def spend(self, count):
        with self._lock:
            self._bytes_left -= count
            return self._bytes_left >= 0

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], OSError):  # a dropped connection is normal
            super().handle_error(request, client_address)

    def __enter__(self):
        threading.Thread(target=self.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.shutdown()
        self.server_close()


class _ProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30
    _HOP_HEADERS = {"connection", "keep-alive", "proxy-authorization", "proxy-connection", "upgrade"}

    def do_CONNECT(self):
        """Tunnel for https and for both kinds of WebSocket."""
        self._pass_on(f"//{self.path}", None)

    def _forward(self):
        """One plain http request."""
        if not self.path.lower().startswith("http://"):
            self.send_error(400)
            return
        target = "/" + (self.path.split("/", 3) + [""])[3]
        lines = [f"{self.command} {target} HTTP/1.1"]
        lines += [f"{k}: {v}" for k, v in self.headers.items() if k.lower() not in self._HOP_HEADERS]
        lines += ["Connection: close", "", ""]
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self._pass_on(self.path, "\r\n".join(lines).encode("latin-1") + body)

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = _forward

    def _pass_on(self, url, request):
        self.close_connection = True
        try:
            parts = urlsplit(url)
            host, port = parts.hostname or "", parts.port or 80
            upstream = connect_public(host, port, CONNECT_SECONDS, self.server.deadline)
        except (UnsafeURLError, ValueError):
            self.send_error(403)
            return
        except OSError:
            self.send_error(502)
            return
        with upstream:
            upstream.settimeout(self.timeout)
            if request is None:
                self.send_response_only(200)
                self.end_headers()
                self._relay({upstream: self.connection, self.connection: upstream})
            else:
                upstream.sendall(request)
                self._relay({upstream: self.connection})

    def _relay(self, peers):
        """Copy from each key to its value until one side closes or a limit is hit."""
        while (left := self.server.deadline - time.monotonic()) > 0:
            for source in select.select(list(peers), [], [], left)[0]:
                data = source.recv(65536)
                if not data or not self.server.spend(len(data)):
                    return
                peers[source].sendall(data)

    def log_message(self, *args):
        pass
