from __future__ import annotations

import re
from typing import Any

from .config import target_profile


SENIOR_POSITIVE = {
    "director": 22,
    "vp": 28,
    "vice president": 28,
    "head": 24,
    "principal": 18,
    "staff": 14,
    "lead": 12,
    "gm": 20,
    "general manager": 20,
    "chief of staff": 22,
    "operating partner": 25,
    "senior": 10,
    "strategy": 5,
    "corporate development": 8,
    "m&a": 8,
}

SENIOR_NEGATIVE = {
    "intern": -35,
    "associate": -18,
    "coordinator": -25,
    "entry level": -35,
    "junior": -30,
    "assistant": -20,
}

NYC_TERMS = ("new york", "nyc", "manhattan", "brooklyn", "new york city")
REMOTE_TERMS = ("remote us", "remote, us", "remote - us", "united states remote", "remote")
HYBRID_TERMS = ("hybrid new york", "hybrid nyc", "hybrid")


def parse_salary(text: str | None) -> tuple[int | None, int | None]:
    if not text:
        return None, None
    cleaned = text.lower().replace(",", "")
    values: list[int] = []
    for match in re.finditer(r"\$?\s*(\d{2,3}(?:\.\d+)?)\s*(k|000)?", cleaned):
        num = float(match.group(1))
        suffix = match.group(2)
        if suffix == "k":
            value = int(num * 1000)
        elif suffix == "000":
            value = int(num * 1000)
        elif num < 1000:
            value = int(num * 1000) if num >= 100 else int(num)
        else:
            value = int(num)
        if 50000 <= value <= 1000000:
            values.append(value)
    if not values:
        return None, None
    return min(values), max(values)


def infer_remote_type(location: str | None, text: str | None = None) -> str | None:
    haystack = f"{location or ''} {text or ''}".lower()
    if "hybrid" in haystack:
        return "hybrid"
    if "remote" in haystack:
        return "remote"
    if any(term in haystack for term in NYC_TERMS):
        return "onsite_or_unspecified"
    return None


def compensation_confidence(job: dict[str, Any]) -> str:
    # Scoring can run before the taste schema exists, so it uses developer
    # defaults. User-specific thresholding happens in the calibration selector.
    comp_floor = int(target_profile()["target_comp_floor"])
    salary_min = job.get("salary_min")
    salary_max = job.get("salary_max")
    salary_text = (job.get("salary_text") or "").lower()
    title = (job.get("title") or "").lower()
    if (salary_min and salary_min >= comp_floor) or (salary_max and salary_max >= comp_floor):
        return "high"
    parsed_min, parsed_max = parse_salary(salary_text)
    if parsed_min or parsed_max:
        job["salary_min"] = job.get("salary_min") or parsed_min
        job["salary_max"] = job.get("salary_max") or parsed_max
        if (parsed_min and parsed_min >= comp_floor) or (parsed_max and parsed_max >= comp_floor):
            return "high"
    if any(value >= comp_floor for value in parse_salary(salary_text) if value):
        return "medium"
    if any(term in title for term in ("vp", "vice president", "director", "head", "chief of staff", "principal", "general manager")):
        return "medium"
    return "low"


def location_confidence(job: dict[str, Any]) -> str:
    haystack = f"{job.get('location') or ''} {job.get('description_text') or ''}".lower()
    if any(term in haystack for term in NYC_TERMS) or "remote us" in haystack or "remote - us" in haystack:
        return "high"
    if "remote" in haystack:
        return "high"
    if any(term in haystack for term in HYBRID_TERMS):
        return "medium"
    if "new jersey" in haystack or "connecticut" in haystack:
        return "medium"
    return "low"


def seniority_score(title: str | None) -> int:
    text = (title or "").lower()
    score = 0
    for term, points in SENIOR_POSITIVE.items():
        if term in text:
            score += points
    for term, points in SENIOR_NEGATIVE.items():
        if term in text:
            score += points
    return max(0, min(score, 100))


def confidence_points(value: str | None) -> int:
    return {"high": 30, "medium": 16, "low": 4}.get(value or "low", 4)


def source_confidence(source_url: str | None, source: str | None = None) -> str:
    haystack = f"{source_url or ''} {source or ''}".lower()
    if any(term in haystack for term in ("greenhouse.io", "lever.co", "ashbyhq.com")):
        return "high"
    if "myworkdayjobs.com" in haystack:
        return "medium"
    if source_url:
        return "medium"
    return "low"


def score_job(job: dict[str, Any]) -> dict[str, Any]:
    salary_min, salary_max = parse_salary(job.get("salary_text"))
    job["salary_min"] = job.get("salary_min") or salary_min
    job["salary_max"] = job.get("salary_max") or salary_max
    job["remote_type"] = job.get("remote_type") or infer_remote_type(job.get("location"), job.get("description_text"))
    job["compensation_confidence"] = compensation_confidence(job)
    job["location_confidence"] = location_confidence(job)
    job["seniority_score"] = seniority_score(job.get("title"))
    job["source_confidence"] = source_confidence(job.get("canonical_url") or job.get("source_url"), job.get("source"))
    feed_score = (
        confidence_points(job["compensation_confidence"])
        + confidence_points(job["location_confidence"])
        + min(job["seniority_score"], 30)
        + {"high": 10, "medium": 6, "low": 1}.get(job["source_confidence"], 1)
    )
    job["feed_candidate_score"] = max(0, min(feed_score, 100))
    return job
