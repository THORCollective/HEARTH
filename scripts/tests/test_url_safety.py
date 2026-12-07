"""Tests for the SSRF guard on user-submitted CTI links (scripts/url_safety.py)."""

from __future__ import annotations

import pytest

from scripts.url_safety import UnsafeURLError, check_public_url


def resolver_for(*addrs):
    return lambda host: list(addrs)


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com/report",
        "http://example.com/",
        "https://8.8.8.8/x",
        "https://[2606:4700:4700::1111]/",
    ],
)
def test_public_urls_pass(url):
    assert check_public_url(url, resolver=resolver_for("93.184.216.34")) == url


@pytest.mark.parametrize(
    "url",
    [
        "http://169.254.169.254/latest/meta-data/",  # cloud metadata
        "http://127.0.0.1:8080/",
        "http://10.0.0.5/",
        "http://172.16.0.1/",
        "http://192.168.1.1/",
        "http://100.64.0.1/",  # carrier-grade NAT
        "http://0.0.0.0/",
        "http://[::1]/",
        "http://[fe80::1]/",
        "http://[fd00::1]/",
        "http://[::ffff:127.0.0.1]/",  # IPv4-mapped loopback
        "http://[::ffff:169.254.169.254]/",
        "http://[2002:a9fe:a9fe::]/",  # 6to4 wrapping 169.254.169.254
    ],
)
def test_internal_ip_literals_blocked(url):
    with pytest.raises(UnsafeURLError):
        check_public_url(url, resolver=resolver_for("93.184.216.34"))


@pytest.mark.parametrize("addr", ["127.0.0.1", "169.254.169.254", "10.1.2.3", "::1", "fe80::1%eth0"])
def test_hostname_resolving_to_internal_blocked(addr):
    with pytest.raises(UnsafeURLError):
        check_public_url("https://attacker.example/", resolver=resolver_for(addr))


def test_any_internal_record_blocks():
    with pytest.raises(UnsafeURLError):
        check_public_url(
            "https://mixed.example/", resolver=resolver_for("93.184.216.34", "127.0.0.1")
        )


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "ftp://example.com/",
        "gopher://example.com/",
        "javascript:alert(1)",
        "https://user:pass@example.com/",
        "https:///nohost",
    ],
)
def test_bad_scheme_credentials_or_host_blocked(url):
    with pytest.raises(UnsafeURLError):
        check_public_url(url, resolver=resolver_for("93.184.216.34"))


def test_unresolvable_host_blocked():
    import socket

    def fail(host):
        raise socket.gaierror("nope")

    with pytest.raises(UnsafeURLError):
        check_public_url("https://does-not-exist.invalid/", resolver=fail)
