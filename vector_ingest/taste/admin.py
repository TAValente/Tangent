from __future__ import annotations

import json
from typing import Any

from ..db import connect
from ..config import seniority_floor_score
from .health import latest_health, update_session_health
from .profile import update_taste_profile
from .schema import get_user_id, init_taste
from .select_jobs import build_calibration_set, select_next_jobs
from .target_profile import get_target_profile
from ..paid_compute import paid_compute_stats


def rows_to_dicts(rows: list[Any]) -> list[dict[str, Any]]:
    return [dict(row) for row in rows]


def scalar(conn, sql: str, params: tuple[Any, ...] = ()) -> int:
    row = conn.execute(sql, params).fetchone()
    return int(row[0] or 0)


def avg(conn, sql: str, params: tuple[Any, ...] = ()) -> float | None:
    row = conn.execute(sql, params).fetchone()
    return round(float(row[0]), 1) if row and row[0] is not None else None


def source_breakdown(conn) -> list[dict[str, Any]]:
    return rows_to_dicts(
        conn.execute(
            """
            SELECT COALESCE(source, 'unknown') AS source, COUNT(*) AS count
            FROM jobs
            GROUP BY COALESCE(source, 'unknown')
            ORDER BY count DESC, source
            """
        ).fetchall()
    )


def raw_source_breakdown(conn) -> list[dict[str, Any]]:
    return rows_to_dicts(
        conn.execute(
            """
            SELECT source, scrape_status, COUNT(*) AS count
            FROM jobs_raw
            GROUP BY source, scrape_status
            ORDER BY count DESC, source
            LIMIT 50
            """
        ).fetchall()
    )


def scrape_run_breakdown(conn) -> list[dict[str, Any]]:
    return rows_to_dicts(
        conn.execute(
            """
            SELECT source, status, COUNT(*) AS count
            FROM scrape_runs
            GROUP BY source, status
            ORDER BY count DESC, source
            LIMIT 50
            """
        ).fetchall()
    )


def inventory_stats(conn) -> dict[str, Any]:
    profile = get_target_profile()
    comp_floor = int(profile["target_comp_floor"])
    feed_floor = int(profile["feed_candidate_floor"])
    location_sql = """
        SELECT COUNT(*)
        FROM jobs
        WHERE lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%new york%'
           OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%nyc%'
           OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%manhattan%'
           OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%brooklyn%'
           OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%remote%'
           OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%hybrid%'
    """
    return {
        "total_jobs": scalar(conn, "SELECT COUNT(*) FROM jobs"),
        "hydrated_jobs": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE hydrated_at IS NOT NULL"),
        "jobs_with_salary_info": scalar(
            conn,
            "SELECT COUNT(*) FROM jobs WHERE salary_text IS NOT NULL OR salary_min IS NOT NULL OR salary_max IS NOT NULL",
        ),
        "jobs_above_comp_floor": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE salary_min >= ? OR salary_max >= ? OR compensation_confidence = 'high'", (comp_floor, comp_floor)),
        "jobs_matching_target_geography": scalar(conn, location_sql),
        "feed_candidates": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE feed_candidate_score >= ?", (feed_floor,)),
        "passing_threshold_constraints": scalar(
            conn,
            """
            SELECT COUNT(*)
            FROM jobs
            WHERE is_active = 1
              AND (salary_min >= ? OR salary_max >= ? OR compensation_confidence IN ('high', 'medium'))
              AND location_confidence IN ('high', 'medium')
              AND seniority_score >= ?
            """,
            (comp_floor, comp_floor, seniority_floor_score(profile["target_seniority_floor"])),
        ),
        "rejected_or_excluded_jobs": scalar(conn, "SELECT COUNT(*) FROM jobs_raw WHERE scrape_status != 'ok'"),
        "source_breakdown": source_breakdown(conn),
        "raw_source_breakdown": raw_source_breakdown(conn),
        "scrape_run_breakdown": scrape_run_breakdown(conn),
    }


