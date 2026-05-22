const { chromium } = require('playwright');
const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

// --- CONFIG & ENVIRONMENT ---
const HELPER_PORT = Number(process.env.LINKEDIN_LOGIN_HELPER_PORT || 8765);
const BROWSER_PROFILE_DIR = process.env.PLAYWRIGHT_USER_DATA_DIR || process.env.BROWSER_PROFILE_DIR || '/app/browser-profile';
const COOKIES_BACKUP_PATH = process.env.COOKIES_BACKUP_PATH || path.join(BROWSER_PROFILE_DIR, 'linkedin_cookies.json');

let browser = null;
let browserContext = null;
let page = null;
let lastAction = 'Initializing';
let lastError = 'None';
let typedEmail = false;
let typedPassword = false;
let submitClicked = false;

// Browser relaunch loop prevention variables
let consecutiveLaunchFailures = 0;
const MAX_CONSECUTIVE_LAUNCH_FAILURES = 3;
let lastLaunchFailureTime = 0;
const COOLDOWN_PERIOD_MS = 30000; // 30 seconds cooldown

// Inactivity timer variables
let inactivityTimer = null;
const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

const SOCIAL_LOGIN_HOST_MARKERS = [
  'accounts.google.com',
  'login.live.com',
  'microsoftonline.com',
  'appleid.apple.com'
];

const EMAIL_SELECTORS = [
  '#username',
  'input[name="session_key"]',
  'input[type="email"]',
  'input[id*="username"]',
  'input[id*="email"]',
  'input[name="session_key"]',
  'input[autocomplete="username"]'
];

const PASSWORD_SELECTORS = [
  '#password',
  'input[name="session_password"]',
  'input[type="password"]',
  'input[id*="password"]',
  'input[name="session_password"]',
  'input[autocomplete="current-password"]'
];

