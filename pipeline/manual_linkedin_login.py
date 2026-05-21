from __future__ import annotations
import os
import sys
import threading
import time
import datetime
import traceback
import json
from pathlib import Path
from flask import Flask, jsonify, request, send_file
from werkzeug.exceptions import NotFound, BadRequest

# --- CONFIG & ENVIRONMENT ---
def _get_chrome_profile_dir() -> str:
    is_linux = os.name == 'posix'
    is_render = is_linux and (os.path.exists("/app") or os.environ.get("RENDER") == "true")
    env_profile = os.environ.get("BROWSER_PROFILE_DIR", "").strip()
    
    if is_render:
        render_path = "/app/data/chrome/linkedin-profile"
        if not env_profile or env_profile.startswith("/tmp") or env_profile == render_path:
            os.makedirs(render_path, exist_ok=True)
            return render_path

    if env_profile:
        os.makedirs(env_profile, exist_ok=True)
        return env_profile

    default_path = "/app/data/chrome/linkedin-profile" if is_linux else "/tmp/chrome-profile"
    os.makedirs(default_path, exist_ok=True)
    return default_path

PERSISTENT_PROFILE = _get_chrome_profile_dir()
os.environ["BROWSER_PROFILE_DIR"] = PERSISTENT_PROFILE
os.environ["PIPELINE_BROWSER_PROFILE_DIR"] = PERSISTENT_PROFILE
os.environ.setdefault("HEADLESS", "true")
IS_RENDER = os.name == 'posix' and (os.path.exists("/app") or os.environ.get("RENDER") == "true")

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
# Remove the directory of this script from sys.path to avoid name conflicts with 'config.py'
script_dir = str(Path(__file__).resolve().parent)
if script_dir in sys.path:
    sys.path.remove(script_dir)

if str(WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKSPACE_ROOT))

LINKEDIN_ROOT = WORKSPACE_ROOT / "linkdin_automation"
if str(LINKEDIN_ROOT) not in sys.path:
    sys.path.append(str(LINKEDIN_ROOT))

# Delayed imports for performance
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains

# Use absolute imports for modules in sys.path
try:
    from linkdin_automation.modules.open_chrome import createChromeSession
except ImportError:
    from modules.open_chrome import createChromeSession

import runAiBot

# --- STATE & LOCKS ---
driver_lock = threading.RLock()
driver = None
options = None
actions = None
wait = None

login_telemetry = {
    "seleniumUrl": "N/A",
    "pageTitle": "N/A",
    "driverAlive": False,
    "lastAction": "Initializing",
    "windowSize": {"width": 1365, "height": 900},
    "typedEmail": False,
    "typedPassword": False,
    "submitButtonFound": False,
    "submitButtonText": "N/A",
    "submitClicked": False,
    "socialRedirectBlocked": False,
    "challengeDetected": False,
    "authCookiesExist": False,
    "finalStatus": "IDLE",
    "lastError": "None",
    "startupUrl": "N/A",
    "finalUrlAfterLaunch": "N/A",
    "linkedinLoaded": False,
    "lastUpdate": 0
}

app = Flask(__name__)

SOCIAL_LOGIN_HOST_MARKERS = [
    "accounts.google.com",
    "login.live.com",
    "microsoftonline.com",
    "appleid.apple.com",
]

CHROME_BLANK_MARKERS = [
    "about:blank",
    "chrome://",
    "new-tab-page",
]

# --- LOGGING HELPER ---
def log_event(msg: str):
    timestamp = datetime.datetime.now().strftime("%H:%M:%S.%f")[:-3]
    print(f"[{timestamp}] [HELPER] {msg}", flush=True)

# --- JSON ONLY ERROR HANDLERS ---
@app.errorhandler(NotFound)
def handle_404(e):
    routes = [str(rule) for rule in app.url_map.iter_rules()]
    print(f"[Flask Helper] 404 Error: Path={request.path} Method={request.method}", flush=True)
    return jsonify({
        "ok": False,
        "status": "HELPER_ROUTE_NOT_FOUND",
        "error": "The requested URL was not found on the server.",
        "route": request.path,
        "availableRoutes": routes
    }), 404

@app.errorhandler(BadRequest)
def handle_400(e):
    return jsonify({
        "ok": False,
        "status": "INVALID_REQUEST",
        "error": str(e.description)
    }), 400

@app.errorhandler(Exception)
def handle_exception(e):
    print(f"[Flask Helper] Unhandled Exception: {e}", flush=True)
    traceback.print_exc()
    return jsonify({
        "ok": False,
        "status": "INTERNAL_SERVER_ERROR",
        "error": str(e)
    }), 500

# --- HELPERS ---
def _bind_run_ai_bot():
    runAiBot.driver = driver
    runAiBot.options = options
    runAiBot.actions = actions
    runAiBot.wait = wait

