from __future__ import annotations

import os
import sys
import threading
import time
import traceback
from pathlib import Path

from flask import Flask, jsonify, request, send_file

# Keep the browser profile consistent with deployment/local configuration.
def _get_chrome_profile_dir() -> str:
    # Prioritize /app/data on Render/Linux environments for persistent sessions
    is_render = (os.name == 'posix' and os.path.exists("/app")) or os.environ.get("RENDER") == "true"
    env_dir = os.environ.get("BROWSER_PROFILE_DIR", "").strip()
    
    if is_render:
        render_path = "/app/data/chrome/linkedin-profile"
        print(f"[Flask Helper] Render environment detected. Using profile: {render_path}", flush=True)
        try:
            os.makedirs(render_path, exist_ok=True)
            return render_path
        except Exception as e:
            print(f"[Flask Helper] ERROR creating {render_path}: {e}", flush=True)

    if env_dir and env_dir != "/tmp/chrome-profile":
        print(f"[Flask Helper] Using BROWSER_PROFILE_DIR from env: {env_dir}", flush=True)
        return env_dir

    # Default fallback
    fallback = "/app/data/chrome/linkedin-profile" if is_render else "/tmp/chrome-profile"
    print(f"[Flask Helper] Defaulting profile to: {fallback}", flush=True)
    try:
        os.makedirs(fallback, exist_ok=True)
    except Exception:
        pass
    return fallback

os.environ["BROWSER_PROFILE_DIR"] = _get_chrome_profile_dir()
os.environ["PIPELINE_BROWSER_PROFILE_DIR"] = os.environ["BROWSER_PROFILE_DIR"]
os.environ.setdefault("HEADLESS", "true")

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
LINKEDIN_ROOT = WORKSPACE_ROOT / "linkdin_automation"
if str(LINKEDIN_ROOT) not in sys.path:
    sys.path.append(str(LINKEDIN_ROOT))

from selenium.webdriver.common.by import By  # noqa: E402

from modules.open_chrome import createChromeSession  # noqa: E402
import runAiBot  # noqa: E402
from runAiBot import (  # noqa: E402
    fill_login_input,
    find_first_visible_login_element,
    submit_linkedin_login_form,
    fill_verification_code,
    submit_verification_code,
)

app = Flask(__name__)

@app.before_request
def log_request_info():
    # Log Next.js route called
    print(f"[Flask Helper] Request received: {request.method} {request.path}", flush=True)

@app.after_request
def log_response_info(response):
    try:
        # Avoid reading large binary data
        if response.content_type and "image" in response.content_type:
            body_preview = "<image binary data>"
        else:
            body_preview = response.get_data(as_text=True)[:500]
    except Exception:
        body_preview = "binary/non-text"
    
    # Log response status and body preview
    print(f"[Flask Helper] Response status: {response.status}", flush=True)
    print(f"[Flask Helper] Response content-type: {response.content_type}", flush=True)
    print(f"[Flask Helper] Response body preview: {body_preview}", flush=True)
    return response

driver_lock = threading.RLock()
driver = None
options = None
actions = None
wait = None

login_in_progress = False
login_submitted = False
submitted_at = 0.0
last_submit_failed = False

code_submitted = False
code_submitted_at = 0.0
last_code_failed = False
last_code_field_not_found = False
last_code_submit_failed = False

last_action_started_at = 0.0
last_error_msg = ""


login_telemetry = {
    "typedEmail": False,
    "typedPassword": False,
    "currentUrl": "N/A",
    "pageTitle": "N/A",
    "loginFormDetected": False,
    "submitClicked": False,
    "challengeDetected": False,
    "authCookiesDetected": False,
    "finalStatus": "LOGIN_REQUIRED",
    "lastAction": "None",
    "submitButtonFound": False,
    "submitAttemptMethod": "None",
    "submitTriggered": False,
    "urlChangedAfterSubmit": False
}


def has_li_at_cookie(browser) -> bool:
    try:
        return bool(browser.get_cookie("li_at"))
    except Exception:
        return False



def screenshot_path() -> Path:
    # Use persistent /app/data/debug on Render or fallback to local WORKSPACE_ROOT/data/debug
    is_render = (os.name == 'posix' and os.path.exists("/app")) or os.environ.get("RENDER") == "true"
    if is_render:
        debug_dir = Path("/app/data/debug")
    else:
        debug_dir = WORKSPACE_ROOT / "data" / "debug"
    
    debug_dir.mkdir(parents=True, exist_ok=True)
    target = debug_dir / "login_screenshot.png"
    return target


def _driver_is_alive() -> bool:
    global driver, options, actions, wait
    if driver is None and getattr(runAiBot, "driver", None) is not None:
        try:
            _ = runAiBot.driver.window_handles
            driver = runAiBot.driver
            options = getattr(runAiBot, "options", None)
            actions = getattr(runAiBot, "actions", None)
            wait = getattr(runAiBot, "wait", None)
        except Exception:
            pass

    if driver is None:
        return False
    try:
        # A window_handles query is much less likely to block or fail on alerts
        _ = driver.window_handles
        return True
    except Exception:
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
    with driver_lock:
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