function parseBooleanEnv(value, defaultValue) {
  if (typeof value !== 'string' || value.trim() === '') {
    return defaultValue;
  }
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

const HEADLESS = parseBooleanEnv(process.env.HEADLESS, true);

function logEvent(msg) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [PLAYWRIGHT HELPER] ${msg}`);
}

function cleanupLockFiles() {
  logEvent('Removing Chrome lock files if present...');
  const lockFiles = [
    path.join(BROWSER_PROFILE_DIR, 'SingletonLock'),
    path.join(BROWSER_PROFILE_DIR, 'SingletonSocket'),
    path.join(BROWSER_PROFILE_DIR, 'SingletonCookie')
  ];
  for (const lf of lockFiles) {
    if (fs.existsSync(lf)) {
      try {
        fs.unlinkSync(lf);
        logEvent(`Removed lock file: ${lf}`);
      } catch (err) {
        logEvent(`Failed to remove lock file ${lf}: ${err.message}`);
      }
    }
  }
}

function isSocialLoginUrl(urlString) {
  if (!urlString) return false;
  try {
    const lowered = urlString.toLowerCase();
    return SOCIAL_LOGIN_HOST_MARKERS.some(marker => lowered.includes(marker));
  } catch {
    return false;
  }
}

async function saveCookiesFallback(context) {
  try {
    const cookies = await context.cookies();
    const hasLiAt = cookies.some(c => c.name === 'li_at');
    if (hasLiAt) {
      const backupDir = path.dirname(COOKIES_BACKUP_PATH);
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }
      const state = await context.storageState();
      fs.writeFileSync(COOKIES_BACKUP_PATH, JSON.stringify(state, null, 2), 'utf8');
      logEvent(`Successfully backed up storage state (cookies & localStorage) to ${COOKIES_BACKUP_PATH}`);
    }
  } catch (err) {
    logEvent(`Failed to backup cookies/storage state: ${err.message}`);
  }
}

async function loadCookiesFallback(context) {
  try {
    if (fs.existsSync(COOKIES_BACKUP_PATH)) {
      logEvent(`Found cookies backup at ${COOKIES_BACKUP_PATH}. Checking context...`);
      const currentCookies = await context.cookies();
      const hasLiAt = currentCookies.some(c => c.name === 'li_at');
      if (!hasLiAt) {
        logEvent('Context has no li_at cookie. Restoring backup cookies...');
        const fileContent = fs.readFileSync(COOKIES_BACKUP_PATH, 'utf8');
        const parsed = JSON.parse(fileContent);
        if (Array.isArray(parsed)) {
          await context.addCookies(parsed);
          logEvent('Restored cookies backup from old array format.');
        } else if (parsed && Array.isArray(parsed.cookies)) {
          await context.addCookies(parsed.cookies);
          logEvent('Restored cookies backup from storageState format.');
        }
      }
    }
  } catch (err) {
    logEvent(`Failed to restore cookies backup: ${err.message}`);
  }
}

// Inactivity and running process checks
function isPythonWorkerRunning() {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'powershell -Command "Get-Process -ErrorAction SilentlyContinue | Select-Object CommandLine"' : 'ps aux';
    
    exec(cmd, (err, stdout, stderr) => {
      let output = '';
      if (err) {
        const fallbackCmd = isWin ? 'wmic process get commandline' : 'ps -ef';
        exec(fallbackCmd, (err2, stdout2) => {
          if (err2) {
            if (isWin) {
              exec('tasklist', (err3, stdout3) => {
                resolve(err3 ? false : stdout3.toLowerCase().includes('python'));
              });
            } else {
              resolve(false);
            }
            return;
          }
          output = stdout2.toLowerCase();
          const isRunning = output.includes('worker.py') || output.includes('runaibot.py') || output.includes('run_once.py');
          resolve(isRunning);
        });
        return;
      }
      output = stdout.toLowerCase();
      const isRunning = output.includes('worker.py') || output.includes('runaibot.py') || output.includes('run_once.py');
      resolve(isRunning);
    });
  });
}

async function cleanupBrowser() {
  logEvent('Cleaning up browser resources...');
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
  try {
    if (page && !page.isClosed()) {
      await page.close().catch(() => {});
    }
  } catch {}
  page = null;
  try {
    if (browserContext) {
      await browserContext.close().catch(() => {});
    }
  } catch {}
  browserContext = null;
  try {
    if (browser) {
      await browser.close().catch(() => {});
    }
  } catch {}
  browser = null;
}

function resetInactivityTimer() {
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
  }
  inactivityTimer = setTimeout(async () => {
    logEvent('Inactivity timeout reached. Checking if a Python worker is active...');
    const workerRunning = await isPythonWorkerRunning();
    if (workerRunning) {
      logEvent('Python worker is currently running. Postponing browser cleanup...');
      resetInactivityTimer();
    } else {
      logEvent('No active Python worker detected. Closing browser to save memory...');
      await cleanupBrowser();
    }
  }, INACTIVITY_TIMEOUT_MS);
}

async function ensureBrowser() {
  if (browser && browserContext && page && !page.isClosed()) {
    try {
      await page.url();
      resetInactivityTimer();
      return page;
    } catch (err) {
      logEvent(`Existing browser check failed: ${err.message}. Re-initializing...`);
      await cleanupBrowser();
    }
  }

  // Prevent relaunch loops
  if (consecutiveLaunchFailures >= MAX_CONSECUTIVE_LAUNCH_FAILURES) {
    const timeSinceLastFailure = Date.now() - lastLaunchFailureTime;
    if (timeSinceLastFailure < COOLDOWN_PERIOD_MS) {
      const waitSeconds = Math.ceil((COOLDOWN_PERIOD_MS - timeSinceLastFailure) / 1000);
      throw new Error(`Browser launch is in cooldown due to repeated failures. Please wait ${waitSeconds} seconds.`);
    } else {
      logEvent('Cooldown expired. Resetting browser launch failures counter.');
      consecutiveLaunchFailures = 0;
    }
  }

  cleanupLockFiles();
  fs.mkdirSync(BROWSER_PROFILE_DIR, { recursive: true });

  logEvent(`Launching persistent Playwright Chromium context with minimal memory args (headless=${HEADLESS})...`);

  try {
    browserContext = await chromium.launchPersistentContext(BROWSER_PROFILE_DIR, {
      headless: HEADLESS,
      viewport: { width: 1280, height: 720 },
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--mute-audio',
        '--no-first-run',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--js-flags=--max-old-space-size=128',
        '--disable-features=site-per-process,TranslateUI,BlinkGenPropertyTrees'
      ],
      recordVideo: undefined,
      recordHar: undefined,
      devtools: false
    });

    browser = browserContext.browser();
    if (fs.existsSync(COOKIES_BACKUP_PATH)) {
      await loadCookiesFallback(browserContext);
    }

    const pages = browserContext.pages();
    page = pages.length > 0 ? pages[0] : await browserContext.newPage();

    // Optimize memory by routing and blocking heavy/unnecessary requests
    await page.route('**/*', (route) => {
      const request = route.request();
      const urlString = request.url().toLowerCase();
      const resourceType = request.resourceType();

      // Block non-essential heavy resources
      if (['image', 'media', 'font'].includes(resourceType)) {
        return route.abort().catch(() => {});
      }

      // Block tracking, advertising and telemetry scripts
      const blockPatterns = [
        'google-analytics.com',
        'googletagmanager.com',
        'doubleclick.net',
        'adnxs.com',
        'adsystem.com',
        'analytics',
        'tracking',
        'telemetry',
        'beacon',
        'amplitude.com',
        'sentry.io'
      ];
      if (blockPatterns.some(pattern => urlString.includes(pattern))) {
        return route.abort().catch(() => {});
      }

      route.continue().catch(() => {});
    });

    // Close any other pages just in case
    for (const p of browserContext.pages()) {
      if (p !== page) {
        await p.close().catch(() => {});
      }
    }

    // Limit to only one page. Close new pages/tabs immediately.
    browserContext.on('page', async (newPage) => {
      logEvent('Closing unexpected new page/tab to keep only one page active...');
      await newPage.close().catch(() => {});
    });

    // Install navigation handler to block social logins
    page.on('framenavigated', async (frame) => {
      if (frame === page.mainFrame()) {
        const currentUrl = page.url();
        if (isSocialLoginUrl(currentUrl)) {
          logEvent(`Blocking social redirect: ${currentUrl}`);
          lastAction = 'Blocked social redirect and returned to LinkedIn login';
          try {
            await page.goto('https://www.linkedin.com/login');
          } catch (err) {
            logEvent(`Navigation failed after blocking: ${err.message}`);
          }
        }
      }
    });

    // Navigate to LinkedIn login if blank/empty
    const currentUrl = page.url();
    if (currentUrl === 'about:blank' || currentUrl.startsWith('chrome://')) {
      logEvent('Browser is blank. Navigating to LinkedIn login page...');
      await page.goto('https://www.linkedin.com/login').catch(err => {
        logEvent(`Initial navigation failed: ${err.message}`);
      });
    }

    consecutiveLaunchFailures = 0;
    logEvent('Browser is ready.');
    resetInactivityTimer();
    return page;
  } catch (err) {
    consecutiveLaunchFailures++;
    lastLaunchFailureTime = Date.now();
    logEvent(`Error during browser launch (failure #${consecutiveLaunchFailures}): ${err.message}`);
    await cleanupBrowser();
    throw err;
  }
}