def _driver_is_alive() -> bool:
    global driver
    if not driver: return False
    try:
        _ = driver.window_handles
        return True
    except:
        return False

def _is_social_login_url(url: str) -> bool:
    lowered = (url or "").lower()
    return any(marker in lowered for marker in SOCIAL_LOGIN_HOST_MARKERS)

def _is_blank_or_browser_url(url: str) -> bool:
    lowered = (url or "").lower()
    return (not lowered) or any(marker in lowered for marker in CHROME_BLANK_MARKERS)

def _ensure_linkedin_navigation(browser, force: bool = False):
    """Navigate to LinkedIn login only when the browser is blank or explicitly reset."""
    try:
        url = (browser.current_url or "").lower()
        should_recover = _is_blank_or_browser_url(url) or (force and "linkedin.com" not in url)
        if should_recover:
            print(f"[Flask Helper] Recovering from {url} to LinkedIn login...", flush=True)
            browser.get("https://www.linkedin.com/login/")
            time.sleep(2)
            login_telemetry["linkedinLoaded"] = "linkedin.com" in browser.current_url
    except Exception as e:
        print(f"[Flask Helper] Navigation recovery failed: {e}")

def ensure_driver():
    global driver, options, actions, wait
    with driver_lock:
        if _driver_is_alive():
            _bind_run_ai_bot()
            return driver
            
        # Use headless only on Render by default, but allow override
        headless_requested = os.environ.get("HEADLESS", "true").lower() == "true"
        log_event(f"Starting new Chrome session (Headless={headless_requested})...")
        print(f"[DEBUG] Calling createChromeSession...", flush=True)
        
        o, d, a, w = createChromeSession(force_stable=True)
        print(f"[DEBUG] createChromeSession returned.", flush=True)
        options, driver, actions, wait = o, d, a, w
        _bind_run_ai_bot()
        
        login_telemetry["startupUrl"] = driver.current_url
        print(f"[DEBUG] Browser launched. Initial URL: {driver.current_url}", flush=True)
        log_event(f"Browser launched. Initial URL: {driver.current_url}")
        
        print(f"[DEBUG] Navigating to LinkedIn...", flush=True)
        _ensure_linkedin_navigation(driver)
        print(f"[DEBUG] Navigation done.", flush=True)
        login_telemetry["finalUrlAfterLaunch"] = driver.current_url
        login_telemetry["driverAlive"] = True
        
        try:
            size = driver.get_window_size()
            login_telemetry["windowSize"] = size
        except:
            pass
            
        print(f"[Flask Helper] Browser ready. URL: {driver.current_url}", flush=True)
        return driver

def has_li_at_cookie(browser) -> bool:
    try:
        return bool(browser.get_cookie("li_at"))
    except:
        return False

def _set_text_field(browser, element, value: str, field_name: str) -> None:
    """Type into a LinkedIn field with JS fallback for headless Chrome."""
    last_error = None
    try:
        browser.execute_script("arguments[0].scrollIntoView({block:'center', behavior:'instant'});", element)
        time.sleep(0.2)
    except Exception as e:
        last_error = e

    try:
        element.click()
        element.clear()
        element.send_keys(value)
    except Exception as e:
        last_error = e

    try:
        if element.get_attribute("value") == value:
            return
    except Exception as e:
        last_error = e

    try:
        browser.execute_script(
            """
            const el = arguments[0];
            const value = arguments[1];
            const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
              window.HTMLInputElement.prototype,
              "value"
            )?.set;
            if (nativeInputValueSetter) {
              nativeInputValueSetter.call(el, value);
            } else {
              el.value = value;
            }
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            el.dispatchEvent(new Event("blur", { bubbles: true }));
            return el.value;
            """,
            element,
            value,
        )
    except Exception as e:
        last_error = e

    try:
        if element.get_attribute("value") == value:
            return
    except Exception as e:
        last_error = e

    raise RuntimeError(f"Unable to fill {field_name} field") from last_error

