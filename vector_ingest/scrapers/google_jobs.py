from __future__ import annotations

import logging
import random
import time
from dataclasses import asdict, dataclass
from urllib.parse import parse_qs, quote_plus, urljoin, urlparse

from playwright.sync_api import Page, TimeoutError as PlaywrightTimeoutError, sync_playwright

from ..config import load_config
from ..db import connect, finish_scrape_run, init_db, insert_raw, start_scrape_run, upsert_job
from ..query_generator import mark_query_run, next_queries
from ..scoring import parse_salary, score_job


LOGGER = logging.getLogger(__name__)
GOOGLE_SOURCE = "google_jobs"


@dataclass(slots=True)
class ScrapedJob:
    title: str | None
    company: str | None
    location: str | None
    salary_text: str | None
    source: str | None
    source_url: str | None
    apply_url: str | None
    description_text: str | None


def google_search_url(query: str) -> str:
    # Google Jobs is not an official API. This lands on normal Google results and
    # asks for the jobs vertical when available; selectors below are best-effort.
    return f"https://www.google.com/search?q={quote_plus(query)}&ibp=htl;jobs&hl=en"


def normalize_google_href(href: str | None) -> str | None:
    if not href:
        return None
    absolute = urljoin("https://www.google.com", href)
    parsed = urlparse(absolute)
    if parsed.netloc.endswith("google.com") and parsed.path == "/url":
        target = parse_qs(parsed.query).get("q", [None])[0]
        return target or absolute
    return absolute


def configure_logging(verbose: bool = False) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s - %(message)s",
    )


def polite_delay(min_ms: int, max_ms: int) -> None:
    time.sleep(random.randint(min_ms, max_ms) / 1000)


def looks_blocked(page: Page) -> bool:
    text = page.locator("body").inner_text(timeout=3000).lower()
    blocked_terms = ("unusual traffic", "our systems have detected", "captcha", "not a robot")
    return any(term in text for term in blocked_terms)


def maybe_accept_consent(page: Page) -> None:
    for label in ("Accept all", "I agree", "Accept"):
        try:
            button = page.get_by_role("button", name=label)
            if button.count():
                button.first.click(timeout=1500)
                return
        except Exception:
            continue


def split_card_text(text: str) -> ScrapedJob | None:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) < 2:
        return None
    title = lines[0]
    company = lines[1] if len(lines) > 1 else None
    location = None
    salary_text = None
    source = None
    for line in lines[2:8]:
        lower = line.lower()
        if any(term in lower for term in ("new york", "nyc", "remote", "hybrid", "brooklyn", "manhattan")) and not location:
            location = line
        if "$" in line or "salary" in lower or "k" in lower:
            salary_text = line
        if lower.startswith(("via ", "from ")):
            source = line.replace("via ", "", 1).replace("from ", "", 1)
    snippet = "\n".join(lines[2:])
    return ScrapedJob(title, company, location, salary_text, source, None, None, snippet)


def extract_visible_jobs(page: Page, max_results: int) -> list[ScrapedJob]:
    jobs: list[ScrapedJob] = []
    seen: set[str] = set()
    selectors = [
        "div[role='listitem']",
        "li",
        "div[jscontroller][data-hveid]",
        "div.g",
    ]
    for selector in selectors:
        try:
            locators = page.locator(selector)
            count = min(locators.count(), max_results * 4)
        except Exception:
            continue
        for idx in range(count):
            try:
                node = locators.nth(idx)
                text = node.inner_text(timeout=1000)
                if len(text) < 20 or len(text) > 2500:
                    continue
                parsed = split_card_text(text)
                if not parsed:
                    continue
                links = node.locator("a")
                href = normalize_google_href(links.first.get_attribute("href", timeout=500) if links.count() else None)
                parsed.source_url = href
                parsed.apply_url = href
                key = f"{parsed.title}|{parsed.company}|{parsed.location}|{href}"
                if key in seen:
                    continue
                seen.add(key)
                jobs.append(parsed)
                if len(jobs) >= max_results:
                    return jobs
            except Exception:
                continue
    return jobs


