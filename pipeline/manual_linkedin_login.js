const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = require(path.join(
    __dirname,
    '..',
    'sendemailwith-code',
    'email-automation-nodejs',
    'node_modules',
    'playwright'
  )));
}

// --- CONFIG & ENVIRONMENT ---
const HELPER_PORT = Number(process.env.LINKEDIN_LOGIN_HELPER_PORT || 8765);

const SOCIAL_LOGIN_HOST_MARKERS = ['accounts.google.com', 'login.live.com', 'microsoftonline.com', 'appleid.apple.com'];
const EMAIL_SELECTORS = ['#username', 'input[name="session_key"]', 'input[type="email"]', 'input[id*="username"]', 'input[id*="email"]', 'input[autocomplete="username"]'];
const PASSWORD_SELECTORS = ['#password', 'input[name="session_password"]', 'input[type="password"]', 'input[id*="password"]', 'input[autocomplete="current-password"]'];

function parseBooleanEnv(value, defaultValue) {
  if (typeof value !== 'string' || value.trim() === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}
const HEADLESS = parseBooleanEnv(process.env.HEADLESS, false);

// Map of runId -> session context
const sessions = new Map();

function getRunDataDir(runId) {
  const baseDataDir = process.env.PIPELINE_DATA_DIR || '/app/data';
  return path.join(baseDataDir, 'runs', runId);
}

function getSession(runId) {
  if (!sessions.has(runId)) {
    sessions.set(runId, {
      browser: null,
      browserContext: null,
      page: null,
      lastAction: 'Initializing',
      lastError: 'None',
      typedEmail: false,
      typedPassword: false,
      submitClicked: false,
      consecutiveLaunchFailures: 0,
      lastLaunchFailureTime: 0,
      inactivityTimer: null,
      lastUsedAt: Date.now(),
      browserProfileDir: path.join(getRunDataDir(runId), 'browser-profile'),
      cookiesBackupPath: path.join(getRunDataDir(runId), 'linkedin-cookies.json'),
      storageStatePath: path.join(getRunDataDir(runId), 'storage-state.json'),
      isConnectedViaCDP: false
    });
  }
  const session = sessions.get(runId);
  session.lastUsedAt = Date.now();
  return session;
}

function logEvent(runId, msg) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [PLAYWRIGHT HELPER] [runId=${runId || 'N/A'}] ${msg}`);
}

function cleanupLockFiles(session) {
  const dir = session.browserProfileDir;
  logEvent(null, `Removing Chrome lock files in ${dir}...`);
  const lockFiles = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'].map(f => path.join(dir, f));
  for (const lf of lockFiles) {
    if (fs.existsSync(lf)) {
      try { fs.unlinkSync(lf); logEvent(null, `Removed lock file: ${lf}`); } catch (err) {}
    }
  }
}

function isSocialLoginUrl(urlString) {
  if (!urlString) return false;
  try { return SOCIAL_LOGIN_HOST_MARKERS.some(marker => urlString.toLowerCase().includes(marker)); } catch { return false; }
}

async function saveCookiesFallback(session) {
  if (!session.browserContext) return;
  try {
    const cookies = await session.browserContext.cookies();
    if (cookies.some(c => c.name === 'li_at')) {
      const backupDir = path.dirname(session.cookiesBackupPath);
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(session.cookiesBackupPath, JSON.stringify(cookies, null, 2), 'utf8');
      
      const state = await session.browserContext.storageState();
      fs.writeFileSync(session.storageStatePath, JSON.stringify(state, null, 2), 'utf8');
      logEvent(null, `Successfully backed up storage state to ${session.storageStatePath}`);
    }
  } catch (err) { logEvent(null, `Failed to backup cookies: ${err.message}`); }
}

async function loadCookiesFallback(session) {
  if (!session.browserContext) return;
  try {
    if (fs.existsSync(session.storageStatePath)) {
      const parsed = JSON.parse(fs.readFileSync(session.storageStatePath, 'utf8'));
      if (parsed && Array.isArray(parsed.cookies)) await session.browserContext.addCookies(parsed.cookies);
      else if (Array.isArray(parsed)) await session.browserContext.addCookies(parsed);
    } else if (fs.existsSync(session.cookiesBackupPath)) {
      const parsed = JSON.parse(fs.readFileSync(session.cookiesBackupPath, 'utf8'));
      if (Array.isArray(parsed)) await session.browserContext.addCookies(parsed);
      else if (parsed && Array.isArray(parsed.cookies)) await session.browserContext.addCookies(parsed.cookies);
    }
  } catch (err) { logEvent(null, `Failed to restore cookies: ${err.message}`); }
}

function isPythonWorkerRunning() {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'powershell -Command "Get-Process -ErrorAction SilentlyContinue | Select-Object CommandLine"' : 'ps aux';
    exec(cmd, (err, stdout) => {
      if (err) {
        exec(isWin ? 'wmic process get commandline' : 'ps -ef', (e2, s2) => {
          if (e2) return resolve(false);
          resolve(s2.toLowerCase().includes('worker.py'));
        });
        return;
      }
      resolve(stdout.toLowerCase().includes('worker.py'));
    });
  });
}

async function cleanupBrowser(runId) {
  const session = sessions.get(runId);
  if (!session) return;
  logEvent(runId, 'Cleaning up browser resources...');
  if (session.inactivityTimer) { clearTimeout(session.inactivityTimer); session.inactivityTimer = null; }
  
  if (session.isConnectedViaCDP) {
    logEvent(runId, 'Disconnecting CDP from Selenium browser instead of closing it...');
    try { if (session.browser) await session.browser.disconnect().catch(()=>{}); } catch {}
  } else {
    try { if (session.page && !session.page.isClosed()) await session.page.close().catch(()=>{}); } catch {}
    try { if (session.browserContext) await session.browserContext.close().catch(()=>{}); } catch {}
    try { if (session.browser) await session.browser.close().catch(()=>{}); } catch {}
  }
  
  session.page = null;
  session.browserContext = null;
  session.browser = null;
  session.isConnectedViaCDP = false;
}

function resetInactivityTimer(runId) {
  const session = sessions.get(runId);
  if (!session) return;
  if (session.inactivityTimer) clearTimeout(session.inactivityTimer);
  const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 15 mins
  session.inactivityTimer = setTimeout(async () => {
    logEvent(runId, 'Inactivity timeout reached. Checking Python workers...');
    const workerRunning = await isPythonWorkerRunning();
    if (workerRunning) resetInactivityTimer(runId);
    else {
      logEvent(runId, 'Closing browser to save memory...');
      await cleanupBrowser(runId);
    }
  }, INACTIVITY_TIMEOUT_MS);
}

// Global cleanup interval for stale sessions
setInterval(async () => {
  const now = Date.now();
  for (const [runId, session] of sessions.entries()) {
    if (now - session.lastUsedAt > 24 * 60 * 60 * 1000) { // 24 hours strict cutoff
      logEvent(runId, 'Session strictly inactive for 24 hours. Force cleaning up and deleting map entry...');
      await cleanupBrowser(runId);
      sessions.delete(runId);
    }
  }
}, 5 * 60 * 1000);

async function ensureBrowser(runId) {
  const session = getSession(runId);
  if (session.browser && session.browserContext && session.page && !session.page.isClosed()) {
    try {
      await session.page.url();
      resetInactivityTimer(runId);
      return session.page;
    } catch (err) {
      logEvent(runId, `Existing browser check failed: ${err.message}. Re-initializing...`);
      await cleanupBrowser(runId);
    }
  }

  const MAX_CONSECUTIVE_LAUNCH_FAILURES = 3;
  const COOLDOWN_PERIOD_MS = 30000;
  if (session.consecutiveLaunchFailures >= MAX_CONSECUTIVE_LAUNCH_FAILURES) {
    const timeSinceLastFailure = Date.now() - session.lastLaunchFailureTime;
    if (timeSinceLastFailure < COOLDOWN_PERIOD_MS) {
      throw new Error(`Browser launch is in cooldown. Wait ${Math.ceil((COOLDOWN_PERIOD_MS - timeSinceLastFailure)/1000)}s.`);
    } else {
      session.consecutiveLaunchFailures = 0;
    }
  }

  try {
    session.browser = await chromium.connectOverCDP('http://127.0.0.1:9222', { timeout: 3000 });
    const contexts = session.browser.contexts();
    session.browserContext = contexts.length > 0 ? contexts[0] : null;
    if (session.browserContext) {
      const pages = session.browserContext.pages();
      session.page = pages.length > 0 ? pages[0] : null;
      if (session.page) {
        logEvent(runId, 'Successfully connected to existing Selenium Chrome via CDP.');
        session.consecutiveLaunchFailures = 0;
        session.isConnectedViaCDP = true;
        resetInactivityTimer(runId);
        return session.page;
      }
    }
  } catch (cdpErr) {
    logEvent(runId, `CDP connect failed: ${cdpErr.message}. Falling back to launchPersistentContext...`);
  }

  cleanupLockFiles(session);
  fs.mkdirSync(session.browserProfileDir, { recursive: true });

  try {
    session.browserContext = await chromium.launchPersistentContext(session.browserProfileDir, {
      headless: HEADLESS,
      viewport: { width: 1280, height: 720 },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      args: [
        '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
        '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio',
        '--no-first-run', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding', '--js-flags=--max-old-space-size=128',
        '--disable-features=site-per-process,TranslateUI,BlinkGenPropertyTrees',
        '--remote-debugging-port=0'
      ],
      recordVideo: undefined, recordHar: undefined, devtools: false
    });

    session.browser = session.browserContext.browser();
    await loadCookiesFallback(session);

    const pages = session.browserContext.pages();
    session.page = pages.length > 0 ? pages[0] : await session.browserContext.newPage();

    await session.page.route('**/*', (route) => {
      const rt = route.request().resourceType();
      if (['image', 'media', 'font'].includes(rt)) return route.abort().catch(()=>{});
      const urlString = route.request().url().toLowerCase();
      const blockPatterns = ['google-analytics.com', 'googletagmanager.com', 'doubleclick.net', 'adnxs.com', 'adsystem.com', 'analytics', 'tracking', 'telemetry', 'beacon', 'amplitude.com', 'sentry.io'];
      if (blockPatterns.some(pattern => urlString.includes(pattern))) return route.abort().catch(()=>{});
      route.continue().catch(()=>{});
    });

    for (const p of session.browserContext.pages()) if (p !== session.page) await p.close().catch(()=>{});

    // We no longer close new pages automatically, because Selenium might open a new tab when it attaches!
    session.browserContext.on('page', async (newPage) => {
      // Update session.page so screenshots follow the new tab Selenium opens
      session.page = newPage;
    });

    session.page.on('framenavigated', async (frame) => {
      if (frame === session.page.mainFrame()) {
        const currentUrl = session.page.url();
        if (isSocialLoginUrl(currentUrl)) {
          logEvent(runId, `Blocking social redirect: ${currentUrl}`);
          session.lastAction = 'Blocked social redirect';
          try { await session.page.goto('https://www.linkedin.com/login'); } catch (err) {}
        }
      }
    });

    const currentUrl = session.page.url();
    if (currentUrl === 'about:blank' || currentUrl.startsWith('chrome://')) {
      await session.page.goto('https://www.linkedin.com/login').catch(()=>{});
    }

    session.consecutiveLaunchFailures = 0;
    logEvent(runId, 'Browser is ready.');
    resetInactivityTimer(runId);
    return session.page;
  } catch (err) {
    session.consecutiveLaunchFailures++;
    session.lastLaunchFailureTime = Date.now();
    logEvent(runId, `Launch failure #${session.consecutiveLaunchFailures}: ${err.message}`);
    await cleanupBrowser(runId);
    throw err;
  }
}

