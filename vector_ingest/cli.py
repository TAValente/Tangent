from __future__ import annotations

import argparse
import logging
import sys

from .db import connect, init_db
from .export import export_jsonl
from .query_generator import persist_queries
from .scoring import score_job
from .config import load_config


def configure_logging(verbose: bool = False) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s - %(message)s",
    )


def cmd_init_db(args: argparse.Namespace) -> None:
    init_db()
    print("Initialized local SQLite database.")


def cmd_generate_queries(args: argparse.Namespace) -> None:
    inserted = persist_queries()
    with connect() as conn:
        total = conn.execute("SELECT COUNT(*) AS count FROM search_queries WHERE source = 'google_jobs'").fetchone()["count"]
    print(f"Generated Google Jobs queries. inserted={inserted} total={total}")


def cmd_scrape_google_jobs(args: argparse.Namespace) -> None:
    from .scrapers.google_jobs import scrape_google_jobs

    scrape_google_jobs(
        limit_queries=args.limit_queries,
        max_results_per_query=args.max_results_per_query,
        dry_run=args.dry_run,
        headless=args.headless,
        verbose=args.verbose,
    )


def cmd_scrape_serpapi(args: argparse.Namespace) -> None:
    from .scrapers.serpapi_google_jobs import SerpApiAuthError, SerpApiConfigError, SerpApiQuotaError, scrape_serpapi_google_jobs

    try:
        scrape_serpapi_google_jobs(
            limit_queries=args.limit_queries,
            pages_per_query=args.pages_per_query,
            max_results_per_query=args.max_results_per_query,
            dry_run=args.dry_run,
            force_rerun=args.force_rerun,
            query_contains=args.query_contains,
            sleep_min=args.sleep_min,
            sleep_max=args.sleep_max,
            verbose=args.verbose,
        )
    except (SerpApiAuthError, SerpApiConfigError, SerpApiQuotaError) as exc:
        print(f"SerpApi error: {exc}", file=sys.stderr)
        raise SystemExit(2) from exc


def cmd_scrape_hybrid(args: argparse.Namespace) -> None:
    from .scrapers.serpapi_google_jobs import SerpApiAuthError, SerpApiConfigError, SerpApiQuotaError, scrape_serpapi_google_jobs

    def run_playwright_fallback() -> None:
        if args.dry_run:
            logging.info("Dry run: Playwright Google Jobs fallback selected.")
            return
        from .scrapers.google_jobs import scrape_google_jobs

        scrape_google_jobs(
            limit_queries=args.limit_queries,
            max_results_per_query=args.max_results_per_query,
            dry_run=args.dry_run,
            headless=args.headless,
            verbose=args.verbose,
        )

    config = load_config()
    if not config.get("serpapi_api_key"):
        logging.info("SERPAPI_API_KEY is not set; using Playwright Google Jobs fallback.")
        run_playwright_fallback()
        return
    try:
        logging.info("Using SerpApi Google Jobs as primary source.")
        scrape_serpapi_google_jobs(
            limit_queries=args.limit_queries,
            pages_per_query=args.pages_per_query,
            max_results_per_query=args.max_results_per_query,
            dry_run=args.dry_run,
            force_rerun=args.force_rerun,
            query_contains=args.query_contains,
            sleep_min=args.sleep_min,
            sleep_max=args.sleep_max,
            verbose=args.verbose,
        )
    except (SerpApiAuthError, SerpApiConfigError, SerpApiQuotaError) as exc:
        logging.warning("SerpApi unavailable (%s); using Playwright Google Jobs fallback.", exc)
        run_playwright_fallback()


def cmd_hydrate(args: argparse.Namespace) -> None:
    from .hydration.resolver import hydrate_jobs

    hydrate_jobs(limit=args.limit, verbose=args.verbose)


def cmd_score(args: argparse.Namespace) -> None:
    init_db()
    updated_count = 0
    with connect() as conn:
        rows = [dict(row) for row in conn.execute("SELECT * FROM jobs").fetchall()]
        for row in rows:
            scored = score_job(row)
            conn.execute(
                """
                UPDATE jobs
                SET salary_min = ?, salary_max = ?, remote_type = ?, compensation_confidence = ?,
                    location_confidence = ?, seniority_score = ?, feed_candidate_score = ?,
                    source_confidence = ?
                WHERE id = ?
                """,
                (
                    scored.get("salary_min"),
                    scored.get("salary_max"),
                    scored.get("remote_type"),
                    scored.get("compensation_confidence"),
                    scored.get("location_confidence"),
                    scored.get("seniority_score"),
                    scored.get("feed_candidate_score"),
                    scored.get("source_confidence"),
                    row["id"],
                ),
            )
            updated_count += 1
    print(f"Scored {updated_count} jobs.")


