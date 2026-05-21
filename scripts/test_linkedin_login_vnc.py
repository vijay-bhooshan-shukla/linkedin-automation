import requests
import time
import subprocess
import os
import sys
from pathlib import Path

# Config
BASE_URL = "http://127.0.0.1:8765"
WORKSPACE_ROOT = Path(__file__).resolve().parent.parent

def test_login_flow():
    print("--- STARTING HARD TEST: LinkedIn Manual Login ---")
    
    # 1. Start the helper in background
    print("[1/5] Starting helper...")
    # We use a subprocess so we can capture stdout later
    # Use -u for unbuffered output
    proc = subprocess.Popen(
        [sys.executable, "-u", "pipeline/manual_linkedin_login.py"],
        cwd=str(WORKSPACE_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        env={**os.environ, "HEADLESS": "true"}
    )
    
    try:
        # Wait for server to be ready
        max_wait = 30
        ready = False
        for _ in range(max_wait):
            try:
                res = requests.get(f"{BASE_URL}/health", timeout=2)
                if res.status_code == 200:
                    ready = True
                    break
            except:
                time.sleep(1)
        
        if not ready:
            print("HELPER FAILED TO START")
            # Try to print whatever it outputted
            if proc.stdout:
                 print("--- Helper Output so far ---")
                 print(proc.stdout.read())
            return

        print("Helper ready.")

        # 2. Start session
        print("[2/5] Initializing LinkedIn session (this might take up to 2 mins)...")
        try:
            res = requests.post(f"{BASE_URL}/start", timeout=120)
            print(f"Start Response: {res.json().get('status')} - {res.json().get('currentUrl')}")
        except requests.exceptions.ReadTimeout:
            print("START TIMED OUT - Helper might be stuck in createChromeSession")
            # Don't exit, try to see if it recovered
        except Exception as e:
            print(f"START FAILED: {e}")

        # 3. Test Navigation and Control
        print("[3/5] Testing Manual Controls (Click/Type/Scroll)...")
        # Click email field (approximate location for testing scaling logic)
        # We don't have a real UI, but the backend will log the click
        res = requests.post(f"{BASE_URL}/control", json={"action": "click", "x": 400, "y": 300})
        print(f"Click Response: {res.json().get('ok')}")

        # Type dummy email
        res = requests.post(f"{BASE_URL}/control", json={"action": "type", "text": "test-email@example.com"})
        print(f"Type Response: {res.json().get('ok')}")

        # Scroll
        res = requests.post(f"{BASE_URL}/control", json={"action": "scroll", "deltaY": 500})
        print(f"Scroll Response: {res.json().get('ok')}")
        
        # 4. Test Session Control Buttons (Fill Field)
        print("[4/5] Testing Session Control Buttons...")
        res = requests.post(f"{BASE_URL}/fill-field", json={"type": "email", "value": "script-test@example.com"})
        print(f"Fill Email Response: {res.json().get('ok')} - {res.json().get('lastLoginAction')}")

        # 5. Verify Status
        print("[5/5] Final Status Check...")
        res = requests.get(f"{BASE_URL}/status")
        print(f"Final Status: {res.json().get('status')}")
        print(f"Current URL: {res.json().get('currentUrl')}")

        print("--- HARDS TEST COMPLETED ---")
        
    finally:
        print("Terminating helper...")
        proc.terminate()
        # Read the logs
        print("\n--- CAPTURED HELPER LOGS ---")
        try:
            out, _ = proc.communicate(timeout=5)
            print(out)
        except:
            print("Could not retrieve logs.")

if __name__ == "__main__":
    test_login_flow()