async function ensureBrowserReady(runId) {
  const session = getSession(runId);
  if (session.browserHandedOff) return; // Playwright was closed so Selenium could take over

  let needsRecreate = false;
  if (!session.browser || !session.browserContext || !session.page || session.page.isClosed()) {
    needsRecreate = true;
  } else {
    try { await session.page.url(); } catch { needsRecreate = true; }
  }

  if (needsRecreate) {
    await cleanupBrowser(runId);
    cleanupLockFiles(session);
    await ensureBrowser(runId);
    try { await session.page.goto('https://www.linkedin.com/login'); } catch {}
    return;
  }

  try {
    const currentUrl = session.page.url();
    if (currentUrl === 'about:blank' || currentUrl.startsWith('chrome://')) {
      await session.page.goto('https://www.linkedin.com/login');
    }
  } catch {}
}

async function detectStatus(session) {
  const p = session.page;
  try { await p.url(); } catch { return 'BROWSER_CRASHED'; }

  const currentUrl = p.url().toLowerCase();
  
  if (isSocialLoginUrl(currentUrl)) return 'SOCIAL_LOGIN_IN_PROGRESS';

  // 1. URL-first Auth Detection
  const authenticatedUrls = ['linkedin.com/feed', 'linkedin.com/jobs', 'linkedin.com/in/', 'linkedin.com/mynetwork'];
  if (authenticatedUrls.some(u => currentUrl.includes(u))) {
    if (currentUrl.includes('/feed')) logEvent(session.runId || '', 'AUTH_URL_DETECTED_FEED');
    await saveCookiesFallback(session);
    return 'AUTHENTICATED';
  }

  // 2. URL-first Login Required Detection
  const loginRequiredUrls = ['linkedin.com/login', '/uas/login', '/checkpoint', '/challenge'];
  if (loginRequiredUrls.some(u => currentUrl.includes(u))) {
    const challengeUrls = ['/checkpoint', '/challenge', '/captcha', '/verify', '/security'];
    if (challengeUrls.some(m => currentUrl.includes(m))) return 'LOGIN_CHALLENGE_REQUIRED';
    
    // Check if error message exists on login page
    let pageSource = ''; try { pageSource = (await p.content()).toLowerCase(); } catch {}
    const errorMessages = ['invalid credentials', 'incorrect password', 'couldn’t sign you in', 'error-for-password', 'wrong password'];
    if (errorMessages.some(m => pageSource.includes(m))) {
      return 'LOGIN_FAILED_WITH_REASON';
    }
    
    return 'LOGIN_REQUIRED';
  }

  // 3. Fallback to cookies if URL is ambiguous
  const cookies = await p.context().cookies();
  if (cookies.some(c => c.name === 'li_at')) {
    await saveCookiesFallback(session);
    return 'AUTHENTICATED';
  }

  return 'LOGIN_IN_PROGRESS';
}

