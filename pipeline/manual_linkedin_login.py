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
            return os.path.abspath(os.path.normpath(render_path))

    if env_profile:
        os.makedirs(env_profile, exist_ok=True)
        return os.path.abspath(os.path.normpath(env_profile))

    default_path = "/app/data/chrome/linkedin-profile" if is_linux else "/tmp/chrome-profile"
    os.makedirs(default_path, exist_ok=True)
    return os.path.abspath(os.path.normpath(default_path))

PERSISTENT_PROFILE = _get_chrome_profile_dir()
os.environ["BROWSER_PROFILE_DIR"] = PERSISTENT_PROFILE
os.environ["PIPELINE_BROWSER_PROFILE_DIR"] = PERSISTENT_PROFILE
IS_RENDER = os.name == 'posix' and (os.path.exists("/app") or os.environ.get("RENDER") == "true")

def _force_manual_login_visible_browser():
    os.environ["HEADLESS"] = "false"
    os.environ["PIPELINE_CHROME_HEADLESS"] = "false"
    os.environ["PIPELINE_DISABLE_HEADLESS"] = "true"
    os.environ["PIPELINE_USE_XVFB"] = "true"

_force_manual_login_visible_browser()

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

EMAIL_SELECTORS = [
    (By.ID, "username"),
    (By.NAME, "session_key"),
    (By.CSS_SELECTOR, "input[type='email']"),
    (By.CSS_SELECTOR, "input[id*='username']"),
    (By.CSS_SELECTOR, "input[id*='email']"),
    (By.CSS_SELECTOR, "input[name='session_key']"),
    (By.CSS_SELECTOR, "input[autocomplete='username']"),
    (By.CSS_SELECTOR, ".login__form_input--floating #username"),
    (By.CSS_SELECTOR, "form.login__form input[type='text']"),
]

