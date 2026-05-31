from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ..config import DATA_DIR
from ..config import seniority_floor_score
from .target_profile import get_target_profile
from ..db import connect, utc_now
from .health import latest_health, update_session_health
from .schema import get_user_id, init_taste


def threshold_text(profile: dict[str, Any]) -> str:
    return (
        f"comp floor {profile['target_comp_floor']}, "
        f"locations {', '.join(profile['target_locations'])}, "
        f"seniority {profile['target_seniority_floor']}"
    )


def violates_excluded_function(job: dict[str, Any], profile: dict[str, Any]) -> bool:
    text = f"{job.get('title') or ''} {job.get('description_text') or ''} {job.get('category') or ''}".lower()
    return any(term.lower() in text for term in profile.get("excluded_functions", []))


def passes_threshold_constraints(job: dict[str, Any], profile: dict[str, Any]) -> bool:
    comp_floor = int(profile["target_comp_floor"])
    seniority_floor = seniority_floor_score(profile["target_seniority_floor"])
    salary_max = job.get("salary_max") or job.get("salary_min") or 0
    comp_ok = bool(salary_max >= comp_floor or job.get("compensation_confidence") in {"high", "medium"})
    location_ok = job.get("location_confidence") in {"high", "medium"}
    seniority_ok = int(job.get("seniority_score") or 0) >= seniority_floor
    return bool(job.get("is_active")) and comp_ok and location_ok and seniority_ok and not violates_excluded_function(job, profile)


def candidate_jobs(conn, user_id: int, limit_pool: int = 500) -> list[dict[str, Any]]:
    profile = get_target_profile(user_id)
    selector_floor = int(profile["selector_candidate_floor"])
    return [
        dict(row)
        for row in conn.execute(
            """
            SELECT j.*
            FROM jobs j
            WHERE j.is_active = 1
              AND (j.feed_candidate_score >= ? OR j.hydrated_at IS NOT NULL)
              AND NOT EXISTS (
                SELECT 1 FROM reactions r
                WHERE r.user_id = ? AND r.job_id = j.id
              )
            ORDER BY j.feed_candidate_score DESC, j.hydrated_at IS NOT NULL DESC, j.id
            LIMIT ?
            """,
            (selector_floor, user_id, limit_pool),
        ).fetchall()
    ]