def scalar(conn, sql: str, params: tuple = ()) -> int:
    row = conn.execute(sql, params).fetchone()
    return int(row[0] or 0)


def print_rows(title: str, rows) -> None:
    print(f"\n{title}")
    if not rows:
        print("  none")
        return
    for row in rows:
        values = list(row)
        print(f"  {values[0]}: {values[1]}")


def cmd_stats(args: argparse.Namespace) -> None:
    init_db()
    with connect() as conn:
        location_sql = """
            SELECT COUNT(*)
            FROM jobs
            WHERE lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%new york%'
               OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%nyc%'
               OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%manhattan%'
               OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%brooklyn%'
               OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%remote%'
               OR lower(COALESCE(location, '') || ' ' || COALESCE(remote_type, '')) LIKE '%hybrid%'
        """
        serpapi_jobs_sql = "SELECT COUNT(*) FROM jobs WHERE source = 'serpapi_google_jobs'"
        serpapi_queries_sql = """
            SELECT COUNT(DISTINCT query)
            FROM scrape_runs
            WHERE source = 'serpapi_google_jobs' AND status = 'success'
        """
        serpapi_calls_sql = "SELECT COUNT(*) FROM jobs_raw WHERE source = 'serpapi_google_jobs'"
        print("Tangent ingest stats")
        print(f"  total raw records: {scalar(conn, 'SELECT COUNT(*) FROM jobs_raw')}")
        print(f"  total normalized jobs: {scalar(conn, 'SELECT COUNT(*) FROM jobs')}")
        print(f"  unique companies: {scalar(conn, 'SELECT COUNT(DISTINCT company) FROM jobs WHERE company IS NOT NULL AND company != \"\"')}")
        print(f"  jobs with salary info: {scalar(conn, 'SELECT COUNT(*) FROM jobs WHERE salary_text IS NOT NULL OR salary_min IS NOT NULL OR salary_max IS NOT NULL')}")
        print(f"  jobs with salary >= 175k: {scalar(conn, 'SELECT COUNT(*) FROM jobs WHERE salary_min >= 175000 OR salary_max >= 175000')}")
        print(f"  jobs in NYC / Remote / Hybrid NYC: {scalar(conn, location_sql)}")
        print(f"  hydrated jobs: {scalar(conn, 'SELECT COUNT(*) FROM jobs WHERE hydrated_at IS NOT NULL')}")
        print(f"  jobs discovered by serpapi_google_jobs: {scalar(conn, serpapi_jobs_sql)}")
        print(f"  SerpApi queries completed: {scalar(conn, serpapi_queries_sql)}")
        print(f"  estimated SerpApi API calls used: {scalar(conn, serpapi_calls_sql)}")
        print(f"  feed candidates score >= 70: {scalar(conn, 'SELECT COUNT(*) FROM jobs WHERE feed_candidate_score >= 70')}")
        print(f"  feed candidates score >= 80: {scalar(conn, 'SELECT COUNT(*) FROM jobs WHERE feed_candidate_score >= 80')}")
        print(f"  feed candidates score >= 90: {scalar(conn, 'SELECT COUNT(*) FROM jobs WHERE feed_candidate_score >= 90')}")
        print_rows(
            "Jobs by source",
            conn.execute("SELECT COALESCE(source, 'unknown'), COUNT(*) FROM jobs GROUP BY COALESCE(source, 'unknown') ORDER BY COUNT(*) DESC LIMIT 20").fetchall(),
        )
        print_rows(
            "Raw records by source",
            conn.execute("SELECT source, COUNT(*) FROM jobs_raw GROUP BY source ORDER BY COUNT(*) DESC LIMIT 20").fetchall(),
        )
        print_rows(
            "Scrape runs by source",
            conn.execute("SELECT source || ' / ' || status, COUNT(*) FROM scrape_runs GROUP BY source, status ORDER BY COUNT(*) DESC LIMIT 20").fetchall(),
        )
        print_rows(
            "Top companies",
            conn.execute("SELECT company, COUNT(*) FROM jobs WHERE company IS NOT NULL AND company != '' GROUP BY company ORDER BY COUNT(*) DESC LIMIT 20").fetchall(),
        )
        print_rows(
            "Top titles",
            conn.execute("SELECT title, COUNT(*) FROM jobs WHERE title IS NOT NULL AND title != '' GROUP BY title ORDER BY COUNT(*) DESC LIMIT 20").fetchall(),
        )


