from __future__ import annotations

from .common import HydrationResult, host_matches, hydrate_html


HOSTS = ("greenhouse.io",)


def can_hydrate(url: str | None) -> bool:
    return host_matches(url, HOSTS)


def hydrate(url: str, timeout: int = 20) -> HydrationResult:
    return hydrate_html(
        url,
        [
            "#content",
            ".content",
            ".job__description",
            "[data-qa='job-description']",
            "main",
            "body",
        ],
        timeout,
    )