def _click_login_submit(browser, password_field=None) -> None:
    submit_selectors = [
        'button[type="submit"]',
        "#login-submit",
        ".login__form_action_container button",
        'form[action*="login"] button',
    ]
    login_telemetry["submitButtonFound"] = False
    login_telemetry["submitButtonText"] = "N/A"

    last_error = None
    for selector in submit_selectors:
        try:
            button = browser.find_element(By.CSS_SELECTOR, selector)
            if not button.is_displayed() or not button.is_enabled():
                continue
            login_telemetry["submitButtonFound"] = True
            login_telemetry["submitButtonText"] = (getattr(button, "text", "") or selector).strip()
            try:
                button.click()
                return
            except Exception as e:
                last_error = e
                try:
                    browser.execute_script("arguments[0].click();", button)
                    return
                except Exception as js_error:
                    last_error = js_error
        except Exception as e:
            last_error = e

    try:
        clicked = browser.execute_script(
            """
            const buttons = Array.from(document.querySelectorAll(
              'button[type="submit"], #login-submit, .login__form_action_container button, form[action*="login"] button'
            ));
            const button = buttons.find((el) => {
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0 && !el.disabled;
            }) || buttons[0];
            if (button) {
              button.click();
              return true;
            }
            const form = document.querySelector('form[action*="login"], form');
            if (form) {
              if (typeof form.requestSubmit === "function") form.requestSubmit();
              else form.submit();
              return true;
            }
            return false;
            """
        )
        if clicked:
            login_telemetry["submitButtonFound"] = True
            login_telemetry["submitButtonText"] = "JS fallback submit"
            return
    except Exception as e:
        last_error = e

    if password_field is not None:
        try:
            password_field.send_keys(Keys.RETURN)
            return
        except Exception as e:
            last_error = e

    try:
        browser.execute_cdp_cmd("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})
        browser.execute_cdp_cmd("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13})
        return
    except Exception as e:
        last_error = e

    raise RuntimeError("Unable to click LinkedIn sign-in button") from last_error

def _coordinate(value, default=0) -> int:
    try:
        return max(0, int(round(float(value))))
    except Exception:
        return default

def _integer(value, default=0) -> int:
    try:
        return int(round(float(value)))
    except Exception:
        return default

def _dispatch_mouse_click(browser, x: int, y: int) -> None:
    log_event(f"Dispatching CDP click at ({x}, {y})")
    try:
        browser.execute_cdp_cmd("Input.dispatchMouseEvent", {
            "type": "mousePressed",
            "x": x,
            "y": y,
            "button": "left",
            "clickCount": 1,
        })
        browser.execute_cdp_cmd("Input.dispatchMouseEvent", {
            "type": "mouseReleased",
            "x": x,
            "y": y,
            "button": "left",
            "clickCount": 1,
        })
        
        # Check what element is at this point for debugging
        el_info = browser.execute_script(
            "const el = document.elementFromPoint(arguments[0], arguments[1]); return el ? {tag: el.tagName, id: el.id, class: el.className} : null;",
            x, y
        )
        if el_info:
            log_event(f"Clicked element: <{el_info['tag']} id='{el_info['id']}' class='{el_info['class']}'>")
        else:
            log_event("No element found at click point via elementFromPoint.")
        return
    except Exception as e:
        log_event(f"CDP Click failed: {e}")

    log_event("Falling back to JS click...")
    clicked = browser.execute_script(
        """
        const x = arguments[0];
        const y = arguments[1];
        const el = document.elementFromPoint(x, y);
        if (!el) return false;
        el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: x, clientY: y }));
        el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: x, clientY: y }));
        el.click();
        if(typeof el.focus === 'function') el.focus();
        return true;
        """,
        x,
        y,
    )
    if not clicked:
        log_event(f"JS Click fallback failed: No element at {x},{y}")
        raise RuntimeError(f"No clickable element at {x},{y}")

def _dispatch_text(browser, text: str) -> None:
    if not text:
        return
    log_event(f"Dispatching text input: '{text}'")
    try:
        # We simulate individual characters to be more realistic and trigger event listeners
        for char in text:
            browser.execute_cdp_cmd("Input.insertText", {"text": char})
            time.sleep(0.01)
        return
    except Exception as e:
        log_event(f"CDP insertText failed: {e}")
    
    log_event("Falling back to Selenium send_keys...")
    ActionChains(browser).send_keys(text).perform()

def _dispatch_key(browser, key: str) -> None:
    normalized = (key or "").strip().upper()
    log_event(f"Dispatching key: {normalized}")
    
    selenium_key = {
        "ENTER": Keys.ENTER,
        "TAB": Keys.TAB,
        "ESCAPE": Keys.ESCAPE,
        "BACKSPACE": Keys.BACKSPACE,
        "ARROWDOWN": Keys.ARROW_DOWN,
        "ARROWUP": Keys.ARROW_UP,
        "ARROWLEFT": Keys.ARROW_LEFT,
        "ARROWRIGHT": Keys.ARROW_RIGHT,
        "SPACE": Keys.SPACE,
        "DELETE": Keys.DELETE,
    }.get(normalized)

    # CDP keys with correct virtual codes
    cdp_keys = {
        "ENTER": {"key": "Enter", "code": "Enter", "native": 13, "windows": 13},
        "TAB": {"key": "Tab", "code": "Tab", "native": 9, "windows": 9},
        "ESCAPE": {"key": "Escape", "code": "Escape", "native": 27, "windows": 27},
        "BACKSPACE": {"key": "Backspace", "code": "Backspace", "native": 8, "windows": 8},
        "ARROWDOWN": {"key": "ArrowDown", "code": "ArrowDown", "native": 40, "windows": 40},
        "ARROWUP": {"key": "ArrowUp", "code": "ArrowUp", "native": 38, "windows": 38},
        "ARROWLEFT": {"key": "ArrowLeft", "code": "ArrowLeft", "native": 37, "windows": 37},
        "ARROWRIGHT": {"key": "ArrowRight", "code": "ArrowRight", "native": 39, "windows": 39},
        "SPACE": {"key": " ", "code": "Space", "native": 32, "windows": 32},
        "DELETE": {"key": "Delete", "code": "Delete", "native": 46, "windows": 46},
    }

    cdp_info = cdp_keys.get(normalized)

    if cdp_info:
        try:
            # Full key cycle: keyDown -> char (if applicable) -> keyUp
            browser.execute_cdp_cmd("Input.dispatchKeyEvent", {
                "type": "keyDown",
                "key": cdp_info["key"],
                "code": cdp_info["code"],
                "windowsVirtualKeyCode": cdp_info["windows"],
                "nativeVirtualKeyCode": cdp_info["native"],
            })
            if normalized in ["ENTER", "SPACE"]:
                 browser.execute_cdp_cmd("Input.dispatchKeyEvent", {
                    "type": "char",
                    "text": cdp_info["key"],
                })
            browser.execute_cdp_cmd("Input.dispatchKeyEvent", {
                "type": "keyUp",
                "key": cdp_info["key"],
                "code": cdp_info["code"],
                "windowsVirtualKeyCode": cdp_info["windows"],
                "nativeVirtualKeyCode": cdp_info["native"],
            })
            return
        except Exception as e:
            log_event(f"CDP key dispatch failed for {normalized}: {e}")

    if selenium_key:
        log_event(f"Falling back to Selenium send_keys for {normalized}")
        ActionChains(browser).send_keys(selenium_key).perform()
    else:
        log_event(f"Unsupported key request: {key}")
        raise ValueError(f"Unsupported key: {key}")

def _dispatch_scroll(browser, x: int, y: int, delta_y: int) -> None:
    try:
        # Normalize delta_y for CDP (some versions expect different scales)
        # Typically 100-500 is a good range.
        browser.execute_cdp_cmd("Input.dispatchMouseEvent", {
            "type": "mouseWheel",
            "x": x,
            "y": y,
            "deltaX": 0,
            "deltaY": delta_y,
        })
        return
    except Exception as e:
        print(f"[Flask Helper] CDP Scroll failed: {e}")
    browser.execute_script("window.scrollBy(0, arguments[0]);", delta_y)

def _detect_status(browser):
    url = (browser.current_url or "").lower()
    page_source = (browser.page_source or "").lower()
    title = (browser.title or "").lower()
    
    # 1. Social Login Blocked (Microsoft OAuth, etc.)
    if _is_social_login_url(url):
        login_telemetry["socialRedirectBlocked"] = True
        return "SOCIAL_LOGIN_IN_PROGRESS"
    
    # 2. Success
    if has_li_at_cookie(browser) or any(m in url for m in ["/feed", "/jobs", "/mynetwork", "/in/"]):
        return "LOGIN_SUCCESS"
    
    # 3. Challenge (Only if patterns exist)
    challenge_urls = ["/checkpoint", "/challenge", "/captcha", "/verify", "/security/check"]
    challenge_markers = [
        "security verification", "verification code", "enter code", 
        "pin", "checkpoint", "verify your identity",
        "please solve this puzzle"
    ]
    
    is_challenge_url = any(m in url for m in challenge_urls)
    is_challenge_content = any(m in title or m in page_source for m in challenge_markers)
    
    if is_challenge_url or is_challenge_content:
        print(f"[Flask Helper] Challenge detected! URL={url} ContentMatch={is_challenge_content}", flush=True)
        # Final safety: don't call normal login a challenge
        if "linkedin.com/login" in url and not is_challenge_content:
            return "LOGIN_REQUIRED"
        return "LOGIN_CHALLENGE_REQUIRED"
    
    # 4. Failed
    if any(m in page_source for m in ["invalid credentials", "incorrect password", "couldn\u2019t sign you in", "error-for-password"]):
        print(f"[Flask Helper] Login failed detected at {url}", flush=True)
        return "LOGIN_FAILED"
    
    # 5. Default
    if "linkedin.com/login" in url:
        # Check if email field exists (robust check)
        try:
            selectors = [
                "#username", 
                "input[name='session_key']", 
                "input[type='email']", 
                "input[id*='username']", 
                "input[id*='email']",
                ".login__form_input--floating #username",
                "form.login__form input[type='text']"
            ]
            found = False
            for s in selectors:
                els = browser.find_elements(By.CSS_SELECTOR, s)
                if any(el.is_displayed() for el in els):
                    log_event(f"Login field found with selector: {s}")
                    found = True
                    break
            if found:
                return "LOGIN_REQUIRED"
            
            log_event("Login URL detected but no visible login fields found. Checking for loading state...")
            if any(m in title or m in page_source for m in ["loading", "wait", "authentic", "process"]):
                return "LOGIN_IN_PROGRESS"
                
            return "LOGIN_FIELDS_NOT_FOUND"
        except Exception as e:
            log_event(f"Error checking login fields: {e}")
            return "LOGIN_FIELDS_NOT_FOUND"
    
    print(f"[Flask Helper] Unknown status. URL={url} Title={title}", flush=True)
    return "LOGIN_IN_PROGRESS"

def current_state():
    with driver_lock:
        browser = ensure_driver()
        login_telemetry["seleniumUrl"] = browser.current_url
        login_telemetry["pageTitle"] = browser.title
        login_telemetry["driverAlive"] = True
        login_telemetry["authCookiesExist"] = has_li_at_cookie(browser)
        login_telemetry["lastUpdate"] = time.time()
        
        # Immediate recovery check
        url_lower = login_telemetry["seleniumUrl"].lower()
        if _is_blank_or_browser_url(url_lower):
             print(f"[Flask Helper] Page is blank or internal ({url_lower}). Navigating to LinkedIn...", flush=True)
             _ensure_linkedin_navigation(browser)
             login_telemetry["seleniumUrl"] = browser.current_url
             login_telemetry["pageTitle"] = browser.title

        status = _detect_status(browser)
        login_telemetry["finalStatus"] = status
        login_telemetry["challengeDetected"] = (status == "LOGIN_CHALLENGE_REQUIRED")
        
        if status == "LOGIN_SUCCESS":
            print(f"[Flask Helper] SUCCESS! LinkedIn Session established at {login_telemetry['seleniumUrl']}", flush=True)

        return {
            "ok": True,
            "status": status,
            "currentUrl": login_telemetry["seleniumUrl"],
            "pageTitle": login_telemetry["pageTitle"],
            "driverAlive": login_telemetry["driverAlive"],
            "hasLinkedInCookie": login_telemetry["authCookiesExist"],
            "typedEmail": login_telemetry["typedEmail"],
            "typedPassword": login_telemetry["typedPassword"],
            "loginFormDetected": login_telemetry["submitButtonFound"],
            "submitClicked": login_telemetry["submitClicked"],
            "challengeDetected": login_telemetry["challengeDetected"],
            "authCookiesDetected": login_telemetry["authCookiesExist"],
            "lastError": login_telemetry["lastError"] if login_telemetry["lastError"] != "None" else "",
            "lastLoginAction": login_telemetry["lastAction"],
            "windowSize": login_telemetry.get("windowSize", {"width": 1280, "height": 720}),
            "telemetry": login_telemetry
        }

# --- STANDARDIZED ROUTES ---

@app.route("/", methods=["GET", "HEAD"])
def root():
    return jsonify({
        "ok": True, 
        "status": "MANUAL_LOGIN_HELPER_READY",
        "routes": [str(rule) for rule in app.url_map.iter_rules()]
    })

@app.route("/debug-ping", methods=["GET"])
def debug_ping():
    with driver_lock:
        is_alive = _driver_is_alive()
        curr_url = "N/A"
        if is_alive:
            try: curr_url = driver.current_url
            except: pass
        return jsonify({
            "ok": True,
            "status": "PONG",
            "driverAlive": is_alive,
            "currentUrl": curr_url,
            "routes": [str(rule) for rule in app.url_map.iter_rules()]
        })

@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok", "ok": True})

@app.route("/start", methods=["POST"])
def start_login():
    with driver_lock:
        browser = ensure_driver()
        _ensure_linkedin_navigation(browser)
        return jsonify(current_state())

@app.route("/status", methods=["GET"])
def get_status():
    return jsonify(current_state())

@app.route("/screenshot", methods=["GET"])
def get_screenshot():
    debug_dir = Path("/app/data/debug") if os.path.exists("/app") else Path("data/debug")
    debug_dir.mkdir(parents=True, exist_ok=True)
    path = debug_dir / "login_live.png"
    with driver_lock:
        browser = ensure_driver()
        if _is_blank_or_browser_url(browser.current_url or ""):
            _ensure_linkedin_navigation(browser)
        browser.save_screenshot(str(path))
    return send_file(str(path), mimetype='image/png')

@app.route("/control", methods=["POST"])
def control_browser():
    data = request.get_json(silent=True) or {}
    action = str(data.get("action") or "").strip().lower()

    try:
        with driver_lock:
            browser = ensure_driver()
            if action == "click":
                x = _coordinate(data.get("x"))
                y = _coordinate(data.get("y"))
                _dispatch_mouse_click(browser, x, y)
                login_telemetry["lastAction"] = f"Manual click at {x},{y}"
            elif action == "type":
                text = str(data.get("text") or "")[:2000]
                _dispatch_text(browser, text)
                login_telemetry["lastAction"] = "Manual text input"
            elif action == "key":
                key = str(data.get("key") or "")
                _dispatch_key(browser, key)
                login_telemetry["lastAction"] = f"Manual key {key.upper()}"
            elif action == "scroll":
                x = _coordinate(data.get("x"), 600)
                y = _coordinate(data.get("y"), 400)
                delta_y = _integer(data.get("deltaY"), 500)
                _dispatch_scroll(browser, x, y, delta_y)
                login_telemetry["lastAction"] = "Manual scroll"
            elif action == "navigate":
                url = str(data.get("url") or "").strip()
                if not (url.startswith("https://") or url.startswith("http://")):
                    return jsonify({"ok": False, "status": "INVALID_CONTROL_URL", "error": "URL must start with http:// or https://"}), 400
                browser.get(url)
                login_telemetry["lastAction"] = "Manual navigation"
            elif action == "back":
                browser.back()
                login_telemetry["lastAction"] = "Manual back"
            elif action == "refresh":
                browser.refresh()
                login_telemetry["lastAction"] = "Manual refresh"
            else:
                return jsonify({"ok": False, "status": "INVALID_CONTROL_ACTION", "error": f"Unsupported control action: {action}"}), 400

            time.sleep(0.4)
            state = current_state()
            state["controlStatus"] = "CONTROL_OK"
            return jsonify(state)
    except Exception as e:
        login_telemetry["lastAction"] = "Manual control failed"
        login_telemetry["lastError"] = traceback.format_exc()
        return jsonify({"ok": False, "status": "CONTROL_FAILED", "error": str(e), "traceback": traceback.format_exc()}), 500

@app.route("/credentials", methods=["POST"])
def submit_credentials():
    global login_telemetry
    
    # 1. Log incoming request details for Render debugging
    content_type = request.headers.get("Content-Type", "N/A")
    data_raw = request.get_data(as_text=True)
    
    # 2. Accept JSON and force parse
    data = request.get_json(silent=True) or {}
    email = data.get("email") or data.get("linkedinEmail")
    password = data.get("password") or data.get("linkedinPassword")

    print(f"FLASK_CREDENTIALS_CONTENT_TYPE={content_type}", flush=True)
    print(f"FLASK_CREDENTIALS_KEYS={list(data.keys())}", flush=True)
    print(f"FLASK_CREDENTIALS_EMAIL_PRESENT={bool(email)}", flush=True)
    print(f"FLASK_CREDENTIALS_PASSWORD_PRESENT={bool(password)}", flush=True)

    if not email or not password:
        return jsonify({
            "ok": False,
            "status": "MISSING_CREDENTIALS_IN_FLASK",
            "receivedKeys": list(data.keys()),
            "contentType": content_type,
            "rawPreview": data_raw[:500]
        }), 400

    with driver_lock:
        browser = ensure_driver()
        _bind_run_ai_bot()
        
        # Reset telemetry for new click attempt
        login_telemetry["typedEmail"] = False
        login_telemetry["typedPassword"] = False
        login_telemetry["submitButtonFound"] = False
        login_telemetry["submitClicked"] = False
        login_telemetry["finalStatus"] = "LOGIN_IN_PROGRESS"
        login_telemetry["lastError"] = "None"
        login_telemetry["lastAction"] = "Discovering login fields"

        try:
            # Navigate to login page
            browser.get("https://www.linkedin.com/login/")
            
            # Selectors definition
            email_selectors = [
                (By.ID, "username"),
                (By.NAME, "session_key"),
                (By.CSS_SELECTOR, 'input[autocomplete="username"]'),
                (By.CSS_SELECTOR, 'input[type="text"]'),
                (By.CSS_SELECTOR, 'input[type="email"]')
            ]
            
            password_selectors = [
                (By.ID, "password"),
                (By.NAME, "session_password"),
                (By.CSS_SELECTOR, 'input[autocomplete="current-password"]'),
                (By.CSS_SELECTOR, 'input[type="password"]')
            ]

            submit_selectors = [
                (By.CSS_SELECTOR, 'button[type="submit"]'),
                (By.XPATH, '//button[contains(., "Sign in")]'),
                (By.XPATH, '//button[contains(., "Sign In")]')
            ]

            # Wait up to 30 seconds for the page to fully load and fields to be present
            start_time = time.time()
            email_element = None
            password_element = None
            email_selector_used = None
            password_selector_used = None
            
            while time.time() - start_time < 30:
                print(f"Page Title: {browser.title}", flush=True)
                print(f"Current URL: {browser.current_url}", flush=True)
                try:
                    source_len = len(browser.page_source)
                except Exception:
                    source_len = 0
                print(f"Page Source Length: {source_len}", flush=True)
                
                # Check for email element
                for by, selector in email_selectors:
                    try:
                        el = browser.find_element(by, selector)
                        email_element = el
                        email_selector_used = (by, selector)
                        break
                    except Exception:
                        continue
                        
                # Check for password element
                for by, selector in password_selectors:
                    try:
                        el = browser.find_element(by, selector)
                        password_element = el
                        password_selector_used = (by, selector)
                        break
                    except Exception:
                        continue
                        
                if email_element and password_element:
                    break
                    
                time.sleep(1)

            # If fields are not found, save screenshot & HTML and return failure
            if not email_element or not password_element:
                login_telemetry["lastAction"] = "Login fields not found"
                debug_dir = "/app/data/debug"
                try:
                    os.makedirs(debug_dir, exist_ok=True)
                except Exception:
                    debug_dir = os.path.join(str(WORKSPACE_ROOT), "data", "debug")
                    try:
                        os.makedirs(debug_dir, exist_ok=True)
                    except Exception:
                        pass
                
                png_path = os.path.join(debug_dir, "linkedin_login_not_found.png")
                html_path = os.path.join(debug_dir, "linkedin_login_not_found.html")
                
                try:
                    browser.save_screenshot(png_path)
                    print(f"Saved debug screenshot to {png_path}", flush=True)
                except Exception as e:
                    print(f"Failed to save debug screenshot: {e}", flush=True)
                    
                try:
                    with open(html_path, "w", encoding="utf-8") as f:
                        f.write(browser.page_source or "")
                    print(f"Saved debug HTML to {html_path}", flush=True)
                except Exception as e:
                    print(f"Failed to save debug HTML: {e}", flush=True)
                    
                # Return the exact selectors attempted in standard list format
                email_sels_attempted = [list(sel) for sel in email_selectors]
                password_sels_attempted = [list(sel) for sel in password_selectors]
                return jsonify({
                    "ok": False,
                    "status": "LOGIN_FIELDS_NOT_FOUND",
                    "emailSelectorsAttempted": email_sels_attempted,
                    "passwordSelectorsAttempted": password_sels_attempted,
                    "currentUrl": browser.current_url
                }), 400

            # Fill email using Selenium send_keys
            login_telemetry["lastAction"] = "Typing email"
            email_element.click()
            email_element.clear()
            email_element.send_keys(email)
            
            # Fill password using Selenium send_keys
            login_telemetry["lastAction"] = "Typing password"
            password_element.click()
            password_element.clear()
            password_element.send_keys(password)
            
            # Verify values using element.get_attribute("value")
            email_val = email_element.get_attribute("value")
            password_val = password_element.get_attribute("value")
            
            print(f"Verified Email: {bool(email_val)}, Verified Password: {bool(password_val)}", flush=True)
            
            if not email_val or not password_val:
                login_telemetry["lastAction"] = "Typing verification failed"
                return jsonify({
                    "ok": False,
                    "status": "TYPING_FAILED",
                    "error": "Verification of input values failed",
                    "currentUrl": browser.current_url
                }), 500

            login_telemetry["typedEmail"] = True
            login_telemetry["typedPassword"] = True

            # Submit form only if both values are verified/present
            submit_element = None
            submit_selector_used = None
            for by, selector in submit_selectors:
                try:
                    el = browser.find_element(by, selector)
                    submit_element = el
                    submit_selector_used = (by, selector)
                    break
                except Exception:
                    continue

            if not submit_element:
                login_telemetry["lastAction"] = "Submit button not found"
                return jsonify({
                    "ok": False,
                    "status": "SUBMIT_BUTTON_NOT_FOUND",
                    "submitSelectorsAttempted": [list(sel) for sel in submit_selectors],
                    "currentUrl": browser.current_url
                }), 400

            login_telemetry["lastAction"] = "Submitting login form"
            submit_element.click()
            login_telemetry["submitClicked"] = True
            log_event("Sign-in button clicked successfully.")

            # Wait for reaction
            time.sleep(3)
            status = _detect_status(browser)
            login_telemetry["finalStatus"] = status
            login_telemetry["lastAction"] = "Login submitted"
            
            return jsonify({
                "ok": True,
                "status": "LOGIN_SUBMITTED",
                "typedEmail": True,
                "typedPassword": True,
                "submitClicked": True,
                "challengeDetected": status == "LOGIN_CHALLENGE_REQUIRED",
                "authCookiesDetected": has_li_at_cookie(browser),
                "lastLoginAction": login_telemetry["lastAction"],
                "currentUrl": browser.current_url
            })

        except Exception as e:
            tb = traceback.format_exc()
            login_telemetry["lastError"] = f"{str(e)}\n{tb}"
            return jsonify({"ok": False, "error": f"Automation Error: {str(e)}", "details": tb}), 500


@app.route("/fill-field", methods=["POST"])
def fill_field():
    data = request.get_json(silent=True) or {}
    field_type = str(data.get("type") or "").lower()
    value = str(data.get("value") or "")
    
    if not field_type or not value:
        return jsonify({"ok": False, "status": "MISSING_PARAMS", "error": "Missing field type or value"}), 400

    selectors_map = {
        "email": ["#username", "input[name='session_key']", "input[type='email']", "input[id*='username']"],
        "password": ["#password", "input[name='session_password']", "input[type='password']", "input[id*='password']"],
        "code": ["input[name='pin']", "input[name='verification_code']", "input[id*='code']", "input[aria-label*='code']"]
    }

    selectors = selectors_map.get(field_type)
    if not selectors:
        return jsonify({"ok": False, "status": "INVALID_TYPE", "error": f"Invalid field type: {field_type}"}), 400

    try:
        with driver_lock:
            browser = ensure_driver()
            found = False
            for s in selectors:
                try:
                    el = browser.find_element(By.CSS_SELECTOR, s)
                    if el.is_displayed():
                        _set_text_field(browser, el, value, field_type)
                        if field_type == "email": login_telemetry["typedEmail"] = True
                        if field_type == "password": login_telemetry["typedPassword"] = True
                        login_telemetry["lastAction"] = f"Filled {field_type}"
                        found = True
                        break
                except:
                    continue
            
            if not found:
                 return jsonify({"ok": False, "status": "FIELD_NOT_FOUND", "error": f"Could not find {field_type} field"}), 404
            
            return jsonify(current_state())
    except Exception as e:
        return jsonify({"ok": False, "status": "FILL_FAILED", "error": str(e)}), 500

@app.route("/click-login", methods=["POST"])
def click_login():
    try:
        with driver_lock:
            browser = ensure_driver()
            login_telemetry["lastAction"] = "Clicking Login/Submit"
            _click_login_submit(browser)
            login_telemetry["submitClicked"] = True
            time.sleep(2)
            return jsonify(current_state())
    except Exception as e:
        return jsonify({"ok": False, "status": "CLICK_FAILED", "error": str(e)}), 500


@app.route("/submit-code", methods=["POST"])
def submit_code():
    code = (request.get_json(silent=True) or {}).get("code")
    if not code: return jsonify({"ok": False, "error": "Missing code"}), 400
    try:
        with driver_lock:
            browser = ensure_driver()
            code_js = """
                const v = arguments[0];
                const i = document.querySelector('input[name="pin"], input[name="verification_code"], input[id*="code"], input[aria-label*="code"]');
                if (!i) return false;
                i.value = v; i.dispatchEvent(new Event('input',{bubbles:true}));
                const b = Array.from(document.querySelectorAll("button, input[type='submit']")).find(el => {
                    const t = (el.innerText || el.value || "").toLowerCase();
                    return t.includes("submit") || t.includes("verify") || t.includes("continue");
                });
                if (b) { b.click(); return true; }
                return false;
            """
            if browser.execute_script(code_js, code):
                time.sleep(2)
                return jsonify(current_state())
            return jsonify({"ok": False, "status": "CODE_FIELD_NOT_FOUND"}), 400
    except Exception as e: return jsonify({"ok": False, "error": str(e)}), 500

@app.route("/validate-session", methods=["GET"])
def validate_session():
    try:
        with driver_lock:
            browser = ensure_driver()
            orig = browser.current_url
            browser.get("https://www.linkedin.com/jobs/")
            time.sleep(2)
            auth = "linkedin.com/jobs" in browser.current_url and "login" not in browser.current_url
            if not auth:
                browser.get(orig) if orig else browser.get("https://www.linkedin.com/login/")
            return jsonify({
                "ok": True,
                "authenticated": auth, 
                "hasLinkedInCookie": has_li_at_cookie(browser), 
                "currentUrl": browser.current_url
            })
    except Exception as e: return jsonify({"ok": False, "authenticated": False, "error": str(e)}), 500

if __name__ == "__main__":
    print("[Flask Helper] Starting server...", flush=True)
    print("--- REGISTERED FLASK ROUTES ---", flush=True)
    for rule in app.url_map.iter_rules():
        print(f"FLASK_ROUTE: {rule}", flush=True)
    print("--------------------------------", flush=True)
    
    port = int(os.environ.get("MANUAL_LOGIN_HELPER_PORT", 8765))
    app.run(host="0.0.0.0", port=port, threaded=True)
