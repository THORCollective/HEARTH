"""Submitted links can reach public hosts only, within a time and size budget.

Everything here stays on this machine. ``PUBLIC`` stands in for a public
address: connections to it are sent to a local server instead.
"""

from __future__ import annotations

import importlib.util
import io
import os
import socket
import ssl
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
PUBLIC = "93.184.216.34"
ARTICLE = "<html><body><article>" + "".join(
    f"<p>Paragraph {n} describes how the intruder moved between hosts in detail.</p>"
    for n in range(30)
) + "</article></body></html>"


@pytest.fixture
def process_issue():
    path = _ROOT / ".github/scripts/process_issue.py"
    spec = importlib.util.spec_from_file_location("process_issue", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Site(ThreadingHTTPServer):
    """A local web server. ``pages`` maps a path to a body, or to a function."""

    daemon_threads = True

    def __init__(self, tls=None):
        self.pages, self.hits = {}, []
        self.scheme = "https" if tls else "http"

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                self.server.hits.append(self.path)
                page = self.server.pages.get(self.path, "")
                self.close_connection = True
                try:
                    if callable(page):
                        page(self)
                    else:
                        reply(self, page)
                except OSError:
                    pass

            def log_message(self, *args):
                pass

        super().__init__(("127.0.0.1", 0), Handler)
        if tls:
            self.socket = tls.wrap_socket(self.socket, server_side=True)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def url(self, host, path="/"):
        return f"{self.scheme}://{host}:{self.server_port}{path}"


def reply(request, body, content_type="text/html; charset=utf-8"):
    body = body.encode() if isinstance(body, str) else body
    request.send_response(200)
    request.send_header("Content-Type", content_type)
    request.send_header("Content-Length", str(len(body)))
    request.end_headers()
    request.wfile.write(body)


def redirect(location):
    def page(request):
        request.send_response(302)
        request.send_header("Location", location)
        request.send_header("Content-Length", "0")
        request.end_headers()
    return page


@pytest.fixture
def site():
    server = Site()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def secure_site(tmp_path):
    """An https site for report.example and report.localhost."""
    cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
         "-subj", "/CN=report.example", "-keyout", str(key), "-out", str(cert),
         "-addext", "subjectAltName=DNS:report.example,DNS:report.localhost"],
        check=True, capture_output=True,
    )
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(cert, key)
    server = Site(tls)
    server.cert = str(cert)
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def internal():
    server = Site()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def dns(monkeypatch):
    """Answers for made-up names: one address, or a list to give out in turn."""
    monkeypatch.setenv("NO_PROXY", "*")
    names = {}
    real_lookup, real_connect = socket.getaddrinfo, socket.socket.connect

    def lookup(host, port, *args, **kwargs):
        answer = names.get(host, host)
        if isinstance(answer, list):
            answer = answer.pop(0) if len(answer) > 1 else answer[0]
        return real_lookup(answer, port, *args, **kwargs)

    def connect(sock, address):
        if sock.family == socket.AF_INET:
            host, port = address
            assert host in (PUBLIC, "127.0.0.1"), f"test tried to leave this machine: {host}"
            address = ("127.0.0.1", port)
        return real_connect(sock, address)

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(socket.socket, "connect", connect)
    return names


# --- plain fetch --------------------------------------------------------------


