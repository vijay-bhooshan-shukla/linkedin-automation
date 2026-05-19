from __future__ import annotations

import os
import sys
import threading
import time
import traceback
from pathlib import Path

from flask import Flask, jsonify, request, send_file

# Enforce same browser profile directory globally
os.environ["BROWSER_PROFILE_DIR"] = "/tmp/chrome-profile"
os.environ.setdefault("HEADLESS", "true")

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
LINKEDIN_ROOT = WORKSPACE_ROOT / "linkdin_automation"
if str(LINKEDIN_ROOT) not in sys.path:
    sys.path.append(str(LINKEDIN_ROOT))

from selenium.webdriver.common.by import By  # noqa: E402

from modules.open_chrome import createChromeSession  # noqa: E402
import runAiBot  # noqa: E402

app = Flask(__name__)
driver_lock = threading.RLock()
driver = None
options = None
actions = None
wait = None

login_in_progress = False
last_submit_failed = False


def screenshot_path() -> Path:
    profile_dir = Path(os.environ.get("BROWSER_PROFILE_DIR", "/tmp/chrome-profile"))
    profile_dir.mkdir(parents=True, exist_ok=True)
    return profile_dir / "login_screenshot.png"


def _driver_is_alive() -> bool:
    global driver, options, actions, wait
    if driver is None and getattr(runAiBot, "driver", None) is not None:
        try:
            _ = runAiBot.driver.current_url
            driver = runAiBot.driver
            options = getattr(runAiBot, "options", None)
            actions = getattr(runAiBot, "actions", None)
            wait = getattr(runAiBot, "wait", None)
        except Exception:
            pass

    if driver is None:
        return False
    try:
        _ = driver.current_url
        return True
    except Exception:
        return False


def _bind_run_ai_bot() -> None:
    runAiBot.driver = driver
    runAiBot.options = options
    runAiBot.actions = actions
    runAiBot.wait = wait


def ensure_driver():
    global driver, options, actions, wait
    with driver_lock:
        if _driver_is_alive():
            _bind_run_ai_bot()
            return driver

        print("MANUAL_LOGIN_BROWSER_STARTING", flush=True)
        created_options, created_driver, created_actions, created_wait = createChromeSession(force_stable=True)
        options = created_options
        driver = created_driver
        actions = created_actions
        wait = created_wait
        _bind_run_ai_bot()
        print("MANUAL_LOGIN_BROWSER_READY", flush=True)
        return driver


def release_driver() -> None:
    global driver, options, actions, wait
    with driver_lock:
        if driver is not None:
            try:
                driver.quit()
            except Exception:
                pass
        driver = None
        options = None
        actions = None
        wait = None


def save_screenshot() -> str:
    browser = ensure_driver()
    path = screenshot_path()
    browser.save_screenshot(str(path))
    print(f"SCREENSHOT_UPDATED path={path}", flush=True)
    return str(path)


def log_milestone_and_screenshot(milestone: str):
    print(milestone, flush=True)
    try:
        save_screenshot()
    except Exception as e:
        print(f"Failed to save screenshot at {milestone}: {e}", flush=True)


def current_state() -> dict[str, object]:
    global login_in_progress, last_submit_failed
    browser = ensure_driver()
    _bind_run_ai_bot()
    current_url = browser.current_url or ""
    page_title = browser.title or ""
    lowered_url = current_url.lower()
    challenge_required = any(marker in lowered_url for marker in ("/checkpoint", "/challenge", "/captcha"))

    try:
        logged_in = bool(runAiBot.is_logged_in_LN())
    except Exception:
        logged_in = False

    if logged_in:
        status = "LOGIN_SUCCESS"
        last_submit_failed = False
    elif login_in_progress:
        status = "LOGIN_IN_PROGRESS"
    elif challenge_required:
        status = "LOGIN_CHALLENGE_REQUIRED"
    elif last_submit_failed:
        status = "LOGIN_FAILED"
    else:
        status = "LOGIN_REQUIRED"

    return {
        "status": status,
        "currentUrl": current_url,
        "pageTitle": page_title,
        "loginRequired": status != "LOGIN_SUCCESS",
        "challengeRequired": challenge_required,
        "screenshotUrl": f"/api/linkedin-login/screenshot?t={int(time.time() * 1000)}",
    }


def state_with_screenshot() -> dict[str, object]:
    path = save_screenshot()
    state = current_state()
    state["screenshotPath"] = path
    return state


@app.route("/", methods=["GET", "HEAD"])
def root():
    if request.method == "HEAD":
        return "", 200
    return jsonify({
        "ok": True,
        "service": "manual_linkedin_login",
        "status": "running"
    })


@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "ok": True
    })


