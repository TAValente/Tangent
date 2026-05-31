from __future__ import annotations

from .common import HydrationResult, host_matches


HOSTS = ("myworkdayjobs.com",)


def can_hydrate(url: str | None) -> bool:
    return host_matches(url, HOSTS)


def hydrate(url: str, timeout: int = 20) -> HydrationResult:
    return HydrationResult(
        status="hydration_pending",
        canonical_url=url,
        source_confidence="medium",
        error_message="Workday detected; skipped in first-pass MVP hydrator.",
    )