async function ensureBrowserReady() {
  logEvent('Verifying browser readiness...');
  let needsRecreate = false;
  if (!browser || !browserContext || !page || page.isClosed()) {
    needsRecreate = true;
    logEvent('page crashed: Browser context or page is not initialized/closed');
  } else {
    try {
      await page.url();
    } catch (err) {
      logEvent(`page crashed: Browser page is crashed or unresponsive: ${err.message}`);
      needsRecreate = true;
    }
  }

  if (needsRecreate) {
    logEvent('context recreated: Recreating browser context and page...');
    await cleanupBrowser();
    cleanupLockFiles(); // removes stale lock files from PLAYWRIGHT_USER_DATA_DIR
    await ensureBrowser();
    logEvent('browser restarted: Context recreated successfully.');
    
    // Navigate back to linkedin login since browser context crashed
    try {
      logEvent('Navigating back to https://www.linkedin.com/login after recreation...');
      await page.goto('https://www.linkedin.com/login');
      logEvent(`current LinkedIn URL: ${page.url()} | current page title: ${await page.title()}`);
    } catch (err) {
      logEvent(`Failed to navigate to LinkedIn login: ${err.message}`);
    }
    return;
  }

  // If not recreated, but page is blank/chrome://, navigate to LinkedIn login
  try {
    const currentUrl = page.url();
    if (currentUrl === 'about:blank' || currentUrl.startsWith('chrome://')) {
      logEvent(`Current URL is blank or chrome internal (${currentUrl}). Navigating to LinkedIn login...`);
      await page.goto('https://www.linkedin.com/login');
      logEvent(`current LinkedIn URL: ${page.url()} | current page title: ${await page.title()}`);
    }
  } catch (err) {
    logEvent(`Failed to navigate blank page to LinkedIn login: ${err.message}`);
  }
}


