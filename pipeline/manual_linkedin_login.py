from __future__ import annotations
import os
import sys
import threading
import time
import traceback
import json
from pathlib import Path
from flask import Flask, jsonify, request, send_file
from werkzeug.exceptions import NotFound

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

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
LINKEDIN_ROOT = WORKSPACE_ROOT / "linkdin_automation"
if str(LINKEDIN_ROOT) not in sys.path:
    sys.path.append(str(LINKEDIN_ROOT))

# Delayed imports for performance
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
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
    "linkedinLoaded": False
}

app = Flask(__name__)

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

def _ensure_linkedin_navigation(browser):
    """Force navigation to LinkedIn login if on blank/wrong page."""
    url = (browser.current_url or "").lower()
    if any(m in url for m in ["chrome://", "new-tab-page", "google.com"]) or "linkedin.com" not in url:
        print(f"[Flask Helper] Recovering from {url} to LinkedIn login...", flush=True)
        browser.get("https://www.linkedin.com/login/")
        # Short wait
        for _ in range(16): # 8s max
            if "linkedin.com" in browser.current_url:
                login_telemetry["linkedinLoaded"] = True
                break
            time.sleep(0.5)

def ensure_driver():
    global driver, options, actions, wait
    with driver_lock:
        if _driver_is_alive():
            _bind_run_ai_bot()
            _ensure_linkedin_navigation(driver)
            return driver
            
        print("[Flask Helper] Starting new Chrome session (timeout 8s)...", flush=True)
        o, d, a, w = createChromeSession(force_stable=True)
        options, driver, actions, wait = o, d, a, w
        _bind_run_ai_bot()
        
        login_telemetry["startupUrl"] = driver.current_url
        _ensure_linkedin_navigation(driver)
        login_telemetry["finalUrlAfterLaunch"] = driver.current_url
        login_telemetry["driverAlive"] = True
        
        print(f"[Flask Helper] Browser ready. URL: {driver.current_url}", flush=True)
        return driver

def has_li_at_cookie(browser) -> bool:
    try:
        return bool(browser.get_cookie("li_at"))
    except:
        return False

def _detect_status(browser):
    url = (browser.current_url or "").lower()
    page_source = (browser.page_source or "").lower()
    title = (browser.title or "").lower()
    
    # 1. Social Login Blocked
    if any(s in url for s in ["login.live.com","microsoftonline.com","accounts.google.com","appleid.apple.com"]):
        return "SOCIAL_LOGIN_REDIRECT_BLOCKED"
    
    # 2. Success
    if has_li_at_cookie(browser) or any(m in url for m in ["/feed", "/jobs", "/mynetwork", "/in/"]):
        return "LOGIN_SUCCESS"
    
    # 3. Challenge (Only if patterns exist)
    challenge_urls = ["/checkpoint", "/challenge", "/captcha"]
    challenge_markers = ["security verification", "verification code", "enter code", "pin", "checkpoint"]
    
    is_challenge_url = any(m in url for m in challenge_urls)
    is_challenge_content = any(m in title or m in page_source for m in challenge_markers)
    
    if is_challenge_url or is_challenge_content:
        # Final safety: don't call normal login a challenge
        if "linkedin.com/login" in url and not is_challenge_content:
            return "LOGIN_REQUIRED"
        if ("checkpoint" in url or "challenge" in url or is_challenge_content):
            return "LOGIN_CHALLENGE_REQUIRED"
    
    # 4. Failed
    if any(m in page_source for m in ["invalid credentials", "incorrect password", "couldn\u2019t sign you in", "error-for-password"]):
        return "LOGIN_FAILED"
    
    # 5. Default
    if "linkedin.com/login" in url:
        return "LOGIN_REQUIRED"
    return "LOGIN_IN_PROGRESS"