def normalize_job(scraped: ScrapedJob) -> dict:
    job = asdict(scraped)
    salary_min, salary_max = parse_salary(job.get("salary_text"))
    job.update(
        {
            "salary_min": salary_min,
            "salary_max": salary_max,
            "employment_type": None,
            "remote_type": None,
            "canonical_url": job.get("source_url"),
            "description_html": None,
        }
    )
    return score_job(job)


def scrape_one_query(page: Page, query: str, max_results: int, dry_run: bool) -> tuple[int, int, int, int]:
    url = google_search_url(query)
    LOGGER.info("Searching Google Jobs: %s", query)
    page.goto(url, wait_until="domcontentloaded", timeout=45000)
    maybe_accept_consent(page)
    page.wait_for_timeout(1500)
    if looks_blocked(page):
        raise RuntimeError("Google appears to be showing a block or CAPTCHA page")
    html = page.content()
    jobs = extract_visible_jobs(page, max_results)
    inserted = 0
    updated = 0
    if dry_run:
        LOGGER.info("Dry run: found %s candidate cards for query", len(jobs))
        return len(jobs), 0, 0, 0
    with connect() as conn:
        insert_raw(conn, source=GOOGLE_SOURCE, source_query=query, source_url=url, raw_html_or_json=html)
        for scraped in jobs:
            normalized = normalize_job(scraped)
            _, was_inserted = upsert_job(conn, normalized)
            if was_inserted:
                inserted += 1
            else:
                updated += 1
    return len(jobs), inserted, updated, 0


def scrape_google_jobs(
    *,
    limit_queries: int | None,
    max_results_per_query: int,
    dry_run: bool = False,
    headless: bool | None = None,
    verbose: bool = False,
) -> None:
    configure_logging(verbose)
    init_db()
    config = load_config()
    queries = next_queries(limit_queries)
    if not queries:
        LOGGER.info("No queries found. Run `python -m vector_ingest generate-queries` first.")
        return
    browser_headless = config["google_headless"] if headless is None else headless
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=bool(browser_headless))
        context = browser.new_context(
            viewport={"width": 1366, "height": 900},
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
        )
        page = context.new_page()
        for query_row in queries:
            query_id = int(query_row["id"])
            query = query_row["query"]
            with connect() as conn:
                run_id = start_scrape_run(conn, GOOGLE_SOURCE, query, query_row.get("location"))
            found = inserted = updated = errors = 0
            status = "success"
            try:
                found, inserted, updated, errors = scrape_one_query(page, query, max_results_per_query, dry_run)
                mark_query_run(query_id, "success" if not dry_run else "dry_run")
            except PlaywrightTimeoutError as exc:
                status = "timeout"
                errors = 1
                mark_query_run(query_id, status)
                LOGGER.exception("Timeout while scraping query: %s", query)
                with connect() as conn:
                    insert_raw(conn, source=GOOGLE_SOURCE, source_query=query, source_url=google_search_url(query), raw_html_or_json=None, scrape_status=status, error_message=str(exc))
            except Exception as exc:
                status = "error"
                errors = 1
                mark_query_run(query_id, status)
                LOGGER.exception("Failed scraping query: %s", query)
                with connect() as conn:
                    insert_raw(conn, source=GOOGLE_SOURCE, source_query=query, source_url=google_search_url(query), raw_html_or_json=None, scrape_status=status, error_message=str(exc))
            finally:
                with connect() as conn:
                    finish_scrape_run(conn, run_id, status=status, jobs_found=found, jobs_inserted=inserted, jobs_updated=updated, errors_count=errors)
            polite_delay(int(config["google_delay_min_ms"]), int(config["google_delay_max_ms"]))
        context.close()
        browser.close()
