from __future__ import annotations

from itertools import product

from .db import connect, init_db, utc_now


ROLES = [
    "director strategy",
    "vp strategy",
    "corporate development",
    "corp dev",
    "mergers acquisitions",
    "m&a",
    "business operations",
    "bizops",
    "chief of staff",
    "general manager",
    "product operations",
    "product strategy",
    "strategic finance",
    "corporate strategy",
    "operating partner",
    "growth strategy",
    "head of operations",
    "director operations",
    "vp operations",
    "director product",
    "senior product manager",
    "principal product manager",
]

LOCATIONS = [
    "New York NY",
    "NYC",
    "Manhattan",
    "Brooklyn",
    "Remote",
    "Remote US",
    "Hybrid New York",
]

COMPENSATION_TERMS = [
    "175000",
    "180000",
    "200000",
    '"$175,000"',
    '"$200,000"',
    "salary",
]


def build_google_jobs_query(role: str, location: str, compensation_term: str) -> str:
    parts = [f'"{role}"', "jobs", location, compensation_term]
    if location.lower().startswith("remote"):
        parts.append("United States")
    return " ".join(parts)


def generate_queries() -> list[dict[str, str]]:
    seen: set[str] = set()
    rows: list[dict[str, str]] = []
    for role, location, comp in product(ROLES, LOCATIONS, COMPENSATION_TERMS):
        query = build_google_jobs_query(role, location, comp)
        normalized = " ".join(query.lower().split())
        if normalized in seen:
            continue
        seen.add(normalized)
        rows.append({"query": query, "role": role, "location": location, "compensation_term": comp})
    return rows


def persist_queries() -> int:
    init_db()
    rows = generate_queries()
    inserted = 0
    with connect() as conn:
        for row in rows:
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO search_queries (source, query, role, location, compensation_term, created_at)
                VALUES ('google_jobs', ?, ?, ?, ?, ?)
                """,
                (row["query"], row["role"], row["location"], row["compensation_term"], utc_now()),
            )
            inserted += cur.rowcount
    return inserted


def next_queries(limit: int | None = None) -> list[dict[str, str]]:
    init_db()
    sql = """
        SELECT id, query, role, location, compensation_term
        FROM search_queries
        WHERE source = 'google_jobs'
        ORDER BY last_run_at IS NOT NULL, run_count ASC, last_run_at ASC, id ASC
    """
    params: tuple[int, ...] = ()
    if limit:
        sql += " LIMIT ?"
        params = (limit,)
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def mark_query_run(query_id: int, status: str) -> None:
    with connect() as conn:
        conn.execute(
            """
            UPDATE search_queries
            SET last_run_at = ?, run_count = run_count + 1, last_status = ?
            WHERE id = ?
            """,
            (utc_now(), status, query_id),
        )