def cmd_export(args: argparse.Namespace) -> None:
    count = export_jsonl(args.min_score, args.out)
    print(f"Exported {count} jobs to {args.out}")


def cmd_init_taste(args: argparse.Namespace) -> None:
    from .taste.schema import init_taste

    result = init_taste()
    print(
        "Initialized taste substrate. "
        f"default_user_id={result['default_user_id']} "
        f"trait_dimensions={result['trait_dimensions']} "
        f"reaction_tags={result['reaction_tags']}"
    )


def cmd_label_job_traits(args: argparse.Namespace) -> None:
    from .taste.label_jobs import label_jobs

    result = label_jobs(limit=args.limit, force=args.force)
    if result["jobs_labeled"] == 0:
        print("No jobs available for trait labeling. Ingest jobs first, or use --force to relabel existing jobs.")
        return
    print(f"Labeled {result['jobs_labeled']} jobs; wrote {result['scores_written']} trait scores.")


def cmd_react(args: argparse.Namespace) -> None:
    from .taste.reactions import parse_tags, record_reaction

    try:
        reaction_id = record_reaction(
            job_id=args.job_id,
            interest=args.interest,
            attainability=args.attainability,
            verdict=args.verdict,
            tags=parse_tags(args.tags),
            comment=args.comment,
            user_id=args.user_id,
            reaction_time_seconds=args.reaction_time_seconds,
        )
    except ValueError as exc:
        print(f"Reaction error: {exc}", file=sys.stderr)
        raise SystemExit(2) from exc
    print(f"Recorded reaction {reaction_id}.")


def cmd_update_taste_profile(args: argparse.Namespace) -> None:
    from .taste.profile import update_taste_profile

    result = update_taste_profile(user_id=args.user_id)
    if result["reactions_used"] == 0:
        print("No reactions with job trait labels found. Run label-job-traits and react first.")
        return
    print(f"Updated {result['profile_dimensions']} profile dimensions from {result['reactions_used']} reactions.")


def cmd_show_taste_profile(args: argparse.Namespace) -> None:
    from .taste.profile import profile_rows

    rows = profile_rows(user_id=args.user_id)
    if not rows:
        print("No taste profile yet. Record reactions and run update-taste-profile.")
        return
    print("Taste profile")
    for row in rows:
        print(
            f"- {row['label']} ({row['key']}): "
            f"preference={row['preference_score']:.1f} confidence={row['confidence']:.1f}"
        )
        print(f"  evidence: {row['evidence_summary'] or 'none'}")
        if row["counter_evidence_summary"]:
            print(f"  counter: {row['counter_evidence_summary']}")
        if row["open_question"]:
            print(f"  open: {row['open_question']}")


def cmd_update_session_health(args: argparse.Namespace) -> None:
    from .taste.health import update_session_health

    result = update_session_health(user_id=args.user_id)
    print(
        f"Session health={result['health_score']} "
        f"mode={result['recommendation_mode']} "
        f"recent_jobs={result['recent_jobs_shown']}"
    )


def cmd_select_next_jobs(args: argparse.Namespace) -> None:
    from .taste.select_jobs import select_next_jobs

    rows = select_next_jobs(limit=args.limit, user_id=args.user_id, record=not args.no_record)
    if not rows:
        print("No selectable jobs found. Ingest, score, hydrate, and label jobs first.")
        return
    for row in rows:
        print(
            f"{row['id']}: {row.get('title') or 'Untitled'} at {row.get('company') or 'Unknown'} "
            f"score={row['final_selection_score']:.1f} mode={row['selection_mode']}"
        )
        print(f"  {row['selection_reason']}")


