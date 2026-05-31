from __future__ import annotations

import hashlib
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .config import DATA_DIR, load_config


SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS jobs_raw (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  source_query TEXT,
  source_url TEXT,
  raw_html_or_json TEXT,
  fetched_at TEXT NOT NULL,
  scrape_status TEXT NOT NULL DEFAULT 'ok',
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  company TEXT,
  location TEXT,
  salary_min INTEGER,
  salary_max INTEGER,
  salary_text TEXT,
  employment_type TEXT,
  remote_type TEXT,
  source TEXT,
  source_url TEXT,
  canonical_url TEXT,
  apply_url TEXT,
  description_text TEXT,
  description_html TEXT,
  discovered_at TEXT NOT NULL,
  hydrated_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  compensation_confidence TEXT NOT NULL DEFAULT 'low',
  location_confidence TEXT NOT NULL DEFAULT 'low',
  seniority_score INTEGER NOT NULL DEFAULT 0,
  feed_candidate_score INTEGER NOT NULL DEFAULT 0,
  source_confidence TEXT NOT NULL DEFAULT 'low',
  dedupe_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS job_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  source_name TEXT NOT NULL,
  source_url TEXT,
  raw_source_id TEXT,
  seen_at TEXT NOT NULL,
  UNIQUE(job_id, source_name, source_url)
);

CREATE TABLE IF NOT EXISTS scrape_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  query TEXT,
  location TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  jobs_found INTEGER NOT NULL DEFAULT 0,
  jobs_inserted INTEGER NOT NULL DEFAULT 0,
  jobs_updated INTEGER NOT NULL DEFAULT 0,
  errors_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS search_queries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'google_jobs',
  query TEXT NOT NULL,
  role TEXT,
  location TEXT,
  compensation_term TEXT,
  created_at TEXT NOT NULL,
  last_run_at TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  last_status TEXT,
  UNIQUE(source, query)
);

CREATE TABLE IF NOT EXISTS trait_dimensions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  description TEXT,
  category TEXT,
  polarity_low_label TEXT,
  polarity_high_label TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_trait_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  trait_dimension_id INTEGER NOT NULL REFERENCES trait_dimensions(id) ON DELETE CASCADE,
  score REAL NOT NULL CHECK(score >= 0 AND score <= 100),
  confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 100),
  evidence TEXT,
  label_source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id, trait_dimension_id, label_source)
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_target_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_json TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user_input',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id)
);

CREATE TABLE IF NOT EXISTS user_trait_preferences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trait_dimension_id INTEGER NOT NULL REFERENCES trait_dimensions(id) ON DELETE CASCADE,
  preference_score REAL NOT NULL CHECK(preference_score >= 0 AND preference_score <= 100),
  confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 100),
  evidence_summary TEXT,
  counter_evidence_summary TEXT,
  open_question TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, trait_dimension_id)
);

CREATE TABLE IF NOT EXISTS reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  shown_at TEXT,
  reacted_at TEXT NOT NULL,
  interest_score REAL CHECK(interest_score >= 0 AND interest_score <= 100),
  attainability_score REAL CHECK(attainability_score >= 0 AND attainability_score <= 100),
  verdict TEXT NOT NULL CHECK(verdict IN ('skip', 'save', 'pursue', 'hide_similar', 'unsure')),
  freeform_comment TEXT,
  reaction_time_seconds REAL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reaction_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  description TEXT,
  sentiment TEXT NOT NULL CHECK(sentiment IN ('positive', 'negative', 'neutral')),
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS reaction_tag_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reaction_id INTEGER NOT NULL REFERENCES reactions(id) ON DELETE CASCADE,
  reaction_tag_id INTEGER NOT NULL REFERENCES reaction_tags(id) ON DELETE CASCADE,
  UNIQUE(reaction_id, reaction_tag_id)
);

CREATE TABLE IF NOT EXISTS session_health_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  recent_jobs_shown INTEGER NOT NULL DEFAULT 0,
  recent_rejections INTEGER NOT NULL DEFAULT 0,
  recent_positive_reactions INTEGER NOT NULL DEFAULT 0,
  recent_unsure_reactions INTEGER NOT NULL DEFAULT 0,
  average_interest_score REAL,
  average_reaction_time_seconds REAL,
  frustration_signals TEXT,
  health_score REAL NOT NULL CHECK(health_score >= 0 AND health_score <= 100),
  recommendation_mode TEXT NOT NULL CHECK(recommendation_mode IN ('calibration', 'balanced', 'exploit', 'explore', 'trust_repair'))
);

