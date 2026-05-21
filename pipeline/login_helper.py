import os
import sys
import json
import time
import traceback
from pathlib import Path

# Add linkdin_automation to python search path
WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
sys.path.append(str(WORKSPACE_ROOT / "linkdin_automation"))

# Set default envs if not set
if not os.environ.get("HEADLESS"):
    os.environ["HEADLESS"] = "true"
if not os.environ.get("BROWSER_PROFILE_DIR") or os.environ.get("BROWSER_PROFILE_DIR") == "/tmp/chrome-profile":
    if os.name == 'posix':
        os.environ["BROWSER_PROFILE_DIR"] = "/tmp/chrome-profile"
    else:
        import tempfile
        os.environ["BROWSER_PROFILE_DIR"] = os.path.join(tempfile.gettempdir(), "chrome-profile")

from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from modules.open_chrome import createChromeSession
from runAiBot import is_logged_in_LN, find_first_visible_login_element, fill_login_input, submit_linkedin_login_form

def get_screenshot_path():
    profile_dir = os.environ.get("BROWSER_PROFILE_DIR")
    if not profile_dir or profile_dir == "/tmp/chrome-profile":
        if os.name == 'posix':
            profile_dir = "/tmp/chrome-profile"
        else:
            import tempfile
            profile_dir = os.path.join(tempfile.gettempdir(), "chrome-profile")
    os.makedirs(profile_dir, exist_ok=True)
    return os.path.join(profile_dir, "login_screenshot.png")

def save_screenshot(driver):
    path = get_screenshot_path()
    try:
        driver.save_screenshot(path)
        print(f"SCREENSHOT_SAVED_TO: {path}", flush=True)
    except Exception as e:
        print(f"ERROR_SAVING_SCREENSHOT: {e}", flush=True)

def check_login_status(driver):
    current_url = (driver.current_url or "").lower()
    print(f"CURRENT_URL: {driver.current_url}", flush=True)
    print(f"PAGE_TITLE: {driver.title}", flush=True)
    
    if is_logged_in_LN():
        print("LOGIN_STATUS: LOGIN_SUCCESS", flush=True)
        return True
    
    if any(marker in current_url for marker in ("/checkpoint", "/challenge", "/captcha")):
        print("LOGIN_STATUS: LOGIN_REQUIRED_CHECKPOINT", flush=True)
    else:
        print("LOGIN_STATUS: LOGIN_REQUIRED", flush=True)
    return False

def action_check():
    print("ACTION_CHECK_STARTED", flush=True)
    driver = None
    try:
        driver = createChromeSession(force_stable=True)
        import runAiBot
        runAiBot.driver = driver
        driver.get("https://www.linkedin.com")
        time.sleep(5)
        save_screenshot(driver)
        check_login_status(driver)
    except Exception as e:
        print(f"ACTION_CHECK_FAILED: {e}", flush=True)
        traceback.print_exc()
    finally:
        if driver:
            try:
                driver.quit()
            except Exception:
                pass

def action_login():
    print("ACTION_LOGIN_STARTED", flush=True)
    # Import credentials
    from config.secrets import username as cred_username, password as cred_password
    
    cleaned_username = str(cred_username or "").strip()
    cleaned_password = str(cred_password or "").strip()
    
    if not cleaned_username or not cleaned_password or cleaned_username == "username@example.com":
        print("LOGIN_STATUS: CREDENTIALS_MISSING", flush=True)
        return
        
    driver = None
    try:
        driver = createChromeSession(force_stable=True)
        import runAiBot
        runAiBot.driver = driver
        driver.get("https://www.linkedin.com/login")
        time.sleep(5)
        
        if is_logged_in_LN():
            print("LOGIN_STATUS: LOGIN_SUCCESS", flush=True)
            save_screenshot(driver)
            return
            
        try:
            username_field = find_first_visible_login_element(
                [
                    (By.ID, "username"),
                    (By.ID, "session_key"),
                    (By.NAME, "session_key"),
                    (By.NAME, "username"),
                    (By.CSS_SELECTOR, 'input[type="email"]'),
                    (By.CSS_SELECTOR, 'input[autocomplete="username"]'),
                ],
                timeout=10.0,
            )
            password_field = find_first_visible_login_element(
                [
                    (By.ID, "password"),
                    (By.ID, "session_password"),
                    (By.NAME, "session_password"),
                    (By.NAME, "password"),
                    (By.CSS_SELECTOR, 'input[type="password"]'),
                    (By.CSS_SELECTOR, 'input[autocomplete="current-password"]'),
                ],
                timeout=10.0,
            )
            
            fill_login_input(username_field, cleaned_username)
            fill_login_input(password_field, cleaned_password)
            save_screenshot(driver)
            
            # Submit
            submit_btn = driver.find_element(By.XPATH, '//button[@type="submit"]')
            driver.execute_script("arguments[0].click();", submit_btn)
            time.sleep(10)
        except Exception as fe:
            print(f"FORM_FILL_ERROR: {fe}", flush=True)
            
        save_screenshot(driver)
        check_login_status(driver)
    except Exception as e:
        print(f"ACTION_LOGIN_FAILED: {e}", flush=True)
        traceback.print_exc()
    finally:
        if driver:
            try:
                driver.quit()
            except Exception:
                pass