def current_state():
    with driver_lock:
        browser = ensure_driver()
        login_telemetry["seleniumUrl"] = browser.current_url
        login_telemetry["pageTitle"] = browser.title
        login_telemetry["driverAlive"] = True
        login_telemetry["authCookiesExist"] = has_li_at_cookie(browser)
        
        # Immediate recovery check
        url_lower = login_telemetry["seleniumUrl"].lower()
        if not any(m in url_lower for m in ["linkedin.com", "about:blank"]):
             _ensure_linkedin_navigation(browser)
             login_telemetry["seleniumUrl"] = browser.current_url
             login_telemetry["pageTitle"] = browser.title

        status = _detect_status(browser)
        login_telemetry["finalStatus"] = status
        login_telemetry["challengeDetected"] = (status == "LOGIN_CHALLENGE_REQUIRED")

        return {
            "ok": True,
            "status": status,
            "currentUrl": login_telemetry["seleniumUrl"],
            "pageTitle": login_telemetry["pageTitle"],
            "driverAlive": login_telemetry["driverAlive"],
            "hasLinkedInCookie": login_telemetry["authCookiesExist"],
            "telemetry": login_telemetry
        }

def save_debug_artifacts_on_failure(browser):
    try:
        debug_dir = Path("/app/data/debug") if os.path.exists("/app") else Path("data/debug")
        debug_dir.mkdir(parents=True, exist_ok=True)
        browser.save_screenshot(str(debug_dir / "linkedin-login-failure.png"))
        with open(debug_dir / "linkedin-login-failure.html", "w", encoding="utf-8") as f:
            f.write(browser.page_source)
        with open(debug_dir / "linkedin-login-debug.json", "w", encoding="utf-8") as f:
            json.dump(login_telemetry, f, indent=2)
    except Exception as e:
        print(f"[Flask Helper] Debug save failed: {e}", flush=True)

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

# --- STANDARDIZED ROUTES ---

@app.route("/", methods=["GET", "HEAD"])
def root():
    routes = [str(rule) for rule in app.url_map.iter_rules()]
    print(f"[Flask Helper] Root Ping Received (Method={request.method})", flush=True)
    return jsonify({
        "ok": True, 
        "status": "MANUAL_LOGIN_HELPER_READY", 
        "availableRoutes": routes
    })

@app.route("/health", methods=["GET"])
def health():
    routes = [str(rule) for rule in app.url_map.iter_rules()]
    return jsonify({
        "ok": True,
        "status": "HEALTH_CHECK_OK",
        "availableRoutes": routes
    })

@app.route("/start", methods=["POST"])
def start_login():
    with driver_lock:
        browser = ensure_driver()
        _ensure_linkedin_navigation(browser)
        login_telemetry["finalStatus"] = _detect_status(browser)
        return jsonify(current_state())

@app.route("/status", methods=["GET"])
def get_status():
    with driver_lock:
        browser = ensure_driver()
        if login_telemetry["finalStatus"] in ["IDLE", "LOGIN_IN_PROGRESS"]:
            login_telemetry["finalStatus"] = _detect_status(browser)
        return jsonify(current_state())

@app.route("/screenshot", methods=["GET"])
def get_screenshot():
    debug_dir = Path("/app/data/debug") if os.path.exists("/app") else Path("data/debug")
    debug_dir.mkdir(parents=True, exist_ok=True)
    path = debug_dir / "login_live.png"
    with driver_lock:
        browser = ensure_driver()
        _ensure_linkedin_navigation(browser)
        browser.save_screenshot(str(path))
    return send_file(str(path), mimetype='image/png')

