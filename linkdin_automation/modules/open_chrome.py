'''
Author:     Sai Vignesh Golla
LinkedIn:   https://www.linkedin.com/in/saivigneshgolla/

Copyright (C) 2024 Sai Vignesh Golla

License:    GNU Affero General Public License
            https://www.gnu.org/licenses/agpl-3.0.en.html
            
GitHub:     https://github.com/GodsScion/Auto_job_applier_linkedIn

Support me: https://github.com/sponsors/GodsScion

version:    26.01.20.5.08
'''

import os
import re
import shutil
import subprocess
import pathlib
import sys

from modules.helpers import get_default_temp_profile, make_directories
from config.settings import run_in_background, stealth_mode, disable_extensions, safe_mode, file_name, failed_file_name, logs_folder_path, screenshot_folder_path, generated_resume_path
from config.questions import default_resume_path
from config.secrets import linkedin_auto_login, target_job_link
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
from modules.helpers import find_default_profile_directory, critical_error_log, print_lg, show_alert
from selenium.common.exceptions import SessionNotCreatedException


TRUTHY_ENV_VALUES = {"1", "true", "yes", "on"}


def _env_truthy(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in TRUTHY_ENV_VALUES


def _running_on_hosted_linux() -> bool:
    return os.name == 'posix' and (
        _env_truthy("RENDER")
        or _env_truthy("RAILWAY_ENVIRONMENT")
        or _env_truthy("PIPELINE_HOSTED_BROWSER")
    )


def _should_run_headless(force_headless: bool | None = None) -> bool:
    if force_headless is not None:
        return force_headless
    # If HEADLESS is explicitly set to false, do not run headless
    headless_env = os.environ.get("HEADLESS", "").strip().lower()
    if headless_env in {"0", "false", "no", "off"}:
        return False
    if _env_truthy("PIPELINE_DISABLE_HEADLESS") or _env_truthy("PIPELINE_USE_XVFB"):
        return False
    return bool(run_in_background or os.environ.get("RENDER") or _env_truthy("PIPELINE_CHROME_HEADLESS"))


def _env_path_override(*names: str) -> str | None:
    for name in names:
        value = os.getenv(name, "").strip()
        if value:
            return value
    return None


def _detect_chrome_binary() -> str | None:
    env_override = _env_path_override("PIPELINE_CHROME_BINARY", "CHROME_BIN", "GOOGLE_CHROME_BIN")
    if env_override:
        return env_override

    if os.name == 'posix':
        for path in ('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'):
            if os.path.exists(path):
                return path
        return shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome")
    return None


def _detect_chromedriver_binary() -> str | None:
    env_override = _env_path_override("PIPELINE_CHROMEDRIVER", "CHROMEDRIVER_PATH", "CHROME_DRIVER_PATH")
    if env_override:
        return env_override

    discovered = shutil.which("chromedriver")
    if discovered:
        return discovered
    if os.name == 'posix' and os.path.exists('/usr/bin/chromedriver'):
        return '/usr/bin/chromedriver'
    return None


def _build_chrome_service() -> Service | None:
    driver_path = _detect_chromedriver_binary()
    if not driver_path:
        print_lg("No explicit chromedriver binary found; Selenium Manager will resolve ChromeDriver.")
        return None
    print_lg(f"Using ChromeDriver binary: {driver_path}")
    return Service(executable_path=driver_path)


def _profile_dir_for_attempt(is_retry: bool, force_stable: bool) -> str:
    env_override = os.environ.get("BROWSER_PROFILE_DIR", "").strip()
    if env_override:
        return env_override
    base_profile = get_default_temp_profile().rstrip("/\\")
    mode_suffix = "stable" if force_stable else "undetected"
    retry_suffix = "-retry" if is_retry else ""
    return f"{base_profile}-{mode_suffix}{retry_suffix}"


def _parse_major_version(version_text):
    if not version_text:
        return None
    match = re.search(r"(\d+)\.", version_text.strip())
    return int(match.group(1)) if match else None


def _run_command_for_version(command):
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            check=False,
            timeout=2,
            shell=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    output = (result.stdout or result.stderr or "").strip()
    return _parse_major_version(output)


def _detect_chrome_major_version():
    env_override = os.getenv("CHROME_VERSION_MAIN")
    if env_override:
        override_version = _parse_major_version(env_override)
        if override_version is not None:
            print_lg(f"Using Chrome major version override from CHROME_VERSION_MAIN={override_version}")
            return override_version
        print_lg(f"Ignoring invalid CHROME_VERSION_MAIN value: {env_override}")

    if os.name == 'posix':
        linux_commands = [
            ["google-chrome", "--version"],
            ["chromium", "--version"],
            ["chromium-browser", "--version"],
        ]
        for command in linux_commands:
            version_main = _run_command_for_version(command)
            if version_main is not None:
                print_lg(f"Detected Linux Chrome major version {version_main}")
                return version_main
        return None

    commands_to_try = [
        [
            "reg",
            "query",
            r"HKEY_CURRENT_USER\Software\Google\Chrome\BLBeacon",
            "/v",
            "version",
        ],
        [
            "reg",
            "query",
            r"HKEY_LOCAL_MACHINE\Software\Google\Chrome\BLBeacon",
            "/v",
            "version",
        ],
        [
            "powershell",
            "-Command",
            "(Get-Item 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe').VersionInfo.ProductVersion",
        ],
        [
            "powershell",
            "-Command",
            "(Get-Item 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe').VersionInfo.ProductVersion",
        ],
        [
            "powershell",
            "-Command",
            "(Get-Item \"$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe\").VersionInfo.ProductVersion",
        ],
    ]

    for command in commands_to_try:
        version_main = _run_command_for_version(command)
        if version_main is not None:
            print_lg(f"Detected Chrome major version {version_main} for undetected-chromedriver")
            return version_main

    print_lg("Could not detect Chrome major version; starting undetected-chromedriver without version pin")
    return None


def _create_undetected_chrome(options):
    try:
        import undetected_chromedriver as uc
    except Exception as error:
        raise RuntimeError("undetected_chromedriver is unavailable for this Python environment.") from error
    print_lg("Downloading Chrome Driver... This may take some time. Undetected mode requires download every run!")
    version_main = _detect_chrome_major_version()
    if version_main is None:
        return uc.Chrome(options=options)
    return uc.Chrome(options=options, version_main=version_main)


def _should_prefer_stable_chrome() -> bool:
    return bool(target_job_link.strip()) and not linkedin_auto_login and not run_in_background


def createChromeSession(isRetry: bool = False, force_stable: bool = False, force_headless: bool | None = None):
    print_lg("Browser launch started")
    make_directories([file_name,failed_file_name,screenshot_folder_path,default_resume_path,generated_resume_path+"/temp"])
    use_stealth_mode = stealth_mode and not force_stable and not _running_on_hosted_linux()
    
    # 1. Try to attach to an existing Chrome debugger port 9222 if active
    import socket
    debugger_active = False
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.5)
            s.connect(("127.0.0.1", 9222))
            debugger_active = True
    except Exception:
        pass

    if debugger_active:
        print_lg("Chrome remote debugger detected on port 9222. Attaching to existing session...")
        if use_stealth_mode:
            try:
                import undetected_chromedriver as uc
                options = uc.ChromeOptions()
            except Exception as error:
                raise RuntimeError("undetected_chromedriver is unavailable for this Python environment.") from error
        else:
            options = Options()
        
        options.debugger_address = "127.0.0.1:9222"
        try:
            if use_stealth_mode:
                driver = _create_undetected_chrome(options)
            else:
                service = _build_chrome_service()
                if service is None:
                    driver = webdriver.Chrome(options=options)
                else:
                    driver = webdriver.Chrome(service=service, options=options)
            wait = WebDriverWait(driver, 5)
            actions = ActionChains(driver)
            print_lg("Successfully attached to existing Chrome session on port 9222")
            return options, driver, actions, wait
        except Exception as attach_err:
            print_lg(f"Failed to attach to existing Chrome debugging session: {attach_err}. Proceeding to launch a new Chrome process.")

    # Set up WebDriver with Chrome Profile for a new session
    if use_stealth_mode:
        try:
            import undetected_chromedriver as uc
            options = uc.ChromeOptions()
        except Exception as error:
            raise RuntimeError("undetected_chromedriver is unavailable for this Python environment.") from error
    else:
        options = Options()
    
    options.add_argument('--window-size=1365,900')
    options.add_argument('--remote-debugging-port=9222')
    
    if os.name == 'posix':
        chrome_binary = _detect_chrome_binary()
        if chrome_binary:
            options.binary_location = chrome_binary
            print_lg(f"Using Chrome binary: {chrome_binary}")
        
        # Enhanced flags for Headless/Docker/Render
        options.add_argument('--no-sandbox')
        options.add_argument('--disable-setuid-sandbox')
        options.add_argument('--disable-dev-shm-usage')
        options.add_argument('--disable-gpu')
        options.add_argument('--disable-software-rasterizer')
        options.add_argument('--disable-background-networking')
        options.add_argument('--disable-sync')
        options.add_argument('--disable-notifications')
        options.add_argument('--disable-crash-reporter')
        options.add_argument('--password-store=basic')
        options.add_argument('--use-mock-keychain')
        options.add_argument('--disable-blink-features=AutomationControlled')
        options.add_argument('--window-size=1365,900')
        options.add_argument('--no-first-run')
        options.add_argument('--no-default-browser-check')
        options.add_argument('--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36')

    run_headless = _should_run_headless(force_headless)
    if run_headless:
        if os.name == 'posix':
            options.add_argument("--headless=new")
        else:
            options.add_argument("--headless")
    
    if os.environ.get("DISPLAY") and not run_headless:
        print_lg(f"DISPLAY={os.environ.get('DISPLAY')} detected. Running in Xvfb instead of headless mode.")
    
    if disable_extensions:  options.add_argument("--disable-extensions")

    print_lg("IF YOU HAVE MORE THAN 10 TABS OPENED, PLEASE CLOSE OR BOOKMARK THEM! Or it's highly likely that application will just open browser and not do anything!")
    
    # Force persistent directory on Render
    render_profile = "/app/data/chrome/linkedin-profile"
    is_render = (os.name == 'posix' and (os.path.exists("/app") or os.getenv("RENDER") == "true"))
    
    if is_render:
        os.makedirs(render_profile, exist_ok=True)
        print_lg(f"Render detected. Forcing persistent Chrome profile: {render_profile}")
        options.add_argument('--no-sandbox')
        options.add_argument('--disable-dev-shm-usage')
        options.add_argument('--disable-gpu')
        options.add_argument('--disable-software-rasterizer')
        options.add_argument('--disable-background-networking')
        options.add_argument('--disable-extensions')
        options.add_argument('--disable-sync')
        options.add_argument('--disable-default-apps')
        options.add_argument('--window-size=1365,900')
        options.add_argument('--remote-debugging-port=9222')
        options.add_argument(f"--user-data-dir={render_profile}")
    else:
        env_override = os.environ.get("BROWSER_PROFILE_DIR", "").strip()
        profile_dir = find_default_profile_directory()
        if env_override:
            pathlib.Path(env_override).mkdir(parents=True, exist_ok=True)
            print_lg(f"Using BROWSER_PROFILE_DIR from environment: {env_override}")
            options.add_argument(f"--user-data-dir={env_override}")
        elif _running_on_hosted_linux():
            pipeline_profile_dir = _profile_dir_for_attempt(isRetry, force_stable)
            pathlib.Path(pipeline_profile_dir).mkdir(parents=True, exist_ok=True)
            print_lg(f"Using isolated pipeline Chrome profile: {pipeline_profile_dir}")
            options.add_argument(f"--user-data-dir={pipeline_profile_dir}")
        elif isRetry:
            print_lg("Will login with a guest profile, browsing history will not be saved in the browser!")
            options.add_argument(f"--user-data-dir={get_default_temp_profile()}")
        elif profile_dir and not safe_mode:
            options.add_argument(f"--user-data-dir={profile_dir}")
        else:
            print_lg("Logging in with a guest profile, Web history will not be saved!")
            options.add_argument(f"--user-data-dir={get_default_temp_profile()}")
            
    # Check if a live browser (like Playwright) is already running in this profile
    debugger_address = None
    if env_override:
        dev_tools_port_file = os.path.join(env_override, "DevToolsActivePort")
        if os.path.exists(dev_tools_port_file):
            try:
                with open(dev_tools_port_file, "r") as f:
                    port = f.readline().strip()
                    if port and port.isdigit():
                        debugger_address = f"127.0.0.1:{port}"
                        options.debugger_address = debugger_address
                        
                        # Remove --user-data-dir from arguments since we are attaching
                        options._arguments = [arg for arg in options._arguments if not arg.startswith("--user-data-dir=")]
                        
                        print_lg(f"Found active DevToolsActivePort! Attaching to existing live browser at {debugger_address}")
            except Exception as e:
                print_lg(f"Could not read DevToolsActivePort: {e}")
        
    if use_stealth_mode:
        print_lg("Creating undetected Chrome driver...")
        driver = _create_undetected_chrome(options)
    else:
        print_lg("Creating standard Selenium Chrome driver...")
        service = _build_chrome_service()
        if service is None:
            driver = webdriver.Chrome(options=options)
        else:
            driver = webdriver.Chrome(service=service, options=options)
            
    if debugger_address:
        # Switch to the first available tab (the one Playwright is using)
        if len(driver.window_handles) > 0:
            driver.switch_to.window(driver.window_handles[0])
            
        # Prevent driver.quit() from killing the shared Playwright browser process
        original_quit = driver.quit
        def safe_quit():
            try:
                print_lg("Detaching from live browser (bypassing full quit)...")
            except:
                pass
        driver.quit = safe_quit
        
    try:
        driver.set_window_size(1365, 900)
    except Exception as error:
        print_lg("Could not set Chrome window size; continuing.", error)
    wait = WebDriverWait(driver, 5)
    actions = ActionChains(driver)
    print_lg("Chrome is ready")
    return options, driver, actions, wait

