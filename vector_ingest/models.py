from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class JobRecord:
    title: str | None = None
    company: str | None = None
    location: str | None = None
    salary_min: int | None = None
    salary_max: int | None = None
    salary_text: str | None = None
    employment_type: str | None = None
    remote_type: str | None = None
    source: str | None = None
    source_url: str | None = None
    canonical_url: str | None = None
    apply_url: str | None = None
    description_text: str | None = None
    description_html: str | None = None
    compensation_confidence: str = "low"
    location_confidence: str = "low"
    seniority_score: int = 0
    feed_candidate_score: int = 0
    source_confidence: str = "low"
    dedupe_key: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {field: getattr(self, field) for field in self.__dataclass_fields__}