def is_challenge_page(browser) -> bool:
    try:
        url = (browser.current_url or "").lower()
        title = (browser.title or "").lower()
        
        # Automatic challenge detection (Requirement 4)
        if "checkpoint/challenge" in url:
            return True
            
        body_text = ""
        try:
            body_el = browser.find_element(By.TAG_NAME, "body")
            body_text = (body_el.text or "").lower()
        except Exception:
            pass

        if "enter code" in body_text or "security verification" in body_text or "verification code" in body_text:
            return True

        # Check URL and title first for quick match
        direct_markers = [
            "checkpoint/challenge",
            "checkpoint",
            "challenge",
            "captcha",
            "security verification",
            "enter code",
            "pin",
            "verification code",
            "two step verification",
            "two-step",
            "email verification",
            "email-verification"
        ]
        if any(marker in url or marker in title for marker in direct_markers):
            return True

        # Fallback check page text
        body_text = ""
        try:
            body_el = browser.find_element(By.TAG_NAME, "body")
            body_text = (body_el.text or "").lower()
        except Exception:
            pass

        page_markers = [
            "enter verification code",
            "security verification",
            "verification code",
            "two-step verification",
            "confirm your identity",
            "quick security check",
            "we sent a code to",
            "verification pin",
            "security challenge",
            "two step verification"
        ]
        if any(marker in body_text for marker in page_markers):
            return True
    except Exception:
        pass
    return False