async function detectStatus(p) {
  // Check if browser/page is crashed/closed
  try {
    await p.url();
  } catch (err) {
    logEvent(`page crashed: Browser page is crashed or closed inside detectStatus: ${err.message}`);
    return 'BROWSER_CRASHED';
  }

  const currentUrl = p.url().toLowerCase();
  
  if (isSocialLoginUrl(currentUrl)) {
    return 'SOCIAL_LOGIN_IN_PROGRESS';
  }

  const cookies = await p.context().cookies();
  const hasLiAt = cookies.some(c => c.name === 'li_at');

  if (hasLiAt || currentUrl.includes('/feed') || currentUrl.includes('/jobs') || currentUrl.includes('/mynetwork') || currentUrl.includes('/in/')) {
    await saveCookiesFallback(p.context());
    return 'LOGIN_SUCCESS';
  }

  const challengeUrls = ['/checkpoint', '/challenge', '/captcha', '/verify', '/security/check'];
  const isChallengeUrl = challengeUrls.some(m => currentUrl.includes(m));

  let pageTitle = '';
  try { pageTitle = (await p.title()).toLowerCase(); } catch {}

  let pageSource = '';
  try { pageSource = (await p.content()).toLowerCase(); } catch {}

  const challengeMarkers = [
    'security verification', 'verification code', 'enter code', 
    'pin', 'checkpoint', 'verify your identity',
    'please solve this puzzle'
  ];
  const isChallengeContent = challengeMarkers.some(m => pageTitle.includes(m) || pageSource.includes(m));

  if (isChallengeUrl || isChallengeContent) {
    if (currentUrl.includes('linkedin.com/login') && !isChallengeContent) {
      return 'LOGIN_REQUIRED';
    }
    logEvent(`LOGIN_CHALLENGE_REQUIRED detected. URL: ${p.url()} | Title: ${await p.title()}`);
    return 'LOGIN_CHALLENGE_REQUIRED';
  }

  const failedMarkers = ['invalid credentials', 'incorrect password', 'couldn’t sign you in', 'error-for-password'];
  const isFailedContent = failedMarkers.some(m => pageSource.includes(m));
  if (isFailedContent) {
    return 'LOGIN_FAILED';
  }

  if (currentUrl.includes('linkedin.com/login')) {
    // Wait for the fields to be attached/visible
    try {
      await Promise.all([
        p.waitForSelector('input[name="session_key"]', { timeout: 2000 }),
        p.waitForSelector('input[name="session_password"]', { timeout: 2000 })
      ]);
    } catch (err) {
      logEvent(`Wait for login key/password fields timed out: ${err.message}`);
    }

    // Check if fields are visible
    let fieldsFound = false;
    try {
      const emailVisible = await p.locator('input[name="session_key"]').isVisible().catch(() => false);
      const passwordVisible = await p.locator('input[name="session_password"]').isVisible().catch(() => false);
      if (emailVisible && passwordVisible) {
        fieldsFound = true;
      }
    } catch {}

    if (fieldsFound) {
      return 'LOGIN_REQUIRED';
    }

    // If fields are not found, print current URL and page title
    let actualUrl = 'N/A';
    let actualTitle = 'N/A';
    try { actualUrl = p.url(); } catch {}
    try { actualTitle = await p.title(); } catch {}
    logEvent(`LOGIN_FIELDS_NOT_FOUND. current LinkedIn URL: ${actualUrl} | current page title: ${actualTitle}`);

    const loadingMarkers = ['loading', 'wait', 'authentic', 'process'];
    const isLoading = loadingMarkers.some(m => pageTitle.includes(m) || pageSource.includes(m));
    if (isLoading) {
      return 'LOGIN_IN_PROGRESS';
    }
    return 'LOGIN_FIELDS_NOT_FOUND';
  }

  return 'LOGIN_IN_PROGRESS';
}

