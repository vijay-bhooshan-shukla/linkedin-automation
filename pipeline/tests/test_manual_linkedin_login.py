from __future__ import annotations
import importlib
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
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
    
    # Stub chromium session
    sys.modules["modules.open_chrome"] = types.ModuleType("modules.open_chrome")
    sys.modules["modules.open_chrome"].createChromeSession = mock.MagicMock()

class FakeBrowser:
    def __init__(self):
        self.current_url = "https://www.linkedin.com/login/"
        self.title = "LinkedIn Login"
        self.page_source = "<html>linkedin source</html>"
    def get(self, url):
        self.current_url = url
    def save_screenshot(self, path):
        pass
    def get_cookie(self, name):
        return None
    def execute_script(self, script, *args):
        return {"ok": True}

class ManualLinkedInLoginTests(unittest.TestCase):
    def setUp(self) -> None:
        _install_ai_stubs()
        if str(LINKEDIN_ROOT) not in sys.path:
            sys.path.append(str(LINKEDIN_ROOT))
        
        # Mock runAiBot to prevent it from importing everything on each test
        sys.modules["runAiBot"] = types.ModuleType("runAiBot")
        
        sys.modules.pop("pipeline.manual_linkedin_login", None)
        self.helper = importlib.import_module("pipeline.manual_linkedin_login")
        self.client = self.helper.app.test_client()

    def test_flask_routes_registration(self):
        """Verify that all required standardized routes are registered."""
        routes = [str(rule) for rule in self.helper.app.url_map.iter_rules()]
        expected = ["/health", "/start", "/status", "/screenshot", "/credentials", "/submit-code", "/validate-session"]
        for route in expected:
            self.assertTrue(any(route in r for r in routes), f"Route {route} not found")

    def test_health_endpoint(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.get_json()["ok"])

    def test_start_login_navigation(self):
        browser = FakeBrowser()
        browser.current_url = "chrome://new-tab-page"
        
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "has_li_at_cookie", return_value=False):
            response = self.client.post("/start", json={})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(browser.current_url, "https://www.linkedin.com/login/")

    def test_credentials_submission(self):
        browser = FakeBrowser()
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "_detect_status", return_value="LOGIN_SUCCESS"):
            response = self.client.post("/credentials", json={"username": "test", "password": "pwd"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.get_json()["status"], "LOGIN_SUCCESS")

    def test_screenshot_returns_actual_file(self):
        browser = FakeBrowser()
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch("pipeline.manual_linkedin_login.send_file", return_value="image_data") as mock_send:
            response = self.client.get("/screenshot")
            self.assertEqual(response.status_code, 200)

    def test_404_returns_json_with_routes(self):
        response = self.client.get("/non-existent-route")
        self.assertEqual(response.status_code, 404)
        data = response.get_json()
        self.assertEqual(data["status"], "HELPER_ROUTE_NOT_FOUND")

if __name__ == "__main__":
    unittest.main()