options, driver, actions, wait = None, None, None, None

def initializeChromeSession():
    global options, driver, actions, wait

    if driver is not None:
        return options, driver, actions, wait

    prefer_stable = _should_prefer_stable_chrome()
    is_pipeline = (os.environ.get("PIPELINE_MODE", "").strip().lower() in {"1", "true", "yes", "on"})
    attempt_order = (
        [(False, True), (True, True), (False, False), (True, False)]
        if (prefer_stable or is_pipeline or _running_on_hosted_linux()) else
        [(False, False), (True, False), (False, True), (True, True)]
    )

    last_error = None
    for is_retry, force_stable in attempt_order:
        try:
            mode_name = "stable Selenium Chrome" if force_stable else "undetected Chrome"
            profile_name = "guest profile" if is_retry else "default profile"
            print_lg(f"Launching Chrome using {mode_name} with {profile_name}.")
            options, driver, actions, wait = createChromeSession(is_retry, force_stable=force_stable)
            return options, driver, actions, wait
        except SessionNotCreatedException as error:
            last_error = error
            critical_error_log("Failed to create Chrome Session, trying next Chrome startup fallback", error)
            try:
                if driver:
                    driver.quit()
            except Exception:
                pass
            options, driver, actions, wait = None, None, None, None
        except Exception as error:
            last_error = error
            critical_error_log("Chrome launch attempt failed, trying next Chrome startup fallback", error)
            try:
                if driver:
                    driver.quit()
            except Exception:
                pass
            options, driver, actions, wait = None, None, None, None

    msg = 'Failed to open Chrome reliably. Try closing old Chrome windows, keep safe_mode = True, and use stealth_mode = False for manual login runs.'
    if isinstance(last_error, TimeoutError):
        msg = "Couldn't download Chrome-driver. Keep stealth_mode = False for this manual-login flow."
    print_lg(msg)
    if last_error is not None:
        critical_error_log("In Opening Chrome", last_error)
    show_alert(msg, "Error in opening chrome")
    raise RuntimeError(msg) from last_error