def pipeline_health(conn, user_id: int) -> dict[str, Any]:
    profile = get_target_profile(user_id)
    feed_floor = int(profile["feed_candidate_floor"])
    total_jobs = scalar(conn, "SELECT COUNT(*) FROM jobs")
    raw_records = scalar(conn, "SELECT COUNT(*) FROM jobs_raw")
    hydrated = scalar(conn, "SELECT COUNT(*) FROM jobs WHERE hydrated_at IS NOT NULL")
    hydration_attempts = scalar(conn, "SELECT COUNT(*) FROM jobs_raw WHERE source LIKE 'hydration:%'")
    hydration_failures = scalar(conn, "SELECT COUNT(*) FROM jobs_raw WHERE source LIKE 'hydration:%' AND scrape_status NOT IN ('hydrated', 'hydration_pending', 'ok')")
    trait_labeled = scalar(conn, "SELECT COUNT(DISTINCT job_id) FROM job_trait_scores")
    feed_eligible = scalar(conn, "SELECT COUNT(*) FROM jobs WHERE is_active = 1 AND feed_candidate_score >= ?", (feed_floor,))
    already_shown = scalar(conn, "SELECT COUNT(DISTINCT job_id) FROM recommendation_events WHERE user_id = ?", (user_id,))
    reacted = scalar(conn, "SELECT COUNT(DISTINCT job_id) FROM reactions WHERE user_id = ?", (user_id,))
    selectable = scalar(
        conn,
        """
        SELECT COUNT(*)
        FROM jobs j
        WHERE j.is_active = 1
          AND (j.feed_candidate_score >= 45 OR j.hydrated_at IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM reactions r
            WHERE r.user_id = ? AND r.job_id = j.id
          )
        """,
        (user_id,),
    )
    hard_filter_excluded = scalar(conn, "SELECT COUNT(*) FROM jobs WHERE is_active = 0")
    confidence_excluded = scalar(
        conn,
        """
        SELECT COUNT(*)
        FROM jobs
        WHERE is_active = 1
          AND (
            compensation_confidence = 'low'
            OR location_confidence = 'low'
            OR feed_candidate_score < 45
          )
        """,
    )
    latest_scrape = conn.execute(
        """
        SELECT source, query, location, started_at, finished_at, status, jobs_found, jobs_inserted, jobs_updated, errors_count
        FROM scrape_runs
        ORDER BY COALESCE(finished_at, started_at) DESC, id DESC
        LIMIT 1
        """
    ).fetchone()
    latest_hydration = conn.execute(
        """
        SELECT source, source_url, fetched_at, scrape_status, error_message
        FROM jobs_raw
        WHERE source LIKE 'hydration:%'
        ORDER BY fetched_at DESC, id DESC
        LIMIT 1
        """
    ).fetchone()
    latest_trait_label = conn.execute(
        """
        SELECT MAX(updated_at) AS updated_at, COUNT(DISTINCT job_id) AS jobs
        FROM job_trait_scores
        """
    ).fetchone()
    hydration_success_rate = None
    if hydration_attempts:
        hydration_success_rate = round(((hydration_attempts - hydration_failures) / hydration_attempts) * 100, 1)
    ats_jobs = scalar(
        conn,
        """
        SELECT COUNT(*)
        FROM jobs
        WHERE lower(COALESCE(canonical_url, '') || ' ' || COALESCE(apply_url, '') || ' ' || COALESCE(source_url, ''))
              LIKE '%greenhouse%'
           OR lower(COALESCE(canonical_url, '') || ' ' || COALESCE(apply_url, '') || ' ' || COALESCE(source_url, ''))
              LIKE '%lever.co%'
           OR lower(COALESCE(canonical_url, '') || ' ' || COALESCE(apply_url, '') || ' ' || COALESCE(source_url, ''))
              LIKE '%ashby%'
           OR lower(COALESCE(canonical_url, '') || ' ' || COALESCE(apply_url, '') || ' ' || COALESCE(source_url, ''))
              LIKE '%workday%'
        """,
    )
    return {
        "source": "local SQLite",
        "stages": [
            {"label": "Discovery candidates", "value": scalar(conn, "SELECT COALESCE(SUM(jobs_found), 0) FROM scrape_runs"), "source": "SQLite scrape_runs.jobs_found"},
            {"label": "Raw records cached", "value": raw_records, "source": "SQLite jobs_raw"},
            {"label": "Normalized jobs", "value": total_jobs, "source": "SQLite jobs"},
            {"label": "Deduped jobs", "value": scalar(conn, "SELECT COUNT(DISTINCT dedupe_key) FROM jobs WHERE dedupe_key IS NOT NULL"), "source": "SQLite jobs.dedupe_key"},
            {"label": "Hydrated jobs", "value": hydrated, "source": "SQLite jobs.hydrated_at"},
            {"label": "Hydration failures", "value": hydration_failures, "source": "SQLite jobs_raw hydration statuses"},
            {"label": "Jobs with embeddings", "value": None, "source": "Supabase opportunity_embeddings", "note": "Not stored in SQLite; see Supabase/app metrics below."},
            {"label": "Jobs missing embeddings", "value": None, "source": "Supabase opportunities/opportunity_embeddings", "note": "Not stored in SQLite; see Supabase/app metrics below."},
            {"label": "Jobs with trait labels", "value": trait_labeled, "source": "SQLite job_trait_scores"},
            {"label": "Jobs missing trait labels", "value": max(0, total_jobs - trait_labeled), "source": "SQLite jobs minus job_trait_scores"},
            {"label": "Feed-eligible jobs", "value": feed_eligible, "source": f"SQLite jobs.feed_candidate_score >= {feed_floor}"},
            {"label": "Jobs excluded by hard filters", "value": hard_filter_excluded, "source": "SQLite jobs.is_active = 0"},
            {"label": "Jobs excluded by confidence thresholds", "value": confidence_excluded, "source": "SQLite confidence/feed thresholds"},
            {"label": "Jobs already shown", "value": already_shown, "source": "SQLite recommendation_events"},
            {"label": "Jobs reacted to", "value": reacted, "source": "SQLite reactions"},
            {"label": "Jobs currently selectable", "value": selectable, "source": "SQLite selector candidate query"},
        ],
        "quality": {
            "jobs_by_source": source_breakdown(conn),
            "raw_records_by_source": raw_source_breakdown(conn),
            "hydration_success_rate": hydration_success_rate,
            "hydration_failure_reasons": rows_to_dicts(
                conn.execute(
                    """
                    SELECT COALESCE(error_message, scrape_status) AS reason, COUNT(*) AS count
                    FROM jobs_raw
                    WHERE source LIKE 'hydration:%'
                      AND scrape_status NOT IN ('hydrated', 'hydration_pending', 'ok')
                    GROUP BY COALESCE(error_message, scrape_status)
                    ORDER BY count DESC
                    LIMIT 20
                    """
                ).fetchall()
            ),
            "ats_resolution_rate": round((hydrated / ats_jobs) * 100, 1) if ats_jobs else None,
            "ats_jobs_detected": ats_jobs,
            "jobs_with_salary_info": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE salary_text IS NOT NULL OR salary_min IS NOT NULL OR salary_max IS NOT NULL"),
            "jobs_above_comp_floor": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE salary_min >= ? OR salary_max >= ? OR compensation_confidence = 'high'", (int(profile["target_comp_floor"]), int(profile["target_comp_floor"]))),
            "jobs_matching_target_geography": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE location_confidence IN ('high', 'medium')"),
            "jobs_missing_salary_data": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE salary_text IS NULL AND salary_min IS NULL AND salary_max IS NULL"),
            "jobs_missing_location_data": scalar(conn, "SELECT COUNT(*) FROM jobs WHERE location IS NULL OR trim(location) = ''"),
            "stale_hydration_or_cache": scalar(
                conn,
                """
                SELECT COUNT(*)
                FROM jobs
                WHERE hydrated_at IS NOT NULL
                  AND hydrated_at < datetime('now', '-30 days')
                """,
            ),
            "latest_scrape_or_import_run": dict(latest_scrape) if latest_scrape else None,
            "latest_hydration_run": dict(latest_hydration) if latest_hydration else None,
            "latest_embedding_run": {"status": "unknown", "note": "Embeddings are not implemented in local SQLite. Check Supabase opportunity_embeddings."},
            "latest_trait_labeling_run": dict(latest_trait_label) if latest_trait_label else None,
        },
    }


