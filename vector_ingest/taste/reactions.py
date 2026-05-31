from __future__ import annotations

from ..db import connect, utc_now
from .schema import get_user_id, init_taste
from .taxonomy import VALID_VERDICTS


def parse_tags(value: str | None) -> list[str]:
    if not value:
        return []
    return [tag.strip() for tag in value.split(",") if tag.strip()]


def record_reaction(
    *,
    job_id: int,
    interest: float,
    attainability: float,
    verdict: str,
    tags: list[str],
    comment: str | None = None,
    user_id: int | None = None,
    reaction_time_seconds: float | None = None,
) -> int:
    init_taste()
    if verdict not in VALID_VERDICTS:
        raise ValueError(f"Invalid verdict `{verdict}`. Expected one of: {', '.join(sorted(VALID_VERDICTS))}")
    if not 0 <= interest <= 100:
        raise ValueError("--interest must be between 0 and 100")
    if not 0 <= attainability <= 100:
        raise ValueError("--attainability must be between 0 and 100")

    now = utc_now()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        job = conn.execute("SELECT id FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not job:
            raise ValueError(f"No job found with id={job_id}")
        tag_rows = {}
        if tags:
            placeholders = ", ".join("?" for _ in tags)
            tag_rows = {
                row["key"]: row["id"]
                for row in conn.execute(
                    f"SELECT id, key FROM reaction_tags WHERE is_active = 1 AND key IN ({placeholders})",
                    tuple(tags),
                ).fetchall()
            }
            missing = sorted(set(tags) - set(tag_rows))
            if missing:
                raise ValueError(f"Unknown reaction tag(s): {', '.join(missing)}")
        cur = conn.execute(
            """
            INSERT INTO reactions (
              user_id, job_id, shown_at, reacted_at, interest_score, attainability_score,
              verdict, freeform_comment, reaction_time_seconds, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (resolved_user_id, job_id, now, now, interest, attainability, verdict, comment, reaction_time_seconds, now),
        )
        reaction_id = int(cur.lastrowid)
        for tag_id in tag_rows.values():
            conn.execute(
                "INSERT OR IGNORE INTO reaction_tag_links (reaction_id, reaction_tag_id) VALUES (?, ?)",
                (reaction_id, tag_id),
            )
    return reaction_id
