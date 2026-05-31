from __future__ import annotations

import re
import sqlite3
from typing import Any

from ..db import connect, init_db, utc_now
from .target_profile import get_target_profile
from .schema import init_taste


def clamp(value: float) -> float:
    return max(0.0, min(100.0, value))


def contains(text: str, *terms: str) -> bool:
    return any(term in text for term in terms)


def score_dimension(key: str, job: dict[str, Any]) -> tuple[float, float, str]:
    title = (job.get("title") or "").lower()
    description = (job.get("description_text") or "").lower()
    company = (job.get("company") or "").lower()
    location = (job.get("location") or "").lower()
    text = " ".join([title, description, company, location])
    seniority = float(job.get("seniority_score") or 0)
    salary_max = job.get("salary_max") or job.get("salary_min") or 0
    comp_floor = int(get_target_profile()["target_comp_floor"])
    source_conf = job.get("source_confidence") or "low"
    evidence: list[str] = []
    score = 50.0
    confidence = 35.0

    if key == "ownership_level":
        score += min(30, seniority * 0.5)
        if contains(text, "own ", "ownership", "p&l", "accountable", "lead "):
            score += 18
            evidence.append("ownership language")
        if contains(title, "director", "vp", "head", "general manager", "chief of staff"):
            evidence.append("senior ownership title")
            confidence += 20
    elif key == "ambiguity_tolerance":
        if contains(text, "ambiguous", "0 to 1", "zero to one", "build from scratch", "early stage", "startup", "undefined"):
            score += 28
            confidence += 22
            evidence.append("ambiguity/startup language")
        if contains(text, "process", "established", "mature", "standard operating"):
            score -= 12
            evidence.append("more structured operating language")
    elif key == "operating_vs_advisory":
        if contains(text, "operate", "operations", "run ", "p&l", "execution", "gm", "general manager", "business operations"):
            score += 25
            confidence += 20
            evidence.append("operating language")
        if contains(text, "consultant", "advisory", "advisor", "consulting", "client service"):
            score -= 30
            confidence += 20
            evidence.append("advisory language")
    elif key == "strategy_vs_execution":
        if contains(text, "strategy", "strategic", "corporate development", "m&a", "market analysis"):
            score += 25
            evidence.append("strategy language")
        if contains(text, "execute", "implementation", "program management", "operations", "process"):
            score -= 12
            evidence.append("execution language")
    elif key == "company_stage":
        if contains(text, "startup", "founding", "seed", "series a", "series b", "early-stage", "early stage"):
            score += 30
            confidence += 20
            evidence.append("early-stage language")
        if contains(text, "enterprise", "public company", "fortune", "global organization"):
            score -= 18
            evidence.append("mature-company language")
    elif key == "prestige_signal":
        if source_conf == "high":
            score += 10
            evidence.append("canonical source")
        if contains(text, "stripe", "anthropic", "airbnb", "datadog", "figma", "netflix", "openai"):
            score += 18
            confidence += 15
            evidence.append("recognized company signal")
    elif key == "mission_orientation":
        if contains(text, "mission", "impact", "benefit", "health", "climate", "education", "safety"):
            score += 22
            confidence += 15
            evidence.append("mission/impact language")
    elif key == "compensation_upside":
        if salary_max >= comp_floor:
            score += 30
            confidence += 30
            evidence.append(f"compensation at or above configured floor {comp_floor}")
        elif job.get("compensation_confidence") == "medium":
            score += 12
            evidence.append("medium compensation confidence")
        else:
            score -= 10
            evidence.append("weak compensation signal")
    elif key == "people_management":
        if contains(title, "manager", "director", "vp", "head", "lead"):
            score += 20
            evidence.append("management title")
        if contains(text, "manage a team", "people manager", "direct reports", "hiring and developing"):
            score += 25
            confidence += 20
            evidence.append("people-management language")
    elif key == "technical_depth":
        if contains(text, "technical", "data", "analytics", "ai", "machine learning", "product", "engineering", "api", "sql"):
            score += 22
            confidence += 14
            evidence.append("technical/product/data language")
        if contains(title, "product manager", "principal", "staff"):
            score += 12
            evidence.append("technical-adjacent title")
    elif key == "pace_intensity":
        if contains(text, "fast-paced", "high growth", "urgent", "rapid", "scale", "high velocity"):
            score += 24
            confidence += 15
            evidence.append("pace/intensity language")
    elif key == "autonomy":
        if contains(text, "autonomy", "independently", "self-starter", "build", "own "):
            score += 24
            confidence += 18
            evidence.append("autonomy language")
        score += min(10, seniority * 0.15)
    elif key == "role_scope":
        if contains(text, "cross-functional", "company-wide", "portfolio", "global", "multiple teams", "end-to-end"):
            score += 24
            confidence += 18
            evidence.append("broad-scope language")
        if contains(title, "vp", "head", "chief of staff", "general manager"):
            score += 18
            evidence.append("broad senior title")
    elif key == "career_legibility":
        if contains(title, "strategy", "operations", "product", "finance", "corporate development", "chief of staff"):
            score += 18
            confidence += 15
            evidence.append("legible target function")
        if contains(text, "unclear", "various duties", "wear many hats"):
            score -= 15
            evidence.append("less legible scope")
    elif key == "proximity_to_decision_making":
        if contains(text, "executive", "c-suite", "leadership team", "ceo", "board", "senior leaders"):
            score += 28
            confidence += 20
            evidence.append("decision-maker proximity language")
        if contains(title, "chief of staff", "vp", "head", "strategy"):
            score += 14
            evidence.append("decision-adjacent title")
    elif key == "domain_interest":
        if contains(text, "ai", "fintech", "marketplace", "climate", "health", "developer", "infrastructure", "consumer"):
            score += 14
            evidence.append("known interesting domain signal")
        confidence += 5
    elif key == "attainability_signal":
        score += 20 if seniority <= 35 else -5
        if contains(title, "vp", "chief", "head of"):
            score -= 10
            evidence.append("stretch seniority title")
        if contains(text, "10+ years", "15+ years", "must have", "required"):
            score -= 12
            evidence.append("strict requirement language")
        confidence += 12

    if not evidence:
        evidence.append("weak deterministic default")
    if len(description) < 400:
        confidence -= 10
        if key in {"career_legibility", "attainability_signal"}:
            score -= 8
            evidence.append("sparse description")
    if re.search(r"\b(unclear|various|other duties|as needed)\b", text):
        if key == "career_legibility":
            score -= 10
        evidence.append("vague listing language")
    return clamp(score), clamp(confidence), "; ".join(evidence[:4])


