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
        self.email = FakeElement("#username")
        self.password = FakeElement("#password")
        self.submit = FakeElement("button[type='submit']")
        self.submitted = False
        self.cdp_events = []
        self.window_handles = ["main"]

    def get(self, url):
        self.current_url = url

    def save_screenshot(self, path):
        pass

    def get_window_size(self):
        return {"width": 1365, "height": 900}

    def get_cookie(self, name):
        return None

    def execute_cdp_cmd(self, method, params):
        self.cdp_events.append((method, params))
        return {}

    def find_elements(self, by, selector):
        element = self._element_for_selector(selector)
        return [element] if element else []

    def find_element(self, by, selector):
        element = self._element_for_selector(selector)
        if not element:
            raise Exception(f"Element not found: {selector}")
        return element

    def execute_script(self, script, *args):
        if "uSel" in script and "pSel" in script:
            return {"uSel": "#username", "pSel": "#password"}
        if "button[type=\"submit\"]" in script or "button[type='submit']" in script:
            return "button[type='submit']"
        if args and len(args) >= 2 and "dispatchEvent" in script:
            args[0].value = args[1]
            return True
        if args and "click" in script:
            args[0].click()
            return True
        return None

    def _element_for_selector(self, selector):
        if selector in {
            "username",
            "session_key",
            "#username",
            'input[name="session_key"]',
            "input[name='session_key']",
            'input[autocomplete="username"]',
            'input[type="email"]',
            "input[type='email']",
            'input[type="text"]',
            "input[type='text']",
            "input[id*='username']",
            "input[id*='email']",
        }:
            return self.email
        if selector in {
            "password",
            "session_password",
            "#password",
            'input[name="session_password"]',
            "input[name='session_password']",
            'input[autocomplete="current-password"]',
            'input[type="password"]',
            "input[type='password']",
            "input[id*='password']",
        }:
            return self.password
        if selector in {
            "button[type='submit']",
            'button[type="submit"]',
            "button.sign-in-form__submit-btn",
            '//button[contains(., "Sign in")]',
        }:
            return self.submit
        return None


