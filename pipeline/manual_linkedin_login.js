const { chromium } = require('playwright');
const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');

// --- CONFIG & ENVIRONMENT ---
const HELPER_PORT = Number(process.env.LINKEDIN_LOGIN_HELPER_PORT || 8765);
const BROWSER_PROFILE_DIR = process.env.PLAYWRIGHT_USER_DATA_DIR || process.env.BROWSER_PROFILE_DIR || '/opt/render/project/src/browser-profile';
const COOKIES_BACKUP_PATH = process.env.COOKIES_BACKUP_PATH || '/app/data/chrome/linkedin_cookies.json';

let browserContext = null;
let page = null;
let lastAction = 'Initializing';
let lastError = 'None';
let typedEmail = false;
let typedPassword = false;
let submitClicked = false;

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
      fs.writeFileSync(COOKIES_BACKUP_PATH, JSON.stringify(cookies, null, 2), 'utf8');
      logEvent(`Successfully backed up cookies to ${COOKIES_BACKUP_PATH}`);
    }
  } catch (err) {
    logEvent(`Failed to backup cookies: ${err.message}`);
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
        const cookies = JSON.parse(fs.readFileSync(COOKIES_BACKUP_PATH, 'utf8'));
        await context.addCookies(cookies);
        logEvent('Restored cookies backup.');
      }
    }
  } catch (err) {
    logEvent(`Failed to restore cookies backup: ${err.message}`);
  }
}

async function ensureBrowser() {
  if (browserContext && page && !page.isClosed()) {
    try {
      // Basic check
      await page.url();
      return page;
    } catch (err) {
      logEvent(`Existing browser check failed: ${err.message}. Re-initializing...`);
      browserContext = null;
      page = null;
    }
  }

  cleanupLockFiles();

  const headless = process.env.HEADLESS !== 'false';
  logEvent(`Launching persistent browser context at ${BROWSER_PROFILE_DIR} (headless=${headless})...`);

  // Ensure user data directory exists
  if (!fs.existsSync(BROWSER_PROFILE_DIR)) {
    fs.mkdirSync(BROWSER_PROFILE_DIR, { recursive: true });
  }

  browserContext = await chromium.launchPersistentContext(BROWSER_PROFILE_DIR, {
    headless,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--remote-debugging-port=9222'
    ],
    viewport: { width: 1365, height: 900 }
  });

  const pages = browserContext.pages();
  page = pages.length > 0 ? pages[0] : await browserContext.newPage();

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

  // Try to load backup cookies
  await loadCookiesFallback(browserContext);

  // Navigate to LinkedIn login if blank/empty
  const currentUrl = page.url();
  if (currentUrl === 'about:blank' || currentUrl.startsWith('chrome://')) {
    logEvent('Browser is blank. Navigating to LinkedIn login page...');
    await page.goto('https://www.linkedin.com/login').catch(err => {
      logEvent(`Initial navigation failed: ${err.message}`);
    });
  }

  logEvent('Browser is ready.');
  return page;
}

async function detectStatus(p) {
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
    return 'LOGIN_CHALLENGE_REQUIRED';
  }

  const failedMarkers = ['invalid credentials', 'incorrect password', 'couldn’t sign you in', 'error-for-password'];
  const isFailedContent = failedMarkers.some(m => pageSource.includes(m));
  if (isFailedContent) {
    return 'LOGIN_FAILED';
  }

  if (currentUrl.includes('linkedin.com/login')) {
    // Check if fields are visible
    for (const selector of EMAIL_SELECTORS) {
      try {
        const el = await p.$(selector);
        if (el && await el.isVisible()) {
          return 'LOGIN_REQUIRED';
        }
      } catch {}
    }
    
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
      const el = await p.$(selector);
      if (el && await el.isVisible()) {
        await el.click();
        await el.fill('');
        await el.fill(value);
        if (fieldType === 'email') typedEmail = true;
        if (fieldType === 'password') typedPassword = true;
        lastAction = `Filled ${fieldType}`;
        found = true;
        break;
      }
    } catch {}
  }

  if (!found) {
    throw new Error(`Could not find visible element for field ${fieldType}`);
  }
}

async function clickSubmitButton(p) {
  const submitSelector = 'button[type="submit"], input[type="submit"]';
  const el = await p.$(submitSelector);
  if (el && await el.isVisible()) {
    await el.click();
    submitClicked = true;
    lastAction = 'Submitting login form';
  } else {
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
      const el = await p.$(selector);
      if (el && await el.isVisible()) {
        submitEl = el;
        break;
      }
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
    const p = await ensureBrowser();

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
        const screenshot = await p.screenshot({ type: 'png' });
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(screenshot);
      } catch (err) {
        logEvent(`Screenshot failed: ${err.message}`);
        return sendJson(res, 500, { ok: false, error: err.message, needsRestart: true });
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
    return sendJson(res, 500, { ok: false, error: err.message, stack: err.stack });
  }
});

server.listen(HELPER_PORT, '0.0.0.0', () => {
  logEvent(`Server is running on http://0.0.0.0:${HELPER_PORT}`);
  
  // Pre-warm context in background
  ensureBrowser().catch(err => {
    logEvent(`Error pre-warming browser: ${err.message}`);
  });
});
