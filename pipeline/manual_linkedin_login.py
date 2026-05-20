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
    env_dir = os.environ.get("BROWSER_PROFILE_DIR", "").strip()
    if env_dir:
        return env_dir
    if os.path.exists("/app") or os.environ.get("RENDER") == "true":
        path = "/app/data/chrome/linkedin-profile"
        try:
            os.makedirs(path, exist_ok=True)
            return path
        except Exception:
            pass
    return "/tmp/chrome-profile"

os.environ["BROWSER_PROFILE_DIR"] = _get_chrome_profile_dir()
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


def screenshot_path() -> Path:
    profile_dir = Path(os.environ.get("BROWSER_PROFILE_DIR", "/tmp/chrome-profile"))
    profile_dir.mkdir(parents=True, exist_ok=True)
    return profile_dir / "login_screenshot.png"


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
    with driver_lock:
        browser = ensure_driver()
        _bind_run_ai_bot()
        current_url = browser.current_url or ""
        page_title = browser.title or ""
        challenge_required = is_challenge_page(browser)

        try:
            logged_in = bool(runAiBot.is_logged_in_LN())
        except Exception:
            logged_in = False

        if logged_in:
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
        with driver_lock:
            return jsonify(current_state())
    except Exception as error:
        traceback.print_exc()
        return jsonify({"error": str(error)}), 500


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


