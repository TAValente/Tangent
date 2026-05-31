from __future__ import annotations

import logging
from typing import Any

from ..config import load_config
from ..db import connect, init_db, insert_raw, utc_now
from ..scoring import score_job
from . import ashby, greenhouse, lever, workday
from .common import HydrationResult


LOGGER = logging.getLogger(__name__)
HYDRATORS = [
    ("greenhouse", greenhouse.can_hydrate, greenhouse.hydrate),
    ("lever", lever.can_hydrate, lever.hydrate),
    ("ashby", ashby.can_hydrate, ashby.hydrate),
    ("workday", workday.can_hydrate, workday.hydrate),
]


def configure_logging(verbose: bool = False) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s - %(message)s",
    )


def choose_url(row: dict[str, Any]) -> str | None:
    return row.get("canonical_url") or row.get("apply_url") or row.get("source_url")


def resolve(url: str | None, timeout: int) -> tuple[str | None, HydrationResult | None]:
    for name, detector, hydrator in HYDRATORS:
        if detector(url):
            return name, hydrator(str(url), timeout)
    return None, None


def hydrate_jobs(limit: int = 500, verbose: bool = False) -> None:
    configure_logging(verbose)
    init_db()
    timeout = int(load_config()["request_timeout_seconds"])
    with connect() as conn:
        rows = [
            dict(row)
            for row in conn.execute(
                """
                SELECT *
                FROM jobs
                WHERE is_active = 1
                  AND hydrated_at IS NULL
                  AND (canonical_url IS NOT NULL OR apply_url IS NOT NULL OR source_url IS NOT NULL)
                ORDER BY feed_candidate_score DESC, discovered_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        ]
    LOGGER.info("Hydrating up to %s jobs; selected %s", limit, len(rows))
    for row in rows:
        url = choose_url(row)
        source_name, result = resolve(url, timeout)
        if not result:
            continue
        LOGGER.info("Hydration %s for job %s via %s", result.status, row["id"], source_name)
        with connect() as conn:
            insert_raw(
                conn,
                source=f"hydration:{source_name}",
                source_query=None,
                source_url=url,
                raw_html_or_json=result.raw,
                scrape_status=result.status,
                error_message=result.error_message,
            )
            if result.status in {"hydrated", "hydration_pending"}:
                updated = {
                    **row,
                    "canonical_url": result.canonical_url or row.get("canonical_url"),
                    "description_text": result.description_text or row.get("description_text"),
                    "description_html": result.description_html or row.get("description_html"),
                    "source_confidence": result.source_confidence,
                }
                updated = score_job(updated)
                conn.execute(
                    """
                    UPDATE jobs
                    SET canonical_url = ?, description_text = ?, description_html = ?, hydrated_at = ?,
                        source_confidence = ?, compensation_confidence = ?, location_confidence = ?,
                        seniority_score = ?, feed_candidate_score = ?
                    WHERE id = ?
                    """,
                    (
                        updated.get("canonical_url"),
                        updated.get("description_text"),
                        updated.get("description_html"),
                        utc_now(),
                        updated.get("source_confidence"),
                        updated.get("compensation_confidence"),
                        updated.get("location_confidence"),
                        updated.get("seniority_score"),
                        updated.get("feed_candidate_score"),
                        row["id"],
                    ),
                )
