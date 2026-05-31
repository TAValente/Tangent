from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable
from urllib.parse import urlparse

import requests
from bs4 import BeautifulSoup


@dataclass(slots=True)
class HydrationResult:
    status: str
    canonical_url: str | None = None
    description_text: str | None = None
    description_html: str | None = None
    raw: str | dict | None = None
    source_confidence: str = "medium"
    error_message: str | None = None


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def fetch_url(url: str, timeout: int = 20) -> requests.Response:
    headers = {
        "User-Agent": "VectorIngest/0.1 (+local MVP; manual testing)",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }
    response = requests.get(url, headers=headers, timeout=timeout)
    response.raise_for_status()
    return response


def soup_text_and_html(html: str, selectors: list[str]) -> tuple[str | None, str | None]:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    selected = None
    original = BeautifulSoup(html, "html.parser")
    for selector in selectors:
        selected = soup.select_one(selector)
        original_selected = original.select_one(selector)
        if selected:
            text = re.sub(r"\n{3,}", "\n\n", selected.get_text("\n", strip=True))
            html_value = str(original_selected) if original_selected else str(selected)
            return text, html_value
    body = soup.body or soup
    text = re.sub(r"\n{3,}", "\n\n", body.get_text("\n", strip=True))
    return text[:50000] if text else None, str(body)[:200000] if body else None


def host_matches(url: str | None, needles: tuple[str, ...]) -> bool:
    if not url:
        return False
    try:
        host = urlparse(url).netloc.lower()
    except Exception:
        return False
    return any(needle in host for needle in needles)


def hydrate_html(url: str, selectors: list[str], timeout: int = 20) -> HydrationResult:
    try:
        response = fetch_url(url, timeout)
        text, html = soup_text_and_html(response.text, selectors)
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


Hydrator = Callable[[str, int], HydrationResult]