CREATE TABLE IF NOT EXISTS recommendation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  selected_at TEXT NOT NULL,
  selection_reason TEXT,
  selection_mode TEXT NOT NULL CHECK(selection_mode IN ('strong_fit', 'diagnostic_contrast', 'horizon_expansion', 'uncertainty_reduction', 'trust_repair', 'calibration_anchor')),
  predicted_fit_score REAL CHECK(predicted_fit_score >= 0 AND predicted_fit_score <= 100),
  predicted_information_gain REAL CHECK(predicted_information_gain >= 0 AND predicted_information_gain <= 100),
  predicted_trust_risk REAL CHECK(predicted_trust_risk >= 0 AND predicted_trust_risk <= 100),
  final_selection_score REAL CHECK(final_selection_score >= 0 AND final_selection_score <= 100),
  explanation TEXT,
  calibration_test_dimension TEXT,
  calibration_probe_type TEXT,
  calibration_pair_key TEXT
);

CREATE TABLE IF NOT EXISTS job_content_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  raw_content_hash TEXT NOT NULL,
  cleaned_content_hash TEXT NOT NULL,
  raw_text TEXT,
  cleaned_text TEXT,
  source_url TEXT,
  canonical_url TEXT,
  captured_at TEXT NOT NULL,
  UNIQUE(job_id, cleaned_content_hash)
);

CREATE TABLE IF NOT EXISTS paid_compute_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  compute_type TEXT NOT NULL CHECK(compute_type IN ('embedding', 'jd_parse', 'jd_analysis', 'trait_label_llm_future')),
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  input_token_estimate INTEGER,
  output_token_estimate INTEGER,
  estimated_cost_usd REAL,
  status TEXT NOT NULL CHECK(status IN ('planned', 'success', 'error', 'skipped_cache_hit')),
  result_table TEXT,
  result_id INTEGER,
  created_at TEXT NOT NULL,
  error_message TEXT,
  UNIQUE(job_id, content_hash, compute_type, model, prompt_version, status)
);

CREATE TABLE IF NOT EXISTS job_embeddings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  embedding_vector TEXT,
  embedding_blob BLOB,
  embedding_dimensions INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, content_hash, model)
);

CREATE TABLE IF NOT EXISTS job_enrichments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  role_summary TEXT,
  company_summary TEXT,
  compensation_summary TEXT,
  location_summary TEXT,
  remote_policy TEXT,
  seniority TEXT,
  function TEXT,
  ownership_level TEXT,
  role_scope TEXT,
  why_interesting TEXT,
  possible_concerns TEXT,
  structured_json TEXT,
  confidence REAL,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, content_hash, model, prompt_version)
);

CREATE INDEX IF NOT EXISTS idx_jobs_score ON jobs(feed_candidate_score DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company);
CREATE INDEX IF NOT EXISTS idx_jobs_salary ON jobs(salary_min, salary_max);
CREATE INDEX IF NOT EXISTS idx_raw_source ON jobs_raw(source, fetched_at);
CREATE INDEX IF NOT EXISTS idx_queries_run ON search_queries(source, last_run_at, run_count);
CREATE INDEX IF NOT EXISTS idx_job_trait_scores_job ON job_trait_scores(job_id);
CREATE INDEX IF NOT EXISTS idx_reactions_user_job ON reactions(user_id, job_id);
CREATE INDEX IF NOT EXISTS idx_recommendation_events_user ON recommendation_events(user_id, selected_at);
CREATE INDEX IF NOT EXISTS idx_snapshots_job_hash ON job_content_snapshots(job_id, cleaned_content_hash);
CREATE INDEX IF NOT EXISTS idx_paid_compute_lookup ON paid_compute_runs(job_id, content_hash, compute_type, model, prompt_version, status);
CREATE INDEX IF NOT EXISTS idx_embeddings_lookup ON job_embeddings(job_id, content_hash, model);
CREATE INDEX IF NOT EXISTS idx_enrichments_lookup ON job_enrichments(job_id, content_hash, model, prompt_version);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def default_db_path() -> Path:
    return Path(str(load_config()["db_path"]))