PASSWORD_SELECTORS = [
    (By.ID, "password"),
    (By.NAME, "session_password"),
    (By.CSS_SELECTOR, "input[type='password']"),
    (By.CSS_SELECTOR, "input[id*='password']"),
    (By.CSS_SELECTOR, "input[name='session_password']"),
    (By.CSS_SELECTOR, "input[autocomplete='current-password']"),
    (By.CSS_SELECTOR, ".login__form_input--floating #password"),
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

def kill_stale_chrome():
    log_event("Killing stale Chrome/Chromedriver processes...")
    if os.name == 'posix':
        try:
            import subprocess
            subprocess.run("pkill -f chromium || true", shell=True, check=False)
            subprocess.run("pkill -f chromedriver || true", shell=True, check=False)
            log_event("Killed stale Chrome/Chromedriver processes")
        except Exception as e:
            log_event(f"Error killing processes: {e}")
    elif os.name == 'nt':
        import subprocess
        # 1. Kill chromedriver.exe
        try:
            subprocess.run("taskkill /F /IM chromedriver.exe /T", shell=True, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            log_event("Attempted taskkill on chromedriver.exe")
        except Exception as e:
            log_event(f"Error running taskkill for chromedriver: {e}")

        # 2. Kill only chrome.exe processes matching our profile folder
        profile_norm = os.path.normpath(PERSISTENT_PROFILE).lower()
        log_event(f"Looking for chrome.exe processes with command line containing profile: {profile_norm}")
        pids_to_kill = []
        
        # Try wmic first
        try:
            output = subprocess.check_output('wmic process where "name=\'chrome.exe\'" get processid,commandline', shell=True)
            lines = output.decode('utf-8', errors='ignore').splitlines()
            for line in lines:
                line = line.strip()
                if not line:
                    continue
                if "chrome-profile" in line.lower() or profile_norm in line.lower():
                    parts = line.split()
                    if parts:
                        pid_str = parts[-1]
                        if pid_str.isdigit():
                            pids_to_kill.append(int(pid_str))
        except Exception as e:
            log_event(f"wmic query failed: {e}. Trying PowerShell...")
            # Fallback to PowerShell
            try:
                ps_cmd = 'Get-CimInstance Win32_Process -Filter "Name = \'chrome.exe\'" | Select-Object ProcessId, CommandLine | ConvertTo-Json'
                output = subprocess.check_output(['powershell', '-Command', ps_cmd], text=True)
                if output.strip():
                    data = json.loads(output)
                    if isinstance(data, dict):
                        data = [data]
                    for proc in data:
                        cmdline = proc.get("CommandLine") or ""
                        pid = proc.get("ProcessId")
                        if pid and ("chrome-profile" in cmdline.lower() or profile_norm in cmdline.lower()):
                            pids_to_kill.append(int(pid))
            except Exception as pe:
                log_event(f"PowerShell query failed: {pe}")

        if pids_to_kill:
            log_event(f"Found stale automated chrome processes: {pids_to_kill}. Killing...")
            for pid in pids_to_kill:
                try:
                    subprocess.run(f"taskkill /F /PID {pid} /T", shell=True, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    log_event(f"Killed process PID {pid}")
                except Exception as e:
                    log_event(f"Failed to kill process PID {pid}: {e}")
        else:
            log_event("No stale automated chrome processes found to kill.")

def remove_lock_files():
    log_event("Removing Chrome lock files if present...")
    lock_files = [
        os.path.join(PERSISTENT_PROFILE, "SingletonLock"),
        os.path.join(PERSISTENT_PROFILE, "SingletonSocket"),
        os.path.join(PERSISTENT_PROFILE, "SingletonCookie")
    ]
    for lf in lock_files:
        if os.path.exists(lf):
            try:
                os.remove(lf)
                log_event(f"Removed lock file: {lf}")
            except Exception as e:
                log_event(f"Failed to remove lock file {lf}: {e}")

def _driver_is_alive() -> bool:
    global driver
    if not driver: return False
    try:
        if not driver.window_handles:
            return False
        _ = driver.current_url
        return True
    except Exception as e:
        log_event(f"Driver health check failed: {e}")
        return False

def _is_social_login_url(url: str) -> bool:
    lowered = (url or "").lower()
    return any(marker in lowered for marker in SOCIAL_LOGIN_HOST_MARKERS)

def force_reset_to_linkedin_login(browser):
    log_event("Force resetting to LinkedIn login...")
    try:
        browser.get("https://www.linkedin.com/login")
    except Exception as e:
        log_event(f"Error navigating to login: {e}")
    start_time = time.time()
    while time.time() - start_time < 10:
        try:
            if "linkedin.com/login" in browser.current_url.lower():
                break
        except Exception:
            pass
        time.sleep(0.5)

def check_and_block_social_login(browser) -> str | None:
    try:
        url_lower = (browser.current_url or "").lower()
    except Exception:
        return None

    # If Microsoft page appears
    if "login.live.com" in url_lower or "microsoftonline.com" in url_lower:
        login_telemetry["lastAction"] = "Blocked Microsoft redirect and returned to LinkedIn login"
        log_event("Microsoft redirect detected. Blocking and returning to LinkedIn login.")
        try:
            browser.get("https://www.linkedin.com/login")
        except Exception as e:
            log_event(f"Failed to navigate back from Microsoft page: {e}")
        login_telemetry["lastError"] = "Microsoft login blocked. Use LinkedIn direct login only."
        return "MICROSOFT"

    # If other social pages appear
    if any(marker in url_lower for marker in ["accounts.google.com", "appleid.apple.com"]):
        login_telemetry["lastAction"] = "Blocked social redirect and returned to LinkedIn login"
        log_event("Social redirect detected. Blocking and returning to LinkedIn login.")
        try:
            browser.get("https://www.linkedin.com/login")
        except Exception as e:
            log_event(f"Failed to navigate back from social page: {e}")
        login_telemetry["lastError"] = "Social login blocked. Use LinkedIn direct login only."
        return "SOCIAL"

    return None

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
            check_and_block_social_login(driver)
            return driver
            
        log_event("Driver not alive or healthy. Starting/Restarting Chrome...")
        if driver:
            try:
                driver.quit()
            except Exception as e:
                log_event(f"Error quitting dead driver: {e}")
            driver = None

        kill_stale_chrome()
        remove_lock_files()
            
        _force_manual_login_visible_browser()
        headless = False
        print("HEADLESS=false", flush=True)
        log_event(f"Starting new Chrome session (Headless={headless})...")
        print(f"[DEBUG] Calling createChromeSession...", flush=True)
        
        o, d, a, w = createChromeSession(force_stable=True, force_headless=False)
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
        print("Chrome is ready", flush=True)
        check_and_block_social_login(driver)
        return driver

def has_li_at_cookie(browser) -> bool:
    try:
        return bool(browser.get_cookie("li_at"))
    except:
        return False

def _find_visible_element(browser, selectors, require_enabled: bool = False, timeout: float = 5.0):
    start_time = time.time()
    last_error = None
    while True:
        for by, selector in selectors:
            try:
                try:
                    elements = browser.find_elements(by, selector)
                except Exception:
                    elements = [browser.find_element(by, selector)]

                for element in elements:
                    if not element.is_displayed():
                        continue
                    if require_enabled and not element.is_enabled():
                        continue
                    return element, (by, selector)
            except Exception as e:
                last_error = e
        if time.time() - start_time >= timeout:
            break
        time.sleep(0.2)
    raise RuntimeError("No matching visible element found") from last_error

def _set_text_field(browser, element, value: str, field_name: str) -> None:
    last_error = None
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

    raise RuntimeError(f"Unable to fill {field_name} field") from last_error

def _fill_credentials(browser, email: str, password: str, navigate: bool = False) -> None:
    force_reset_to_linkedin_login(browser)

    email_element, email_selector = _find_visible_element(browser, EMAIL_SELECTORS)
    log_event(f"email field found using selector: {email_selector[1]}")

    login_telemetry["lastAction"] = "Typing email"
    _set_text_field(browser, email_element, email, "email")
    login_telemetry["typedEmail"] = True
    log_event("email filled")

    password_element, password_selector = _find_visible_element(browser, PASSWORD_SELECTORS)
    log_event(f"password field found using selector: {password_selector[1]}")

    login_telemetry["lastAction"] = "Typing password"
    _set_text_field(browser, password_element, password, "password")
    login_telemetry["typedPassword"] = True
    log_event("password filled")

    try:
        filled_email = email_element.get_attribute("value")
        filled_password = password_element.get_attribute("value")
        log_event(f"values verified: email_len={len(filled_email or '')}, password_len={len(filled_password or '')}")
    except Exception as e:
        log_event(f"values verified check failed: {e}")

def _click_login_submit(browser) -> None:
    # Verify we are on linkedin.com/login page
    curr_url = (browser.current_url or "").lower()
    if "linkedin.com/login" not in curr_url:
        raise RuntimeError(f"Cannot click submit, browser not on LinkedIn login page (URL: {curr_url})")

    # Verify email/password fields are not empty on the page before submit
    email_el, _ = _find_visible_element(browser, EMAIL_SELECTORS)
    pass_el, _ = _find_visible_element(browser, PASSWORD_SELECTORS)
    email_val = (email_el.get_attribute("value") or "").strip()
    pass_val = (pass_el.get_attribute("value") or "").strip()
    if not email_val:
        raise RuntimeError("Email field on page is empty before click!")
    if not pass_val:
        raise RuntimeError("Password field on page is empty before click!")

    login_telemetry["submitButtonFound"] = False
    login_telemetry["submitButtonText"] = "N/A"

    try:
        email_el_id = browser.find_element(By.ID, "username")
        form_el = email_el_id.find_element(By.XPATH, "./ancestor::form")
        button = form_el.find_element(By.CSS_SELECTOR, "button[type='submit']")
        log_event("submit button found inside LinkedIn form")
    except Exception as e:
        log_event(f"Failed to find submit button using By.ID 'username' ancestor: {e}. Trying fallback form-ancestor selector...")
        if hasattr(email_el, "find_element"):
            try:
                form_el = email_el.find_element(By.XPATH, "./ancestor::form")
                button = form_el.find_element(By.CSS_SELECTOR, "button[type='submit']")
                log_event("submit button found inside LinkedIn form (fallback selector)")
            except Exception as ex:
                raise RuntimeError(f"Could not find form-scoped submit button: {ex}")
        else:
            try:
                button = browser.find_element(By.CSS_SELECTOR, "button[type='submit']")
                log_event("submit button found inside LinkedIn form (FakeBrowser/test mock direct find)")
            except Exception as ex:
                raise RuntimeError(f"Could not find submit button: {ex}")

    if not button.is_displayed() or not button.is_enabled():
        raise RuntimeError("Login form submit button is not visible or enabled!")

    login_telemetry["submitButtonFound"] = True
    login_telemetry["submitButtonText"] = (getattr(button, "text", "") or "button[type='submit']").strip()
    button.click()
    log_event("submit clicked")
    login_telemetry["submitClicked"] = "YES"

def wait_after_login_submit(browser) -> str | None:
    log_event("Waiting up to 10 seconds for login post-submit state...")
    start_time = time.time()
    blocked_status = None
    while time.time() - start_time < 10.0:
        blocked = check_and_block_social_login(browser)
        if blocked:
            log_event(f"Social redirect blocked during post-submit wait: {blocked}. Stopping.")
            blocked_status = blocked
            break
            
        status = _detect_status(browser)
        if status in ["LOGIN_SUCCESS", "LOGIN_CHALLENGE_REQUIRED", "LOGIN_FAILED"]:
            log_event(f"Terminal state detected in post-submit wait: {status}")
            break
            
        time.sleep(0.5)

    try:
        final_url = browser.current_url
    except Exception as e:
        final_url = f"Error reading URL: {e}"
        
    has_cookie = has_li_at_cookie(browser)
    log_event(f"current URL after submit: {final_url}")
    log_event(f"li_at cookie found or not: {has_cookie}")
    return blocked_status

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
        check_and_block_social_login(browser)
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
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or data.get("linkedinEmail") or "").strip()
    password = str(data.get("password") or data.get("linkedinPassword") or "")

    email_present = str(bool(email)).lower()
    password_present = str(bool(password)).lower()
    print(f"emailPresent={email_present} passwordPresent={password_present}", flush=True)

    if not email or not password:
        return jsonify({
            "ok": False,
            "status": "MISSING_CREDENTIALS",
            "error": "Missing email/password. Login not attempted.",
            "receivedKeys": list(data.keys())
        }), 400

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
    try:
        with driver_lock:
            browser = ensure_driver()
            # Double check driver health inside
            _ = browser.current_url
            if _is_blank_or_browser_url(browser.current_url or ""):
                _ensure_linkedin_navigation(browser)
            browser.save_screenshot(str(path))
        return send_file(str(path), mimetype='image/png')
    except Exception as e:
        log_event(f"Screenshot failed due to Chrome crash/error: {e}")
        global driver
        if driver:
            try:
                driver.quit()
            except:
                pass
            driver = None
        return jsonify({
            "ok": False,
            "error": "Chrome crashed",
            "needsRestart": True
        }), 500

@app.route("/control", methods=["POST"])
def control_browser():
    data = request.get_json(silent=True) or {}
    action = str(data.get("action") or "").strip().lower()

    if action != "reset_login_page":
        email = str(data.get("email") or data.get("linkedinEmail") or "").strip()
        password = str(data.get("password") or data.get("linkedinPassword") or "")
        email_present = str(bool(email)).lower()
        password_present = str(bool(password)).lower()
        print(f"emailPresent={email_present} passwordPresent={password_present}", flush=True)

        if not email or not password:
            return jsonify({
                "ok": False,
                "status": "MISSING_CREDENTIALS",
                "error": "Missing email/password. Login not attempted.",
                "receivedKeys": list(data.keys())
            }), 400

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
            elif action == "reset_login_page":
                log_event("Performing Reset LinkedIn Login Page action...")
                try:
                    browser.get("https://www.linkedin.com/logout")
                    time.sleep(1)
                except Exception as e:
                    log_event(f"Error navigating to logout: {e}")
                
                try:
                    browser.delete_all_cookies()
                except Exception as e:
                    log_event(f"Error deleting cookies: {e}")
                
                try:
                    browser.execute_script("window.localStorage.clear(); window.sessionStorage.clear();")
                except Exception as e:
                    log_event(f"Error clearing storage: {e}")
                
                try:
                    browser.get("https://www.linkedin.com/login")
                except Exception as e:
                    log_event(f"Error navigating to login: {e}")
                
                login_telemetry["lastAction"] = "Reset LinkedIn Login Page"
            else:
                return jsonify({"ok": False, "status": "INVALID_CONTROL_ACTION", "error": f"Unsupported control action: {action}"}), 400

            time.sleep(0.4)
            check_and_block_social_login(browser)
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
    email = str(data.get("email") or data.get("linkedinEmail") or "").strip()
    password = str(data.get("password") or data.get("linkedinPassword") or "")
    action = str(data.get("action") or "login").strip().lower()

    print(f"FLASK_CREDENTIALS_CONTENT_TYPE={content_type}", flush=True)
    print(f"FLASK_CREDENTIALS_KEYS={list(data.keys())}", flush=True)
    print(f"FLASK_CREDENTIALS_EMAIL_PRESENT={bool(email)}", flush=True)
    print(f"FLASK_CREDENTIALS_PASSWORD_PRESENT={bool(password)}", flush=True)
    print(f"emailPresent={str(bool(email)).lower()} passwordPresent={str(bool(password)).lower()} action={action}", flush=True)

    if not email or not password:
        return jsonify({
            "ok": False,
            "status": "MISSING_CREDENTIALS",
            "error": "Missing email/password. Login not attempted.",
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
            _fill_credentials(browser, email, password, navigate=True)
            login_telemetry["lastAction"] = "Submitting login form"
            _click_login_submit(browser)
            login_telemetry["submitClicked"] = True

            blocked_status = wait_after_login_submit(browser)

            if blocked_status == "MICROSOFT":
                return jsonify({
                    "ok": False,
                    "status": "MICROSOFT_LOGIN_BLOCKED",
                    "error": "Microsoft login blocked. Use LinkedIn direct login only."
                }), 400
            elif blocked_status == "SOCIAL":
                return jsonify({
                    "ok": False,
                    "status": "SOCIAL_LOGIN_BLOCKED",
                    "error": "Social login blocked. Use LinkedIn direct login only."
                }), 400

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
    email = str(data.get("email") or data.get("linkedinEmail") or "").strip()
    password = str(data.get("password") or data.get("linkedinPassword") or "")

    email_present = str(bool(email)).lower()
    password_present = str(bool(password)).lower()
    print(f"emailPresent={email_present} passwordPresent={password_present}", flush=True)

    if not email or not password:
        return jsonify({
            "ok": False,
            "status": "MISSING_CREDENTIALS",
            "error": "Missing email/password. Login not attempted.",
            "receivedKeys": list(data.keys())
        }), 400

    field_type = str(data.get("field") or data.get("type") or "").lower()
    value = str(data.get("value") or "")
    
    if not field_type or not value:
        return jsonify({"ok": False, "status": "MISSING_PARAMS", "error": "Missing field type or value"}), 400

    selectors_map = {
        "email": EMAIL_SELECTORS,
        "password": PASSWORD_SELECTORS,
        "code": [
            (By.CSS_SELECTOR, "input[name='pin']"),
            (By.CSS_SELECTOR, "input[name='verification_code']"),
            (By.CSS_SELECTOR, "input[id*='code']"),
            (By.CSS_SELECTOR, "input[aria-label*='code']"),
        ]
    }

    selectors = selectors_map.get(field_type)
    if not selectors:
        return jsonify({"ok": False, "status": "INVALID_TYPE", "error": f"Invalid field type: {field_type}"}), 400

    try:
        with driver_lock:
            browser = ensure_driver()
            found = False
            for by, selector in selectors:
                try:
                    el = browser.find_element(by, selector)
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
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or data.get("linkedinEmail") or "").strip()
    password = str(data.get("password") or data.get("linkedinPassword") or "")
    action = str(data.get("action") or "login").strip().lower()

    email_present = str(bool(email)).lower()
    password_present = str(bool(password)).lower()
    print(f"emailPresent={email_present} passwordPresent={password_present}", flush=True)

    if not email or not password:
        return jsonify({
            "ok": False,
            "status": "MISSING_CREDENTIALS",
            "error": "Missing email/password. Login not attempted.",
            "receivedKeys": list(data.keys()),
        }), 400

    try:
        with driver_lock:
            browser = ensure_driver()
            login_telemetry["typedEmail"] = False
            login_telemetry["typedPassword"] = False
            login_telemetry["submitClicked"] = False
            login_telemetry["lastAction"] = "Clicking Login/Submit"
            _fill_credentials(browser, email, password, navigate=False)
            _click_login_submit(browser)
            login_telemetry["submitClicked"] = True

            blocked_status = wait_after_login_submit(browser)

            if blocked_status == "MICROSOFT":
                return jsonify({
                    "ok": False,
                    "status": "MICROSOFT_LOGIN_BLOCKED",
                    "error": "Microsoft login blocked. Use LinkedIn direct login only."
                }), 400
            elif blocked_status == "SOCIAL":
                return jsonify({
                    "ok": False,
                    "status": "SOCIAL_LOGIN_BLOCKED",
                    "error": "Social login blocked. Use LinkedIn direct login only."
                }), 400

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
            # Try to find the code input element using pure Selenium
            code_selectors = [
                (By.CSS_SELECTOR, "input[name='pin']"),
                (By.CSS_SELECTOR, "input[name='verification_code']"),
                (By.CSS_SELECTOR, "input[id*='code']"),
                (By.CSS_SELECTOR, "input[aria-label*='code']"),
                (By.CSS_SELECTOR, "input[type='text'][maxlength='6']"),
            ]
            
            code_el = None
            for by, sel in code_selectors:
                try:
                    el = browser.find_element(by, sel)
                    if el.is_displayed():
                        code_el = el
                        break
                except:
                    continue
            
            if not code_el:
                return jsonify({"ok": False, "status": "CODE_FIELD_NOT_FOUND"}), 400
            
            # Fill OTP code
            code_el.click()
            code_el.clear()
            code_el.send_keys(code)
            
            # Try to find submit button
            submit_selectors = [
                (By.CSS_SELECTOR, "button[type='submit']"),
                (By.CSS_SELECTOR, "#email-pin-submit-button"),
                (By.XPATH, '//button[contains(., "Submit") or contains(., "Verify") or contains(., "Continue")]'),
                (By.CSS_SELECTOR, "input[type='submit']"),
            ]
            
            submit_el = None
            for by, sel in submit_selectors:
                try:
                    el = browser.find_element(by, sel)
                    if el.is_displayed():
                        submit_el = el
                        break
                except:
                    continue
            
            if not submit_el:
                return jsonify({"ok": False, "status": "SUBMIT_BUTTON_NOT_FOUND"}), 400
                
            submit_el.click()
            time.sleep(3)
            return jsonify(current_state())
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
    
    # Pre-warm Chrome once on server startup in a background thread
    def pre_warm():
        try:
            print("[Flask Helper] Pre-warming Chrome browser session...", flush=True)
            ensure_driver()
        except Exception as e:
            print(f"[Flask Helper] Error pre-warming Chrome session: {e}", flush=True)

    threading.Thread(target=pre_warm, daemon=True).start()

    port = int(os.environ.get("MANUAL_LOGIN_HELPER_PORT", 8765))
    app.run(host="0.0.0.0", port=port, threaded=True)
