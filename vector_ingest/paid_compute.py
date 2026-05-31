from __future__ import annotations

import hashlib
import html
import json
import re
from typing import Any

from .db import connect, init_db, utc_now


DEFAULT_MODELS = {
    "embedding": "text-embedding-3-small",
    "jd_parse": "gpt-5-nano",
    "jd_analysis": "gpt-5-nano",
    "trait_label_llm_future": "gpt-5-nano",
}

DEFAULT_PROMPT_VERSION = "v0"
TOKEN_COST_ESTIMATES = {
    "embedding": {"input": 0.00002, "output": 0.0},
    "jd_parse": {"input": 0.00005, "output": 0.0004},
    "jd_analysis": {"input": 0.00005, "output": 0.0004},
    "trait_label_llm_future": {"input": 0.00005, "output": 0.0004},
}


def sha256_text(value: str | None) -> str:
    return hashlib.sha256((value or "").encode("utf-8")).hexdigest()


def clean_text(value: str | None) -> str:
    text = html.unescape(value or "")
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def canonical_identity_key(job: dict[str, Any]) -> str:
    url = job.get("canonical_url") or job.get("apply_url") or job.get("source_url") or ""
    parts = [
        (job.get("company") or "").strip().lower(),
        (job.get("title") or "").strip().lower(),
        (job.get("location") or "").strip().lower(),
        url.strip().lower(),
    ]
    return sha256_text("|".join(parts))


def job_text(job: dict[str, Any]) -> tuple[str, str]:
    raw = "\n\n".join(
        str(part)
        for part in [
            job.get("title"),
            job.get("company"),
            job.get("location"),
            job.get("salary_text"),
            job.get("description_html") or job.get("description_text"),
        ]
        if part
    )
    return raw, clean_text(raw)