def action_cookies(cookies_json=None):
    print("ACTION_COOKIES_STARTED", flush=True)
    if not cookies_json:
        profile_dir = os.environ.get("BROWSER_PROFILE_DIR")
        if not profile_dir or profile_dir == "/tmp/chrome-profile":
            if os.name == 'posix':
                profile_dir = "/tmp/chrome-profile"
            else:
                import tempfile
                profile_dir = os.path.join(tempfile.gettempdir(), "chrome-profile")
        temp_path = os.path.join(profile_dir, "temp_cookies.json")
        if os.path.exists(temp_path):
            try:
                print(f"Reading cookies from temp file: {temp_path}", flush=True)
                with open(temp_path, "r", encoding="utf-8") as f:
                    cookies = json.load(f)
            except Exception as e:
                print(f"COOKIES_PARSE_FAILED: {e}", flush=True)
                return
        else:
            print("COOKIES_FILE_MISSING", flush=True)
            return
    else:
        try:
            cookies = json.loads(cookies_json)
        except Exception as e:
            print(f"COOKIES_PARSE_FAILED: {e}", flush=True)
            return
        
    driver = None
    try:
        driver = createChromeSession(force_stable=True)
        import runAiBot
        runAiBot.driver = driver
        # Must navigate to the domain first
        driver.get("https://www.linkedin.com")
        time.sleep(3)
        
        print("Clearing existing cookies...", flush=True)
        driver.delete_all_cookies()
        
        print(f"Injecting {len(cookies)} cookies...", flush=True)
        for cookie in cookies:
            # Clean up keys not supported by Selenium add_cookie
            cleaned_cookie = {}
            for k in ["name", "value", "domain", "path", "expiry", "secure", "httpOnly"]:
                if k in cookie:
                    cleaned_cookie[k] = cookie[k]
            # Ensure domain is valid
            if "domain" in cleaned_cookie:
                if not cleaned_cookie["domain"].startswith(".linkedin.com") and not cleaned_cookie["domain"] == "linkedin.com":
                    cleaned_cookie["domain"] = ".linkedin.com"
            try:
                driver.add_cookie(cleaned_cookie)
            except Exception as ce:
                print(f"Skip cookie {cookie.get('name')}: {ce}", flush=True)
                
        driver.get("https://www.linkedin.com/feed")
        time.sleep(5)
        save_screenshot(driver)
        check_login_status(driver)
    except Exception as e:
        print(f"ACTION_COOKIES_FAILED: {e}", flush=True)
        traceback.print_exc()
    finally:
        if driver:
            try:
                driver.quit()
            except Exception:
                pass

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python login_helper.py [check|login|cookies] [cookies_json]")
        sys.exit(1)
        
    action = sys.argv[1]
    if action == "check":
        action_check()
    elif action == "login":
        action_login()
    elif action == "cookies":
        cookies_arg = sys.argv[2] if len(sys.argv) > 2 else None
        action_cookies(cookies_arg)
    else:
        print(f"Unknown action: {action}")
        sys.exit(1)
