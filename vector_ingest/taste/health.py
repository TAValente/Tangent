from __future__ import annotations

from typing import Any

from ..db import connect, utc_now
from .schema import get_user_id, init_taste


def update_session_health(user_id: int | None = None, window: int = 20) -> dict[str, Any]:
    init_taste()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        reactions = [
            dict(row)
            for row in conn.execute(
                """
                SELECT verdict, interest_score, reaction_time_seconds
                FROM reactions
                WHERE user_id = ?
                ORDER BY reacted_at DESC, id DESC
                LIMIT ?
                """,
                (resolved_user_id, window),
            ).fetchall()
        ]
        profile_count = conn.execute(
            "SELECT COUNT(*) FROM user_trait_preferences WHERE user_id = ? AND confidence >= 35",
            (resolved_user_id,),
        ).fetchone()[0]
        if not reactions:
            health_score = 70.0
            mode = "calibration"
            frustration = "No reactions yet."
            avg_interest = None
            avg_time = None
            rejections = positives = unsure = 0
        else:
            count = len(reactions)
            rejections = sum(1 for row in reactions if row["verdict"] in {"skip", "hide_similar"})
            positives = sum(1 for row in reactions if row["verdict"] in {"save", "pursue"})
            unsure = sum(1 for row in reactions if row["verdict"] == "unsure")
            hide_similar = sum(1 for row in reactions if row["verdict"] == "hide_similar")
            interest_values = [float(row["interest_score"]) for row in reactions if row["interest_score"] is not None]
            time_values = [float(row["reaction_time_seconds"]) for row in reactions if row["reaction_time_seconds"] is not None]
            avg_interest = sum(interest_values) / len(interest_values) if interest_values else 50.0
            avg_time = sum(time_values) / len(time_values) if time_values else None
            rejection_rate = rejections / count
            positive_rate = positives / count
            health_score = 70 + positive_rate * 25 - rejection_rate * 35 - hide_similar * 4
            if avg_interest < 40:
                health_score -= 15
            if avg_time is not None and avg_time < 4 and rejection_rate > 0.5:
                health_score -= 10
            health_score = max(0.0, min(100.0, health_score))
            signals = []
            if rejection_rate > 0.6:
                signals.append("high rejection rate")
            if avg_interest < 40:
                signals.append("low average interest")
            if hide_similar:
                signals.append(f"{hide_similar} hide_similar reactions")
            if avg_time is not None and avg_time < 4 and rejection_rate > 0.5:
                signals.append("fast negative reactions")
            frustration = "; ".join(signals) if signals else "No acute frustration signals."
            if count < 5:
                mode = "calibration"
            elif health_score < 40:
                mode = "trust_repair"
            elif health_score < 60:
                mode = "exploit"
            elif health_score < 80:
                mode = "balanced"
            else:
                mode = "explore" if profile_count >= 8 else "balanced"

        conn.execute(
            """
            INSERT INTO session_health_snapshots (
              user_id, created_at, recent_jobs_shown, recent_rejections,
              recent_positive_reactions, recent_unsure_reactions, average_interest_score,
              average_reaction_time_seconds, frustration_signals, health_score, recommendation_mode
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                resolved_user_id,
                utc_now(),
                len(reactions),
                rejections,
                positives,
                unsure,
                avg_interest,
                avg_time,
                frustration,
                health_score,
                mode,
            ),
        )
    return {"health_score": round(health_score, 1), "recommendation_mode": mode, "recent_jobs_shown": len(reactions)}


def latest_health(user_id: int | None = None) -> dict[str, Any] | None:
    init_taste()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        row = conn.execute(
            """
            SELECT *
            FROM session_health_snapshots
            WHERE user_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (resolved_user_id,),
        ).fetchone()
        return dict(row) if row else None