def cmd_build_calibration_set(args: argparse.Namespace) -> None:
    from .taste.select_jobs import build_calibration_set

    rows = build_calibration_set(limit=args.limit, user_id=args.user_id, out=args.out)
    if not rows:
        print("No calibration candidates found. Ingest and score threshold-safe jobs first.")
        return
    print(f"Built calibration set with {len(rows)} jobs at {args.out}.")


def cmd_taste_stats(args: argparse.Namespace) -> None:
    from .taste.health import latest_health
    from .taste.schema import init_taste

    init_taste()
    with connect() as conn:
        print("Taste substrate stats")
        print(f"  trait dimensions: {scalar(conn, 'SELECT COUNT(*) FROM trait_dimensions WHERE is_active = 1')}")
        print(f"  reaction tags: {scalar(conn, 'SELECT COUNT(*) FROM reaction_tags WHERE is_active = 1')}")
        print(f"  jobs with trait labels: {scalar(conn, 'SELECT COUNT(DISTINCT job_id) FROM job_trait_scores')}")
        print(f"  reactions: {scalar(conn, 'SELECT COUNT(*) FROM reactions')}")
        print(f"  reacted jobs: {scalar(conn, 'SELECT COUNT(DISTINCT job_id) FROM reactions')}")
        print(f"  user profile dimensions populated: {scalar(conn, 'SELECT COUNT(*) FROM user_trait_preferences')}")
        print(f"  recommendation events: {scalar(conn, 'SELECT COUNT(*) FROM recommendation_events')}")
        health = latest_health()
        if health:
            print(f"  latest session health: {health['health_score']}")
            print(f"  last recommendation mode: {health['recommendation_mode']}")
        else:
            print("  latest session health: none")
            print("  last recommendation mode: none")


def cmd_app_feed(args: argparse.Namespace) -> None:
    from .taste.app_bridge import dumps, feed_for_app

    overrides = {
        "target_comp_floor": args.target_comp_floor,
        "target_locations": args.target_locations,
        "target_seniority_floor": args.target_seniority_floor,
        "work_mode": args.work_mode,
        "authorization": args.authorization,
        "preferred_role_families": args.preferred_role_families,
        "excluded_functions": args.excluded_functions,
        "source": "app_initial_input",
    }
    overrides = {key: value for key, value in overrides.items() if value not in (None, "", [])}
    print(dumps(feed_for_app(limit=args.limit, mode=args.mode, profile_overrides=overrides or None)))


def cmd_app_react(args: argparse.Namespace) -> None:
    from .taste.app_bridge import dumps, react_from_app

    try:
        result = react_from_app(
            local_job_id=args.local_job_id,
            interest=args.interest,
            attainability=args.attainability,
            verdict=args.verdict,
            tags=args.tags,
            comment=args.comment,
            reaction_time_seconds=args.reaction_time_seconds,
        )
    except ValueError as exc:
        print(f"App reaction error: {exc}", file=sys.stderr)
        raise SystemExit(2) from exc
    print(dumps(result))


def cmd_admin_report(args: argparse.Namespace) -> None:
    from .taste.admin import debug_report, dumps

    print(dumps(debug_report(limit=args.limit)))


def cmd_admin_action(args: argparse.Namespace) -> None:
    from .taste.admin import admin_action, dumps

    try:
        result = admin_action(args.action, limit=args.limit)
    except ValueError as exc:
        print(f"Admin action error: {exc}", file=sys.stderr)
        raise SystemExit(2) from exc
    print(dumps(result))


def cmd_paid_compute_stats(args: argparse.Namespace) -> None:
    from .paid_compute import dumps, paid_compute_stats

    print(dumps(paid_compute_stats()))


