module.exports = {
  apps: [
    {
      name: "linkedin-automation",
      script: "node_modules/next/dist/bin/next",
      args: "start",
      cwd: "./sendemailwith-code/email-automation-nodejs",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "4G", // Prevents memory leaks from crashing the server
      env: {
        NODE_ENV: "production",
        PORT: 3000,
        HEADLESS: "true",
        PIPELINE_WORKSPACE_ROOT: "/app",
        PIPELINE_ROOT: "/app/data/pipeline",
        PIPELINE_DATA_DIR: "/app/data/pipeline",
        PLAYWRIGHT_USER_DATA_DIR: "/app/browser-profile",
        BROWSER_PROFILE_DIR: "/app/browser-profile"
      }
    }
  ]
};
