from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from pipeline.mark_status import main as mark_status_main
from pipeline.run_once import run_once


TMP_ROOT = Path(__file__).resolve().parents[2] / ".test-artifacts" / "status-regression"


class FakeStore:
    def __init__(self) -> None:
        self.records = {
            "run-waiting-login": {
                "id": "run-waiting-login",
                "status": "waiting_login",
                "note": "LinkedIn needs manual verification.",
                "last_error": "LinkedIn login was not confirmed.",
                "manifest_path": "manifest.json",
                "log_dir": "logs",
                "applied_csv_path": "applied.csv",
                "recruiters_csv_path": "recruiters.csv",
                "send_report_path": "report.csv",
            },
            "run-login-terminal": {
                "id": "run-login-terminal",
                "status": "queued",
                "note": "Run enqueued.",
                "last_error": "",
                "manifest_path": "manifest.json",
                "log_dir": "logs",
                "applied_csv_path": "applied.csv",
                "recruiters_csv_path": "recruiters.csv",
                "send_report_path": "report.csv",
            },
        }
        self.paths = SimpleNamespace(
            root="fake-root",
            for_run=lambda run_id: SimpleNamespace(run_dir=f"fake-root/{run_id}"),
        )

    def get_run(self, run_id: str) -> dict:
        return dict(self.records[run_id])

    def create_run(self, run_id: str, **_kwargs) -> dict:
        self.records.setdefault(run_id, {"id": run_id, "status": "queued", "note": "Run enqueued."})
        return self.get_run(run_id)

    def update_run(self, run_id: str, **changes) -> dict:
        self.records[run_id].update(changes)
        return self.get_run(run_id)

    def reset_fresh_artifacts_for_run(self, run_id: str) -> dict:
        return self.get_run(run_id)


class PipelineStatusRegressionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.store = FakeStore()

    def test_mark_status_does_not_regress_waiting_login_to_late_progress_status(self) -> None:
        record = self.store.get_run("run-waiting-login")

        argv = [
            "mark_status",
            "--run-id",
            record["id"],
            "--status",
            "starting",
            "--note",
            "Late progress log arrived after terminal status.",
            "--root",
            str(TMP_ROOT),
        ]
        with patch("pipeline.mark_status.PipelineStore", return_value=self.store), \
             patch.object(sys, "argv", argv):
            mark_status_main()

        updated = self.store.get_run(record["id"])
        self.assertEqual(updated["status"], "waiting_login")
        self.assertEqual(updated["note"], "LinkedIn needs manual verification.")

    def test_run_once_returns_success_for_waiting_login_terminal_state(self) -> None:
        record = self.store.get_run("run-login-terminal")

        class FakeStageManager:
            def __init__(self, store: FakeStore) -> None:
                self.store = store

            def process_run(self, run_id: str) -> dict:
                return self.store.update_run(
                    run_id,
                    status="waiting_login",
                    note="LinkedIn needs manual verification.",
                    last_error="LinkedIn login was not confirmed.",
                )

        with patch("pipeline.run_once.PipelineStore", return_value=self.store), \
             patch("pipeline.stage_manager.PipelineStageManager", FakeStageManager):
            exit_code = asyncio.run(run_once(run_id=record["id"], root=str(TMP_ROOT)))

        updated = self.store.get_run(record["id"])
        self.assertEqual(updated["status"], "waiting_login")
        self.assertEqual(exit_code, 0)


if __name__ == "__main__":
    unittest.main()