def ensure_snapshot(conn, job: dict[str, Any]) -> dict[str, Any]:
    raw, cleaned = job_text(job)
    raw_hash = sha256_text(raw)
    cleaned_hash = sha256_text(cleaned)
    row = conn.execute(
        "SELECT * FROM job_content_snapshots WHERE job_id = ? AND cleaned_content_hash = ?",
        (job["id"], cleaned_hash),
    ).fetchone()
    if row:
        return dict(row)
    cur = conn.execute(
        """
        INSERT INTO job_content_snapshots (
          job_id, raw_content_hash, cleaned_content_hash, raw_text, cleaned_text,
          source_url, canonical_url, captured_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            job["id"],
            raw_hash,
            cleaned_hash,
            raw,
            cleaned,
            job.get("source_url") or job.get("apply_url"),
            job.get("canonical_url"),
            utc_now(),
        ),
    )
    return dict(conn.execute("SELECT * FROM job_content_snapshots WHERE id = ?", (cur.lastrowid,)).fetchone())


def token_estimate(text: str | None) -> int:
    return max(1, round(len(text or "") / 4))


def estimated_cost(compute_type: str, input_tokens: int, output_tokens: int) -> float:
    costs = TOKEN_COST_ESTIMATES.get(compute_type, TOKEN_COST_ESTIMATES["jd_analysis"])
    return round((input_tokens / 1000 * costs["input"]) + (output_tokens / 1000 * costs["output"]), 6)


def successful_run_exists(conn, *, job_id: int, content_hash: str, compute_type: str, model: str, prompt_version: str) -> bool:
    return bool(
        conn.execute(
            """
            SELECT 1
            FROM paid_compute_runs
            WHERE job_id = ?
              AND content_hash = ?
              AND compute_type = ?
              AND model = ?
              AND prompt_version = ?
              AND status = 'success'
            LIMIT 1
            """,
            (job_id, content_hash, compute_type, model, prompt_version),
        ).fetchone()
    )


def result_exists(conn, *, job_id: int, content_hash: str, compute_type: str, model: str, prompt_version: str) -> bool:
    if compute_type == "embedding":
        return bool(
            conn.execute(
                "SELECT 1 FROM job_embeddings WHERE job_id = ? AND content_hash = ? AND model = ? LIMIT 1",
                (job_id, content_hash, model),
            ).fetchone()
        )
    return bool(
        conn.execute(
            """
            SELECT 1
            FROM job_enrichments
            WHERE job_id = ? AND content_hash = ? AND model = ? AND prompt_version = ?
            LIMIT 1
            """,
            (job_id, content_hash, model, prompt_version),
        ).fetchone()
    )


def candidate_sql(feed_candidates: bool, hydrated_only: bool) -> tuple[str, list[Any]]:
    where = ["is_active = 1", "COALESCE(description_text, description_html, '') != ''"]
    params: list[Any] = []
    if feed_candidates:
        where.append("feed_candidate_score >= ?")
        params.append(70)
    if hydrated_only:
        where.append("hydrated_at IS NOT NULL")
    return " AND ".join(where), params


def plan_paid_compute(
    *,
    compute_type: str,
    limit: int = 100,
    model: str | None = None,
    prompt_version: str = DEFAULT_PROMPT_VERSION,
    feed_candidates: bool = False,
    hydrated_only: bool = False,
    missing_cache_only: bool = True,
) -> dict[str, Any]:
    init_db()
    model = model or DEFAULT_MODELS.get(compute_type, "unknown-model")
    with connect() as conn:
        where, params = candidate_sql(feed_candidates, hydrated_only)
        jobs = [
            dict(row)
            for row in conn.execute(
                f"SELECT * FROM jobs WHERE {where} ORDER BY feed_candidate_score DESC, id LIMIT ?",
                (*params, limit),
            ).fetchall()
        ]
        planned = []
        cache_hits = 0
        skipped_empty = 0
        total_cost = 0.0
        for job in jobs:
            snapshot = ensure_snapshot(conn, job)
            cleaned = snapshot.get("cleaned_text") or ""
            if not cleaned:
                skipped_empty += 1
                continue
            content_hash = snapshot["cleaned_content_hash"]
            cache_hit = successful_run_exists(
                conn,
                job_id=job["id"],
                content_hash=content_hash,
                compute_type=compute_type,
                model=model,
                prompt_version=prompt_version,
            ) or result_exists(
                conn,
                job_id=job["id"],
                content_hash=content_hash,
                compute_type=compute_type,
                model=model,
                prompt_version=prompt_version,
            )
            if cache_hit and missing_cache_only:
                cache_hits += 1
                continue
            input_tokens = token_estimate(cleaned)
            output_tokens = 0 if compute_type == "embedding" else 700
            cost = estimated_cost(compute_type, input_tokens, output_tokens)
            total_cost += cost
            planned.append(
                {
                    "job_id": job["id"],
                    "title": job.get("title"),
                    "company": job.get("company"),
                    "content_hash": content_hash,
                    "canonical_identity_key": canonical_identity_key(job),
                    "input_token_estimate": input_tokens,
                    "output_token_estimate": output_tokens,
                    "estimated_cost_usd": cost,
                    "cache_hit": cache_hit,
                }
            )
    return {
        "compute_type": compute_type,
        "model": model,
        "prompt_version": prompt_version,
        "dry_run_default": True,
        "jobs_considered": len(jobs),
        "jobs_planned": len(planned),
        "cache_hits": cache_hits,
        "skipped_empty_content": skipped_empty,
        "estimated_cost_usd": round(total_cost, 6),
        "planned": planned,
    }


def record_planned_runs(plan: dict[str, Any]) -> dict[str, Any]:
    init_db()
    with connect() as conn:
        written = 0
        for item in plan["planned"]:
            conn.execute(
                """
                INSERT OR IGNORE INTO paid_compute_runs (
                  job_id, content_hash, compute_type, model, prompt_version,
                  input_token_estimate, output_token_estimate, estimated_cost_usd,
                  status, result_table, result_id, created_at, error_message
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', NULL, NULL, ?, NULL)
                """,
                (
                    item["job_id"],
                    item["content_hash"],
                    plan["compute_type"],
                    plan["model"],
                    plan["prompt_version"],
                    item["input_token_estimate"],
                    item["output_token_estimate"],
                    item["estimated_cost_usd"],
                    utc_now(),
                ),
            )
            written += 1
    return {"planned_runs_recorded": written}


def paid_compute_stats() -> dict[str, Any]:
    init_db()
    with connect() as conn:
        total_jobs = conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
        embeddings_cached = conn.execute("SELECT COUNT(DISTINCT job_id) FROM job_embeddings").fetchone()[0]
        parses_cached = conn.execute(
            "SELECT COUNT(DISTINCT job_id) FROM job_enrichments WHERE role_summary IS NOT NULL OR structured_json IS NOT NULL"
        ).fetchone()[0]
        runs_by_type = [
            dict(row)
            for row in conn.execute(
                """
                SELECT compute_type, model, status, COUNT(*) AS count,
                       ROUND(COALESCE(SUM(estimated_cost_usd), 0), 6) AS estimated_cost_usd
                FROM paid_compute_runs
                GROUP BY compute_type, model, status
                ORDER BY compute_type, model, status
                """
            ).fetchall()
        ]
        total_runs = conn.execute("SELECT COUNT(*) FROM paid_compute_runs").fetchone()[0]
        cache_hit_runs = conn.execute("SELECT COUNT(*) FROM paid_compute_runs WHERE status = 'skipped_cache_hit'").fetchone()[0]
        duplicate_avoided = conn.execute(
            """
            SELECT COUNT(*)
            FROM (
              SELECT cleaned_content_hash
              FROM job_content_snapshots
              GROUP BY cleaned_content_hash
              HAVING COUNT(DISTINCT job_id) > 1
            )
            """
        ).fetchone()[0]
        return {
            "job_content_snapshots": conn.execute("SELECT COUNT(*) FROM job_content_snapshots").fetchone()[0],
            "embeddings_cached": embeddings_cached,
            "embeddings_missing": max(0, int(total_jobs or 0) - int(embeddings_cached or 0)),
            "jd_parses_cached": parses_cached,
            "jd_parses_missing": max(0, int(total_jobs or 0) - int(parses_cached or 0)),
            "paid_compute_runs_by_type_model_status": runs_by_type,
            "estimated_total_spend_usd": round(
                conn.execute("SELECT COALESCE(SUM(estimated_cost_usd), 0) FROM paid_compute_runs WHERE status = 'success'").fetchone()[0],
                6,
            ),
            "cache_hit_rate": round((cache_hit_runs / total_runs) * 100, 1) if total_runs else None,
            "duplicate_jobs_avoided": duplicate_avoided,
            "jobs_skipped_because_already_processed": cache_hit_runs,
        }


def dumps(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, default=str)