@contextmanager
def connect(db_path: str | Path | None = None) -> Iterator[sqlite3.Connection]:
    path = Path(db_path) if db_path else default_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(db_path: str | Path | None = None) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with connect(db_path) as conn:
        conn.executescript(SCHEMA)
        ensure_column(conn, "recommendation_events", "calibration_test_dimension", "TEXT")
        ensure_column(conn, "recommendation_events", "calibration_probe_type", "TEXT")
        ensure_column(conn, "recommendation_events", "calibration_pair_key", "TEXT")
        ensure_table_user_target_profiles(conn)


def ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    columns = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in columns:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def ensure_table_user_target_profiles(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_target_profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          profile_json TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'user_input',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(user_id)
        )
        """
    )


def stable_dedupe_key(title: str | None, company: str | None, location: str | None, url: str | None) -> str:
    if url:
        basis = f"url|{url.strip().lower()}"
    else:
        basis = "|".join((title or "").lower().split() + (company or "").lower().split() + (location or "").lower().split())
    return hashlib.sha256(basis.encode("utf-8")).hexdigest()


def insert_raw(
    conn: sqlite3.Connection,
    *,
    source: str,
    source_query: str | None,
    source_url: str | None,
    raw_html_or_json: str | dict[str, Any] | list[Any] | None,
    scrape_status: str = "ok",
    error_message: str | None = None,
) -> int:
    raw_value = json.dumps(raw_html_or_json, ensure_ascii=False) if not isinstance(raw_html_or_json, (str, type(None))) else raw_html_or_json
    cur = conn.execute(
        """
        INSERT INTO jobs_raw (source, source_query, source_url, raw_html_or_json, fetched_at, scrape_status, error_message)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (source, source_query, source_url, raw_value, utc_now(), scrape_status, error_message),
    )
    return int(cur.lastrowid)


def upsert_job(conn: sqlite3.Connection, job: dict[str, Any]) -> tuple[int, bool]:
    now = utc_now()
    dedupe_key = job.get("dedupe_key") or stable_dedupe_key(job.get("title"), job.get("company"), job.get("location"), job.get("canonical_url") or job.get("source_url"))
    job = {**job, "dedupe_key": dedupe_key}
    existing = conn.execute("SELECT id FROM jobs WHERE dedupe_key = ?", (dedupe_key,)).fetchone()
    fields = [
        "title", "company", "location", "salary_min", "salary_max", "salary_text", "employment_type",
        "remote_type", "source", "source_url", "canonical_url", "apply_url", "description_text",
        "description_html", "compensation_confidence", "location_confidence", "seniority_score",
        "feed_candidate_score", "source_confidence", "dedupe_key",
    ]
    values = [job.get(field) for field in fields]
    if existing:
        assignments = ", ".join(f"{field} = COALESCE(?, {field})" for field in fields[:-1])
        conn.execute(f"UPDATE jobs SET {assignments} WHERE id = ?", values[:-1] + [existing["id"]])
        job_id = int(existing["id"])
        inserted = False
    else:
        cols = ", ".join(fields + ["discovered_at"])
        placeholders = ", ".join(["?"] * (len(fields) + 1))
        cur = conn.execute(f"INSERT INTO jobs ({cols}) VALUES ({placeholders})", values + [now])
        job_id = int(cur.lastrowid)
        inserted = True
    source_name = job.get("source") or "unknown"
    source_url = job.get("source_url") or job.get("canonical_url")
    conn.execute(
        """
        INSERT OR IGNORE INTO job_sources (job_id, source_name, source_url, raw_source_id, seen_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (job_id, source_name, source_url, job.get("raw_source_id"), now),
    )
    return job_id, inserted


def start_scrape_run(conn: sqlite3.Connection, source: str, query: str | None, location: str | None = None) -> int:
    cur = conn.execute(
        "INSERT INTO scrape_runs (source, query, location, started_at, status) VALUES (?, ?, ?, ?, 'running')",
        (source, query, location, utc_now()),
    )
    return int(cur.lastrowid)


def finish_scrape_run(conn: sqlite3.Connection, run_id: int, *, status: str, jobs_found: int, jobs_inserted: int, jobs_updated: int, errors_count: int) -> None:
    conn.execute(
        """
        UPDATE scrape_runs
        SET finished_at = ?, status = ?, jobs_found = ?, jobs_inserted = ?, jobs_updated = ?, errors_count = ?
        WHERE id = ?
        """,
        (utc_now(), status, jobs_found, jobs_inserted, jobs_updated, errors_count, run_id),
    )
