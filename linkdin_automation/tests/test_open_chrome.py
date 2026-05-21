import importlib
import os
import sys
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))


class OpenChromeFallbackTests(unittest.TestCase):
    def setUp(self) -> None:
        sys.modules.pop("modules.open_chrome", None)
        self.chrome = importlib.import_module("modules.open_chrome")
        self.chrome = importlib.reload(self.chrome)

    def tearDown(self) -> None:
        sys.modules.pop("modules.open_chrome", None)

    def test_prefers_stable_chrome_for_manual_single_job_mode(self) -> None:
        self.chrome.target_job_link = "https://www.linkedin.com/jobs/view/123456789"
        self.chrome.linkedin_auto_login = False
        self.chrome.run_in_background = False

        self.assertTrue(self.chrome._should_prefer_stable_chrome())

    def test_initialize_chrome_session_uses_next_fallback_after_failure(self) -> None:
        created_driver = object()

        def fake_create(is_retry=False, force_stable=False):
            if not is_retry and force_stable:
                raise RuntimeError("first stable launch failed")
            return "options", created_driver, "actions", "wait"

        with mock.patch.object(self.chrome, "_should_prefer_stable_chrome", return_value=True), \
             mock.patch.object(self.chrome, "createChromeSession", side_effect=fake_create) as create_session:
            result = self.chrome.initializeChromeSession()

        self.assertEqual(result, ("options", created_driver, "actions", "wait"))
        self.assertEqual(create_session.call_args_list[0].args, (False,))
        self.assertEqual(create_session.call_args_list[0].kwargs, {"force_stable": True})
        self.assertEqual(create_session.call_args_list[1].args, (True,))
        self.assertEqual(create_session.call_args_list[1].kwargs, {"force_stable": True})

    def test_render_standard_chrome_uses_installed_driver_headless_and_isolated_profile(self) -> None:
        class FakeDriver:
            def set_window_size(self, *_args, **_kwargs):
                return None

            def maximize_window(self):
                raise AssertionError("Render headless sessions should not maximize Xvfb windows")

        env = {
            "RENDER": "true",
            "DISPLAY": ":99",
            "PIPELINE_RUN_ID": "run-render-proof",
            "PIPELINE_CHROME_BINARY": "/usr/bin/chromium",
            "PIPELINE_CHROMEDRIVER": "/usr/bin/chromedriver",
            "BROWSER_PROFILE_DIR": "",
        }

        with mock.patch.dict(os.environ, env, clear=False), \
             mock.patch.object(self.chrome.os, "name", "posix"), \
             mock.patch.object(self.chrome, "make_directories"), \
             mock.patch.object(self.chrome, "find_default_profile_directory", return_value="/root/.config/google-chrome"), \
             mock.patch.object(self.chrome, "get_default_temp_profile", return_value="/tmp/auto-job-apply-profile-run-render-proof"), \
             mock.patch.object(self.chrome.pathlib.Path, "mkdir", return_value=None), \
             mock.patch.object(self.chrome.webdriver, "Chrome", return_value=FakeDriver()) as webdriver_chrome, \
             mock.patch.object(self.chrome, "ActionChains", return_value="actions"), \
             mock.patch.object(self.chrome, "WebDriverWait", return_value="wait"):
            options, driver, actions, wait = self.chrome.createChromeSession(isRetry=False, force_stable=True)

        self.assertIsInstance(driver, FakeDriver)
        self.assertEqual(actions, "actions")
        self.assertEqual(wait, "wait")
        self.assertEqual(options.binary_location, "/usr/bin/chromium")
        self.assertIn("--headless=new", options.arguments)
        self.assertIn("--user-data-dir=/tmp/auto-job-apply-profile-run-render-proof-stable", options.arguments)
        self.assertNotIn("--user-data-dir=/root/.config/google-chrome", options.arguments)
        self.assertIn("service", webdriver_chrome.call_args.kwargs)


if __name__ == "__main__":
    unittest.main()