def trait_scores_for_jobs(conn, job_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    if not job_ids:
        return {}
    placeholders = ", ".join("?" for _ in job_ids)
    rows = conn.execute(
        f"""
        SELECT s.job_id, d.key, d.label, s.score, s.confidence
        FROM job_trait_scores s
        JOIN trait_dimensions d ON d.id = s.trait_dimension_id
        WHERE s.job_id IN ({placeholders})
        """,
        tuple(job_ids),
    ).fetchall()
    by_job: dict[int, list[dict[str, Any]]] = {}
    for row in rows:
        by_job.setdefault(int(row["job_id"]), []).append(dict(row))
    return by_job


def preferences(conn, user_id: int) -> dict[str, dict[str, Any]]:
    return {
        row["key"]: dict(row)
        for row in conn.execute(
            """
            SELECT d.key, p.preference_score, p.confidence
            FROM user_trait_preferences p
            JOIN trait_dimensions d ON d.id = p.trait_dimension_id
            WHERE p.user_id = ?
            """,
            (user_id,),
        ).fetchall()
    }


def compute_scores(job: dict[str, Any], traits: list[dict[str, Any]], prefs: dict[str, dict[str, Any]], mode: str) -> dict[str, Any]:
    if traits and prefs:
        weighted_similarity = 0.0
        total_weight = 0.0
        unknown_weight = 0.0
        for trait in traits:
            pref = prefs.get(trait["key"])
            confidence = float(trait["confidence"] or 30)
            if not pref:
                unknown_weight += confidence
                continue
            distance = abs(float(trait["score"]) - float(pref["preference_score"]))
            similarity = 100 - distance
            weight = confidence * max(0.2, float(pref["confidence"] or 20) / 100)
            weighted_similarity += similarity * weight
            total_weight += weight
        fit = weighted_similarity / total_weight if total_weight else float(job.get("feed_candidate_score") or 50)
        information_gain = min(100.0, unknown_weight / max(1, len(traits) * 30) * 100)
    else:
        fit = float(job.get("feed_candidate_score") or 50)
        information_gain = 75.0
    trust_risk = 100 - float(job.get("feed_candidate_score") or 0)
    if job.get("hydrated_at"):
        trust_risk -= 15
    if job.get("source_confidence") == "high":
        trust_risk -= 10
    trust_risk = max(0.0, min(100.0, trust_risk))
    weights = {
        "calibration": (0.35, 0.45, -0.20),
        "trust_repair": (0.70, 0.05, -0.45),
        "exploit": (0.75, 0.10, -0.20),
        "balanced": (0.55, 0.25, -0.20),
        "explore": (0.40, 0.45, -0.10),
    }.get(mode, (0.55, 0.25, -0.20))
    final = fit * weights[0] + information_gain * weights[1] + trust_risk * weights[2] + 25
    return {
        "predicted_fit_score": max(0, min(100, fit)),
        "predicted_information_gain": max(0, min(100, information_gain)),
        "predicted_trust_risk": trust_risk,
        "final_selection_score": max(0, min(100, final)),
    }


def selection_mode_for(recommendation_mode: str, scores: dict[str, Any]) -> str:
    if recommendation_mode == "calibration":
        return "calibration_anchor" if scores["predicted_fit_score"] >= 60 else "diagnostic_contrast"
    if recommendation_mode == "trust_repair":
        return "trust_repair"
    if recommendation_mode == "explore":
        return "horizon_expansion" if scores["predicted_information_gain"] >= 45 else "strong_fit"
    if recommendation_mode == "exploit":
        return "strong_fit"
    return "uncertainty_reduction" if scores["predicted_information_gain"] >= 45 else "strong_fit"


def select_next_jobs(limit: int = 20, user_id: int | None = None, record: bool = True) -> list[dict[str, Any]]:
    init_taste()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        health = latest_health(resolved_user_id) or update_session_health(resolved_user_id)
        mode = str(health["recommendation_mode"])
        jobs = candidate_jobs(conn, resolved_user_id)
        if not jobs:
            return []
        job_ids = [int(job["id"]) for job in jobs]
        traits_by_job = trait_scores_for_jobs(conn, job_ids)
        prefs = preferences(conn, resolved_user_id)
        selected: list[dict[str, Any]] = []
        for job in jobs:
            scores = compute_scores(job, traits_by_job.get(int(job["id"]), []), prefs, mode)
            selection_mode = selection_mode_for(mode, scores)
            row = {**job, **scores, "selection_mode": selection_mode}
            row["selection_reason"] = f"{mode}: fit={scores['predicted_fit_score']:.0f}, info={scores['predicted_information_gain']:.0f}, trust_risk={scores['predicted_trust_risk']:.0f}"
            row["explanation"] = "Deterministic v0 selector using feed score, weak trait labels, profile confidence, and session health."
            selected.append(row)
        selected.sort(key=lambda row: row["final_selection_score"], reverse=True)
        selected = selected[:limit]
        if record:
            now = utc_now()
            for row in selected:
                conn.execute(
                    """
                    INSERT INTO recommendation_events (
                      user_id, job_id, selected_at, selection_reason, selection_mode,
                      predicted_fit_score, predicted_information_gain, predicted_trust_risk,
                      final_selection_score, explanation,
                      calibration_test_dimension, calibration_probe_type, calibration_pair_key
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        resolved_user_id,
                        row["id"],
                        now,
                        row["selection_reason"],
                        row["selection_mode"],
                        row["predicted_fit_score"],
                        row["predicted_information_gain"],
                        row["predicted_trust_risk"],
                        row["final_selection_score"],
                        row["explanation"],
                        row.get("calibration_test_dimension"),
                        row.get("calibration_probe_type"),
                        row.get("calibration_pair_key"),
                    ),
                )
    return selected


def build_calibration_set(limit: int = 30, user_id: int | None = None, out: str = "data/calibration_set.jsonl") -> list[dict[str, Any]]:
    init_taste()
    profile = get_target_profile(user_id)
    seniority_floor = seniority_floor_score(profile["target_seniority_floor"])
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        rows = [
            dict(row)
            for row in conn.execute(
                """
                SELECT *
                FROM jobs
                WHERE is_active = 1
                  AND feed_candidate_score >= ?
                  AND seniority_score >= ?
                  AND compensation_confidence IN ('high', 'medium')
                  AND location_confidence IN ('high', 'medium')
                  AND NOT EXISTS (
                    SELECT 1 FROM reactions r
                    WHERE r.user_id = ? AND r.job_id = jobs.id
                  )
                ORDER BY feed_candidate_score DESC, hydrated_at IS NOT NULL DESC, id
                LIMIT 500
                """,
                (int(profile["selector_candidate_floor"]), seniority_floor, resolved_user_id),
            ).fetchall()
        ]
        rows = [row for row in rows if passes_threshold_constraints(row, profile)]
        if not rows:
            return []
        traits_by_job = trait_scores_for_jobs(conn, [int(row["id"]) for row in rows])
        selected: list[dict[str, Any]] = []
        used_companies: set[str] = set()
        used_titles: set[str] = set()
        used_tests: set[str] = set()
        contrast_counts: dict[str, int] = {}
        for row in rows:
            company = (row.get("company") or "").lower()
            title_family = " ".join((row.get("title") or "").lower().split()[:2])
            diversity_bonus = 0
            if company not in used_companies:
                diversity_bonus += 10
            if title_family not in used_titles:
                diversity_bonus += 10
            traits = traits_by_job.get(int(row["id"]), [])
            ranked_traits = sorted(traits, key=lambda t: abs(float(t["score"]) - 50) * float(t["confidence"] or 35), reverse=True)
            primary_trait = ranked_traits[0] if ranked_traits else None
            test_dimension = primary_trait["key"] if primary_trait else "unknown"
            polarity = "high" if primary_trait and float(primary_trait["score"]) >= 50 else "low"
            contrast_key = f"{test_dimension}:{polarity}"
            trait_values = [abs(float(t["score"]) - 50) for t in traits]
            diagnostic = sum(trait_values) / len(trait_values) if trait_values else 20
            novelty_bonus = 12 if contrast_key not in used_tests else -8
            row = {
                **row,
                "predicted_fit_score": float(row.get("feed_candidate_score") or 50),
                "predicted_information_gain": min(100, diagnostic + diversity_bonus + novelty_bonus),
                "predicted_trust_risk": max(0, 80 - float(row.get("feed_candidate_score") or 0)),
            }
            row["final_selection_score"] = min(100, row["predicted_fit_score"] * 0.45 + row["predicted_information_gain"] * 0.45 - row["predicted_trust_risk"] * 0.15 + 15)
            if len(selected) < 4:
                mode = "calibration_anchor"
            elif contrast_counts.get(test_dimension, 0) < 2:
                mode = "diagnostic_contrast"
            else:
                mode = "horizon_expansion"
            row["selection_mode"] = mode
            row["calibration_test_dimension"] = test_dimension
            row["calibration_probe_type"] = "anchor" if mode == "calibration_anchor" else "contrast" if mode == "diagnostic_contrast" else "exploration_probe"
            row["calibration_pair_key"] = test_dimension if mode == "diagnostic_contrast" else None
            row["selection_reason"] = (
                f"{row['calibration_probe_type']}: testing {test_dimension}; "
                f"passes current thresholds ({threshold_text(profile)})"
            )
            row["explanation"] = (
                "Initial calibration probe, not a final recommendation. "
                f"It balances plausible fit ({row['predicted_fit_score']:.0f}) with diagnostic value "
                f"({row['predicted_information_gain']:.0f}) while avoiding low-confidence listings and repetitive companies/functions."
            )
            selected.append(row)
            used_companies.add(company)
            used_titles.add(title_family)
            used_tests.add(contrast_key)
            contrast_counts[test_dimension] = contrast_counts.get(test_dimension, 0) + 1
            if len(selected) >= limit:
                break
        now = utc_now()
        for row in selected:
            conn.execute(
                """
                INSERT INTO recommendation_events (
                  user_id, job_id, selected_at, selection_reason, selection_mode,
                  predicted_fit_score, predicted_information_gain, predicted_trust_risk,
                  final_selection_score, explanation,
                  calibration_test_dimension, calibration_probe_type, calibration_pair_key
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    resolved_user_id,
                    row["id"],
                    now,
                    row["selection_reason"],
                    row["selection_mode"],
                    row["predicted_fit_score"],
                    row["predicted_information_gain"],
                    row["predicted_trust_risk"],
                    row["final_selection_score"],
                    row["explanation"],
                    row.get("calibration_test_dimension"),
                    row.get("calibration_probe_type"),
                    row.get("calibration_pair_key"),
                ),
            )
    path = Path(out)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        for row in selected:
            fh.write(json.dumps({k: row.get(k) for k in [
                "id", "title", "company", "location", "salary_text", "source_url",
                "canonical_url", "feed_candidate_score", "selection_mode",
                "selection_reason", "explanation", "calibration_test_dimension",
                "calibration_probe_type", "calibration_pair_key"
            ]}, ensure_ascii=False) + "\n")
    return selected