def test_connects_to_the_address_that_was_checked(process_issue, dns, monkeypatch):
    dns["report.example"] = [PUBLIC, "127.0.0.1"]
    dialled = []
    fake_connect = socket.socket.connect

    def connect(sock, address):
        dialled.append(address[0])
        return fake_connect(sock, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
    server = Site()
    server.pages["/"] = "hello"
    try:
        process_issue.safe_get(server.url("report.example"), timeout=5)
    except process_issue.UnsafeURLError:
        pass
    assert "127.0.0.1" not in dialled


def test_redirect_to_an_internal_host_is_refused(process_issue, dns, site, internal):
    dns["report.example"] = PUBLIC
    site.pages["/"] = redirect("/next")
    site.pages["/next"] = redirect(internal.url("127.0.0.1", "/secret"))
    text = process_issue.get_cti_content(site.url("report.example"))
    assert text.startswith("Error: This link can't be fetched automatically.")
    assert internal.hits == []


def test_redirected_report_still_loads(process_issue, dns, site):
    dns["report.example"] = dns["www.report.example"] = PUBLIC
    site.pages["/"] = redirect(site.url("www.report.example", "/post"))
    site.pages["/post"] = ARTICLE
    text = process_issue.get_cti_content(site.url("report.example"))
    assert "Paragraph 29 describes" in text


def test_https_checks_the_certificate_against_the_link(process_issue, dns, secure_site):
    dns["report.example"] = dns["other.example"] = PUBLIC
    secure_site.pages["/"] = "hello"
    options = {"timeout": 5, "verify": secure_site.cert}
    assert process_issue.safe_get(secure_site.url("report.example"), **options).text == "hello"
    with pytest.raises(process_issue.requests.exceptions.SSLError):
        process_issue.safe_get(secure_site.url("other.example"), **options)


def test_pdf_report_still_loads(process_issue, dns, site):
    import pypdf

    dns["report.example"] = PUBLIC
    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=100, height=100)
    pdf = io.BytesIO()
    writer.write(pdf)
    site.pages["/r.pdf"] = lambda r: reply(r, pdf.getvalue(), "application/pdf")
    assert process_issue.get_cti_content(site.url("report.example", "/r.pdf")) == ""


def _drip(request, data):
    for _ in range(100):  # 10 seconds
        request.wfile.write(data)
        request.wfile.flush()
        time.sleep(0.1)


def slow_headers(request):
    request.wfile.write(b"HTTP/1.1 200 OK\r\nX-Slow: ")
    _drip(request, b"x")


def slow_body(request):
    request.wfile.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n")
    _drip(request, b"x")


def slow_redirects(request):
    time.sleep(0.6)
    redirect("/")(request)


@pytest.mark.parametrize("page", [slow_headers, slow_body, slow_redirects])
def test_time_limit_covers_the_whole_fetch(process_issue, dns, site, monkeypatch, page):
    dns["report.example"] = PUBLIC
    monkeypatch.setattr(process_issue, "MAX_DOWNLOAD_SECONDS", 1)
    site.pages["/"] = page
    started = time.monotonic()
    with pytest.raises(process_issue.requests.exceptions.Timeout):
        process_issue.safe_get(site.url("report.example"), timeout=5)
    assert time.monotonic() - started < 2.5


# --- browser fallback ---------------------------------------------------------


@pytest.fixture
def browser(process_issue, dns, monkeypatch):
    """fetch_with_browser, with names that Chromium itself sends to loopback.

    Recent Chromium also blocks some requests to local addresses. That is turned
    off here, so these tests show what our own guard does.
    """
    sync_api = pytest.importorskip("playwright.sync_api")
    try:
        with sync_api.sync_playwright() as pw:
            pw.chromium.launch().close()
    except sync_api.Error:
        if os.getenv("CI"):
            raise
        pytest.skip("Chromium is not installed")
    real_launch = sync_api.BrowserType.launch

    def launch(self, args=(), **kwargs):
        off = "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"
        return real_launch(self, args=[*args, off, "--ignore-certificate-errors"], **kwargs)

    monkeypatch.setattr(sync_api.BrowserType, "launch", launch)
    dns["report.localhost"] = PUBLIC
    dns["internal.localhost"] = "127.0.0.1"
    return lambda url: process_issue.fetch_with_browser(url, attempts=1)


def page_running(script):
    return ARTICLE.replace("</body>", f"<script>{script}</script></body>")


@pytest.mark.parametrize("server", ["site", "secure_site"])
def test_browser_reads_a_page_built_by_scripts(browser, request, server):
    site = request.getfixturevalue(server)
    site.pages["/"] = redirect("/post")
    site.pages["/post"] = "<html><body><script src='/app.js'></script></body></html>"
    site.pages["/app.js"] = f"document.body.innerHTML = {ARTICLE!r};"
    assert "Paragraph 29 describes" in browser(site.url("report.localhost"))