def discretion_stats(conn) -> dict[str, Any]:
    return {
        "total_recommendation_events": scalar(conn, "SELECT COUNT(*) FROM recommendation_events"),
        "recent_jobs_shown": scalar(conn, "SELECT COUNT(DISTINCT job_id) FROM recommendation_events WHERE selected_at >= datetime('now', '-7 days')"),
        "selection_modes": rows_to_dicts(
            conn.execute(
                """
                SELECT selection_mode, COUNT(*) AS count
                FROM recommendation_events
                GROUP BY selection_mode
                ORDER BY count DESC
                """
            ).fetchall()
        ),
        "average_predicted_fit_score": avg(conn, "SELECT AVG(predicted_fit_score) FROM recommendation_events"),
        "average_predicted_information_gain": avg(conn, "SELECT AVG(predicted_information_gain) FROM recommendation_events"),
        "average_predicted_trust_risk": avg(conn, "SELECT AVG(predicted_trust_risk) FROM recommendation_events"),
    }


def taste_stats(conn, user_id: int) -> dict[str, Any]:
    health = latest_health(user_id)
    return {
        "reaction_count": scalar(conn, "SELECT COUNT(*) FROM reactions WHERE user_id = ?", (user_id,)),
        "reacted_jobs_count": scalar(conn, "SELECT COUNT(DISTINCT job_id) FROM reactions WHERE user_id = ?", (user_id,)),
        "saved_jobs": scalar(conn, "SELECT COUNT(*) FROM reactions WHERE user_id = ? AND verdict = 'save'", (user_id,)),
        "pursued_jobs": scalar(conn, "SELECT COUNT(*) FROM reactions WHERE user_id = ? AND verdict = 'pursue'", (user_id,)),
        "skipped_jobs": scalar(conn, "SELECT COUNT(*) FROM reactions WHERE user_id = ? AND verdict = 'skip'", (user_id,)),
        "hide_similar_count": scalar(conn, "SELECT COUNT(*) FROM reactions WHERE user_id = ? AND verdict = 'hide_similar'", (user_id,)),
        "user_profile_dimensions_populated": scalar(conn, "SELECT COUNT(*) FROM user_trait_preferences WHERE user_id = ?", (user_id,)),
        "average_profile_confidence": avg(conn, "SELECT AVG(confidence) FROM user_trait_preferences WHERE user_id = ?", (user_id,)),
        "latest_session_health_score": health["health_score"] if health else None,
        "latest_recommendation_mode": health["recommendation_mode"] if health else None,
    }


