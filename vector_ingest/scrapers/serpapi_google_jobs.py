from __future__ import annotations

import logging
import random
import time
from typing import Any
from urllib.parse import urlparse

from ..config import load_config
from ..db import connect, finish_scrape_run, init_db, insert_raw, start_scrape_run, upsert_job
from ..query_generator import mark_query_run
from ..scoring import parse_salary, score_job


LOGGER = logging.getLogger(__name__)
SERPAPI_SOURCE = "serpapi_google_jobs"
SERPAPI_ENDPOINT = "https://serpapi.com/search.json"
CANONICAL_HOSTS = ("greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com")


class SerpApiConfigError(RuntimeError):
    pass


class SerpApiQuotaError(RuntimeError):
    pass


class SerpApiAuthError(RuntimeError):
    pass


def configure_logging(verbose: bool = False) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s - %(message)s",
    )


def polite_delay(min_seconds: float, max_seconds: float) -> None:
    if max_seconds <= 0:
        return
    time.sleep(random.uniform(max(0, min_seconds), max(min_seconds, max_seconds)))


def select_queries(limit: int | None, *, force_rerun: bool, query_contains: str | None) -> list[dict[str, Any]]:
    init_db()
    where = ["q.source = 'google_jobs'"]
    params: list[Any] = []
    if query_contains:
        where.append("lower(q.query) LIKE ?")
        params.append(f"%{query_contains.lower()}%")
    if not force_rerun:
        where.append(
            """
            NOT EXISTS (
              SELECT 1
              FROM scrape_runs sr
              WHERE sr.source = ?
                AND sr.query = q.query
                AND sr.status = 'success'
            )
            """
        )
        params.append(SERPAPI_SOURCE)
    sql = f"""
        SELECT q.id, q.query, q.role, q.location, q.compensation_term
        FROM search_queries q
        WHERE {" AND ".join(where)}
        ORDER BY q.last_run_at IS NOT NULL, q.run_count ASC, q.last_run_at ASC, q.id ASC
    """
    if limit:
        sql += " LIMIT ?"
        params.append(limit)
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, tuple(params)).fetchall()]


def is_canonical_url(url: str | None) -> bool:
    if not url:
        return False
    host = urlparse(url).netloc.lower()
    return any(needle in host for needle in CANONICAL_HOSTS)


def first_apply_link(job: dict[str, Any]) -> tuple[str | None, str | None]:
    options = job.get("apply_options") or []
    if not isinstance(options, list):
        return None, None
    for option in options:
        if not isinstance(option, dict):
            continue
        link = option.get("link")
        if link:
            return link, option.get("title") or option.get("source")
    return None, None


def best_canonical_link(job: dict[str, Any], apply_url: str | None) -> str | None:
    if is_canonical_url(apply_url):
        return apply_url
    links: list[str] = []
    for option in job.get("apply_options") or []:
        if isinstance(option, dict) and option.get("link"):
            links.append(option["link"])
    for related in job.get("related_links") or []:
        if isinstance(related, dict) and related.get("link"):
            links.append(related["link"])
    for link in links:
        if is_canonical_url(link):
            return link
    return job.get("share_link") or job.get("link")


def salary_text_from_job(job: dict[str, Any]) -> str | None:
    detected = job.get("detected_extensions") or {}
    if isinstance(detected, dict):
        salary = detected.get("salary") or detected.get("pay")
        if salary:
            return str(salary)
    extensions = job.get("extensions") or []
    if isinstance(extensions, list):
        salary_bits = [str(item) for item in extensions if "$" in str(item).lower() or "salary" in str(item).lower()]
        if salary_bits:
            return " | ".join(salary_bits)
    return None


def employment_type_from_job(job: dict[str, Any]) -> str | None:
    detected = job.get("detected_extensions") or {}
    if isinstance(detected, dict):
        schedule = detected.get("schedule_type")
        if schedule:
            return str(schedule)
    for item in job.get("extensions") or []:
        text = str(item).lower()
        if text in {"full-time", "part-time", "contractor", "contract", "internship"}:
            return str(item)
    return None


