from __future__ import annotations

import json
from pathlib import Path

from .db import connect, init_db


EXPORT_COLUMNS = [
    "id", "title", "company", "location", "salary_min", "salary_max", "salary_text",
    "employment_type", "remote_type", "source", "source_url", "canonical_url", "apply_url",
    "description_text", "discovered_at", "hydrated_at", "compensation_confidence",
    "location_confidence", "seniority_score", "feed_candidate_score", "source_confidence",
]


def export_jsonl(min_score: int, out: str) -> int:
    init_db()
    path = Path(out)
    path.parent.mkdir(parents=True, exist_ok=True)
    sql = f"""
        SELECT {", ".join(EXPORT_COLUMNS)}
        FROM jobs
        WHERE is_active = 1 AND feed_candidate_score >= ?
        ORDER BY feed_candidate_score DESC, discovered_at DESC
    """
    count = 0
    with connect() as conn, path.open("w", encoding="utf-8") as fh:
        for row in conn.execute(sql, (min_score,)):
            fh.write(json.dumps(dict(row), ensure_ascii=False) + "\n")
            count += 1
    return count