@app.route("/status", methods=["GET"])
def status_endpoint():
    try:
        return jsonify(current_state())
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


@app.route("/start", methods=["POST"])
def start_login():
    try:
        browser = ensure_driver()
        _bind_run_ai_bot()
        log_milestone_and_screenshot("LOGIN_PAGE_OPENED")
        
        current_url = (browser.current_url or "").lower()
        login_surface_visible = any(
            marker in current_url
            for marker in ("/login", "/uas/login", "/checkpoint", "/challenge", "/captcha")
        )
        if "linkedin.com" not in current_url or not login_surface_visible:
            browser.get("https://www.linkedin.com/login")
            time.sleep(2)
            log_milestone_and_screenshot("LOGIN_PAGE_LOADED")
            
        return jsonify(state_with_screenshot())
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


@app.route("/submit", methods=["POST"])
@app.route("/submit-login", methods=["POST"])
def submit_login():
    global login_in_progress, last_submit_failed
    print("SUBMIT_LOGIN_RECEIVED", flush=True)

    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "").strip()
    runId = str(payload.get("runId") or "").strip()

    if not username or not password:
        return jsonify({"ok": False, "error": "username and password are required"}), 400

    login_in_progress = True
    last_submit_failed = False

    try:
        browser = ensure_driver()
        _bind_run_ai_bot()
        print("ACTIVE_DRIVER_FOUND", flush=True)

        current_url = (browser.current_url or "").lower()
        login_surface_visible = any(
            marker in current_url
            for marker in ("/login", "/uas/login", "/checkpoint", "/challenge", "/captcha")
        )
        if "linkedin.com" not in current_url or not login_surface_visible:
            browser.get("https://www.linkedin.com/login")
            time.sleep(2)

        # 1. Find email field
        email_selectors = [
            (By.CSS_SELECTOR, 'input[name="session_key"]'),
            (By.CSS_SELECTOR, 'input#username'),
            (By.CSS_SELECTOR, 'input[name="username"]'),
            (By.CSS_SELECTOR, 'input[type="email"]'),
            (By.ID, "username"),
            (By.NAME, "session_key"),
        ]
        email_field = None
        for by, sel in email_selectors:
            try:
                el = browser.find_element(by, sel)
                if el.is_displayed() and el.is_enabled():
                    email_field = el
                    break
            except Exception:
                continue

        if not email_field:
            html_snippet = ""
            try:
                html_snippet = browser.page_source[:5000]
            except Exception:
                pass
            login_in_progress = False
            return jsonify({
                "ok": False,
                "error": "EMAIL_FIELD_NOT_FOUND",
                "currentUrl": browser.current_url,
                "pageTitle": browser.title,
                "htmlSnippet": html_snippet
            }), 400

        print("EMAIL_SELECTOR_FOUND", flush=True)

        # Type username
        try:
            email_field.clear()
        except Exception:
            pass
        try:
            email_field.send_keys(username)
        except Exception:
            # Fallback JS typing
            browser.execute_script(
                "arguments[0].value = arguments[1]; arguments[0].dispatchEvent(new Event('input', {bubbles:true})); arguments[0].dispatchEvent(new Event('change', {bubbles:true}));",
                email_field,
                username
            )
        print("EMAIL_TYPED", flush=True)
        log_milestone_and_screenshot("SCREENSHOT_AFTER_EMAIL")

        # 2. Find password field
        password_selectors = [
            (By.CSS_SELECTOR, 'input[name="session_password"]'),
            (By.CSS_SELECTOR, 'input#password'),
            (By.CSS_SELECTOR, 'input[name="password"]'),
            (By.CSS_SELECTOR, 'input[type="password"]'),
            (By.ID, "password"),
            (By.NAME, "session_password"),
        ]
        password_field = None
        for by, sel in password_selectors:
            try:
                el = browser.find_element(by, sel)
                if el.is_displayed() and el.is_enabled():
                    password_field = el
                    break
            except Exception:
                continue

        if not password_field:
            html_snippet = ""
            try:
                html_snippet = browser.page_source[:5000]
            except Exception:
                pass
            login_in_progress = False
            return jsonify({
                "ok": False,
                "error": "PASSWORD_FIELD_NOT_FOUND",
                "currentUrl": browser.current_url,
                "pageTitle": browser.title,
                "htmlSnippet": html_snippet
            }), 400

        print("PASSWORD_SELECTOR_FOUND", flush=True)

        # Type password
        try:
            password_field.clear()
        except Exception:
            pass
        try:
            password_field.send_keys(password)
        except Exception:
            # Fallback JS typing
            browser.execute_script(
                "arguments[0].value = arguments[1]; arguments[0].dispatchEvent(new Event('input', {bubbles:true})); arguments[0].dispatchEvent(new Event('change', {bubbles:true}));",
                password_field,
                password
            )
        print("PASSWORD_TYPED", flush=True)
        log_milestone_and_screenshot("SCREENSHOT_AFTER_PASSWORD")

        # 3. Find signin button
        submit_selectors = [
            (By.CSS_SELECTOR, 'button[type="submit"]'),
            (By.CSS_SELECTOR, 'button[data-litms-control-urn*="login-submit"]'),
            (By.CSS_SELECTOR, 'button.sign-in-form__submit-btn'),
            (By.XPATH, '//button[@type="submit"]'),
        ]
        submit_button = None
        for by, sel in submit_selectors:
            try:
                el = browser.find_element(by, sel)
                if el.is_displayed() and el.is_enabled():
                    submit_button = el
                    break
            except Exception:
                continue

        if not submit_button:
            html_snippet = ""
            try:
                html_snippet = browser.page_source[:5000]
            except Exception:
                pass
            login_in_progress = False
            return jsonify({
                "ok": False,
                "error": "SUBMIT_BUTTON_NOT_FOUND",
                "currentUrl": browser.current_url,
                "pageTitle": browser.title,
                "htmlSnippet": html_snippet
            }), 400

        print("SIGNIN_BUTTON_FOUND", flush=True)

        # Click Sign in
        try:
            submit_button.click()
        except Exception:
            # Fallback JS click
            browser.execute_script("arguments[0].click();", submit_button)
        print("SIGNIN_CLICKED", flush=True)
        time.sleep(3)
        log_milestone_and_screenshot("SCREENSHOT_AFTER_SUBMIT")

        login_in_progress = False
        screenshot_url = f"/api/linkedin-login/screenshot?runId={runId}&t={int(time.time() * 1000)}"
        return jsonify({
            "ok": True,
            "status": "LOGIN_SUBMITTED",
            "currentUrl": browser.current_url,
            "pageTitle": browser.title,
            "screenshotUrl": screenshot_url
        })

    except Exception as error:
        traceback.print_exc()
        login_in_progress = False
        last_submit_failed = True
        return jsonify({
            "ok": False,
            "error": str(error),
            "currentUrl": getattr(browser, "current_url", "N/A"),
            "pageTitle": getattr(browser, "page_title", "N/A"),
        }), 500


