from __future__ import annotations

import json
import re

from bs4 import BeautifulSoup

from .common import HydrationResult, fetch_url, host_matches, soup_text_and_html


HOSTS = ("ashbyhq.com",)


def can_hydrate(url: str | None) -> bool:
    return host_matches(url, HOSTS)


def hydrate(url: str, timeout: int = 20) -> HydrationResult:
    try:
        response = fetch_url(url, timeout)
        soup = BeautifulSoup(response.text, "html.parser")
        next_data = soup.select_one("script#__NEXT_DATA__")
        if next_data and next_data.string:
            try:
                payload = json.loads(next_data.string)
                text = json.dumps(payload, ensure_ascii=False)
                description = re.sub(r"<[^>]+>", " ", text)
                description = re.sub(r"\s+", " ", description).strip()
                return HydrationResult(
                    status="hydrated",
                    canonical_url=response.url,
                    description_text=description[:50000],
                    description_html=response.text,
                    raw=payload,
                    source_confidence="high",
                )
            except json.JSONDecodeError:
                pass
        text, html = soup_text_and_html(response.text, ["[data-testid='job-posting']", "main", "body"])
        return HydrationResult(
            status="hydrated",
            canonical_url=response.url,
            description_text=text,
            description_html=html,
            raw=response.text,
            source_confidence="high",
        )
    except Exception as exc:
        return HydrationResult(status="error", canonical_url=url, error_message=str(exc), source_confidence="medium")
