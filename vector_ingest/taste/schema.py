from __future__ import annotations

import sqlite3

from ..db import connect, init_db, utc_now
from .taxonomy import DEFAULT_USER_NAME, REACTION_TAGS, TRAIT_DIMENSIONS


def ensure_taste_schema() -> None:
    init_db()


def seed_trait_dimensions(conn: sqlite3.Connection) -> int:
    count = 0
    now = utc_now()
    for key, label, description, category, low_label, high_label in TRAIT_DIMENSIONS:
        cur = conn.execute(
            """
            INSERT INTO trait_dimensions (
              key, label, description, category, polarity_low_label, polarity_high_label,
              is_active, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              label = excluded.label,
              description = excluded.description,
              category = excluded.category,
              polarity_low_label = excluded.polarity_low_label,
              polarity_high_label = excluded.polarity_high_label,
              is_active = 1,
              updated_at = excluded.updated_at
            """,
            (key, label, description, category, low_label, high_label, now, now),
        )
        count += cur.rowcount
    return count


def seed_reaction_tags(conn: sqlite3.Connection) -> int:
    count = 0
    for key, label, description, sentiment in REACTION_TAGS:
        cur = conn.execute(
            """
            INSERT INTO reaction_tags (key, label, description, sentiment, is_active)
            VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(key) DO UPDATE SET
              label = excluded.label,
              description = excluded.description,
              sentiment = excluded.sentiment,
              is_active = 1
            """,
            (key, label, description, sentiment),
        )
        count += cur.rowcount
    return count


def ensure_default_user(conn: sqlite3.Connection, name: str = DEFAULT_USER_NAME) -> int:
    row = conn.execute("SELECT id FROM users WHERE name = ? ORDER BY id LIMIT 1", (name,)).fetchone()
    if row:
        return int(row["id"])
    now = utc_now()
    cur = conn.execute("INSERT INTO users (name, created_at, updated_at) VALUES (?, ?, ?)", (name, now, now))
    return int(cur.lastrowid)


def get_user_id(conn: sqlite3.Connection, user_id: int | None = None, name: str = DEFAULT_USER_NAME) -> int:
    if user_id is not None:
        row = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise ValueError(f"No user found with id={user_id}")
        return int(row["id"])
    return ensure_default_user(conn, name)


def init_taste() -> dict[str, int]:
    ensure_taste_schema()
    with connect() as conn:
        user_id = ensure_default_user(conn)
        seed_trait_dimensions(conn)
        seed_reaction_tags(conn)
        dimensions = conn.execute("SELECT COUNT(*) FROM trait_dimensions WHERE is_active = 1").fetchone()[0]
        tags = conn.execute("SELECT COUNT(*) FROM reaction_tags WHERE is_active = 1").fetchone()[0]
    return {"default_user_id": user_id, "trait_dimensions": int(dimensions), "reaction_tags": int(tags)}
