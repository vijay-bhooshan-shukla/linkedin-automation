from __future__ import annotations

import argparse

from .storage import PipelineStore
from .utils import utc_now_iso


PROTECTED_TERMINAL_STATUSES = {"waiting_login", "blocked_runtime", "waiting_review", "completed", "failed"}
LATE_PROCESS_STATUSES = {"starting", "running", "browser_launched", "linkedin_loaded", "applying", "failed"}


def should_preserve_existing_status(current_status: str, requested_status: str) -> bool:
    return current_status in PROTECTED_TERMINAL_STATUSES and requested_status in LATE_PROCESS_STATUSES


def main() -> None:
    parser = argparse.ArgumentParser(description="Update pipeline run status from external tooling.")
    parser.add_argument("--run-id", required=True, help="Pipeline run id.")
    parser.add_argument(
        "--status",
        required=True,
        choices=[
            "queued",
            "starting",
            "running",
            "browser_launched",
            "linkedin_loaded",
            "applying",
            "linkedin_running",
            "rocketreach_running",
            "email_running",
            "waiting_login",
            "waiting_review",
            "blocked_runtime",
            "sending",
            "completed",
            "failed",
        ],
    )
    parser.add_argument("--note", default="", help="Optional status note.")
    parser.add_argument("--root", help="Optional pipeline root override.", default=None)
    parser.add_argument("--email-total", type=int, default=None)
    parser.add_argument("--email-sent", type=int, default=None)
    parser.add_argument("--email-failed", type=int, default=None)
    args = parser.parse_args()

    store = PipelineStore(args.root)
    try:
        current = store.get_run(args.run_id)
    except Exception:
        current = {}
    current_status = str(current.get("status") or "")
    if should_preserve_existing_status(current_status, args.status):
        print(f"{args.run_id} -> {current_status} (preserved; skipped late {args.status})")
        return

    changes = {
        "status": args.status,
        "note": args.note,
    }
    if args.email_total is not None:
        changes["email_total"] = args.email_total
    if args.email_sent is not None:
        changes["email_sent"] = args.email_sent
    if args.email_failed is not None:
        changes["email_failed"] = args.email_failed
    if args.status in {"sending", "email_running"}:
        changes["stage_started_at"] = utc_now_iso()
    else:
        changes["stage_finished_at"] = utc_now_iso()

    try:
        record = store.update_run(args.run_id, **changes)
    except Exception as e:
        # storage.update_run is now safe, but if it still fails, log it
        print(f"[MarkStatus] ERROR updating status for {args.run_id}: {e}")
        raise
    
    print(f"{record['id']} -> {record['status']}")


if __name__ == "__main__":
    main()