def normalize_job(job: dict[str, Any], query: str) -> dict[str, Any]:
    apply_url, apply_source = first_apply_link(job)
    source_url = job.get("share_link") or job.get("link") or job.get("serpapi_link")
    canonical_url = best_canonical_link(job, apply_url)
    salary_text = salary_text_from_job(job)
    salary_min, salary_max = parse_salary(salary_text)
    source_label = apply_source or job.get("via") or SERPAPI_SOURCE
    normalized = {
        "title": job.get("title"),
        "company": job.get("company_name") or job.get("company"),
        "location": job.get("location"),
        "salary_min": salary_min,
        "salary_max": salary_max,
        "salary_text": salary_text,
        "employment_type": employment_type_from_job(job),
        "remote_type": None,
        "source": SERPAPI_SOURCE,
        "source_url": source_url,
        "canonical_url": canonical_url,
        "apply_url": apply_url,
        "description_text": job.get("description") or job.get("snippet"),
        "description_html": None,
        "source_confidence": "medium",
        "raw_source_id": job.get("job_id") or job.get("job_token"),
        "source_query": query,
        "posted_at": (job.get("detected_extensions") or {}).get("posted_at") if isinstance(job.get("detected_extensions"), dict) else None,
        "detected_extensions": job.get("detected_extensions"),
        "apply_source": source_label,
    }
    return score_job(normalized)


def request_serpapi(params: dict[str, Any], timeout: int) -> dict[str, Any]:
    try:
        import requests
    except ModuleNotFoundError as exc:
        raise SerpApiConfigError("The `requests` package is required. Run `pip install -r requirements.txt`.") from exc

    response = requests.get(SERPAPI_ENDPOINT, params=params, timeout=timeout)
    if response.status_code in {401, 403}:
        raise SerpApiAuthError(f"SerpApi authentication failed with HTTP {response.status_code}.")
    if response.status_code in {402, 429}:
        raise SerpApiQuotaError(f"SerpApi quota or rate limit hit with HTTP {response.status_code}.")
    response.raise_for_status()
    payload = response.json()
    error = str(payload.get("error") or "")
    lower_error = error.lower()
    if error:
        if any(term in lower_error for term in ("quota", "rate limit", "exceeded")):
            raise SerpApiQuotaError(error)
        if any(term in lower_error for term in ("api key", "invalid", "unauthorized", "permission")):
            raise SerpApiAuthError(error)
        raise RuntimeError(error)
    return payload


def next_page_token(payload: dict[str, Any]) -> str | None:
    pagination = payload.get("serpapi_pagination") or {}
    if isinstance(pagination, dict):
        token = pagination.get("next_page_token")
        if token:
            return str(token)
    search_metadata = payload.get("search_metadata") or {}
    if isinstance(search_metadata, dict) and search_metadata.get("next_page_token"):
        return str(search_metadata["next_page_token"])
    return None