async function getCurrentState(p) {
  const currentUrl = p ? p.url() : 'N/A';
  let pageTitle = 'N/A';
  if (p) {
    try { pageTitle = await p.title(); } catch {}
  }

  const cookies = p ? await p.context().cookies() : [];
  const hasLinkedInCookie = cookies.some(c => c.name === 'li_at');
  const status = p ? await detectStatus(p) : 'IDLE';

  return {
    ok: true,
    status,
    currentUrl,
    pageTitle,
    driverAlive: !!p,
    hasLinkedInCookie,
    typedEmail,
    typedPassword,
    loginFormDetected: true,
    submitClicked,
    challengeDetected: status === 'LOGIN_CHALLENGE_REQUIRED',
    authCookiesDetected: hasLinkedInCookie,
    lastError: lastError === 'None' ? '' : lastError,
    lastLoginAction: lastAction,
    windowSize: { width: 1365, height: 900 },
    telemetry: {
      seleniumUrl: currentUrl,
      pageTitle,
      driverAlive: !!p,
      lastAction,
      windowSize: { width: 1365, height: 900 },
      typedEmail,
      typedPassword,
      submitButtonFound: true,
      submitButtonText: 'Sign in',
      submitClicked,
      socialRedirectBlocked: false,
      challengeDetected: status === 'LOGIN_CHALLENGE_REQUIRED',
      authCookiesExist: hasLinkedInCookie,
      finalStatus: status,
      lastError,
      startupUrl: 'N/A',
      finalUrlAfterLaunch: currentUrl,
      linkedinLoaded: currentUrl.includes('linkedin.com'),
      lastUpdate: Date.now()
    }
  };
}

async function fillField(p, fieldType, value) {
  let selectors;
  if (fieldType === 'email') {
    selectors = EMAIL_SELECTORS;
  } else if (fieldType === 'password') {
    selectors = PASSWORD_SELECTORS;
  } else if (fieldType === 'code') {
    selectors = [
      'input[name="pin"]',
      'input[name="verification_code"]',
      'input[id*="code"]',
      'input[aria-label*="code"]'
    ];
  } else {
    throw new Error(`Unsupported field type: ${fieldType}`);
  }

  let found = false;
  for (const selector of selectors) {
    try {
      const elements = await p.$$(selector);
      for (const el of elements) {
        if (await el.isVisible()) {
          await el.click();
          await el.fill('');
          await el.fill(value);
          if (fieldType === 'email') typedEmail = true;
          if (fieldType === 'password') typedPassword = true;
          lastAction = `Filled ${fieldType}`;
          found = true;
          break;
        }
      }
      if (found) break;
    } catch {}
  }

  if (!found) {
    throw new Error(`Could not find visible element for field ${fieldType}`);
  }
}