def cmd_plan_paid_compute(args: argparse.Namespace) -> None:
    from .paid_compute import dumps, plan_paid_compute, record_planned_runs

    plan = plan_paid_compute(
        compute_type=args.compute_type,
        limit=args.limit,
        model=args.model,
        prompt_version=args.prompt_version,
        feed_candidates=args.feed_candidates,
        hydrated_only=args.hydrated_only,
        missing_cache_only=not args.include_cached,
    )
    if args.record_plan:
        plan["recorded"] = record_planned_runs(plan)
    print(dumps(plan))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m vector_ingest", description="Tangent local job ingestion pipeline")
    parser.add_argument("--verbose", action="store_true", help="Enable debug logging")
    subparsers = parser.add_subparsers(dest="command", required=True)

    init_parser = subparsers.add_parser("init-db", help="Create or migrate the local SQLite schema")
    init_parser.set_defaults(func=cmd_init_db)

    generate = subparsers.add_parser("generate-queries", help="Generate and persist Google Jobs search queries")
    generate.set_defaults(func=cmd_generate_queries)

    scrape = subparsers.add_parser("scrape-google-jobs", help="Scrape Google Jobs-like search results with Playwright")
    scrape.add_argument("--limit-queries", type=int, default=10)
    scrape.add_argument("--max-results-per-query", type=int, default=50)
    scrape.add_argument("--dry-run", action="store_true")
    scrape.add_argument("--headless", action=argparse.BooleanOptionalAction, default=None)
    scrape.set_defaults(func=cmd_scrape_google_jobs)

    serpapi = subparsers.add_parser("scrape-serpapi", help="Scrape structured Google Jobs results through SerpApi")
    serpapi.add_argument("--limit-queries", type=int, default=10)
    serpapi.add_argument("--pages-per-query", type=int, default=1)
    serpapi.add_argument("--max-results-per-query", type=int, default=None)
    serpapi.add_argument("--dry-run", action="store_true")
    serpapi.add_argument("--force-rerun", action="store_true")
    serpapi.add_argument("--query-contains", default=None)
    serpapi.add_argument("--sleep-min", type=float, default=0.5)
    serpapi.add_argument("--sleep-max", type=float, default=1.5)
    serpapi.set_defaults(func=cmd_scrape_serpapi)

    hybrid = subparsers.add_parser("scrape-hybrid", help="Use SerpApi first, then Playwright Google Jobs as fallback")
    hybrid.add_argument("--limit-queries", type=int, default=10)
    hybrid.add_argument("--pages-per-query", type=int, default=1)
    hybrid.add_argument("--max-results-per-query", type=int, default=50)
    hybrid.add_argument("--dry-run", action="store_true")
    hybrid.add_argument("--force-rerun", action="store_true")
    hybrid.add_argument("--query-contains", default=None)
    hybrid.add_argument("--sleep-min", type=float, default=0.5)
    hybrid.add_argument("--sleep-max", type=float, default=1.5)
    hybrid.add_argument("--headless", action=argparse.BooleanOptionalAction, default=None)
    hybrid.set_defaults(func=cmd_scrape_hybrid)

    hydrate = subparsers.add_parser("hydrate", help="Hydrate easy ATS links")
    hydrate.add_argument("--limit", type=int, default=500)
    hydrate.set_defaults(func=cmd_hydrate)

    score = subparsers.add_parser("score", help="Recompute deterministic job scores")
    score.set_defaults(func=cmd_score)

    stats = subparsers.add_parser("stats", help="Print ingestion stats")
    stats.set_defaults(func=cmd_stats)

    export = subparsers.add_parser("export", help="Export feed candidates as JSONL")
    export.add_argument("--min-score", type=int, default=70)
    export.add_argument("--out", default="data/feed_candidates.jsonl")
    export.set_defaults(func=cmd_export)

    init_taste_parser = subparsers.add_parser("init-taste", help="Create and seed taste calibration schema")
    init_taste_parser.set_defaults(func=cmd_init_taste)

    label_traits = subparsers.add_parser("label-job-traits", help="Weak-label jobs on taste dimensions")
    label_traits.add_argument("--limit", type=int, default=500)
    label_traits.add_argument("--force", action="store_true")
    label_traits.set_defaults(func=cmd_label_job_traits)

    react = subparsers.add_parser("react", help="Record a local reaction to a job")
    react.add_argument("--job-id", type=int, required=True)
    react.add_argument("--interest", type=float, required=True)
    react.add_argument("--attainability", type=float, required=True)
    react.add_argument("--verdict", required=True)
    react.add_argument("--tags", default="")
    react.add_argument("--comment", default=None)
    react.add_argument("--reaction-time-seconds", type=float, default=None)
    react.add_argument("--user-id", type=int, default=None)
    react.set_defaults(func=cmd_react)

    update_profile = subparsers.add_parser("update-taste-profile", help="Update deterministic user taste profile from reactions")
    update_profile.add_argument("--user-id", type=int, default=None)
    update_profile.set_defaults(func=cmd_update_taste_profile)

    show_profile = subparsers.add_parser("show-taste-profile", help="Print the current user taste profile")
    show_profile.add_argument("--user-id", type=int, default=None)
    show_profile.set_defaults(func=cmd_show_taste_profile)

    update_health = subparsers.add_parser("update-session-health", help="Compute latest session/trust health")
    update_health.add_argument("--user-id", type=int, default=None)
    update_health.set_defaults(func=cmd_update_session_health)

    select_jobs = subparsers.add_parser("select-next-jobs", help="Select explainable next jobs")
    select_jobs.add_argument("--limit", type=int, default=20)
    select_jobs.add_argument("--user-id", type=int, default=None)
    select_jobs.add_argument("--no-record", action="store_true")
    select_jobs.set_defaults(func=cmd_select_next_jobs)

    calibration = subparsers.add_parser("build-calibration-set", help="Build a varied first calibration set")
    calibration.add_argument("--limit", type=int, default=30)
    calibration.add_argument("--out", default="data/calibration_set.jsonl")
    calibration.add_argument("--user-id", type=int, default=None)
    calibration.set_defaults(func=cmd_build_calibration_set)

    taste_stats = subparsers.add_parser("taste-stats", help="Print taste substrate stats")
    taste_stats.set_defaults(func=cmd_taste_stats)

    app_feed = subparsers.add_parser("app-feed", help=argparse.SUPPRESS)
    app_feed.add_argument("--limit", type=int, default=10)
    app_feed.add_argument("--mode", choices=["auto", "calibration", "select"], default="auto")
    app_feed.add_argument("--target-comp-floor", type=int, default=None)
    app_feed.add_argument("--target-locations", default=None)
    app_feed.add_argument("--target-seniority-floor", default=None)
    app_feed.add_argument("--work-mode", default=None)
    app_feed.add_argument("--authorization", default=None)
    app_feed.add_argument("--preferred-role-families", default=None)
    app_feed.add_argument("--excluded-functions", default=None)
    app_feed.set_defaults(func=cmd_app_feed)

    app_react = subparsers.add_parser("app-react", help=argparse.SUPPRESS)
    app_react.add_argument("--local-job-id", type=int, required=True)
    app_react.add_argument("--interest", type=float, required=True)
    app_react.add_argument("--attainability", type=float, required=True)
    app_react.add_argument("--verdict", required=True)
    app_react.add_argument("--tags", default="")
    app_react.add_argument("--comment", default=None)
    app_react.add_argument("--reaction-time-seconds", type=float, default=None)
    app_react.set_defaults(func=cmd_app_react)

    admin_report = subparsers.add_parser("admin-report", help=argparse.SUPPRESS)
    admin_report.add_argument("--limit", type=int, default=200)
    admin_report.set_defaults(func=cmd_admin_report)

    admin_action_parser = subparsers.add_parser("admin-action", help=argparse.SUPPRESS)
    admin_action_parser.add_argument(
        "action",
        choices=[
            "reset_taste_profile",
            "clear_reactions",
            "full_user_reset",
            "rebuild_taste_profile",
            "rebuild_calibration_set",
            "select_next_jobs",
        ],
    )
    admin_action_parser.add_argument("--limit", type=int, default=30)
    admin_action_parser.set_defaults(func=cmd_admin_action)

    paid_stats = subparsers.add_parser("paid-compute-stats", help="Show paid-compute cache and ledger stats")
    paid_stats.set_defaults(func=cmd_paid_compute_stats)

    paid_plan = subparsers.add_parser("plan-paid-compute", help="Dry-run paid compute with cache checks and cost estimate")
    paid_plan.add_argument("--compute-type", choices=["embedding", "jd_parse", "jd_analysis", "trait_label_llm_future"], required=True)
    paid_plan.add_argument("--limit", type=int, default=100)
    paid_plan.add_argument("--model", default=None)
    paid_plan.add_argument("--prompt-version", default="v0")
    paid_plan.add_argument("--feed-candidates", action="store_true")
    paid_plan.add_argument("--hydrated-only", action="store_true")
    paid_plan.add_argument("--include-cached", action="store_true")
    paid_plan.add_argument("--record-plan", action="store_true", help="Record planned ledger rows without running paid compute")
    paid_plan.set_defaults(func=cmd_plan_paid_compute)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    configure_logging(args.verbose)
    args.func(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
