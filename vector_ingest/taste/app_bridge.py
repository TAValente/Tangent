from __future__ import annotations

import json
from typing import Any

from ..db import connect
from .label_jobs import label_jobs
from .profile import update_taste_profile
from .reactions import parse_tags, record_reaction
from .schema import init_taste
from .select_jobs import build_calibration_set, select_next_jobs
from .target_profile import save_target_profile


def salary_text(row: dict[str, Any]) -> str | None:
    if row.get("salary_text"):
        return row["salary_text"]
    if row.get("salary_min") and row.get("salary_max"):
        return f"${int(row['salary_min']):,} - ${int(row['salary_max']):,}"
    if row.get("salary_min"):
        return f"From ${int(row['salary_min']):,}"
    if row.get("salary_max"):
        return f"Up to ${int(row['salary_max']):,}"
    return None


def app_row(row: dict[str, Any]) -> dict[str, Any]:
    description = row.get("description_text") or row.get("description_html") or "No description provided."
    source_url = row.get("canonical_url") or row.get("apply_url") or row.get("source_url")
    return {
        "local_job_id": row["id"],
        "title": row.get("title") or "Untitled role",
        "company": row.get("company"),
        "source_url": source_url,
        "raw_description": description,
        "summary": description[:280],
        "external_source": "vector_ingest",
        "external_id": f"job:{row['id']}",
        "location": row.get("location"),
        "salary": salary_text(row),
        "category": row.get("employment_type") or row.get("source"),
        "job_type": row.get("remote_type"),
        "normalized": {
            "source": "vector_ingest",
            "localJobId": row["id"],
            "selectionMode": row.get("selection_mode"),
            "selectionReason": row.get("selection_reason"),
            "predictedFitScore": row.get("predicted_fit_score"),
            "predictedInformationGain": row.get("predicted_information_gain"),
            "predictedTrustRisk": row.get("predicted_trust_risk"),
            "finalSelectionScore": row.get("final_selection_score"),
            "explanation": row.get("explanation"),
            "calibrationTestDimension": row.get("calibration_test_dimension"),
            "calibrationProbeType": row.get("calibration_probe_type"),
            "calibrationPairKey": row.get("calibration_pair_key"),
        },
    }


def feed_for_app(
    limit: int = 10,
    mode: str = "auto",
    profile_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    init_taste()
    active_profile = None
    if profile_overrides:
        active_profile = save_target_profile(profile_overrides)
    label_jobs(limit=500)
    if mode == "calibration":
        rows = build_calibration_set(limit=limit)
        selected_mode = "calibration"
    elif mode == "select":
        rows = select_next_jobs(limit=limit)
        selected_mode = "select"
    else:
        with connect() as conn:
            reactions_count = conn.execute("SELECT COUNT(*) FROM reactions").fetchone()[0]
        if reactions_count < 5:
            rows = build_calibration_set(limit=10)
            selected_mode = "calibration"
        else:
            rows = select_next_jobs(limit=limit)
            selected_mode = "select"
    return {
        "mode": selected_mode,
        "target_profile": active_profile,
        "jobs": [app_row(row) for row in rows],
    }


def react_from_app(
    *,
    local_job_id: int,
    interest: float,
    attainability: float,
    verdict: str,
    tags: str | None = None,
    comment: str | None = None,
    reaction_time_seconds: float | None = None,
) -> dict[str, Any]:
    init_taste()
    label_jobs(limit=1, job_ids=[local_job_id])
    reaction_id = record_reaction(
        job_id=local_job_id,
        interest=interest,
        attainability=attainability,
        verdict=verdict,
        tags=parse_tags(tags),
        comment=comment,
        reaction_time_seconds=reaction_time_seconds,
    )
    profile = update_taste_profile()
    from .health import update_session_health

    health = update_session_health()
    return {"reaction_id": reaction_id, "profile": profile, "health": health}


def dumps(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False)