async function clickSubmitButton(p) {
  const submitSelector = 'button[type="submit"], input[type="submit"]';
  const elements = await p.$$(submitSelector);
  let clicked = false;
  for (const el of elements) {
    if (await el.isVisible()) {
      await el.click();
      submitClicked = true;
      lastAction = 'Submitting login form';
      clicked = true;
      break;
    }
  }
  if (!clicked) {
    throw new Error('Submit button not found or not visible.');
  }
}

async function submitCode(p, code) {
  await fillField(p, 'code', code);
  // Try to find submit button
  const submitSelectors = [
    'button[type="submit"]',
    '#email-pin-submit-button',
    'button:has-text("Submit")',
    'button:has-text("Verify")',
    'button:has-text("Continue")',
    'input[type="submit"]'
  ];
  let submitEl = null;
  for (const selector of submitSelectors) {
    try {
      const elements = await p.$$(selector);
      for (const el of elements) {
        if (await el.isVisible()) {
          submitEl = el;
          break;
        }
      }
      if (submitEl) break;
    } catch {}
  }
  if (!submitEl) {
    throw new Error('Submit button for challenge code not found or not visible.');
  }
  await submitEl.click();
  lastAction = 'Submitted challenge verification code';
}

async function getRequestBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

// --- HTTP SERVER ---
const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  logEvent(`Incoming request: ${method} ${pathname}`);
  resetInactivityTimer();

  try {
    if (pathname === '/health' && method === 'GET') {
      return sendJson(res, 200, { status: 'ok', ok: true });
    }

    if (pathname === '/debug-ping' && method === 'GET') {
      const isAlive = !!page && !page.isClosed();
      let currentUrl = 'N/A';
      if (isAlive) {
        try { currentUrl = page.url(); } catch {}
      }
      return sendJson(res, 200, {
        ok: true,
        status: 'PONG',
        driverAlive: isAlive,
        currentUrl,
        routes: ['/health', '/debug-ping', '/start', '/status', '/screenshot', '/control', '/credentials', '/fill-field', '/click-login', '/submit-code', '/validate-session']
      });
    }

    if (pathname === '/' && (method === 'GET' || method === 'HEAD')) {
      return sendJson(res, 200, {
        ok: true,
        status: 'MANUAL_LOGIN_HELPER_READY',
        routes: ['/health', '/debug-ping', '/start', '/status', '/screenshot', '/control', '/credentials', '/fill-field', '/click-login', '/submit-code', '/validate-session']
      });
    }

    // All other endpoints require page to be running
    await ensureBrowserReady();
    const p = page;

    if (pathname === '/start' && method === 'POST') {
      const body = await getRequestBody(req);
      const email = (body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';
      
      if (email && password) {
        try {
          await fillField(p, 'email', email);
          await fillField(p, 'password', password);
        } catch (err) {
          logEvent(`Failed to pre-fill start credentials: ${err.message}`);
        }
      }
      const state = await getCurrentState(p);
      return sendJson(res, 200, state);
    }

    if (pathname === '/status' && method === 'GET') {
      const state = await getCurrentState(p);
      return sendJson(res, 200, state);
    }

    if (pathname === '/screenshot' && method === 'GET') {
      try {
        await ensureBrowserReady();
        const activePage = page;
        if (!activePage || activePage.isClosed()) {
          throw new Error('Page is closed or unavailable');
        }

        const screenshot = await activePage.screenshot({
          type: 'jpeg',
          quality: 50,
          fullPage: false,
          timeout: 5000
        });
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(screenshot);
      } catch (err) {
        logEvent(`Screenshot failed: ${err.message}`);
        const isCrash = err.message.includes('Target crashed') || 
                        err.message.includes('closed') || 
                        err.message.includes('navigation') || 
                        err.message.includes('corrupt') ||
                        err.message.includes('context');
        if (isCrash) {
          logEvent('Playwright target crashed during screenshot. Triggering restart...');
          try {
            await cleanupBrowser();
            await ensureBrowserReady();
          } catch (restartErr) {
            logEvent(`Failed to restart browser after screenshot crash: ${restartErr.message}`);
          }
          return sendJson(res, 200, { 
            status: "BROWSER_RESTARTED", 
            message: "Browser crashed and was restarted" 
          });
        }
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/fill-field' && method === 'POST') {
      const body = await getRequestBody(req);
      const field = (body.field || body.type || '').toLowerCase();
      const value = body.value || '';

      if (!field || !value) {
        return sendJson(res, 400, { ok: false, status: 'MISSING_PARAMS', error: 'Missing field type or value' });
      }

      await fillField(p, field, value);
      const state = await getCurrentState(p);
      return sendJson(res, 200, state);
    }

    if (pathname === '/click-login' && method === 'POST') {
      const body = await getRequestBody(req);
      const email = (body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';

      if (email && password) {
        try {
          await fillField(p, 'email', email);
          await fillField(p, 'password', password);
        } catch {}
      }

      await clickSubmitButton(p);
      // Wait up to 5 seconds to detect post-submit url change
      await p.waitForTimeout(5000);
      const state = await getCurrentState(p);
      return sendJson(res, 200, state);
    }

    if (pathname === '/credentials' && method === 'POST') {
      const body = await getRequestBody(req);
      const email = (body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';

      if (!email || !password) {
        return sendJson(res, 400, { ok: false, status: 'MISSING_CREDENTIALS', error: 'Missing email/password' });
      }

      await fillField(p, 'email', email);
      await fillField(p, 'password', password);
      await clickSubmitButton(p);
      await p.waitForTimeout(5000);
      
      const state = await getCurrentState(p);
      return sendJson(res, 200, {
        ok: true,
        status: 'LOGIN_SUBMITTED',
        typedEmail: true,
        typedPassword: true,
        submitClicked: true,
        challengeDetected: state.status === 'LOGIN_CHALLENGE_REQUIRED',
        authCookiesDetected: state.hasLinkedInCookie,
        lastLoginAction: lastAction,
        currentUrl: state.currentUrl
      });
    }

    if (pathname === '/submit-code' && method === 'POST') {
      const body = await getRequestBody(req);
      const code = body.code || '';
      if (!code) {
        return sendJson(res, 400, { ok: false, error: 'Missing verification code' });
      }

      await submitCode(p, code);
      await p.waitForTimeout(5000);
      const state = await getCurrentState(p);
      return sendJson(res, 200, state);
    }

    if (pathname === '/validate-session' && method === 'GET') {
      const originalUrl = p.url();
      await p.goto('https://www.linkedin.com/jobs/').catch(() => {});
      await p.waitForTimeout(2000);
      
      const currentUrl = p.url();
      const authenticated = currentUrl.includes('linkedin.com/jobs') && !currentUrl.includes('login');
      
      if (!authenticated) {
        await p.goto(originalUrl || 'https://www.linkedin.com/login').catch(() => {});
      }
      
      const cookies = await p.context().cookies();
      const hasLinkedInCookie = cookies.some(c => c.name === 'li_at');

      return sendJson(res, 200, {
        ok: true,
        authenticated,
        hasLinkedInCookie,
        currentUrl: p.url()
      });
    }

    if (pathname === '/control' && method === 'POST') {
      const body = await getRequestBody(req);
      const action = (body.action || '').trim().toLowerCase();

      logEvent(`Control action: ${action}`);

      if (action === 'click') {
        const x = Math.round(Number(body.x || 0));
        const y = Math.round(Number(body.y || 0));
        await p.mouse.click(x, y);
        lastAction = `Manual click at ${x},${y}`;
      } else if (action === 'type') {
        const text = String(body.text || '');
        await p.keyboard.type(text);
        lastAction = 'Manual text input';
      } else if (action === 'key') {
        const key = String(body.key || '');
        await p.keyboard.press(key);
        lastAction = `Manual key ${key.toUpperCase()}`;
      } else if (action === 'scroll') {
        const deltaY = Number(body.deltaY || 500);
        await p.evaluate((sc) => window.scrollBy(0, sc), deltaY);
        lastAction = 'Manual scroll';
      } else if (action === 'navigate') {
        const urlString = String(body.url || '');
        if (!urlString.startsWith('http://') && !urlString.startsWith('https://')) {
          return sendJson(res, 400, { ok: false, error: 'URL must start with http:// or https://' });
        }
        await p.goto(urlString);
        lastAction = 'Manual navigation';
      } else if (action === 'back') {
        await p.goBack();
        lastAction = 'Manual back';
      } else if (action === 'refresh') {
        await p.reload();
        lastAction = 'Manual refresh';
      } else if (action === 'reset_login_page') {
        logEvent('Resetting login page...');
        try {
          await p.goto('https://www.linkedin.com/logout');
          await p.waitForTimeout(1000);
        } catch {}

        await p.context().clearCookies();
        await p.evaluate(() => {
          window.localStorage.clear();
          window.sessionStorage.clear();
        });

        // Delete cookies backup if it exists
        if (fs.existsSync(COOKIES_BACKUP_PATH)) {
          try {
            fs.unlinkSync(COOKIES_BACKUP_PATH);
            logEvent(`Deleted cookies backup file: ${COOKIES_BACKUP_PATH}`);
          } catch (err) {
            logEvent(`Failed to delete cookies backup file: ${err.message}`);
          }
        }

        await p.goto('https://www.linkedin.com/login');
        typedEmail = false;
        typedPassword = false;
        submitClicked = false;
        lastAction = 'Reset LinkedIn Login Page';
      } else {
        return sendJson(res, 400, { ok: false, error: `Unsupported control action: ${action}` });
      }

      await p.waitForTimeout(400);
      const state = await getCurrentState(p);
      state.controlStatus = 'CONTROL_OK';
      return sendJson(res, 200, state);
    }

    // Default 404
    return sendJson(res, 404, { ok: false, error: 'Route not found', route: pathname });

  } catch (err) {
    logEvent(`Unhandled error: ${err.message}`);
    lastError = err.stack || err.message;
    
    const isCrash = err.message.includes('Target crashed') || 
                    err.message.includes('closed') || 
                    err.message.includes('navigation') || 
                    err.message.includes('corrupt') ||
                    err.message.includes('context');
    if (isCrash) {
      logEvent('Playwright target crashed during request. Triggering cleanup...');
      try {
        await cleanupBrowser();
      } catch (cleanupErr) {
        logEvent(`Failed to cleanup browser: ${cleanupErr.message}`);
      }
    }
    return sendJson(res, 500, { ok: false, error: err.message, stack: err.stack });
  }
});

let shutdownStarted = false;

async function shutdown(exitCode) {
  if (shutdownStarted) {
    return;
  }
  shutdownStarted = true;
  logEvent('Shutdown requested. Closing HTTP server and browser...');
  await new Promise((resolve) => {
    server.close(() => resolve());
  }).catch(() => {});
  await cleanupBrowser();
  process.exit(exitCode);
}

process.on('SIGTERM', () => {
  void shutdown(0);
});

process.on('SIGINT', () => {
  void shutdown(0);
});

server.listen(HELPER_PORT, '0.0.0.0', () => {
  logEvent(`Server is running on http://0.0.0.0:${HELPER_PORT}`);
  
  // Pre-warm context in background
  ensureBrowser().catch(err => {
    logEvent(`Error pre-warming browser: ${err.message}`);
  });
});