@pytest.mark.parametrize(
    "script",
    [
        "window.open('{http}/popup')",
        "new WebSocket('{ws}/socket')",
        "fetch('{http}/fetch', {{mode: 'no-cors'}})",
        "new Image().src = '/hop'",
    ],
    ids=["popup", "websocket", "fetch", "redirects"],
)
def test_page_cannot_reach_an_internal_host(browser, site, internal, script):
    target = internal.url("internal.localhost")[:-1]
    site.pages["/"] = page_running(
        script.format(http=target, ws=target.replace("http", "ws", 1))
    )
    site.pages["/hop"] = redirect("/hop2")
    site.pages["/hop2"] = redirect(target + "/redirected")
    assert "Paragraph 29 describes" in browser(site.url("report.localhost"))
    assert internal.hits == []


def test_link_that_redirects_twice_to_an_internal_host(
    browser, site, internal, process_issue, monkeypatch
):
    monkeypatch.setattr(process_issue, "MAX_BROWSER_SECONDS", 8, raising=False)
    internal.pages["/secret"] = ARTICLE
    site.pages["/"] = redirect("/hop")
    site.pages["/hop"] = redirect(internal.url("internal.localhost", "/secret"))
    assert browser(site.url("report.localhost")) is None
    assert internal.hits == []


def test_webrtc_cannot_reach_an_internal_host(browser, site):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.bind(("127.0.0.1", 0))
        udp.settimeout(0.1)
        port = udp.getsockname()[1]
        site.pages["/"] = page_running(
            f"const c = new RTCPeerConnection({{iceServers: [{{urls: 'stun:127.0.0.1:{port}'}}]}});"
            "c.createDataChannel('x'); c.createOffer().then(o => c.setLocalDescription(o));"
        )
        assert "Paragraph 29 describes" in browser(site.url("report.localhost"))
        with pytest.raises(TimeoutError):
            udp.recv(100)


def test_browser_gives_up_on_a_stuck_page(browser, site, process_issue, monkeypatch):
    monkeypatch.setattr(process_issue, "MAX_BROWSER_SECONDS", 6, raising=False)
    site.pages["/"] = page_running("setTimeout(() => { while (true); }, 100)")
    started = time.monotonic()
    assert browser(site.url("report.localhost")) is None
    assert time.monotonic() - started < 15


# --- the browser's proxy ------------------------------------------------------


def _proxied(proxy, request):
    with socket.create_connection(("127.0.0.1", proxy.server_port), 5) as sock:
        sock.sendall(request.encode())
        return b"".join(iter(lambda: sock.recv(65536), b""))


def test_proxy_refuses_internal_hosts(dns, internal):
    from scripts.public_transport import PublicProxy

    dns["internal.example"] = "127.0.0.1"
    port = internal.server_port
    with PublicProxy(time.monotonic() + 10, 10**6) as proxy:
        for host in ("127.0.0.1", "internal.example", "[::1]", "[::ffff:127.0.0.1]"):
            for start in (f"CONNECT {host}:{port}", f"GET http://{host}:{port}/"):
                reply = _proxied(proxy, f"{start} HTTP/1.1\r\nHost: x\r\n\r\n")
                assert reply.startswith(b"HTTP/1.1 403 "), start
    assert internal.hits == []


@pytest.mark.parametrize(("seconds", "size"), [(1, 10**9), (30, 10**6)])
def test_proxy_stops_at_its_limits(dns, site, seconds, size):
    from scripts.public_transport import PublicProxy

    def endless(request):
        while True:
            request.wfile.write(b"x" * 1000)
            time.sleep(0.0001)

    dns["report.example"] = PUBLIC
    site.pages["/"] = endless
    started = time.monotonic()
    with PublicProxy(started + seconds, size) as proxy:
        got = _proxied(proxy, f"GET {site.url('report.example')} HTTP/1.1\r\nHost: x\r\n\r\n")
    assert 0 < len(got) <= size
    assert time.monotonic() - started < 10