@app.route("/submit", methods=["POST"])
@app.route("/submit-login", methods=["POST"])
def submit_login():
    global login_in_progress, login_submitted, submitted_at, last_submit_failed
    print("SUBMIT_LOGIN_RECEIVED", flush=True)
    print("LOGIN_SUBMIT_CLICKED", flush=True)

    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "").strip()
    runId = str(payload.get("runId") or "").strip()

    if not username or not password:
        return jsonify({"ok": False, "error": "username and password are required"}), 400

    login_in_progress = True
    login_submitted = False
    last_submit_failed = False

    browser = None
    try:
        with driver_lock:
            browser = ensure_driver()
            _bind_run_ai_bot()
            print("ACTIVE_DRIVER_FOUND", flush=True)

            # 1. Gather diagnostic parameters
            driver_id = id(browser)
            max_attempts = 2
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

                # Ensure driver switches back to default content in case it is trapped in an iframe
                try:
                    browser.switch_to.default_content()
                except Exception:
                    pass

                try:
                    all_inputs = browser.find_elements(By.TAG_NAME, "input")
                except Exception:
                    all_inputs = []

                try:
                    curr_title = browser.title or ""
                except Exception:
                    curr_title = "N/A"
                try:
                    page_src = browser.page_source or ""
                except Exception:
                    page_src = ""

                print(f"DIAGNOSTIC LOGS - driver_id: {driver_id}", flush=True)
                print(f"DIAGNOSTIC LOGS - current_url: {curr_url}", flush=True)
                print(f"DIAGNOSTIC LOGS - title: {curr_title}", flush=True)
                print(f"DIAGNOSTIC LOGS - page_source length: {len(page_src)}", flush=True)
                print(f"DIAGNOSTIC LOGS - count of all input elements: {len(all_inputs)}", flush=True)

                # Locate Email input
                email_field = None
                try:
                    email_field = browser.execute_script("""
                        const inputs = Array.from(document.querySelectorAll('input'));
                        return inputs.find(i =>
                            i.id === 'username' ||
                            i.name === 'session_key' ||
                            i.autocomplete === 'username' ||
                            /email|phone/i.test(i.placeholder || '') ||
                            /email|phone/i.test(i.getAttribute('aria-label') || '')
                        ) || null;
                    """)
                except Exception as e:
                    print(f"JS email lookup error: {e}", flush=True)

                if not email_field:
                    print("JS email lookup failed, falling back to standard selectors", flush=True)
                    email_selectors = [
                        (By.ID, "username"),
                        (By.CSS_SELECTOR, 'input[name="session_key"]'),
                        (By.CSS_SELECTOR, 'input[autocomplete="username"]'),
                        (By.CSS_SELECTOR, 'input[aria-label*="Email"]'),
                        (By.CSS_SELECTOR, 'input[placeholder*="Email"]'),
                        (By.CSS_SELECTOR, 'input[type="text"]'),
                        (By.CSS_SELECTOR, 'input[type="email"]'),
                    ]
                    try:
                        email_field = find_first_visible_login_element(email_selectors, timeout=10.0)
                    except Exception as e:
                        print(f"Email fallback selector search failed: {e}", flush=True)

                if not email_field:
                    if attempt == max_attempts - 1:
                        debug_dir = Path("/app/data/debug")
                        try:
                            debug_dir.mkdir(parents=True, exist_ok=True)
                        except Exception:
                            debug_dir = Path("debug_logs")
                            debug_dir.mkdir(parents=True, exist_ok=True)
                        try:
                            browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
                            with open(debug_dir / "linkedin-login-page.html", "w", encoding="utf-8") as f:
                                f.write(browser.page_source or "")
                        except Exception as e:
                            print(f"Failed to save debug artifacts: {e}", flush=True)

                        login_in_progress = False
                        error_msg = f"EMAIL_FIELD_NOT_FOUND: input_count={len(all_inputs)}, url={curr_url}, title={curr_title}, driver_id={driver_id}"
                        print(error_msg, flush=True)
                        return jsonify({
                            "ok": False,
                            "error": error_msg,
                            "currentUrl": curr_url,
                            "pageTitle": curr_title,
                            "htmlSnippet": page_src[:5000]
                        }), 400
                    else:
                        print("Email field not found. Retrying typing...", flush=True)
                        continue

                print("EMAIL_SELECTOR_FOUND", flush=True)

                # Type Email and verify
                try:
                    browser.execute_script("""
                        const el = arguments[0];
                        const val = arguments[1];
                        el.focus();
                        el.value = val;
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
                        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
                    """, email_field, username)
                except Exception as e:
                    print(f"JS typing email error: {e}", flush=True)

                email_val = ""
                try:
                    email_val = browser.execute_script("return arguments[0].value;", email_field) or ""
                except Exception:
                    pass
                if email_val != username:
                    print("JS email typing verification failed, using standard typing fallback", flush=True)
                    try:
                        fill_login_input(email_field, username)
                    except Exception as e:
                        print(f"Fallback email typing error: {e}", flush=True)

                print("EMAIL_TYPED", flush=True)
                log_milestone_and_screenshot("SCREENSHOT_AFTER_EMAIL")

                # Locate Password input
                password_field = None
                try:
                    password_field = browser.execute_script("""
                        const inputs = Array.from(document.querySelectorAll('input'));
                        return inputs.find(i =>
                            i.id === 'password' ||
                            i.name === 'session_password' ||
                            i.autocomplete === 'current-password' ||
                            i.type === 'password'
                        ) || null;
                    """)
                except Exception as e:
                    print(f"JS password lookup error: {e}", flush=True)

                if not password_field:
                    print("JS password lookup failed, falling back to standard selectors", flush=True)
                    password_selectors = [
                        (By.ID, "password"),
                        (By.CSS_SELECTOR, 'input[name="session_password"]'),
                        (By.CSS_SELECTOR, 'input[autocomplete="current-password"]'),
                        (By.CSS_SELECTOR, 'input[aria-label*="Password"]'),
                        (By.CSS_SELECTOR, 'input[type="password"]'),
                    ]
                    try:
                        password_field = find_first_visible_login_element(password_selectors, timeout=10.0)
                    except Exception as e:
                        print(f"Password fallback selector search failed: {e}", flush=True)

                if not password_field:
                    if attempt == max_attempts - 1:
                        debug_dir = Path("/app/data/debug")
                        try:
                            debug_dir.mkdir(parents=True, exist_ok=True)
                        except Exception:
                            debug_dir = Path("debug_logs")
                            debug_dir.mkdir(parents=True, exist_ok=True)
                        try:
                            browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
                            with open(debug_dir / "linkedin-login-page.html", "w", encoding="utf-8") as f:
                                f.write(browser.page_source or "")
                        except Exception as e:
                            print(f"Failed to save debug artifacts: {e}", flush=True)

                        login_in_progress = False
                        error_msg = f"PASSWORD_FIELD_NOT_FOUND: input_count={len(all_inputs)}, url={curr_url}, title={curr_title}, driver_id={driver_id}"
                        print(error_msg, flush=True)
                        return jsonify({
                            "ok": False,
                            "error": error_msg,
                            "currentUrl": curr_url,
                            "pageTitle": curr_title,
                            "htmlSnippet": page_src[:5000]
                        }), 400
                    else:
                        print("Password field not found. Retrying typing...", flush=True)
                        continue

                print("PASSWORD_SELECTOR_FOUND", flush=True)

                # Type Password and verify
                try:
                    browser.execute_script("""
                        const el = arguments[0];
                        const val = arguments[1];
                        el.focus();
                        el.value = val;
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
                        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
                    """, password_field, password)
                except Exception as e:
                    print(f"JS typing password error: {e}", flush=True)

                pass_val = ""
                try:
                    pass_val = browser.execute_script("return arguments[0].value;", password_field) or ""
                except Exception:
                    pass
                if len(pass_val) == 0:
                    print("JS password typing verification failed, using standard typing fallback", flush=True)
                    try:
                        fill_login_input(password_field, password)
                    except Exception as e:
                        print(f"Fallback password typing error: {e}", flush=True)

                print("PASSWORD_TYPED", flush=True)
                log_milestone_and_screenshot("SCREENSHOT_AFTER_PASSWORD")

                # Double check URL before clicking submit
                try:
                    curr_url = browser.current_url or ""
                except Exception:
                    curr_url = "N/A"
                is_social_page = (
                    "login.live.com" in curr_url.lower() or
                    "microsoftonline.com" in curr_url.lower() or
                    "accounts.google.com" in curr_url.lower() or
                    "appleid.apple.com" in curr_url.lower()
                )
                if is_social_page or "linkedin.com" not in curr_url.lower():
                    print("Social login page detected before submit click. Redirecting back to LinkedIn login and retrying.", flush=True)
                    browser.get("https://www.linkedin.com/login/")
                    time.sleep(3)
                    continue

                # Form submission via JS first, standard helper fallback
                submit_res = {}
                try:
                    submit_res = browser.execute_script("""
                        const email = document.querySelector('#username') || document.querySelector('input[name="session_key"]');
                        const password = document.querySelector('#password') || document.querySelector('input[name="session_password"]');
                        const form = (email ? email.closest('form') : null) || (password ? password.closest('form') : null);
                        if (!form) {
                            return { success: false, error: 'form_not_found', buttonText: 'N/A', buttonAria: 'N/A', parentForm: false, socialBlocked: false };
                        }
                        
                        let btn = form.querySelector('button[type="submit"]');
                        if (btn) {
                            const text = (btn.innerText || btn.textContent || '').trim();
                            const ariaLabel = btn.getAttribute('aria-label') || '';
                            const isSocial = /google|microsoft|apple/i.test(text) || /google|microsoft|apple/i.test(ariaLabel);
                            if (isSocial) {
                                return { success: false, error: 'social_button_blocked', buttonText: text, buttonAria: ariaLabel, parentForm: true, socialBlocked: true };
                            }
                            
                            btn.focus();
                            btn.click();
                            return { success: true, method: 'click', buttonText: text, buttonAria: ariaLabel, parentForm: true, socialBlocked: false };
                        } else {
                            const buttons = Array.from(form.querySelectorAll('button'));
                            const submitBtn = buttons.find(b => {
                                const text = (b.innerText || b.textContent || '').trim();
                                const ariaLabel = b.getAttribute('aria-label') || '';
                                const isSocial = /google|microsoft|apple/i.test(text) || /google|microsoft|apple/i.test(ariaLabel);
                                return !isSocial && /sign in|submit/i.test(text);
                            });
                            
                            if (submitBtn) {
                                const text = (submitBtn.innerText || submitBtn.textContent || '').trim();
                                const ariaLabel = submitBtn.getAttribute('aria-label') || '';
                                submitBtn.focus();
                                submitBtn.click();
                                return { success: true, method: 'click', buttonText: text, buttonAria: ariaLabel, parentForm: true, socialBlocked: false };
                            } else {
                                form.submit();
                                return { success: true, method: 'form_submit', buttonText: 'N/A', buttonAria: 'N/A', parentForm: true, socialBlocked: false };
                            }
                        }
                    """) or {}
                except Exception as e:
                    print(f"JS submit click error: {e}", flush=True)

                btn_text = submit_res.get("buttonText", "N/A")
                btn_aria = submit_res.get("buttonAria", "N/A")
                parent_form_found = submit_res.get("parentForm", False)
                social_blocked = submit_res.get("socialBlocked", False)
                success = submit_res.get("success", False)
                err = submit_res.get("error", "")

                print(f"submit button text: {btn_text}", flush=True)
                print(f"submit button aria-label: {btn_aria}", flush=True)
                print(f"submit button parent form found: {str(parent_form_found).lower()}", flush=True)
                print(f"blocked social login click: {str(social_blocked).lower()}", flush=True)

                if success:
                    success_submission = True
                    break
                else:
                    print(f"Submission query returned success=False. Error: {err}", flush=True)
                    if err == "social_button_blocked":
                        print("Social button click blocked. Redirecting and retrying...", flush=True)
                        browser.get("https://www.linkedin.com/login/")
                        time.sleep(3)
                        continue
                    elif err == "form_not_found":
                        print("Form not found inside JS submit context. Using fallback standard submission.", flush=True)
                        try:
                            submit_linkedin_login_form()
                            success_submission = True
                        except Exception as e:
                            print(f"Fallback submit helper error: {e}", flush=True)
                        break
                    else:
                        break

            if not success_submission:
                print("JS submit click failed or button not found, falling back to standard submit helper", flush=True)
                try:
                    submit_linkedin_login_form()
                except Exception as e:
                    print(f"Fallback submit helper error: {e}", flush=True)

            print("SIGNIN_CLICKED", flush=True)
            time.sleep(5)
            
            # 8. Detect if challenge page was reached
            challenge_detected = is_challenge_page(browser)
            print(f"challenge detected: {challenge_detected}", flush=True)
            print(f"final URL: {browser.current_url}", flush=True)
            log_milestone_and_screenshot("SCREENSHOT_AFTER_SUBMIT")

            login_in_progress = False
            login_submitted = True
            submitted_at = time.time()
            state = current_state()
            state["ok"] = True
            state["screenshotUrl"] = f"/api/linkedin-login/screenshot?runId={runId}&t={int(time.time() * 1000)}"
            return jsonify(state)

    except Exception as error:
        traceback.print_exc()
        login_in_progress = False
        last_submit_failed = True
        debug_dir = Path("/app/data/debug")
        try:
            debug_dir.mkdir(parents=True, exist_ok=True)
        except Exception:
            debug_dir = Path("debug_logs")
            debug_dir.mkdir(parents=True, exist_ok=True)
        try:
            if browser:
                browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
                with open(debug_dir / "linkedin-login-page.html", "w", encoding="utf-8") as f:
                    f.write(browser.page_source or "")
        except Exception as e:
            print(f"Failed to save debug artifacts in outer exception: {e}", flush=True)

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
    print("SUBMIT_CODE_RECEIVED", flush=True)
    print("CODE_SUBMITTED", flush=True)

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

    browser = None
    try:
        with driver_lock:
            browser = ensure_driver()
            _bind_run_ai_bot()
            print("ACTIVE_DRIVER_FOUND_FOR_CODE", flush=True)

            # Log current URL and page title
            print(f"current URL: {browser.current_url}", flush=True)
            print(f"page title: {browser.title}", flush=True)

            # Ensure we are out of any potential iframe
            try:
                browser.switch_to.default_content()
            except Exception:
                pass

            # 1. Fill the verification code input
            try:
                fill_verification_code(code)
                print("code typed successfully", flush=True)
                log_milestone_and_screenshot("SCREENSHOT_AFTER_CODE_TYPED")
            except Exception as e:
                print(f"CODE_FIELD_NOT_FOUND: {e}", flush=True)
                last_code_field_not_found = True
                code_submitted = False

                debug_dir = Path("/app/data/debug")
                try:
                    debug_dir.mkdir(parents=True, exist_ok=True)
                except Exception:
                    debug_dir = Path("debug_logs")
                    debug_dir.mkdir(parents=True, exist_ok=True)
                try:
                    browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
                    with open(debug_dir / "linkedin-login-page.html", "w", encoding="utf-8") as f:
                        f.write(browser.page_source or "")
                except Exception as de:
                    print(f"Failed to save debug artifacts: {de}", flush=True)

                return jsonify({
                    "ok": False,
                    "error": f"CODE_FIELD_NOT_FOUND: {str(e)}",
                    "currentUrl": browser.current_url,
                    "pageTitle": browser.title,
                }), 400

            # 2. Submit the verification code
            code_submitted_flag = False
            try:
                submit_verification_code()
                code_submitted_flag = True
                print("verification submitted", flush=True)
                time.sleep(5) # wait for redirect/navigation
                log_milestone_and_screenshot("SCREENSHOT_AFTER_CODE_SUBMIT")
            except Exception as e:
                print(f"CODE_SUBMIT_FAILED: {e}", flush=True)
                last_code_submit_failed = True
                code_submitted = False
                print(f"code submitted: {code_submitted_flag}", flush=True)
                print(f"final URL: {browser.current_url}", flush=True)

                debug_dir = Path("/app/data/debug")
                try:
                    debug_dir.mkdir(parents=True, exist_ok=True)
                except Exception:
                    debug_dir = Path("debug_logs")
                    debug_dir.mkdir(parents=True, exist_ok=True)
                try:
                    browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
                    with open(debug_dir / "linkedin-login-page.html", "w", encoding="utf-8") as f:
                        f.write(browser.page_source or "")
                except Exception as de:
                    print(f"Failed to save debug artifacts: {de}", flush=True)

                return jsonify({
                    "ok": False,
                    "error": f"CODE_SUBMIT_FAILED: {str(e)}",
                    "currentUrl": browser.current_url,
                    "pageTitle": browser.title,
                }), 400

            print(f"code submitted: {code_submitted_flag}", flush=True)
            print(f"final URL: {browser.current_url}", flush=True)

            # 3. Check new status
            state = current_state()
            state["ok"] = True
            
            # If status becomes LOGIN_SUCCESS, print the logs so parser notices it
            if state.get("status") == "LOGIN_SUCCESS":
                print("login success confirmed", flush=True)
                print("CODE_SUCCESS", flush=True)
                print("LOGIN_SUCCESS", flush=True)
                print("CONTINUING_JOB_APPLY", flush=True)
            else:
                # If still on challenge page
                print(f"resulting URL: {browser.current_url}", flush=True)
                
            state["screenshotUrl"] = f"/api/linkedin-login/screenshot?runId={runId}&t={int(time.time() * 1000)}"
            return jsonify(state)

    except Exception as error:
        traceback.print_exc()
        code_submitted = False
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