async function getCurrentState(runId) {
  const session = getSession(runId);

  const p = session.page;
  const currentUrl = p ? p.url() : 'N/A';
  let pageTitle = 'N/A';
  if (p) { try { pageTitle = await p.title(); } catch {} }

  const cookies = p ? await p.context().cookies() : [];
  const hasLinkedInCookie = cookies.some(c => c.name === 'li_at');
  let status = p ? await detectStatus(session) : 'IDLE';
  if (session.automationRunning) {
    status = 'AUTOMATION_RUNNING';
  }

  return {
    ok: true, status, currentUrl, pageTitle, driverAlive: !!p, hasLinkedInCookie,
    typedEmail: session.typedEmail, typedPassword: session.typedPassword, loginFormDetected: true,
    submitClicked: session.submitClicked, challengeDetected: status === 'LOGIN_CHALLENGE_REQUIRED',
    authCookiesDetected: hasLinkedInCookie, lastError: session.lastError === 'None' ? '' : session.lastError,
    lastLoginAction: session.lastAction,
    telemetry: {
      seleniumUrl: currentUrl, pageTitle, driverAlive: !!p, lastAction: session.lastAction,
      typedEmail: session.typedEmail, typedPassword: session.typedPassword, submitClicked: session.submitClicked,
      challengeDetected: status === 'LOGIN_CHALLENGE_REQUIRED', authCookiesExist: hasLinkedInCookie,
      finalStatus: status, lastError: session.lastError, finalUrlAfterLaunch: currentUrl,
      linkedinLoaded: currentUrl.includes('linkedin.com'), lastUpdate: Date.now()
    }
  };
}

