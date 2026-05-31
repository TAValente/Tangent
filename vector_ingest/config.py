from __future__ import annotations

import os
from pathlib import Path

try:
    from dotenv import load_dotenv
except ModuleNotFoundError:  # Allows basic CLI/help before requirements are installed.
    def load_dotenv(*args, **kwargs):  # type: ignore[no-redef]
        return False


ROOT_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT_DIR / "data"


def _list_env(name: str, default: str) -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


def target_profile() -> dict[str, object]:
    load_dotenv(ROOT_DIR / ".env")
    return {
        "target_comp_floor": int(os.getenv("VECTOR_TARGET_COMP_FLOOR", "175000")),
        "target_locations": _list_env("VECTOR_TARGET_LOCATIONS", "NYC,New York,Remote US,Hybrid NYC"),
        "target_seniority_floor": os.getenv("VECTOR_TARGET_SENIORITY_FLOOR", "senior"),
        "excluded_functions": _list_env("VECTOR_EXCLUDED_FUNCTIONS", "intern,assistant,coordinator,entry level,junior"),
        "preferred_role_families": _list_env(
            "VECTOR_PREFERRED_ROLE_FAMILIES",
            "strategy,operations,product,corporate development,business operations,chief of staff,general manager",
        ),
        "feed_candidate_floor": int(os.getenv("VECTOR_FEED_CANDIDATE_FLOOR", "70")),
        "selector_candidate_floor": int(os.getenv("VECTOR_SELECTOR_CANDIDATE_FLOOR", "45")),
    }


def seniority_floor_score(value: str | int | object) -> int:
    if isinstance(value, int):
        return value
    text = str(value or "senior").lower()
    return {
        "entry": 0,
        "mid": 5,
        "senior": 10,
        "lead": 15,
        "director": 20,
        "executive": 25,
    }.get(text, 10)


def load_config() -> dict[str, str | int | bool | list[str]]:
    load_dotenv(ROOT_DIR / ".env")
    db_path = os.getenv("VECTOR_INGEST_DB", str(DATA_DIR / "vector_ingest.sqlite3"))
    headless = os.getenv("VECTOR_GOOGLE_HEADLESS", "false").lower() in {"1", "true", "yes"}
    return {
        "db_path": db_path,
        "google_headless": headless,
        "google_delay_min_ms": int(os.getenv("VECTOR_GOOGLE_DELAY_MIN_MS", "900")),
        "google_delay_max_ms": int(os.getenv("VECTOR_GOOGLE_DELAY_MAX_MS", "2600")),
        "request_timeout_seconds": int(os.getenv("VECTOR_REQUEST_TIMEOUT_SECONDS", "20")),
        "serpapi_api_key": os.getenv("SERPAPI_API_KEY", ""),
        "serpapi_engine": os.getenv("SERPAPI_ENGINE", "google_jobs"),
        "serpapi_location": os.getenv("SERPAPI_LOCATION", "New York, New York, United States"),
        "serpapi_hl": os.getenv("SERPAPI_HL", "en"),
        "serpapi_gl": os.getenv("SERPAPI_GL", "us"),
        **target_profile(),
    }