@app.route("/check", methods=["POST"])
@app.route("/check-login", methods=["POST"])
def check_login():
    payload = request.get_json(silent=True) or {}
    release_on_success = bool(payload.get("releaseOnSuccess"))
    try:
        state = state_with_screenshot()
        if state.get("status") == "LOGIN_SUCCESS":
            log_milestone_and_screenshot("LOGIN_SUCCESS")
            log_milestone_and_screenshot("CONTINUING_JOB_APPLY")
            if release_on_success:
                release_driver()
        return jsonify(state)
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


@app.route("/screenshot", methods=["GET"])
def screenshot():
    try:
        path = save_screenshot()
        print("LOGIN_SCREENSHOT_SERVED", flush=True)
        return send_file(path, mimetype="image/png", max_age=0)
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


@app.route("/cancel", methods=["POST"])
def cancel_login():
    release_driver()
    return jsonify({"status": "CANCELLED"})


import socket
import urllib.request
import json
import signal
import atexit


def is_helper_running(port: int) -> bool:
    try:
        url = f"http://127.0.0.1:{port}/status"
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=1.0) as response:
            if response.status == 200:
                try:
                    data = json.loads(response.read().decode('utf-8'))
                    return isinstance(data, dict)
                except Exception:
                    return True
            return True
    except Exception:
        # Check TCP socket just in case it is active but not responding properly
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.settimeout(0.5)
                s.connect(("127.0.0.1", port))
                return True
        except Exception:
            return False


def main() -> None:
    port = int(os.environ.get("LINKEDIN_LOGIN_HELPER_PORT", "8765"))
    if is_helper_running(port):
        print("MANUAL_LOGIN_HELPER_REUSED", flush=True)
        return

    print("MANUAL_LOGIN_HELPER_STARTED_ON_BOOT", flush=True)

    # Register cleanup
    def cleanup():
        print("MANUAL_LOGIN_HELPER_SHUTTING_DOWN", flush=True)
        try:
            release_driver()
        except Exception:
            pass

    atexit.register(cleanup)

    def sig_handler(signum, frame):
        sys.exit(0)

    signal.signal(signal.SIGTERM, sig_handler)
    signal.signal(signal.SIGINT, sig_handler)

    app.run(host="127.0.0.1", port=port, threaded=True)


if __name__ == "__main__":
    main()