def current_state() -> dict[str, object]:
    global login_in_progress, login_submitted, submitted_at, last_submit_failed
    global code_submitted, code_submitted_at, last_code_failed, last_code_field_not_found, last_code_submit_failed
    global last_action_started_at, last_error_msg
    global login_telemetry
    with driver_lock:
        browser = ensure_driver()
        _bind_run_ai_bot()
        current_url = browser.current_url or ""
        page_title = browser.title or ""
        challenge_required = is_challenge_page(browser)

        # Update URL and Title telemetry
        login_telemetry["currentUrl"] = current_url
        login_telemetry["pageTitle"] = page_title

        # Check DOM values to update telemetry
        typed_email_detected = False
        typed_password_detected = False
        login_form_detected = False
        try:
            inputs = browser.find_elements(By.TAG_NAME, "input")
            email_input = None
            pass_input = None
            for inp in inputs:
                try:
                    name = (inp.get_attribute("name") or "").lower()
                    inp_id = (inp.get_attribute("id") or "").lower()
                    inp_type = (inp.get_attribute("type") or "").lower()
                    placeholder = (inp.get_attribute("placeholder") or "").lower()
                    
                    if inp_id == "username" or name == "session_key" or "email" in placeholder or "phone" in placeholder or inp_type == "email":
                        email_input = inp
                    elif inp_id == "password" or name == "session_password" or inp_type == "password":
                        pass_input = inp
                except Exception:
                    pass
            
            if email_input:
                login_form_detected = True
                val = email_input.get_attribute("value")
                if val and len(val.strip()) > 0:
                    typed_email_detected = True
            if pass_input:
                login_form_detected = True
                val = pass_input.get_attribute("value")
                if val and len(val.strip()) > 0:
                    typed_password_detected = True
        except Exception:
            pass

        if typed_email_detected:
            login_telemetry["typedEmail"] = True
        if typed_password_detected:
            login_telemetry["typedPassword"] = True
        if login_form_detected:
            login_telemetry["loginFormDetected"] = True
        if challenge_required:
            login_telemetry["challengeDetected"] = True

        # Automatic success detection (Requirement 3)
        cookies_exist = has_li_at_cookie(browser)
        url_success = any(marker in current_url.lower() for marker in ["/feed", "/jobs", "/mynetwork", "/in/"])
        
        if cookies_exist:
            login_telemetry["authCookiesDetected"] = True

        if url_success or cookies_exist:
            logged_in = True
        else:
            try:
                logged_in = bool(runAiBot.is_logged_in_LN())
            except Exception:
                logged_in = False

        if login_in_progress and (time.time() - last_action_started_at > 30.0):
            login_in_progress = False
            status = "LOGIN_TIMEOUT"
            last_submit_failed = True
            last_error_msg = "Credentials login attempt timed out (longer than 30 seconds)."
        elif logged_in:
            status = "LOGIN_SUCCESS"
            last_submit_failed = False
            login_submitted = False
            code_submitted = False
            last_code_failed = False
            last_code_field_not_found = False
            last_code_submit_failed = False
        elif login_in_progress:
            status = "LOGIN_IN_PROGRESS"
        elif last_code_field_not_found:
            status = "CODE_FIELD_NOT_FOUND"
        elif last_code_submit_failed:
            status = "CODE_SUBMIT_FAILED"
        elif last_code_failed:
            status = "CODE_INVALID"
        elif code_submitted:
            # Check for invalid code error on page to fail fast
            has_error = False
            error_selectors = [
                ".form__label--error",
                "#error-for-pin",
                "#error-for-verification_code",
                "[role='alert']",
                ".error-message",
                "div.alert.error"
            ]
            for err_sel in error_selectors:
                try:
                    err_el = browser.find_element(By.CSS_SELECTOR, err_sel)
                    if err_el.is_displayed() and err_el.text.strip():
                        has_error = True
                        break
                except Exception:
                    pass

            if has_error:
                status = "CODE_INVALID"
                last_code_failed = True
                code_submitted = False
            elif time.time() - code_submitted_at > 20.0:
                # Timeout
                status = "CODE_INVALID"
                last_code_failed = True
                code_submitted = False
            else:
                status = "CODE_SUBMITTED"
        elif challenge_required:
            status = "LOGIN_CHALLENGE_REQUIRED"
            login_submitted = False
        elif last_submit_failed:
            status = "LOGIN_FAILED"
            login_submitted = False
        elif login_submitted:
            # Check for error elements on the page to fail fast
            has_error = False
            for err_sel in ["#error-for-username", "#error-for-password", "div.alert.error", "[role='alert']", ".form__label--error"]:
                try:
                    err_el = browser.find_element(By.CSS_SELECTOR, err_sel)
                    if err_el.is_displayed() and err_el.text.strip():
                        has_error = True
                        break
                except Exception:
                    pass
            
            if has_error:
                status = "LOGIN_FAILED"
                last_submit_failed = True
                login_submitted = False
            elif time.time() - submitted_at > 20.0:
                # Timeout submission, assume failed
                status = "LOGIN_FAILED"
                last_submit_failed = True
                login_submitted = False
            else:
                status = "LOGIN_SUBMITTED"
        else:
            status = "LOGIN_REQUIRED"

        # Log milestones to console if they are triggered
        if status == "LOGIN_SUCCESS":
            print("LOGIN_SUCCESS", flush=True)
            print("CONTINUING_JOB_APPLY", flush=True)
        elif status == "LOGIN_REQUIRED":
            print("LOGIN_REQUIRED", flush=True)
        elif status == "LOGIN_CHALLENGE_REQUIRED":
            print("LOGIN_CHALLENGE_REQUIRED", flush=True)
            print("challenge detected", flush=True)

        login_telemetry["finalStatus"] = status

        return {
            "ok": True,
            "status": status,
            "currentUrl": current_url,
            "pageTitle": page_title,
            "loginRequired": status != "LOGIN_SUCCESS",
            "challengeRequired": challenge_required,
            "screenshotUrl": f"/api/linkedin-login/screenshot?t={int(time.time() * 1000)}",
            "lastError": last_error_msg,
            "driverAlive": _driver_is_alive(),
            
            # Telemetry fields
            "typedEmail": login_telemetry.get("typedEmail", False),
            "typedPassword": login_telemetry.get("typedPassword", False),
            "loginFormDetected": login_telemetry.get("loginFormDetected", False),
            "submitClicked": login_telemetry.get("submitClicked", False),
            "challengeDetected": login_telemetry.get("challengeDetected", False),
            "authCookiesDetected": cookies_exist,
            "lastLoginAction": login_telemetry.get("lastAction", "None")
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
        with driver_lock:
            return jsonify(current_state())
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


@app.route("/validate-session", methods=["GET"])
def validate_session():
    try:
        with driver_lock:
            if not _driver_is_alive():
                return jsonify({"authenticated": False, "cookiesExist": False, "error": "Driver is not alive"})
                
            browser = ensure_driver()
            _bind_run_ai_bot()
            
            cookies_exist = has_li_at_cookie(browser)
            
            original_url = browser.current_url
            try:
                browser.get("https://www.linkedin.com/jobs/")
                time.sleep(2)
                current_url = browser.current_url or ""
                authenticated = "linkedin.com/jobs" in current_url and "login" not in current_url and "signup" not in current_url
                
                if not authenticated and original_url:
                    browser.get(original_url)
            except Exception:
                authenticated = False
                
            return jsonify({
                "authenticated": authenticated,
                "cookiesExist": cookies_exist,
                "currentUrl": browser.current_url,
                "pageTitle": browser.title
            })
    except Exception as error:
        traceback.print_exc()
        return jsonify({"authenticated": False, "cookiesExist": False, "error": str(error)}), 500


@app.route("/start", methods=["POST"])
def start_login():
    try:
        with driver_lock:
            browser = ensure_driver()
            _bind_run_ai_bot()
            log_milestone_and_screenshot("LOGIN_PAGE_OPENED")
            log_milestone_and_screenshot("MANUAL_LOGIN_MODAL_TRIGGERED")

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


def save_failure_debug_artifacts(browser, typing_res, btn_text, final_status):
    global last_error_msg
    try:
        debug_dir = Path("/app/data/debug")
        debug_dir.mkdir(parents=True, exist_ok=True)
    except Exception:
        debug_dir = Path("debug_logs")
        debug_dir.mkdir(parents=True, exist_ok=True)
        
    try:
        # Save screenshot
        if hasattr(browser, "save_screenshot"):
            browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
        
        # Save page source
        with open(debug_dir / "linkedin-login-failure.html", "w", encoding="utf-8") as f:
            f.write(browser.page_source or "")
            
        # Get input elements metadata
        inputs_meta = []
        try:
            inputs_meta = browser.execute_script("""
                return Array.from(document.querySelectorAll("input")).map(i => ({
                    type: i.type,
                    id: i.id,
                    name: i.name,
                    placeholder: i.placeholder,
                    autocomplete: i.autocomplete,
                    aria: i.getAttribute("aria-label"),
                    visible: (i.getBoundingClientRect().width > 0 && i.getBoundingClientRect().height > 0)
                }));
            """) or []
        except Exception:
            pass

        # Save JSON
        import json
        debug_json = {
            "current_url": browser.current_url or "",
            "title": browser.title or "",
            "driver_id": id(browser),
            "input_count": len(inputs_meta),
            "all_input_metadata": inputs_meta,
            "typing_result": typing_res,
            "submit_button_text": btn_text,
            "final_status": final_status
        }
        with open(debug_dir / "linkedin-login-debug.json", "w", encoding="utf-8") as f:
            json.dump(debug_json, f, indent=2)
            
        print(f"Debug artifacts saved to {debug_dir}", flush=True)
    except Exception as e:
        print(f"Error saving failure debug artifacts: {e}", flush=True)


@app.route("/submit", methods=["POST"])
@app.route("/submit-login", methods=["POST"])
@app.route("/api/linkedin-login/credentials", methods=["POST"])
def submit_login():
    global login_in_progress, login_submitted, submitted_at, last_submit_failed
    global last_action_started_at, last_error_msg
    global login_telemetry
    print("SUBMIT_LOGIN_RECEIVED", flush=True)
    print("LOGIN_SUBMIT_CLICKED", flush=True)

    # Reset telemetry for new login attempt
    login_telemetry = {
        "typedEmail": False,
        "typedPassword": False,
        "currentUrl": "N/A",
        "pageTitle": "N/A",
        "loginFormDetected": False,
        "submitClicked": False,
        "challengeDetected": False,
        "authCookiesDetected": False,
        "finalStatus": "LOGIN_IN_PROGRESS",
        "lastAction": "Starting credential login submission"
    }

    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username") or payload.get("email") or "").strip()
    password = str(payload.get("password") or "").strip()
    runId = str(payload.get("runId") or "").strip()

    if not username or not password:
        return jsonify({"ok": False, "error": "email/username and password are required"}), 400

    login_in_progress = True
    login_submitted = False
    last_submit_failed = False
    last_action_started_at = time.time()

    browser = None
    try:
        with driver_lock:
            browser = ensure_driver()
            _bind_run_ai_bot()
            print("ACTIVE_DRIVER_FOUND", flush=True)

            try:
                browser.switch_to.default_content()
            except Exception:
                pass

            max_attempts = 2
            typing_res = {}
            btn_text = "N/A"
            success_submission = False

            for attempt in range(max_attempts):
                try:
                    curr_url = browser.current_url or ""
                except Exception:
                    curr_url = "N/A"
                print(f"current_url before typing: {curr_url}", flush=True)

                is_social_page = (
                    "login.live.com" in curr_url.lower() or
                    "microsoftonline.com" in curr_url.lower() or
                    "accounts.google.com" in curr_url.lower() or
                    "appleid.apple.com" in curr_url.lower()
                )
                print(f"social login page detected: {str(is_social_page).lower()}", flush=True)

                if is_social_page or "linkedin.com" not in curr_url.lower():
                    print(f"Redirecting back to LinkedIn login. Attempt {attempt + 1}", flush=True)
                    browser.get("https://www.linkedin.com/login/")
                    time.sleep(3)
                    try:
                        curr_url = browser.current_url or ""
                    except Exception:
                        curr_url = "N/A"

                try:
                    browser.execute_script("return document.readyState;")
                except Exception:
                    pass

                typing_js = """
                    const emailValue = arguments[0];
                    const passwordValue = arguments[1];

                    function visible(el) {
                      if (!el) return false;
                      const r = el.getBoundingClientRect();
                      const s = window.getComputedStyle(el);
                      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
                    }

                    const inputs = Array.from(document.querySelectorAll("input"));
                    const emailInput =
                      document.querySelector("#username") ||
                      document.querySelector('input[name="session_key"]') ||
                      document.querySelector('input[autocomplete="username"]') ||
                      inputs.find(i => visible(i) && /email|phone/i.test(i.placeholder || "")) ||
                      inputs.find(i => visible(i) && /email|phone/i.test(i.getAttribute("aria-label") || "")) ||
                      inputs.find(i => visible(i) && (i.type === "text" || i.type === "email"));

                    const passwordInput =
                      document.querySelector("#password") ||
                      document.querySelector('input[name="session_password"]') ||
                      document.querySelector('input[autocomplete="current-password"]') ||
                      inputs.find(i => visible(i) && i.type === "password");

                    function setNativeValue(el, value) {
                      el.scrollIntoView({ block: "center" });
                      el.focus();
                      const proto = Object.getPrototypeOf(el);
                      const desc = Object.getOwnPropertyDescriptor(proto, "value");
                      if (desc && desc.set) desc.set.call(el, value);
                      else el.value = value;
                      el.dispatchEvent(new Event("input", { bubbles: true }));
                      el.dispatchEvent(new Event("change", { bubbles: true }));
                      el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
                      el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
                    }

                    if (!emailInput) {
                      return {
                        ok: false,
                        error: "EMAIL_FIELD_NOT_FOUND",
                        inputCount: inputs.length,
                        inputs: inputs.map(i => ({
                          type: i.type,
                          id: i.id,
                          name: i.name,
                          placeholder: i.placeholder,
                          autocomplete: i.autocomplete,
                          aria: i.getAttribute("aria-label"),
                          visible: visible(i)
                        }))
                      };
                    }

                    if (!passwordInput) {
                      return {
                        ok: false,
                        error: "PASSWORD_FIELD_NOT_FOUND",
                        inputCount: inputs.length
                      };
                    }

                    setNativeValue(emailInput, emailValue);
                    setNativeValue(passwordInput, passwordValue);

                    return {
                      ok: true,
                      typedEmail: emailInput.value === emailValue,
                      typedPassword: passwordInput.value.length > 0,
                      emailValue: emailInput.value,
                      passwordLength: passwordInput.value.length,
                      inputCount: inputs.length
                    };
                """

                try:
                    typing_res = browser.execute_script(typing_js, username, password) or {}
                except Exception as e:
                    print(f"JS typing execution error: {e}", flush=True)
                    typing_res = {"ok": False, "error": f"JS_EXECUTION_ERROR: {str(e)}"}

                print(f"JS typing result: {typing_res}", flush=True)

                if not typing_res.get("ok"):
                    err = typing_res.get("error", "UNKNOWN_ERROR")
                    if attempt == max_attempts - 1:
                        login_in_progress = False
                        last_submit_failed = True
                        last_error_msg = f"Typing credentials failed: {err}"
                        save_failure_debug_artifacts(browser, typing_res, "N/A", "LOGIN_FAILED")
                        return jsonify({
                            "ok": False,
                            "error": err,
                            "currentUrl": browser.current_url,
                            "pageTitle": browser.title,
                            "typingResult": typing_res
                        }), 400
                    else:
                        print(f"Typing failed on attempt {attempt + 1}: {err}. Retrying...", flush=True)
                        browser.get("https://www.linkedin.com/login/")
                        time.sleep(3)
                        continue

                typed_email_ok = typing_res.get("typedEmail")
                if typed_email_ok is None:
                    typed_email_ok = (typing_res.get("emailValue") == username)
                typed_password_ok = typing_res.get("typedPassword")
                if typed_password_ok is None:
                    typed_password_ok = (typing_res.get("passwordLength", 0) > 0)

                if typed_email_ok and typed_password_ok:
                    login_telemetry["typedEmail"] = True
                    login_telemetry["typedPassword"] = True
                    login_telemetry["loginFormDetected"] = True
                    login_telemetry["lastAction"] = f"Credentials typed on attempt {attempt + 1}"

                if not typed_email_ok or not typed_password_ok:
                    if attempt == max_attempts - 1:
                        login_in_progress = False
                        last_submit_failed = True
                        last_error_msg = "Credentials verified to be unset or incorrect in DOM after JS typing."
                        save_failure_debug_artifacts(browser, typing_res, "N/A", "FIELD_VALUE_NOT_SET")
                        return jsonify({
                            "ok": False,
                            "error": "FIELD_VALUE_NOT_SET",
                            "details": f"typedEmail: {typing_res.get('typedEmail')}, typedPassword: {typing_res.get('typedPassword')}"
                        }), 400
                    else:
                        print(f"Verification failed: FIELD_VALUE_NOT_SET on attempt {attempt + 1}. Retrying...", flush=True)
                        browser.get("https://www.linkedin.com/login/")
                        time.sleep(3)
                        continue

            from selenium.webdriver.common.keys import Keys
            from selenium.webdriver.common.action_chains import ActionChains

            success_submission = False
            btn_text = "N/A"
            final_status = "LOGIN_TIMEOUT"
            
            # 1. Before submit - Save screenshot and button HTML
            try:
                browser.save_screenshot(str(screenshot_path().parent / "before-submit.png"))
                btn_info = browser.execute_script("""
                    const emailInput = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                    const passInput = document.querySelector("#password") || document.querySelector('input[name="session_password"]');
                    const form = (emailInput ? emailInput.closest("form") : null) || (passInput ? passInput.closest("form") : null);
                    if (!form) return null;
                    const btn = form.querySelector('button[type="submit"]') || Array.from(form.querySelectorAll("button")).find(b => /sign in/i.test(b.innerText));
                    if (!btn) return null;
                    return {
                        outerHTML: btn.outerHTML,
                        text: btn.innerText || btn.textContent || btn.value,
                        ariaLabel: btn.getAttribute("aria-label"),
                        disabled: btn.disabled,
                        visible: (btn.getBoundingClientRect().width > 0 && btn.getBoundingClientRect().height > 0)
                    };
                """)
                if btn_info:
                    with open(screenshot_path().parent / "submit-button.html", "w", encoding="utf-8") as f:
                        f.write(btn_info.get("outerHTML", ""))
                    print(f"[Flask Helper] Submit button found: {btn_info}", flush=True)
                    login_telemetry["submitButtonFound"] = True
                    btn_text = btn_info.get("text", "N/A")
            except Exception as e:
                print(f"[Flask Helper] Error capturing pre-submit artifacts: {e}", flush=True)

            # Define methods to try
            methods = ["JS_CLICK", "MOUSE_EVENT", "REQUEST_SUBMIT", "FORM_SUBMIT", "SELENIUM_CLICK", "ENTER_KEY"]
            original_url = browser.current_url
            
            for method in methods:
                print(f"[Flask Helper] Attempting submission method: {method}", flush=True)
                login_telemetry["submitAttemptMethod"] = method
                
                try:
                    if method == "JS_CLICK":
                        browser.execute_script("""
                            const emailInput = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                            const passInput = document.querySelector("#password") || document.querySelector('input[name="session_password"]');
                            const form = (emailInput ? emailInput.closest("form") : null) || (passInput ? passInput.closest("form") : null);
                            const btn = form?.querySelector('button[type="submit"]') || Array.from(form?.querySelectorAll("button") || []).find(b => /sign in/i.test(b.innerText));
                            if (btn) btn.click();
                        """)
                    elif method == "MOUSE_EVENT":
                        browser.execute_script("""
                            const emailInput = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                            const passInput = document.querySelector("#password") || document.querySelector('input[name="session_password"]');
                            const form = (emailInput ? emailInput.closest("form") : null) || (passInput ? passInput.closest("form") : null);
                            const btn = form?.querySelector('button[type="submit"]') || Array.from(form?.querySelectorAll("button") || []).find(b => /sign in/i.test(b.innerText));
                            if (btn) btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
                        """)
                    elif method == "REQUEST_SUBMIT":
                        browser.execute_script("""
                            const emailInput = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                            const form = emailInput?.closest("form");
                            if (form && typeof form.requestSubmit === "function") form.requestSubmit();
                        """)
                    elif method == "FORM_SUBMIT":
                        browser.execute_script("""
                            const emailInput = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                            const form = emailInput?.closest("form");
                            if (form) form.submit();
                        """)
                    elif method == "SELENIUM_CLICK":
                        btn = None
                        try:
                            # Try to find button with Selenium
                            selectors = ["button[type='submit']", "button.btn__primary--large", "#login-submit"]
                            for sel in selectors:
                                try:
                                    btn = browser.find_element(By.CSS_SELECTOR, sel)
                                    if btn.is_displayed(): break
                                except: pass
                            
                            if not btn:
                                # Fallback find by text
                                btns = browser.find_elements(By.TAG_NAME, "button")
                                for b in btns:
                                    if "sign in" in b.text.lower():
                                        btn = b
                                        break
                            
                            if btn:
                                browser.execute_script("arguments[0].scrollIntoView({block:'center'})", btn)
                                ActionChains(browser).move_to_element(btn).click().perform()
                            else:
                                print("[Flask Helper] Selenium click failed: Button not found in DOM via Selenium", flush=True)
                                continue
                        except Exception as e:
                            print(f"[Flask Helper] Selenium click error: {e}", flush=True)
                            continue
                    elif method == "ENTER_KEY":
                        try:
                            pass_input = browser.find_element(By.ID, "password")
                        except:
                            try:
                                pass_input = browser.find_element(By.NAME, "session_password")
                            except:
                                pass_input = None
                        
                        if pass_input:
                            pass_input.send_keys(Keys.ENTER)
                        else:
                            print("[Flask Helper] Enter key failed: Password field not found", flush=True)
                            continue

                    login_telemetry["submitTriggered"] = True
                    
                    # Wait and check for transition
                    print(f"[Flask Helper] Method {method} triggered. Waiting 3s for transition...", flush=True)
                    time.sleep(3)
                    
                    curr_url = browser.current_url or ""
                    if curr_url != original_url:
                        login_telemetry["urlChangedAfterSubmit"] = True
                        print(f"[Flask Helper] URL changed: {original_url} -> {curr_url}", flush=True)
                    
                    # Check for immediate success or challenge
                    logged_in = False
                    try:
                        logged_in = bool(runAiBot.is_logged_in_LN())
                    except: pass
                    
                    if logged_in or any(marker in curr_url for marker in ["/feed", "/jobs", "/mynetwork", "/in/"]):
                        final_status = "LOGIN_SUCCESS"
                        success_submission = True
                        break
                    
                    if is_challenge_page(browser):
                        final_status = "LOGIN_CHALLENGE_REQUIRED"
                        success_submission = True
                        break
                    
                    # Check for error messages
                    has_credentials_error = False
                    for err_sel in ["#error-for-username", "#error-for-password", "div.alert.error", "[role='alert']", ".form__label--error"]:
                        try:
                            err_el = browser.find_element(By.CSS_SELECTOR, err_sel)
                            if err_el.is_displayed() and err_el.text.strip():
                                has_credentials_error = True
                                break
                        except: pass
                    
                    if has_credentials_error:
                        final_status = "LOGIN_FAILED"
                        success_submission = True
                        break

                except Exception as e:
                    print(f"[Flask Helper] Method {method} failed with error: {e}", flush=True)
            
            # If not already decided by loop break, wait up to 10 more seconds for slow redirect
            if not success_submission:
                print("[Flask Helper] All methods attempted. Waiting up to 10s more for slow transitions...", flush=True)
                start_wait = time.time()
                while time.time() - start_wait < 10.0:
                    curr_url = browser.current_url or ""
                    logged_in = False
                    try: logged_in = bool(runAiBot.is_logged_in_LN())
                    except: pass
                    
                    if logged_in or any(marker in curr_url for marker in ["/feed", "/jobs", "/mynetwork", "/in/"]):
                        final_status = "LOGIN_SUCCESS"
                        break
                    if is_challenge_page(browser):
                        final_status = "LOGIN_CHALLENGE_REQUIRED"
                        break
                    
                    has_err = False
                    for err_sel in ["#error-for-username", "#error-for-password", "div.alert.error", "[role='alert']", ".form__label--error"]:
                        try:
                            el = browser.find_element(By.CSS_SELECTOR, err_sel)
                            if el.is_displayed() and el.text.strip():
                                has_err = True; break
                        except: pass
                    if has_err:
                        final_status = "LOGIN_FAILED"
                        break
                    time.sleep(1)

            # Post-submit artifacts
            try:
                browser.save_screenshot(str(screenshot_path().parent / "after-submit.png"))
            except: pass

            print(f"actual status detected: {final_status}", flush=True)
            print(f"current URL after submit: {browser.current_url}", flush=True)

            login_in_progress = False
            login_submitted = (final_status == "LOGIN_SUCCESS" or final_status == "LOGIN_CHALLENGE_REQUIRED")
            submitted_at = time.time()

            if final_status == "LOGIN_SUCCESS":
                last_submit_failed = False
                last_error_msg = ""
            elif final_status == "LOGIN_FAILED":
                last_submit_failed = True
                last_error_msg = "Invalid credentials or login error displayed on page."
                save_failure_debug_artifacts(browser, typing_res, btn_text, final_status)
            elif final_status == "LOGIN_TIMEOUT":
                last_submit_failed = True
                last_error_msg = "Submission timed out (all methods exhausted without transition)."
                save_failure_debug_artifacts(browser, typing_res, btn_text, final_status)
            else:
                last_submit_failed = False
                last_error_msg = ""

            login_telemetry["finalStatus"] = final_status
            login_telemetry["lastAction"] = f"Login attempt completed with status: {final_status}"
            login_telemetry["authCookiesDetected"] = has_li_at_cookie(browser)

            state = current_state()
            state["status"] = final_status
            state["ok"] = True
            state["screenshotUrl"] = f"/api/linkedin-login/screenshot?runId={runId}&t={int(time.time() * 1000)}"
            return jsonify(state)

    except Exception as error:
        traceback.print_exc()
        login_in_progress = False
        last_submit_failed = True
        last_error_msg = f"Exception during submit login: {str(error)}"
        if browser:
            save_failure_debug_artifacts(browser, {}, "N/A", "ERROR")
        return jsonify({
            "ok": False,
            "error": str(error),
            "currentUrl": getattr(browser, "current_url", "N/A") if browser else "N/A",
            "pageTitle": getattr(browser, "title", "N/A") if browser else "N/A",
        }), 500


@app.route("/check", methods=["POST"])
@app.route("/check-login", methods=["POST"])
def check_login():
    payload = request.get_json(silent=True) or {}
    release_on_success = bool(payload.get("releaseOnSuccess"))
    try:
        with driver_lock:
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


@app.route("/submit-code", methods=["POST"])
@app.route("/api/linkedin-login/submit-code", methods=["POST"])
def submit_code():
    global code_submitted, code_submitted_at, last_code_failed, last_code_field_not_found, last_code_submit_failed
    global last_action_started_at, last_error_msg
    global login_telemetry
    print("SUBMIT_CODE_RECEIVED", flush=True)
    print("CODE_SUBMITTED", flush=True)

    login_telemetry["lastAction"] = "Starting verification code submission"

    payload = request.get_json(silent=True) or {}
    code = str(payload.get("code") or "").strip()
    runId = str(payload.get("runId") or "").strip()

    if not code:
        return jsonify({"ok": False, "error": "verification code is required"}), 400

    code_submitted = True
    code_submitted_at = time.time()
    last_code_failed = False
    last_code_field_not_found = False
    last_code_submit_failed = False
    last_action_started_at = time.time()

    browser = None
    try:
        with driver_lock:
            browser = ensure_driver()
            _bind_run_ai_bot()
            print("ACTIVE_DRIVER_FOUND_FOR_CODE", flush=True)

            try:
                browser.switch_to.default_content()
            except Exception:
                pass

            try:
                browser.execute_script("return document.readyState;")
            except Exception:
                pass

            code_js = """
                const codeValue = arguments[0];

                const inputs = Array.from(document.querySelectorAll("input"));
                const codeInput = document.querySelector('input[name="pin"]')
                  || document.querySelector('input[name="verification_code"]')
                  || document.querySelector('input[id*="code"]')
                  || document.querySelector('input[aria-label*="code"]')
                  || document.querySelector('input[placeholder*="code"]')
                  || inputs.find(i => i.getAttribute("inputmode") === "numeric")
                  || inputs.find(i => i.type === "text" || i.type === "number");

                if (!codeInput) {
                  return { ok: false, error: "CODE_FIELD_NOT_FOUND" };
                }

                function setNativeValue(el, value) {
                  el.scrollIntoView({ block: "center" });
                  el.focus();
                  const proto = Object.getPrototypeOf(el);
                  const desc = Object.getOwnPropertyDescriptor(proto, "value");
                  if (desc && desc.set) desc.set.call(el, value);
                  else el.value = value;
                  el.dispatchEvent(new Event("input", { bubbles: true }));
                  el.dispatchEvent(new Event("change", { bubbles: true }));
                  el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
                  el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
                }

                setNativeValue(codeInput, codeValue);

                return {
                  ok: true,
                  typedCode: codeInput.value === codeValue,
                  codeValue: codeInput.value
                };
            """

            typing_res = {}
            try:
                typing_res = browser.execute_script(code_js, code) or {}
            except Exception as e:
                print(f"JS OTP typing execution error: {e}", flush=True)
                typing_res = {"ok": False, "error": f"JS_EXECUTION_ERROR: {str(e)}"}

            print(f"JS OTP typing result: {typing_res}", flush=True)

            if not typing_res.get("ok") or not typing_res.get("typedCode"):
                # Try fallback using Python typing helper
                try:
                    print("OTP typing script returned failure. Falling back to fill_verification_code...", flush=True)
                    fill_verification_code(code)
                    typing_res = {"ok": True, "typedCode": True}
                except Exception as e:
                    print(f"Fallback OTP typing helper failed: {e}", flush=True)
                    last_code_field_not_found = True
                    code_submitted = False
                    last_error_msg = f"OTP typing failed: {typing_res.get('error', 'CODE_FIELD_NOT_FOUND')}"
                    save_failure_debug_artifacts(browser, typing_res, "N/A", "CODE_FIELD_NOT_FOUND")
                    return jsonify({
                        "ok": False,
                        "error": "CODE_FIELD_NOT_FOUND",
                        "currentUrl": browser.current_url,
                        "pageTitle": browser.title,
                    }), 400

            submit_res = {}
            try:
                submit_res = browser.execute_script("""
                    const buttons = Array.from(document.querySelectorAll("button, input[type='submit']"));
                    const submitBtn = buttons.find(b => {
                      const text = (b.innerText || b.textContent || b.value || "").trim().toLowerCase();
                      const type = b.type || "";
                      return text.includes("submit") || text.includes("verify") || text.includes("continue") || type === "submit";
                    });

                    if (!submitBtn) {
                      const inputs = Array.from(document.querySelectorAll("input"));
                      const codeInput = document.querySelector('input[name="pin"]')
                        || document.querySelector('input[name="verification_code"]')
                        || document.querySelector('input[id*="code"]');
                      const form = codeInput ? codeInput.closest("form") : null;
                      if (form) {
                        form.submit();
                        return { success: true, method: "form_submit" };
                      }
                      return { success: false, error: "SUBMIT_BUTTON_NOT_FOUND" };
                    }

                    submitBtn.scrollIntoView({ block: "center" });
                    submitBtn.focus();
                    submitBtn.click();
                    return { success: true, method: "click", buttonText: submitBtn.innerText || submitBtn.textContent || submitBtn.value };
                """) or {}
            except Exception as e:
                print(f"JS OTP submit click error: {e}", flush=True)
                submit_res = {"success": False, "error": f"JS_ERROR: {str(e)}"}

            btn_text = submit_res.get("buttonText", "N/A")
            success = submit_res.get("success", False)
            print(f"OTP submit result: {submit_res}", flush=True)

            if success:
                login_telemetry["lastAction"] = f"OTP code submitted via JS click: {btn_text}"
            else:
                print("JS OTP submit failed, falling back to standard verification submit helper", flush=True)
                try:
                    submit_verification_code()
                    login_telemetry["lastAction"] = "OTP code submitted via fallback helper"
                except Exception as e:
                    print(f"Fallback submit verification code error: {e}", flush=True)
                    login_telemetry["lastAction"] = "OTP submission failed"

            start_wait = time.time()
            otp_status = "CODE_SUBMIT_TIMEOUT"
            while time.time() - start_wait < 20.0:
                try:
                    logged_in = bool(runAiBot.is_logged_in_LN())
                except Exception:
                    logged_in = False
                
                curr_url = browser.current_url or ""
                if logged_in or any(marker in curr_url for marker in ["/feed", "/jobs", "/mynetwork", "/in/"]):
                    otp_status = "LOGIN_SUCCESS"
                    break

                has_code_error = False
                error_selectors = [
                    ".form__label--error",
                    "#error-for-pin",
                    "#error-for-verification_code",
                    "[role='alert']",
                    ".error-message",
                    "div.alert.error"
                ]
                for err_sel in error_selectors:
                    try:
                        err_el = browser.find_element(By.CSS_SELECTOR, err_sel)
                        if err_el.is_displayed() and err_el.text.strip():
                            has_code_error = True
                            break
                    except Exception:
                        pass
                
                if has_code_error:
                    otp_status = "CODE_INVALID"
                    break

                time.sleep(1)

            if otp_status == "CODE_SUBMIT_TIMEOUT":
                if is_challenge_page(browser):
                    otp_status = "LOGIN_CHALLENGE_REQUIRED"

            print(f"actual OTP status detected: {otp_status}", flush=True)

            code_submitted = False
            if otp_status == "LOGIN_SUCCESS":
                last_code_failed = False
                last_code_submit_failed = False
                last_error_msg = ""
            elif otp_status == "CODE_INVALID":
                last_code_failed = True
                last_code_submit_failed = False
                last_error_msg = "Invalid verification code entered."
                save_failure_debug_artifacts(browser, typing_res, btn_text, otp_status)
            elif otp_status == "LOGIN_CHALLENGE_REQUIRED":
                last_code_failed = False
                last_code_submit_failed = False
                last_error_msg = "Challenge page still active after verification code submit."
            else:
                last_code_submit_failed = True
                last_code_failed = False
                last_error_msg = f"Verification code submit failed or timed out: {otp_status}"
                save_failure_debug_artifacts(browser, typing_res, btn_text, otp_status)

            login_telemetry["finalStatus"] = otp_status
            login_telemetry["lastAction"] = f"OTP verification completed with status: {otp_status}"
            login_telemetry["authCookiesDetected"] = has_li_at_cookie(browser)

            state = current_state()
            state["status"] = otp_status
            state["ok"] = True
            state["screenshotUrl"] = f"/api/linkedin-login/screenshot?runId={runId}&t={int(time.time() * 1000)}"
            return jsonify(state)

    except Exception as error:
        traceback.print_exc()
        code_submitted = False
        last_code_submit_failed = True
        last_error_msg = f"Exception during submit code: {str(error)}"
        if browser:
            save_failure_debug_artifacts(browser, {}, "N/A", "ERROR")
        return jsonify({"ok": False, "error": str(error)}), 500


@app.route("/screenshot", methods=["GET"])
def screenshot():
    try:
        with driver_lock:
            path = save_screenshot()
            print("LOGIN_SCREENSHOT_SERVED", flush=True)
            return send_file(path, mimetype="image/png", max_age=0)
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


@app.route("/cancel", methods=["POST"])
def cancel_login():
    with driver_lock:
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
