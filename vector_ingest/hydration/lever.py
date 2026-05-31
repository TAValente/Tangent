from __future__ import annotations

from .common import HydrationResult, host_matches, hydrate_html


HOSTS = ("jobs.lever.co", "lever.co")


def can_hydrate(url: str | None) -> bool:
    return host_matches(url, HOSTS)


def hydrate(url: str, timeout: int = 20) -> HydrationResult:
    return hydrate_html(
        url,
        [
            ".posting-page",
            ".posting",
            ".section-wrapper",
            "[data-qa='posting-page']",
            "main",
            "body",
        ],
        timeout,
    )