@app.route("/credentials", methods=["POST"])
def submit_credentials():
    global login_telemetry
    
    # Mandatory JSON logging
    content_type = request.headers.get("Content-Type", "N/A")
    data_raw = request.get_data(as_text=True)
    print(f"[Flask Helper] /credentials INCOMING: Method={request.method} Content-Type={content_type} is_json={request.is_json}", flush=True)
    print(f"[Flask Helper] Data Preview: {data_raw[:500]}", flush=True)

    payload = request.get_json(silent=True) or {}
    
    # Support multiple key formats
    user = str(payload.get("email") or payload.get("username") or payload.get("linkedinEmail") or "").strip()
    pwd = str(payload.get("password") or payload.get("linkedinPassword") or "").strip()
    
    print(f"[Flask Helper] Parsed: userPresent={bool(user)} pwdPresent={bool(pwd)}", flush=True)

    if not user or not pwd:
        return jsonify({
            "ok": False, 
            "status": "MISSING_CREDENTIALS", 
            "error": "Missing email or password",
            "receivedKeys": list(payload.keys())
        }), 400

    login_telemetry["finalStatus"] = "LOGIN_IN_PROGRESS"
    start_t = time.time()
    
    try:
        with driver_lock:
            browser = ensure_driver()
            _bind_run_ai_bot()
            _ensure_linkedin_navigation(browser)

            fill_js = """
                const [u, p] = arguments;
                const email = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                const pass = document.querySelector("#password") || document.querySelector('input[name="session_password"]');
                if (!email || !pass) return { ok: false };
                
                document.querySelectorAll('button, a').forEach(el => {
                    const t = (el.innerText || "").toLowerCase();
                    if (t.includes("google") || t.includes("microsoft") || t.includes("apple")) {
                        el.onclick = (e) => { e.preventDefault(); e.stopPropagation(); return false; };
                    }
                });

                const set = (el, v) => {
                    el.scrollIntoView({block:'center'}); el.focus();
                    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
                    if (d?.set) d.set.call(el, v); else el.value = v;
                    el.dispatchEvent(new Event('input', {bubbles:true}));
                    el.dispatchEvent(new Event('change', {bubbles:true}));
                };
                set(email, u); set(pass, p);
                return { ok: true, u: email.value === u, p: pass.value.length > 0 };
            """
            res = browser.execute_script(fill_js, user, pwd) or {}
            if not res.get("ok"): 
                login_telemetry["finalStatus"] = "FIELD_VALUE_NOT_SET"
                return jsonify({"ok": False, "status": "FIELD_VALUE_NOT_SET"}), 400
            
            login_telemetry["typedEmail"], login_telemetry["typedPassword"] = res.get("u"), res.get("p")

            btn_js = """
                const email = document.querySelector("#username") || document.querySelector('input[name="session_key"]');
                const form = email?.closest("form");
                if (!form) return null;
                const btn = Array.from(form.querySelectorAll("button")).find(b => {
                    const t = (b.innerText || "").toLowerCase();
                    if (t.includes("google") || t.includes("microsoft") || t.includes("apple")) return false;
                    return b.type === "submit" || t.trim().toLowerCase() === "sign in" || t.trim().toLowerCase() === "submit";
                });
                return btn ? { text: btn.innerText || btn.textContent } : null;
            """
            btn_info = browser.execute_script(btn_js)
            if not btn_info:
                login_telemetry["finalStatus"] = "LINKEDIN_SUBMIT_BUTTON_NOT_FOUND"
                return jsonify({"ok": False, "status": "LINKEDIN_SUBMIT_BUTTON_NOT_FOUND"}), 400
            
            login_telemetry["submitButtonFound"] = True
            login_telemetry["submitButtonText"] = btn_info.get("text")

            for m in ["SELENIUM_CLICK", "JS_CLICK", "ENTER"]:
                if time.time() - start_t > 15: break
                login_telemetry["lastAction"] = f"Click via {m}"
                if m == "SELENIUM_CLICK":
                    try:
                        el = browser.find_element(By.CSS_SELECTOR, "form button[type='submit']")
                        ActionChains(browser).move_to_element(el).click().perform()
                    except: pass
                elif m == "JS_CLICK":
                    browser.execute_script("document.querySelector('#username').closest('form').querySelector('button[type=\"submit\"], button').click()")
                elif m == "ENTER":
                    try: browser.find_element(By.ID, "password").send_keys(Keys.ENTER)
                    except: pass
                
                login_telemetry["submitClicked"] = True
                tw = time.time()
                while time.time() - tw < 3:
                    s = _detect_status(browser)
                    if s != "LOGIN_IN_PROGRESS":
                        login_telemetry["finalStatus"] = s
                        return jsonify(current_state())
                    time.sleep(0.5)

            login_telemetry["finalStatus"] = "LOGIN_TIMEOUT"
            save_debug_artifacts_on_failure(browser)
            return jsonify(current_state())
    except Exception as e:
        login_telemetry["lastError"] = str(e)
        return jsonify({"ok": False, "error": str(e)}), 500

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
                tw = time.time()
                while time.time() - tw < 10:
                    if _detect_status(browser) == "LOGIN_SUCCESS":
                        login_telemetry["finalStatus"] = "LOGIN_SUCCESS"
                        return jsonify({"ok": True, "status": "LOGIN_SUCCESS"})
                    time.sleep(1)
                return jsonify({"ok": True, "status": "CODE_SUBMITTED"})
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