def scrape_serpapi_google_jobs(
    *,
    limit_queries: int | None,
    pages_per_query: int = 1,
    max_results_per_query: int | None = None,
    dry_run: bool = False,
    force_rerun: bool = False,
    query_contains: str | None = None,
    sleep_min: float = 0.5,
    sleep_max: float = 1.5,
    verbose: bool = False,
) -> dict[str, int]:
    configure_logging(verbose)
    init_db()
    config = load_config()
    queries = select_queries(limit_queries, force_rerun=force_rerun, query_contains=query_contains)
    if dry_run:
        estimated_calls = len(queries) * max(1, pages_per_query)
        LOGGER.info("Dry run: selected %s queries; estimated SerpApi calls=%s", len(queries), estimated_calls)
        for row in queries:
            LOGGER.info("Dry run query: %s", row["query"])
        return {"queries": len(queries), "api_calls": 0, "estimated_api_calls": estimated_calls, "inserted": 0, "updated": 0, "found": 0, "errors": 0}
    api_key = str(config.get("serpapi_api_key") or "")
    if not api_key:
        raise SerpApiConfigError("SERPAPI_API_KEY is not set. Add it to .env, or use scrape-hybrid to fall back to Playwright.")
    totals = {"queries": len(queries), "api_calls": 0, "estimated_api_calls": len(queries) * max(1, pages_per_query), "inserted": 0, "updated": 0, "found": 0, "errors": 0}
    if not queries:
        LOGGER.info("No SerpApi queries selected. Use --force-rerun to fetch already successful queries.")
        return totals

    timeout = int(config["request_timeout_seconds"])
    for query_row in queries:
        query = query_row["query"]
        query_id = int(query_row["id"])
        run_id: int
        with connect() as conn:
            run_id = start_scrape_run(conn, SERPAPI_SOURCE, query, query_row.get("location"))
        status = "success"
        query_found = query_inserted = query_updated = query_errors = 0
        page_token: str | None = None
        try:
            for page_number in range(1, max(1, pages_per_query) + 1):
                params: dict[str, Any] = {
                    "engine": config["serpapi_engine"],
                    "q": query,
                    "location": config["serpapi_location"],
                    "hl": config["serpapi_hl"],
                    "gl": config["serpapi_gl"],
                    "api_key": api_key,
                }
                if page_token:
                    params["next_page_token"] = page_token
                LOGGER.info("SerpApi query page %s/%s: %s", page_number, pages_per_query, query)
                payload = request_serpapi(params, timeout)
                totals["api_calls"] += 1
                jobs = payload.get("jobs_results") or []
                if not isinstance(jobs, list):
                    jobs = []
                if max_results_per_query:
                    remaining = max(0, max_results_per_query - query_found)
                    jobs = jobs[:remaining]
                with connect() as conn:
                    insert_raw(conn, source=SERPAPI_SOURCE, source_query=query, source_url=SERPAPI_ENDPOINT, raw_html_or_json=payload)
                    for raw_job in jobs:
                        if not isinstance(raw_job, dict):
                            continue
                        normalized = normalize_job(raw_job, query)
                        _, was_inserted = upsert_job(conn, normalized)
                        query_found += 1
                        if was_inserted:
                            query_inserted += 1
                        else:
                            query_updated += 1
                if max_results_per_query and query_found >= max_results_per_query:
                    break
                page_token = next_page_token(payload)
                if not page_token:
                    break
                polite_delay(sleep_min, sleep_max)
            mark_query_run(query_id, "serpapi_success")
        except (SerpApiQuotaError, SerpApiAuthError) as exc:
            status = "blocked"
            query_errors = 1
            totals["errors"] += 1
            mark_query_run(query_id, "serpapi_blocked")
            with connect() as conn:
                insert_raw(conn, source=SERPAPI_SOURCE, source_query=query, source_url=SERPAPI_ENDPOINT, raw_html_or_json=None, scrape_status=status, error_message=str(exc))
            raise
        except Exception as exc:
            status = "error"
            query_errors = 1
            totals["errors"] += 1
            mark_query_run(query_id, "serpapi_error")
            LOGGER.exception("SerpApi failed for query: %s", query)
            with connect() as conn:
                insert_raw(conn, source=SERPAPI_SOURCE, source_query=query, source_url=SERPAPI_ENDPOINT, raw_html_or_json=None, scrape_status=status, error_message=str(exc))
        finally:
            with connect() as conn:
                finish_scrape_run(
                    conn,
                    run_id,
                    status=status,
                    jobs_found=query_found,
                    jobs_inserted=query_inserted,
                    jobs_updated=query_updated,
                    errors_count=query_errors,
                )
        totals["found"] += query_found
        totals["inserted"] += query_inserted
        totals["updated"] += query_updated
        LOGGER.info(
            "SerpApi query done: found=%s inserted=%s updated=%s errors=%s api_calls_so_far=%s",
            query_found,
            query_inserted,
            query_updated,
            query_errors,
            totals["api_calls"],
        )
        polite_delay(sleep_min, sleep_max)
    LOGGER.info("SerpApi totals: %s", totals)
    return totals
