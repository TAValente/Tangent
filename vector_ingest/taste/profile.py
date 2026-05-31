from __future__ import annotations

from collections import defaultdict
from typing import Any

from ..db import connect, utc_now
from .schema import get_user_id, init_taste


POSITIVE_VERDICTS = {"save", "pursue"}
NEGATIVE_VERDICTS = {"skip", "hide_similar"}


def reaction_weight(reaction: dict[str, Any]) -> float:
    interest = float(reaction.get("interest_score") or 50)
    attainability = float(reaction.get("attainability_score") or 50)
    verdict = reaction.get("verdict")
    if verdict in POSITIVE_VERDICTS:
        return max(0.2, interest / 100)
    if verdict in NEGATIVE_VERDICTS:
        return -max(0.2, (100 - interest) / 100)
    return (interest - 50) / 150


def target_from_reaction(reaction: dict[str, Any], trait_score: float, dimension_key: str) -> tuple[float, str]:
    weight = reaction_weight(reaction)
    if dimension_key == "attainability_signal":
        attainability = float(reaction.get("attainability_score") or 50)
        return attainability, "attainability treated separately from interest"
    if weight >= 0:
        return trait_score, "positive reaction pulled preference toward job trait"
    return 100 - trait_score, "negative reaction pushed preference away from job trait"


def update_taste_profile(user_id: int | None = None) -> dict[str, int]:
    init_taste()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        rows = [
            dict(row)
            for row in conn.execute(
                """
                SELECT
                  r.id AS reaction_id, r.verdict, r.interest_score, r.attainability_score,
                  d.id AS dimension_id, d.key AS dimension_key, d.label AS dimension_label,
                  s.score, s.confidence
                FROM reactions r
                JOIN job_trait_scores s ON s.job_id = r.job_id
                JOIN trait_dimensions d ON d.id = s.trait_dimension_id
                WHERE r.user_id = ?
                  AND d.is_active = 1
                  AND s.label_source = 'deterministic'
                ORDER BY r.created_at ASC, r.id ASC
                """,
                (resolved_user_id,),
            ).fetchall()
        ]
        if not rows:
            return {"profile_dimensions": 0, "reactions_used": 0}

        grouped: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            grouped[int(row["dimension_id"])].append(row)

        now = utc_now()
        updated = 0
        reaction_ids = set()
        for dimension_id, evidence_rows in grouped.items():
            weighted_total = 0.0
            weight_total = 0.0
            positive = 0
            negative = 0
            notes: list[str] = []
            for row in evidence_rows:
                reaction_ids.add(row["reaction_id"])
                target, note = target_from_reaction(row, float(row["score"]), row["dimension_key"])
                confidence_weight = max(0.1, float(row["confidence"] or 30) / 100)
                magnitude = abs(reaction_weight(row))
                weight = confidence_weight * max(0.2, magnitude)
                weighted_total += target * weight
                weight_total += weight
                if row["verdict"] in POSITIVE_VERDICTS:
                    positive += 1
                elif row["verdict"] in NEGATIVE_VERDICTS:
                    negative += 1
                if len(notes) < 3:
                    notes.append(note)
            preference = weighted_total / weight_total if weight_total else 50
            confidence = min(100, 20 + len(evidence_rows) * 8 + min(20, abs(positive - negative) * 4))
            counter = ""
            if positive and negative:
                counter = f"Mixed evidence: {positive} positive and {negative} negative reactions touched this dimension."
            open_question = "Needs more reactions to confirm." if len(evidence_rows) < 3 else None
            conn.execute(
                """
                INSERT INTO user_trait_preferences (
                  user_id, trait_dimension_id, preference_score, confidence,
                  evidence_summary, counter_evidence_summary, open_question, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, trait_dimension_id) DO UPDATE SET
                  preference_score = excluded.preference_score,
                  confidence = excluded.confidence,
                  evidence_summary = excluded.evidence_summary,
                  counter_evidence_summary = excluded.counter_evidence_summary,
                  open_question = excluded.open_question,
                  updated_at = excluded.updated_at
                """,
                (
                    resolved_user_id,
                    dimension_id,
                    max(0, min(100, preference)),
                    confidence,
                    f"Updated from {len(evidence_rows)} reaction-linked trait scores. {'; '.join(sorted(set(notes)))}.",
                    counter,
                    open_question,
                    now,
                    now,
                ),
            )
            updated += 1
    return {"profile_dimensions": updated, "reactions_used": len(reaction_ids)}


def profile_rows(user_id: int | None = None) -> list[dict[str, Any]]:
    init_taste()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        return [
            dict(row)
            for row in conn.execute(
                """
                SELECT d.key, d.label, p.preference_score, p.confidence,
                       p.evidence_summary, p.counter_evidence_summary, p.open_question
                FROM user_trait_preferences p
                JOIN trait_dimensions d ON d.id = p.trait_dimension_id
                WHERE p.user_id = ?
                ORDER BY p.confidence DESC, d.key
                """,
                (resolved_user_id,),
            ).fetchall()
        ]