def inventory_rows(conn, limit: int = 200) -> list[dict[str, Any]]:
    rows = rows_to_dicts(
        conn.execute(
            """
            SELECT
              id, title, company, location, salary_text, salary_min, salary_max, source,
              hydrated_at, feed_candidate_score, compensation_confidence, location_confidence,
              seniority_score, source_confidence, source_url, canonical_url, apply_url,
              is_active
            FROM jobs
            ORDER BY feed_candidate_score DESC, hydrated_at IS NOT NULL DESC, id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    )
    for row in rows:
        reasons = []
        if not row["is_active"]:
            reasons.append("inactive")
        if row["feed_candidate_score"] < 45:
            reasons.append("low feed score")
        if row["compensation_confidence"] == "low":
            reasons.append("low salary confidence")
        if row["location_confidence"] == "low":
            reasons.append("low location confidence")
        if row["source_confidence"] == "low" and not row["hydrated_at"]:
            reasons.append("unhydrated/low source confidence")
        row["hydrated_status"] = "hydrated" if row["hydrated_at"] else "not hydrated"
        row["exclusion_reason"] = "; ".join(reasons) if reasons else None
    return rows


def recommendation_events(conn, user_id: int, limit: int = 100) -> list[dict[str, Any]]:
    rows = rows_to_dicts(
        conn.execute(
            """
            SELECT
              e.*, j.title, j.company, j.location, j.salary_text, j.compensation_confidence,
              j.location_confidence, j.source_confidence, j.hydrated_at,
              r.verdict, r.interest_score, r.attainability_score, r.freeform_comment,
              GROUP_CONCAT(t.key, ', ') AS tags
            FROM recommendation_events e
            JOIN jobs j ON j.id = e.job_id
            LEFT JOIN reactions r ON r.user_id = e.user_id AND r.job_id = e.job_id
            LEFT JOIN reaction_tag_links rtl ON rtl.reaction_id = r.id
            LEFT JOIN reaction_tags t ON t.id = rtl.reaction_tag_id
            WHERE e.user_id = ?
            GROUP BY e.id, r.id
            ORDER BY e.selected_at DESC, e.id DESC
            LIMIT ?
            """,
            (user_id, limit),
        ).fetchall()
    )
    for row in rows:
        warnings = []
        if row["compensation_confidence"] == "low":
            warnings.append("low salary confidence")
        if row["location_confidence"] == "low":
            warnings.append("low location confidence")
        if row["source_confidence"] == "low" and not row["hydrated_at"]:
            warnings.append("low hydration/source confidence")
        if row["predicted_trust_risk"] is not None and float(row["predicted_trust_risk"]) >= 60:
            warnings.append("high trust risk")
        repeated_company = scalar(
            conn,
            "SELECT COUNT(*) FROM recommendation_events e JOIN jobs j ON j.id = e.job_id WHERE e.user_id = ? AND lower(COALESCE(j.company, '')) = lower(COALESCE(?, ''))",
            (user_id, row["company"]),
        )
        if row["company"] and repeated_company >= 3:
            warnings.append("repeated company")
        row["warnings"] = warnings
        row["job_trait_scores"] = rows_to_dicts(
            conn.execute(
                """
                SELECT d.label, d.key, s.score, s.confidence, s.evidence, s.label_source
                FROM job_trait_scores s
                JOIN trait_dimensions d ON d.id = s.trait_dimension_id
                WHERE s.job_id = ?
                ORDER BY d.category, d.label
                """,
                (row["job_id"],),
            ).fetchall()
        )
        row["current_user_trait_preferences"] = rows_to_dicts(
            conn.execute(
                """
                SELECT d.label, d.key, p.preference_score, p.confidence
                FROM user_trait_preferences p
                JOIN trait_dimensions d ON d.id = p.trait_dimension_id
                WHERE p.user_id = ?
                ORDER BY p.confidence DESC, d.label
                """,
                (user_id,),
            ).fetchall()
        )
    return rows


def profile(conn, user_id: int) -> dict[str, Any]:
    rows = rows_to_dicts(
        conn.execute(
            """
            SELECT d.key, d.label, d.description, d.category, d.polarity_low_label, d.polarity_high_label,
                   p.preference_score, p.confidence, p.evidence_summary, p.counter_evidence_summary,
                   p.open_question, p.updated_at
            FROM user_trait_preferences p
            JOIN trait_dimensions d ON d.id = p.trait_dimension_id
            WHERE p.user_id = ?
            ORDER BY p.confidence DESC, d.label
            """,
            (user_id,),
        ).fetchall()
    )
    return {
        "rows": rows,
        "strongest_positive": sorted(rows, key=lambda r: float(r["preference_score"] or 0), reverse=True)[:5],
        "strongest_negative": sorted(rows, key=lambda r: float(r["preference_score"] or 100))[:5],
        "lowest_confidence": sorted(rows, key=lambda r: float(r["confidence"] or 0))[:5],
        "most_conflicted": [row for row in rows if row.get("counter_evidence_summary")][:5],
    }


def reactions(conn, user_id: int, limit: int = 200) -> list[dict[str, Any]]:
    return rows_to_dicts(
        conn.execute(
            """
            SELECT r.id, r.reacted_at, r.job_id, j.title, j.company, r.interest_score,
                   r.attainability_score, r.verdict, r.freeform_comment, r.reaction_time_seconds,
                   GROUP_CONCAT(t.key, ', ') AS tags
            FROM reactions r
            JOIN jobs j ON j.id = r.job_id
            LEFT JOIN reaction_tag_links rtl ON rtl.reaction_id = r.id
            LEFT JOIN reaction_tags t ON t.id = rtl.reaction_tag_id
            WHERE r.user_id = ?
            GROUP BY r.id
            ORDER BY r.reacted_at DESC, r.id DESC
            LIMIT ?
            """,
            (user_id, limit),
        ).fetchall()
    )


def health_diagnosis(health: dict[str, Any] | None) -> str:
    if not health:
        return "Calibration: no session health snapshot yet."
    mode = health["recommendation_mode"]
    score = float(health["health_score"])
    if mode == "calibration":
        return "Calibration: not enough reactions yet."
    if mode == "trust_repair" or score < 40:
        return "Trust repair: show safer/high-confidence jobs."
    if score < 60:
        return "Warning: too many skips or weak interest; reduce exploration."
    if mode == "explore":
        return "Healthy: exploration is acceptable."
    return "Healthy: continue balanced recommendations."


def debug_report(limit: int = 200) -> dict[str, Any]:
    init_taste()
    with connect() as conn:
        user_id = get_user_id(conn, None)
        health = latest_health(user_id)
        return {
            "generated_at_source": "local SQLite via vector_ingest",
            "source_of_truth_note": (
                "Inventory, recommendation events, taste profile, reactions, and session health are read from local SQLite. "
                "The app mirrors vector_ingest jobs into Supabase opportunities for display."
            ),
            "default_user_id": user_id,
            "target_profile": get_target_profile(user_id),
            "overview": {
                "inventory": inventory_stats(conn),
                "discretion": discretion_stats(conn),
                "taste": taste_stats(conn, user_id),
            },
            "paid_compute": paid_compute_stats(),
            "pipeline_health": pipeline_health(conn, user_id),
            "inventory_rows": inventory_rows(conn, limit),
            "recommendation_events": recommendation_events(conn, user_id, limit),
            "taste_profile": profile(conn, user_id),
            "reactions": reactions(conn, user_id, limit),
            "session_health": {
                "latest": health,
                "diagnosis": health_diagnosis(health),
            },
        }


def reset_taste_profile() -> dict[str, Any]:
    init_taste()
    with connect() as conn:
        user_id = get_user_id(conn, None)
        conn.execute("DELETE FROM user_trait_preferences WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM session_health_snapshots WHERE user_id = ?", (user_id,))
    return {"ok": True, "action": "reset_taste_profile", "deleted_jobs": 0}


def clear_reactions() -> dict[str, Any]:
    init_taste()
    with connect() as conn:
        user_id = get_user_id(conn, None)
        reaction_ids = [row["id"] for row in conn.execute("SELECT id FROM reactions WHERE user_id = ?", (user_id,)).fetchall()]
        if reaction_ids:
            placeholders = ", ".join("?" for _ in reaction_ids)
            conn.execute(f"DELETE FROM reaction_tag_links WHERE reaction_id IN ({placeholders})", tuple(reaction_ids))
        conn.execute("DELETE FROM reactions WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM user_trait_preferences WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM session_health_snapshots WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM recommendation_events WHERE user_id = ?", (user_id,))
    return {"ok": True, "action": "clear_reactions", "deleted_jobs": 0}


def full_user_reset() -> dict[str, Any]:
    result = clear_reactions()
    with connect() as conn:
        user_id = get_user_id(conn, None)
        conn.execute("DELETE FROM user_target_profiles WHERE user_id = ?", (user_id,))
    return {**result, "action": "full_user_reset"}


def rebuild_taste_profile() -> dict[str, Any]:
    result = update_taste_profile()
    health = update_session_health()
    return {"ok": True, "action": "rebuild_taste_profile", "profile": result, "health": health, "deleted_jobs": 0}


def rebuild_calibration_set(limit: int = 30) -> dict[str, Any]:
    rows = build_calibration_set(limit=limit)
    return {"ok": True, "action": "rebuild_calibration_set", "count": len(rows), "jobs": rows, "deleted_jobs": 0}


def select_next(limit: int = 20) -> dict[str, Any]:
    rows = select_next_jobs(limit=limit)
    return {"ok": True, "action": "select_next_jobs", "count": len(rows), "jobs": rows, "deleted_jobs": 0}


def admin_action(action: str, limit: int = 30) -> dict[str, Any]:
    actions = {
        "reset_taste_profile": reset_taste_profile,
        "clear_reactions": clear_reactions,
        "full_user_reset": full_user_reset,
        "rebuild_taste_profile": rebuild_taste_profile,
        "rebuild_calibration_set": lambda: rebuild_calibration_set(limit),
        "select_next_jobs": lambda: select_next(limit),
    }
    if action not in actions:
        raise ValueError(f"Unknown admin action: {action}")
    return actions[action]()


def dumps(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, default=str)
