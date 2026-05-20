from __future__ import annotations

import importlib
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[2]
APP_ROOT = ROOT / "sendemailwith-code" / "email-automation-nodejs"
LINKEDIN_ROOT = ROOT / "linkdin_automation"


def _install_ai_stubs() -> None:
    fake_openai = types.ModuleType("openai")
    fake_openai.OpenAI = object

    fake_openai_types = types.ModuleType("openai.types")
    fake_openai_types_model = types.ModuleType("openai.types.model")
    fake_openai_types_model.Model = object
    fake_openai_types_chat = types.ModuleType("openai.types.chat")
    fake_openai_types_chat.ChatCompletion = object
    fake_openai_types_chat.ChatCompletionChunk = object

    fake_google = types.ModuleType("google")
    fake_google_genai = types.ModuleType("google.genai")
    fake_google_genai_types = types.ModuleType("google.genai.types")
    fake_google_genai.Client = object
    fake_google_genai.types = fake_google_genai_types
    fake_google.genai = fake_google_genai

    sys.modules["openai"] = fake_openai
    sys.modules["openai.types"] = fake_openai_types
    sys.modules["openai.types.model"] = fake_openai_types_model
    sys.modules["openai.types.chat"] = fake_openai_types_chat
    sys.modules["google"] = fake_google
    sys.modules["google.genai"] = fake_google_genai
    sys.modules["google.genai.types"] = fake_google_genai_types


class FakeElement:
    def __init__(self, name: str) -> None:
        self.name = name
        self.sent_values: list[str] = []
        self.clicked = False

    def is_displayed(self) -> bool:
        return True

    def is_enabled(self) -> bool:
        return True

    def clear(self) -> None:
        self.sent_values.clear()

    def send_keys(self, value: str) -> None:
        self.sent_values.append(value)

    def click(self) -> None:
        self.clicked = True


class FakeDriver:
    current_url = "https://www.linkedin.com/login"
    title = "LinkedIn Login"
    page_source = "<html>login</html>"

    def __init__(self) -> None:
        self.email = FakeElement("email")
        self.password = FakeElement("password")
        self.button = FakeElement("submit")
        self.visited_urls: list[str] = []

    def get(self, url: str) -> None:
        self.visited_urls.append(url)
        self.current_url = url

    def find_element(self, by: object, selector: str) -> FakeElement:
        if "session_key" in selector or "username" in selector or "email" in selector:
            return self.email
        if "session_password" in selector or "password" in selector:
            return self.password
        if "submit" in selector:
            return self.button
        raise RuntimeError(f"Unexpected selector: {selector}")

    def execute_script(self, *args: object) -> None:
        return None


class ManualLinkedInLoginTests(unittest.TestCase):
    def setUp(self) -> None:
        _install_ai_stubs()
        if str(LINKEDIN_ROOT) not in sys.path:
            sys.path.append(str(LINKEDIN_ROOT))
        sys.modules.pop("pipeline.manual_linkedin_login", None)
        self.helper = importlib.import_module("pipeline.manual_linkedin_login")
        self.client = self.helper.app.test_client()

    def tearDown(self) -> None:
        sys.modules.pop("pipeline.manual_linkedin_login", None)

    def test_direct_manual_login_page_starts_server_browser(self) -> None:
        page = (APP_ROOT / "src" / "app" / "linkedin-login" / "page.tsx").read_text(encoding="utf-8")

        self.assertIn(
            "fetch('/api/linkedin-login/start'",
            page,
            "Opening /linkedin-login directly must call the helper start endpoint so server Chrome opens LinkedIn.",
        )

    def test_manual_helper_respects_configured_browser_profile_dir(self) -> None:
        sys.modules.pop("pipeline.manual_linkedin_login", None)
        configured_profile = str(ROOT / ".tmp-tests" / "custom-chrome-profile")

        with mock.patch.dict(os.environ, {"BROWSER_PROFILE_DIR": configured_profile}):
            importlib.import_module("pipeline.manual_linkedin_login")
            self.assertEqual(os.environ["BROWSER_PROFILE_DIR"], configured_profile)

    def test_submit_login_uses_shared_linkedin_input_helpers(self) -> None:
        fake_driver = FakeDriver()
        email = FakeElement("email-helper")
        password = FakeElement("password-helper")

        with mock.patch.object(self.helper, "ensure_driver", return_value=fake_driver), \
             mock.patch.object(self.helper, "save_screenshot", return_value="login_screenshot.png"), \
             mock.patch.object(self.helper.time, "sleep"), \
             mock.patch.object(
                 self.helper,
                 "find_first_visible_login_element",
                 side_effect=[email, password],
                 create=True,
             ) as find_field, \
             mock.patch.object(self.helper, "fill_login_input", create=True) as fill_login_input, \
             mock.patch.object(self.helper, "submit_linkedin_login_form", create=True) as submit_form:
            response = self.client.post(
                "/submit-login",
                json={"username": "person@example.com", "password": "secret-value", "runId": "run-test"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertGreaterEqual(find_field.call_count, 2)
        fill_login_input.assert_has_calls(
            [
                mock.call(email, "person@example.com"),
                mock.call(password, "secret-value"),
            ]
        )
        submit_form.assert_called_once()


if __name__ == "__main__":
    unittest.main()