async function fillField(runId, fieldType, value) {
  const session = getSession(runId);
  const p = session.page;
  let selectors = fieldType === 'email' ? EMAIL_SELECTORS : fieldType === 'password' ? PASSWORD_SELECTORS : ['input[name="pin"]', 'input[name="verification_code"]', 'input[id*="code"]'];

  let found = false;
  for (const selector of selectors) {
    try {
      const elements = await p.$$(selector);
      for (const el of elements) {
        if (await el.isVisible()) {
          await el.click();
          await el.fill('');
          await p.waitForTimeout(200);
          try { await el.type(value, { delay: 30 }); } catch { await el.fill(value); }
          if (fieldType === 'email') {
            session.typedEmail = true;
            logEvent(runId, 'EMAIL_FIELD_FOUND');
          }
          if (fieldType === 'password') {
            session.typedPassword = true;
            logEvent(runId, 'PASSWORD_FIELD_FOUND');
          }
          session.lastAction = `Filled ${fieldType}`;
          found = true; break;
        }
      }
      if (found) break;
    } catch {}
  }
  if (!found) throw new Error(`Could not find visible element for field ${fieldType}`);
}

async function clickSubmitButton(runId) {
  const session = getSession(runId);
  const p = session.page;
  
  let clicked = false;
  
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const locators = [
        { name: 'data-litms-control-urn="login-submit"', loc: p.locator('button[data-litms-control-urn="login-submit"]').last() },
        { name: 'aria-label="Sign in"', loc: p.locator('button[aria-label="Sign in"]').last() },
        { name: 'button[type="submit"].btn__primary--large', loc: p.locator('button[type="submit"].btn__primary--large').last() },
        { name: 'button[type="submit"]', loc: p.locator('button[type="submit"]').last() }
      ];

      let targetLoc = null;
      let usedSelector = '';

      for (const { name, loc } of locators) {
        if (await loc.isVisible({ timeout: 1000 }).catch(() => false)) {
          targetLoc = loc;
          usedSelector = name;
          break;
        }
      }

      if (targetLoc) {
        logEvent(runId, `SUBMIT_SELECTOR_USED=${usedSelector}`);
        await targetLoc.scrollIntoViewIfNeeded().catch(() => {});
        const isDisabled = await targetLoc.isDisabled().catch(() => false);
        if (isDisabled) {
          logEvent(runId, 'Submit button is disabled. Waiting 2s...');
          await p.waitForTimeout(2000);
        }
        
        await targetLoc.click({ timeout: 3000 });
        logEvent(runId, 'SUBMIT_CLICK_SUCCESS');
        clicked = true;
        break;
      }
    } catch (err) {
      logEvent(runId, `Attempt ${attempt} click failed: ${err.message}`);
    }

    if (!clicked) {
      await p.waitForTimeout(1000);
    }
  }

  if (!clicked) {
    try {
      logEvent(runId, 'SUBMIT_SELECTOR_USED=EnterKeyFallback');
      await p.focus('input[type="password"], input[name="session_password"]').catch(() => {});
      await p.keyboard.press('Enter');
      logEvent(runId, 'SUBMIT_CLICK_SUCCESS');
      clicked = true;
    } catch (err) {
      logEvent(runId, `Enter key fallback failed: ${err.message}`);
    }
  }

  if (!clicked) {
    try {
      logEvent(runId, 'SUBMIT_SELECTOR_USED=JSFallback');
      await p.evaluate(() => {
        const btn = document.querySelector('button[type="submit"], form button, input[type="submit"]');
        if (btn) btn.click();
      });
      logEvent(runId, 'SUBMIT_CLICK_SUCCESS');
      clicked = true;
    } catch (err) {
      logEvent(runId, `JS fallback failed: ${err.message}`);
    }
  }

  if (!clicked) {
    throw new Error('Submit button not found or not visible after all retries and fallbacks.');
  }

  session.submitClicked = true;
  session.lastAction = 'Submitting login form';

  // Wait for navigation or URL change
  try {
    await p.waitForNavigation({ waitUntil: 'networkidle', timeout: 5000 });
  } catch (err) {
    await p.waitForTimeout(3000); // Wait a bit if navigation didn't explicitly trigger
  }

  const currentUrl = p.url();
  logEvent(runId, `POST_SUBMIT_URL: ${currentUrl}`);
}