class FakeElement:
    def __init__(self, selector):
        self.selector = selector
        self.value = ""
        self.clicked = False
        self.raise_on_send_keys = False

    def is_displayed(self):
        return True

    def is_enabled(self):
        return True

    def clear(self):
        self.value = ""

    def send_keys(self, value):
        if self.raise_on_send_keys:
            raise Exception("native typing failed")
        self.value += str(value)

    def click(self):
        self.clicked = True

    @property
    def text(self):
        return "Sign in" if self.selector.startswith("button") else ""

    def get_attribute(self, name):
        if name == "value":
            return self.value
        return None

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
        expected = ["/health", "/start", "/status", "/screenshot", "/credentials", "/control", "/submit-code", "/validate-session"]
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
            response = self.client.post("/start", json={"email": "test@example.com", "password": "pwd"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(browser.current_url, "https://www.linkedin.com/login/")

    def test_status_blocks_social_login_page(self):
        browser = FakeBrowser()
        browser.current_url = "https://accounts.google.com/signin/v2/identifier"
        browser.title = "Sign in - Google Accounts"

        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "has_li_at_cookie", return_value=False):
            response = self.client.get("/status")

        self.assertEqual(response.status_code, 200)
        data = response.get_json()
        self.assertEqual(data["status"], "LOGIN_REQUIRED")
        self.assertEqual(browser.current_url, "https://www.linkedin.com/login")

    def test_control_click_dispatches_cdp_mouse_events(self):
        browser = FakeBrowser()

        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "has_li_at_cookie", return_value=False):
            response = self.client.post("/control", json={
                "email": "test@example.com",
                "password": "pwd",
                "action": "click",
                "x": 101,
                "y": 202
            })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["controlStatus"], "CONTROL_OK")
        self.assertEqual(browser.cdp_events[0], ("Input.dispatchMouseEvent", {
            "type": "mousePressed",
            "x": 101,
            "y": 202,
            "button": "left",
            "clickCount": 1,
        }))
        self.assertEqual(browser.cdp_events[1], ("Input.dispatchMouseEvent", {
            "type": "mouseReleased",
            "x": 101,
            "y": 202,
            "button": "left",
            "clickCount": 1,
        }))

    def test_credentials_submission(self):
        browser = FakeBrowser()
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "_detect_status", return_value="LOGIN_SUCCESS"):
            response = self.client.post("/credentials", json={"email": "test", "password": "pwd", "action": "login"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.get_json()["status"], "LOGIN_SUBMITTED")
            self.assertEqual(browser.email.value, "test")
            self.assertEqual(browser.password.value, "pwd")
            self.assertTrue(browser.submit.clicked)

    def test_credentials_submission_rejects_missing_credentials_without_launching_browser(self):
        with mock.patch.object(self.helper, "ensure_driver") as ensure_driver:
            response = self.client.post("/credentials", json={"action": "login"})

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json()["error"], "Missing email/password. Login not attempted.")
        ensure_driver.assert_not_called()

    def test_credentials_submission_uses_webdriver_only_when_native_typing_fails(self):
        browser = FakeBrowser()
        browser.email.raise_on_send_keys = True
        browser.password.raise_on_send_keys = True

        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "_detect_status", return_value="LOGIN_SUCCESS"):
            response = self.client.post("/credentials", json={"email": "test@example.com", "password": "pwd", "action": "login"})

        self.assertEqual(response.status_code, 500)
        self.assertFalse(response.get_json()["ok"])
        self.assertEqual(browser.email.value, "")
        self.assertEqual(browser.password.value, "")

    def test_fill_field_accepts_field_payload_alias(self):
        browser = FakeBrowser()
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "has_li_at_cookie", return_value=False):
            response = self.client.post("/fill-field", json={
                "field": "email",
                "value": "test@example.com",
                "email": "test@example.com",
                "password": "pwd",
                "action": "fill_email",
            })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(browser.email.value, "test@example.com")
        self.assertTrue(response.get_json()["typedEmail"])

    def test_click_login_rejects_missing_credentials_without_clicking(self):
        browser = FakeBrowser()
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser):
            response = self.client.post("/click-login", json={"action": "login"})

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json()["error"], "Missing email/password. Login not attempted.")
        self.assertFalse(browser.submit.clicked)

    def test_click_login_fills_credentials_before_clicking_submit(self):
        browser = FakeBrowser()
        with mock.patch.object(self.helper, "ensure_driver", return_value=browser), \
             mock.patch.object(self.helper, "_detect_status", return_value="LOGIN_SUCCESS"), \
             mock.patch.object(self.helper, "has_li_at_cookie", return_value=False):
            response = self.client.post("/click-login", json={
                "email": "test@example.com",
                "password": "pwd",
                "action": "login",
            })

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertTrue(payload["typedEmail"])
        self.assertTrue(payload["typedPassword"])
        self.assertTrue(payload["submitClicked"])
        self.assertEqual(browser.email.value, "test@example.com")
        self.assertEqual(browser.password.value, "pwd")
        self.assertTrue(browser.submit.clicked)

    def test_ensure_driver_forces_manual_login_visible_chrome(self):
        browser = FakeBrowser()
        self.helper.driver = None

        with mock.patch.dict(os.environ, {
            "HEADLESS": "true",
            "PIPELINE_CHROME_HEADLESS": "true",
            "RENDER": "true",
        }, clear=False), \
             mock.patch.object(self.helper, "createChromeSession", return_value=(object(), browser, object(), object())) as create_session:
            result = self.helper.ensure_driver()

        self.assertIs(result, browser)
        create_session.assert_called_once_with(force_stable=True, force_headless=False)
        self.assertEqual(os.environ["HEADLESS"], "false")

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