def active_dimensions(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [dict(row) for row in conn.execute("SELECT id, key FROM trait_dimensions WHERE is_active = 1 ORDER BY id").fetchall()]


def label_jobs(limit: int = 500, force: bool = False, job_ids: list[int] | None = None) -> dict[str, int]:
    init_taste()
    init_db()
    with connect() as conn:
        dimensions = active_dimensions(conn)
        if job_ids:
            placeholders = ", ".join("?" for _ in job_ids)
            rows = conn.execute(
                f"SELECT * FROM jobs WHERE is_active = 1 AND id IN ({placeholders}) ORDER BY feed_candidate_score DESC, id",
                tuple(job_ids),
            ).fetchall()
        elif force:
            rows = conn.execute(
                "SELECT * FROM jobs WHERE is_active = 1 ORDER BY feed_candidate_score DESC, id LIMIT ?",
                (limit,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT *
                FROM jobs j
                WHERE j.is_active = 1
                  AND NOT EXISTS (
                    SELECT 1 FROM job_trait_scores s
                    WHERE s.job_id = j.id AND s.label_source = 'deterministic'
                  )
                ORDER BY j.feed_candidate_score DESC, j.id
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        jobs = [dict(row) for row in rows]
        if not jobs:
            return {"jobs_labeled": 0, "scores_written": 0}
        written = 0
        now = utc_now()
        for job in jobs:
            for dimension in dimensions:
                score, confidence, evidence = score_dimension(dimension["key"], job)
                conn.execute(
                    """
                    INSERT INTO job_trait_scores (
                      job_id, trait_dimension_id, score, confidence, evidence, label_source, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'deterministic', ?, ?)
                    ON CONFLICT(job_id, trait_dimension_id, label_source) DO UPDATE SET
                      score = excluded.score,
                      confidence = excluded.confidence,
                      evidence = excluded.evidence,
                      updated_at = excluded.updated_at
                    """,
                    (job["id"], dimension["id"], score, confidence, evidence, now, now),
                )
                written += 1
    return {"jobs_labeled": len(jobs), "scores_written": written}