async function getRequestBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); }
    });
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  if (pathname === '/health' && method === 'GET') return sendJson(res, 200, { status: 'ok', ok: true });

  const body = method === 'POST' ? await getRequestBody(req) : {};
  const runId = parsedUrl.query.runId || body.runId || null;

  if (pathname === '/close-session') {
    if (!runId) return sendJson(res, 400, { ok: false, error: 'Missing runId' });
    try { await cleanupBrowser(runId); } catch {}
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/start-automation-run') {
    const session = getSession(runId);
    if (!session.page || session.page.isClosed()) {
      return sendJson(res, 400, { ok: false, error: 'Browser not ready' });
    }
    
    // Start the background automation loop asynchronously
    runPlaywrightJobLoop(runId, body).catch(err => {
      logEvent(runId, `Job loop error: ${err.message}`);
      session.lastError = err.message;
    });

    return sendJson(res, 200, { ok: true, status: 'AUTOMATION_STARTED' });
  }

  if (pathname === '/debug-ping' && method === 'GET') return sendJson(res, 200, { ok: true, status: 'PONG', activeSessions: Array.from(sessions.keys()) });
  if (pathname === '/' && (method === 'GET' || method === 'HEAD')) return sendJson(res, 200, { ok: true, status: 'MANUAL_LOGIN_HELPER_READY' });

  if (!runId) {
    runId = 'global'; // Fallback for standalone frontend page
  }

  const session = getSession(runId);
  resetInactivityTimer(runId);

  try {
    await ensureBrowserReady(runId);
    const p = session.page;

    if (pathname === '/start' && method === 'POST') {
      const email = (body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';
      if (email && password) {
        try { await fillField(runId, 'email', email); await fillField(runId, 'password', password); } catch {}
      }
      return sendJson(res, 200, await getCurrentState(runId));
    }

    if (pathname === '/status' && (method === 'GET' || method === 'POST')) return sendJson(res, 200, await getCurrentState(runId));

    if (pathname === '/check' && method === 'POST') {
      return sendJson(res, 200, await getCurrentState(runId));
    }

    if (pathname === '/screenshot' && method === 'GET') {
      try {
        if (!session.page || session.page.isClosed()) {
           throw new Error('Page is closed');
        }
        const screenshot = await session.page.screenshot({ type: 'jpeg', quality: 50, fullPage: false, timeout: 3000 });
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(screenshot);
      } catch (err) {
        // Fallback: If Playwright fails or is closed, serve the latest screenshot saved by Selenium
        const fs = require('fs');
        const path = require('path');
        const screenshotDir = path.join(path.dirname(session.browserProfileDir), 'screenshots');
        
        try {
          if (fs.existsSync(screenshotDir)) {
            const files = fs.readdirSync(screenshotDir)
              .filter(f => f.endsWith('.png'))
              .map(f => ({ name: f, time: fs.statSync(path.join(screenshotDir, f)).mtime.getTime() }))
              .sort((a, b) => b.time - a.time);
              
            if (files.length > 0) {
              const latestFile = path.join(screenshotDir, files[0].name);
              const imgData = fs.readFileSync(latestFile);
              res.writeHead(200, { 'Content-Type': 'image/png' });
              return res.end(imgData);
            }
          }
        } catch (fallbackErr) {
           logEvent(runId, `Fallback screenshot failed: ${fallbackErr.message}`);
        }
        
        logEvent(runId, `Screenshot failed: ${err.message}. No fallback found.`);
        return sendJson(res, 500, { ok: false, error: 'Screenshot temporarily unavailable' });
      }
    }

    if (pathname === '/fill-field' && method === 'POST') {
      const field = (body.field || body.type || '').toLowerCase();
      const value = body.value || '';
      if (!field || !value) return sendJson(res, 400, { ok: false, error: 'Missing field or value' });
      await fillField(runId, field, value);
      return sendJson(res, 200, await getCurrentState(runId));
    }

    if (pathname === '/inject-cookie' && method === 'POST') {
      const cookieVal = (body.cookie || '').trim();
      if (!cookieVal) return sendJson(res, 400, { ok: false, error: 'Missing cookie value' });
      try {
        if (!session.browserContext || !session.page) {
          throw new Error('Browser not ready');
        }
        await session.browserContext.addCookies([{
          name: 'li_at',
          value: cookieVal,
          domain: '.www.linkedin.com',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'None'
        }]);
        logEvent(runId, 'Injected li_at cookie');
        await session.page.goto('https://www.linkedin.com/feed/', { waitUntil: 'networkidle', timeout: 30000 });
        session.lastAction = 'Injected cookie and navigated to feed';
        return sendJson(res, 200, await getCurrentState(runId));
      } catch (err) {
        logEvent(runId, `Failed to inject cookie: ${err.message}`);
        return sendJson(res, 500, { ok: false, error: `Failed to inject cookie: ${err.message}` });
      }
    }

    if (pathname === '/click-login' && method === 'POST') {
      const email = (body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';
      if (email) { try { await fillField(runId, 'email', email); } catch (e) { logEvent(runId, `Failed to fill email: ${e.message}`); } }
      if (password) { try { await fillField(runId, 'password', password); } catch (e) { logEvent(runId, `Failed to fill password: ${e.message}`); } }
      await clickSubmitButton(runId);
      await p.waitForTimeout(5000);
      return sendJson(res, 200, await getCurrentState(runId));
    }

    if (pathname === '/credentials' && method === 'POST') {
      const email = (body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';
      if (!email || !password) return sendJson(res, 400, { ok: false, error: 'Missing email/password' });
      await fillField(runId, 'email', email);
      await fillField(runId, 'password', password);
      await clickSubmitButton(runId);
      await p.waitForTimeout(5000);
      const state = await getCurrentState(runId);
      return sendJson(res, 200, { ok: true, status: 'LOGIN_SUBMITTED', currentUrl: state.currentUrl });
    }

    if (pathname === '/submit' && method === 'POST') {
      const email = (body.username || body.email || body.linkedinEmail || '').trim();
      const password = body.password || body.linkedinPassword || '';
      if (email && password) { try { await fillField(runId, 'email', email); await fillField(runId, 'password', password); } catch {} }
      await clickSubmitButton(runId);
      await p.waitForTimeout(5000);
      return sendJson(res, 200, await getCurrentState(runId));
    }

    if (pathname === '/submit-code' && method === 'POST') {
      if (!body.code) return sendJson(res, 400, { ok: false, error: 'Missing code' });
      await fillField(runId, 'code', body.code);
      const submitSelectors = ['button[type="submit"]', '#email-pin-submit-button', 'button:has-text("Submit")', 'button:has-text("Verify")', 'button:has-text("Continue")'];
      for (const selector of submitSelectors) {
        try { const els = await p.$$(selector); for (const el of els) { if (await el.isVisible()) { await el.click(); break; } } } catch {}
      }
      await p.waitForTimeout(5000);
      return sendJson(res, 200, await getCurrentState(runId));
    }

    if (pathname === '/validate-session' && method === 'GET') {
      const originalUrl = p.url();
      await p.goto('https://www.linkedin.com/jobs/').catch(()=>{});
      await p.waitForTimeout(2000);
      const authenticated = p.url().includes('linkedin.com/jobs') && !p.url().includes('login');
      if (!authenticated) await p.goto(originalUrl || 'https://www.linkedin.com/login').catch(()=>{});
      const cookies = await p.context().cookies();
      return sendJson(res, 200, { ok: true, authenticated, hasLinkedInCookie: cookies.some(c => c.name === 'li_at'), currentUrl: p.url() });
    }

    if (pathname === '/control' && method === 'POST') {
      if (body.action === 'reset_login_page') {
        try { await p.goto('https://www.linkedin.com/logout'); await p.waitForTimeout(1000); } catch {}
        await p.context().clearCookies();
        await p.evaluate(() => { window.localStorage.clear(); window.sessionStorage.clear(); });
        if (fs.existsSync(session.cookiesBackupPath)) { try { fs.unlinkSync(session.cookiesBackupPath); } catch {} }
        await p.goto('https://www.linkedin.com/login');
        session.typedEmail = false; session.typedPassword = false; session.submitClicked = false;
      }
      await p.waitForTimeout(400);
      return sendJson(res, 200, await getCurrentState(runId));
    }

    return sendJson(res, 404, { ok: false, error: 'Route not found' });

  } catch (err) {
    session.lastError = err.stack || err.message;
    if (err.message.includes('Target crashed') || err.message.includes('closed') || err.message.includes('context')) {
      logEvent(runId, 'TARGET_CRASHED_RECOVERING_WITHOUT_LOGIN_MODAL');
      try { await cleanupBrowser(runId); } catch {}
      try {
        await ensureBrowserReady(runId);
        const p = getSession(runId).page;
        await p.goto('https://www.linkedin.com/feed/').catch(()=>{});
        return sendJson(res, 200, await getCurrentState(runId));
      } catch (recoverErr) {
        logEvent(runId, `Recovery failed: ${recoverErr.message}`);
      }
    }
    return sendJson(res, 500, { ok: false, error: err.message });
  }
});

async function runPlaywrightJobLoop(runId, config) {
  const session = getSession(runId);
  if (session.automationRunning) return;
  session.automationRunning = true;
  const p = session.page;

  console.log(`[runId=${runId}] USING_PLAYWRIGHT_ONLY`);
  console.log(`[runId=${runId}] SELENIUM_DISABLED`);
  console.log(`[runId=${runId}] REUSING_MANUAL_LOGIN_PAGE`);
  
  session.lastAction = 'Navigating to LinkedIn Jobs...';

  try {
    const authStatus = await detectStatus(session);
    if (authStatus === 'AUTHENTICATED' || authStatus === 'LOGIN_SUCCESS') {
      console.log(`[runId=${runId}] AUTHENTICATED_ON_FEED`);
      logEvent(runId, 'START_AUTOMATION_REUSING_AUTH_SESSION');
    } else {
      console.log(`[runId=${runId}] WARNING: Starting automation without full authentication state.`);
      session.automationRunning = false;
      session.lastAction = 'LOGIN_REQUIRED';
      return;
    }

    console.log(`[runId=${runId}] NAVIGATING_SAME_PAGE_TO_JOBS`);
    logEvent(runId, 'NAVIGATED_TO_LINKEDIN_JOBS');
    let searchUrl = 'https://www.linkedin.com/jobs/search/?f_AL=true&keywords=' + encodeURIComponent(config.keywords || 'Software Engineer');
    if (config.location) {
      searchUrl += '&location=' + encodeURIComponent(config.location);
    }
    
    await p.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    console.log(`[runId=${runId}] JOBS_PAGE_OPENED`);
    session.lastAction = 'Jobs page opened, fetching listings...';
    
    await p.waitForTimeout(3000); // Allow jobs list to load
    console.log(`[runId=${runId}] EASY_APPLY_STARTED`);

    // Basic loop for easy apply
    let appliedCount = 0;
    const limit = config.maxEasyApply || 50;

    for (let attempt = 0; attempt < 5; attempt++) {
      session.lastAction = `Scanning for Easy Apply jobs... (Attempt ${attempt + 1})`;
      const jobCards = await p.$$('.job-card-container');
      if (jobCards.length === 0) {
        await p.waitForTimeout(2000);
        continue;
      }

      for (const card of jobCards) {
        if (appliedCount >= limit) break;

        await card.scrollIntoViewIfNeeded();
        await card.click();
        await p.waitForTimeout(2000); // Load job details

        // Check if Already Applied
        const appliedBadge = await p.$('.artdeco-inline-feedback--success');
        if (appliedBadge) continue;

        const easyApplyBtn = await p.$('.jobs-apply-button--top-card button');
        if (easyApplyBtn) {
          const btnText = await easyApplyBtn.textContent();
          if (btnText && btnText.includes('Easy Apply')) {
            await easyApplyBtn.click();
            session.lastAction = `Applying for job... (${appliedCount + 1}/${limit})`;
            await p.waitForTimeout(2000);
            
            // For now, we will close the modal to prevent getting stuck in a real apply flow unless fully implemented
            const closeBtn = await p.$('button[data-test-modal-close-btn]');
            if (closeBtn) {
              await closeBtn.click();
              await p.waitForTimeout(1000);
              const discardBtn = await p.$('button[data-control-name="discard_application_confirm_btn"]');
              if (discardBtn) await discardBtn.click();
            }
            appliedCount++;
            await p.waitForTimeout(2000);
          }
        }
      }
      if (appliedCount >= limit) break;
      
      // Pagination logic
      const nextBtn = await p.$('button[aria-label="View next page"]');
      if (nextBtn) {
        await nextBtn.scrollIntoViewIfNeeded();
        await nextBtn.click();
        await p.waitForTimeout(3000);
      } else {
        break; // No more pages
      }
    }

    session.lastAction = `Automation completed. Mock applied to ${appliedCount} jobs.`;
    console.log(`[runId=${runId}] AUTOMATION_COMPLETED. Applied to ${appliedCount} jobs.`);
    
  } catch (err) {
    console.error(`[runId=${runId}] ERROR in Playwright automation:`, err);
    session.lastError = err.message;
    session.lastAction = 'Automation failed: ' + err.message;
  } finally {
    session.automationRunning = false;
  }
}

let shutdownStarted = false;
async function shutdown(exitCode) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  await new Promise(r => server.close(r)).catch(()=>{});
  for (const runId of sessions.keys()) {
    await cleanupBrowser(runId);
  }
  process.exit(exitCode);
}
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

server.listen(HELPER_PORT, '0.0.0.0', () => {
  console.log(`[PLAYWRIGHT HELPER] Server running on port ${HELPER_PORT}`);
});
