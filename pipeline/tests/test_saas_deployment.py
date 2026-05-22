from __future__ import annotations

import unittest
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class SaasDeploymentConfigTest(unittest.TestCase):
    def test_dockerfile_packages_next_python_and_playwright_for_railway(self) -> None:
        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

        self.assertIn("node:20-bookworm", dockerfile)
        self.assertNotIn("xvfb", dockerfile.lower())
        self.assertNotIn("DISPLAY=:99", dockerfile)
        self.assertIn("chromium", dockerfile)
        self.assertIn("npx playwright install chromium", dockerfile)
        self.assertIn("npx playwright install-deps chromium", dockerfile)
        self.assertIn("PLAYWRIGHT_USER_DATA_DIR=/app/browser-profile", dockerfile)
        self.assertIn('NODE_OPTIONS="--max-old-space-size=512"', dockerfile)
        self.assertIn("npm run build", dockerfile)
        self.assertIn("scripts/start-saas.sh", dockerfile)

    def test_start_script_runs_next_on_railway_port_with_persistent_paths(self) -> None:
        start_script = (ROOT / "scripts" / "start-saas.sh").read_text(encoding="utf-8")

        self.assertIn("PIPELINE_WORKSPACE_ROOT", start_script)
        self.assertIn("PIPELINE_ROOT", start_script)
        self.assertIn("PLAYWRIGHT_USER_DATA_DIR=\"${PLAYWRIGHT_USER_DATA_DIR:-/app/browser-profile}\"", start_script)
        self.assertIn("BROWSER_PROFILE_DIR=\"${BROWSER_PROFILE_DIR:-$PLAYWRIGHT_USER_DATA_DIR}\"", start_script)
        self.assertIn("NODE_OPTIONS=\"${NODE_OPTIONS:---max-old-space-size=512}\"", start_script)
        self.assertNotIn("/opt/render", start_script)
        self.assertNotIn("Xvfb", start_script)
        self.assertNotIn("DISPLAY", start_script)
        self.assertIn("npm --prefix", start_script)
        self.assertIn("email-automation-nodejs", start_script)

    def test_railway_config_uses_dockerfile_and_start_script(self) -> None:
        railway = json.loads((ROOT / "railway.json").read_text(encoding="utf-8"))

        self.assertEqual(railway["build"]["builder"], "DOCKERFILE")
        self.assertEqual(railway["build"]["dockerfilePath"], "Dockerfile")
        self.assertEqual(railway["deploy"]["startCommand"], "/app/scripts/start-saas.sh")
        self.assertEqual(railway["deploy"]["restartPolicyType"], "ON_FAILURE")

    def test_next_package_has_railway_build_start_and_playwright_install_scripts(self) -> None:
        package_json = json.loads((ROOT / "sendemailwith-code" / "email-automation-nodejs" / "package.json").read_text(encoding="utf-8"))
        scripts = package_json["scripts"]

        self.assertEqual(scripts["build"], "next build --webpack")
        self.assertEqual(scripts["start"], "next start -H 0.0.0.0 -p $PORT")
        self.assertEqual(scripts["postinstall"], "npx playwright install chromium")

    def test_manual_login_helper_uses_railway_profile_and_persistent_context(self) -> None:
        helper = (ROOT / "pipeline" / "manual_linkedin_login.js").read_text(encoding="utf-8")

        self.assertIn("'/app/browser-profile'", helper)
        self.assertNotIn("/opt/render", helper)
        self.assertIn("launchPersistentContext", helper)
        self.assertIn("process.on('SIGTERM'", helper)
        self.assertIn("process.on('SIGINT'", helper)

    def test_compose_exposes_single_saas_url_and_persistent_volume(self) -> None:
        compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")

        self.assertIn("3000:3000", compose)
        self.assertIn("PLAYWRIGHT_USER_DATA_DIR=/app/browser-profile", compose)
        self.assertIn("browser-profile:/app/browser-profile", compose)


if __name__ == "__main__":
    unittest.main()
