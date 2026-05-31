from __future__ import annotations

import json
from typing import Any

from ..config import target_profile as default_target_profile
from ..db import connect, utc_now
from .schema import get_user_id, init_taste


def normalize_profile(overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    profile = dict(default_target_profile())
    overrides = overrides or {}
    if overrides.get("target_comp_floor"):
        profile["target_comp_floor"] = int(overrides["target_comp_floor"])
    if overrides.get("target_locations"):
        locations = overrides["target_locations"]
        if isinstance(locations, str):
            locations = [item.strip() for item in locations.split(",") if item.strip()]
        profile["target_locations"] = list(locations)
    if overrides.get("target_seniority_floor"):
        profile["target_seniority_floor"] = str(overrides["target_seniority_floor"])
    if overrides.get("excluded_functions"):
        excluded = overrides["excluded_functions"]
        if isinstance(excluded, str):
            excluded = [item.strip() for item in excluded.split(",") if item.strip()]
        profile["excluded_functions"] = list(excluded)
    if overrides.get("preferred_role_families"):
        families = overrides["preferred_role_families"]
        if isinstance(families, str):
            families = [item.strip() for item in families.split(",") if item.strip()]
        profile["preferred_role_families"] = list(families)
    if overrides.get("work_mode"):
        work_mode = str(overrides["work_mode"])
        if work_mode == "remote":
            profile["target_locations"] = ["Remote US"]
        elif work_mode == "hybrid":
            base = [item for item in profile["target_locations"] if "remote" not in item.lower()]
            profile["target_locations"] = base + ["Hybrid NYC", "Hybrid New York"]
        elif work_mode == "onsite":
            profile["target_locations"] = [item for item in profile["target_locations"] if "remote" not in item.lower() and "hybrid" not in item.lower()]
    if overrides.get("authorization"):
        profile["work_authorization"] = str(overrides["authorization"])
    profile["source"] = overrides.get("source", profile.get("source", "defaults"))
    return profile


def save_target_profile(overrides: dict[str, Any], user_id: int | None = None) -> dict[str, Any]:
    init_taste()
    profile = normalize_profile({**overrides, "source": overrides.get("source", "user_input")})
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        now = utc_now()
        conn.execute(
            """
            INSERT INTO user_target_profiles (user_id, profile_json, source, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              profile_json = excluded.profile_json,
              source = excluded.source,
              updated_at = excluded.updated_at
            """,
            (resolved_user_id, json.dumps(profile, ensure_ascii=False), str(profile.get("source") or "user_input"), now, now),
        )
    return profile


def get_target_profile(user_id: int | None = None) -> dict[str, Any]:
    init_taste()
    with connect() as conn:
        resolved_user_id = get_user_id(conn, user_id)
        row = conn.execute(
            "SELECT profile_json, source, updated_at FROM user_target_profiles WHERE user_id = ?",
            (resolved_user_id,),
        ).fetchone()
    if not row:
        return normalize_profile({"source": "defaults"})
    profile = normalize_profile(json.loads(row["profile_json"]))
    profile["source"] = row["source"]
    profile["updated_at"] = row["updated_at"]
    return profile
