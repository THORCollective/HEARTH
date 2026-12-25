"""Guard outbound fetches of user-submitted URLs against SSRF.

CTI submissions are opened by anyone on GitHub, and the workflow fetches the
submitted link from a runner that holds repository secrets and posts part of
the response back to the public issue. A link must therefore resolve only to
public internet addresses: never loopback, link-local (cloud metadata at
169.254.169.254), private ranges, or other reserved space. Every redirect hop
is checked too, since a public page can redirect to an internal one.

A name can resolve differently from one lookup to the next, so a check alone is
not enough: open the connection with connect_public, which connects to the same
addresses it checked. scripts/public_transport.py does that for plain fetches
and for the headless browser.

Stdlib only, so tests can import it without the fetch dependencies.
"""

from __future__ import annotations

import ipaddress
import socket
import time
from typing import Callable, Iterable
from urllib.parse import urlparse

ALLOWED_SCHEMES = ("http", "https")


class UnsafeURLError(ValueError):
    """Raised when a URL must not be fetched."""


def is_public_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    # Unwrap IPv4-mapped/compatible IPv6 (::ffff:127.0.0.1) and NAT64/6to4
    # forms would otherwise smuggle an internal v4 address past the check.
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif ip.sixtofour is not None:
            ip = ip.sixtofour
    return ip.is_global and not ip.is_multicast


def _default_resolver(host: str) -> Iterable[str]:
    infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    return [info[4][0] for info in infos]


def public_addresses(
    host: str, resolver: Callable[[str], Iterable[str]] = _default_resolver
) -> list[str]:
    """Return the addresses of ``host``, or raise UnsafeURLError unless all are public."""
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None

    if literal is not None:
        addresses = [str(literal)]
    else:
        try:
            addresses = list(resolver(host))
        except (socket.gaierror, UnicodeError) as e:
            raise UnsafeURLError(f"Could not resolve host {host!r}: {e}") from None
        if not addresses:
            raise UnsafeURLError(f"Host {host!r} did not resolve to any address.")

    for addr in addresses:
        # getaddrinfo can return scoped IPv6 ("fe80::1%eth0").
        ip = ipaddress.ip_address(addr.split("%", 1)[0])
        if not is_public_ip(ip):
            raise UnsafeURLError(
                f"Host {host!r} resolves to a non-public address; only public internet links can be fetched."
            )
    return addresses


def connect_public(host: str, port: int, timeout: float, deadline: float) -> socket.socket:
    """Connect to ``host``, using only the addresses that were just checked.

    Each address gets ``timeout`` seconds, and none is tried after ``deadline``
    (a ``time.monotonic`` value).
    """
    error: OSError = TimeoutError("timed out")
    for address in public_addresses(host):
        left = deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError("timed out")
        try:
            return socket.create_connection((address, port), min(timeout, left))
        except OSError as e:
            error = e
    raise error


def check_public_url(
    url: str, resolver: Callable[[str], Iterable[str]] = _default_resolver
) -> str:
    """Return ``url`` unchanged if it is safe to fetch, else raise UnsafeURLError.

    Safe means: http(s) scheme, no embedded credentials, and the host resolves
    only to public addresses. Every resolved address must pass, so a name
    with one public and one private record is refused.
    """
    try:
        parsed = urlparse(url)
    except ValueError as e:
        raise UnsafeURLError(f"Malformed URL: {e}") from None

    if parsed.scheme.lower() not in ALLOWED_SCHEMES:
        raise UnsafeURLError(f"Only http and https links are allowed (got {parsed.scheme or 'none'!r}).")
    if parsed.username or parsed.password:
        raise UnsafeURLError("Links with embedded credentials are not allowed.")

    host = parsed.hostname
    if not host:
        raise UnsafeURLError("The link has no host name.")

    public_addresses(host, resolver)
    return url
