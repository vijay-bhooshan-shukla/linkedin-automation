'use client';

/* eslint-disable @next/next/no-img-element */

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Bell,
  CornerDownLeft,
  KeyRound,
  Keyboard,
  LoaderCircle,
  Menu,
  MousePointerClick,
  RefreshCcw,
  Rocket,
  Search,
  Send,
  Settings,
} from 'lucide-react';
import { readApiJson } from '@/lib/api-client';

type LinkedInStatusResponse = {
  ok?: boolean;
  status: string;
  currentUrl: string;
  pageTitle: string;
  loginRequired: boolean;
  challengeRequired: boolean;
  screenshotUrl: string;
  runId?: string;
  runStatus?: string;
  error?: string;
  typedEmail?: boolean;
  typedPassword?: boolean;
  loginFormDetected?: boolean;
  submitClicked?: boolean;
  challengeDetected?: boolean;
  authCookiesDetected?: boolean;
  driverAlive?: boolean;
  lastError?: string;
  lastLoginAction?: string;
  windowSize?: { width: number; height: number };
};

type ResumeStatusResponse = {
  uploaded: boolean;
  path: string;
  error?: string;
};

type WorkflowConfigResponse = {
  editable?: {
    files?: Record<string, {
      values?: Record<string, unknown>;
    }>;
  };
};

type BrowserControlPayload = {
  action: 'click' | 'type' | 'key' | 'scroll' | 'navigate' | 'back' | 'refresh' | 'reset_login_page';
  x?: number;
  y?: number;
  deltaY?: number;
  text?: string;
  key?: string;
  url?: string;
};

function readSavedLinkedInCredentials(config: WorkflowConfigResponse) {
  const secrets = config.editable?.files?.secrets?.values;
  return {
    email: typeof secrets?.username === 'string' ? secrets.username : '',
    password: typeof secrets?.password === 'string' ? secrets.password : '',
  };
}

export default function LinkedInLoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState('LOGIN_REQUIRED');
  const [currentUrl, setCurrentUrl] = useState('');
  const [pageTitle, setPageTitle] = useState('');
  const [screenshotTick, setScreenshotTick] = useState(Date.now());
  
  const [runId, setRunId] = useState('');
  const [runStatus, setRunStatus] = useState('idle');
  const [resumeUploaded, setResumeUploaded] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [verificationCode, setVerificationCode] = useState('');
  const [isSubmittingCode, setIsSubmittingCode] = useState(false);
  const [manualText, setManualText] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [isControlling, setIsControlling] = useState(false);

  // Telemetry state
  const [typedEmail, setTypedEmail] = useState(false);
  const [typedPassword, setTypedPassword] = useState(false);
  const [loginFormDetected, setLoginFormDetected] = useState(false);
  const [submitClicked, setSubmitClicked] = useState(false);
  const [challengeDetected, setChallengeDetected] = useState(false);
  const [authCookiesDetected, setAuthCookiesDetected] = useState(false);
  const [driverAlive, setDriverAlive] = useState(true);
  const [lastError, setLastError] = useState('');
  const [lastLoginAction, setLastLoginAction] = useState('None');
  const [windowSize, setWindowSize] = useState({ width: 1280, height: 720 });
  const [browserFocused, setBrowserFocused] = useState(false);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  const applyLoginState = useCallback((data: LinkedInStatusResponse) => {
    setStatus(data.status || 'LOGIN_REQUIRED');
    setCurrentUrl(data.currentUrl || '');
    setPageTitle(data.pageTitle || '');
    setRunId(data.runId || '');
    setRunStatus(data.runStatus || 'idle');
    setScreenshotTick(Date.now());

    // Telemetry updates
    setTypedEmail(!!data.typedEmail);
    setTypedPassword(!!data.typedPassword);
    setLoginFormDetected(!!data.loginFormDetected);
    setSubmitClicked(!!data.submitClicked);
    setChallengeDetected(!!data.challengeDetected);
    setAuthCookiesDetected(!!data.authCookiesDetected);
    setDriverAlive(data.driverAlive !== false);
    setLastError(data.lastError || '');
    setLastLoginAction(data.lastLoginAction || 'None');
    if (data.windowSize) {
      setWindowSize(data.windowSize);
    }

    // Auto-stop spinners on final states
    const finalStatuses = ['LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGIN_TIMEOUT', 'LOGIN_CHALLENGE_REQUIRED'];
    if (data.status && finalStatuses.includes(data.status)) {
      setIsSubmitting(false);
      setIsSubmittingCode(false);
    }
  }, []);

  // Update canvas when tick changes or image loads
  useEffect(() => {
    const img = new Image();
    img.src = screenshotUrl;
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      
      // Clear and draw
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
  }, [screenshotTick]);

  // 1. Fetch Resume Status and Open Server Chrome Login
  useEffect(() => {
    let active = true;

    async function loadInitialData() {
      try {
        setInfoMessage('Starting LinkedIn browser helper… please wait');
        const resumeRes = await fetch('/api/resume/status');
        const resumeData = await readApiJson<ResumeStatusResponse>(resumeRes, 'Failed to fetch resume status.');
        if (active) {
          setResumeUploaded(resumeData.uploaded);
        }

        let savedCredentials = { email: '', password: '' };
        const configRes = await fetch('/api/pipeline/config', { cache: 'no-store' });
        const configData = await readApiJson<WorkflowConfigResponse>(configRes, 'Failed to fetch saved LinkedIn credentials.');
        savedCredentials = readSavedLinkedInCredentials(configData);
        if (active) {
          setUsername(savedCredentials.email);
          setPassword(savedCredentials.password);
        }

        const startRes = await fetch('/api/linkedin-login/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: savedCredentials.email,
            password: savedCredentials.password,
            action: 'start_login',
          }),
        });
        const startData = await readApiJson<LinkedInStatusResponse>(startRes, 'Failed to open LinkedIn login.');
        if (active && startData.ok !== false) {
          applyLoginState(startData);
        }

        const statusRes = await fetch('/api/linkedin-login/status');
        const statusData = await readApiJson<LinkedInStatusResponse>(statusRes, 'Failed to fetch helper status.');
        if (active && statusData.ok !== false) {
          applyLoginState(statusData);
          setInfoMessage(null);
        }
      } catch (err: unknown) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Error initializing page.');
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    void loadInitialData();
    return () => {
      active = false;
    };
  }, [applyLoginState]);

  useEffect(() => {
    const interval = setInterval(async () => {
      if (isLoading || isSubmitting || isChecking || isSubmittingCode || isControlling) {
        return;
      }

      try {
        const res = await fetch('/api/linkedin-login/status');
        const data = await readApiJson<LinkedInStatusResponse>(res, 'Failed to update status.');
        if (data.ok !== false) {
          applyLoginState(data);
        }
      } catch {
        // Silently ignore polling errors
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [applyLoginState, isChecking, isLoading, isSubmitting, isSubmittingCode, isControlling]);

  // 3. Handle Auto-start Job Apply when LOGIN_SUCCESS is detected
  useEffect(() => {
    if (status === 'LOGIN_SUCCESS') {
      if (runStatus === 'manual_login_required' || runStatus === 'waiting_login') {
        setInfoMessage('Login successful! Continuing existing job apply automation...');
        const timer = setTimeout(() => {
          window.location.href = '/';
        }, 3000);
        return () => clearTimeout(timer);
      } else if (runStatus === 'idle' || runStatus === 'completed' || runStatus === 'failed') {
        if (!resumeUploaded) {
          setError('Upload resume before applying');
          return;
        }

        setInfoMessage('Login successful! Auto-starting job apply automation...');
        const startPipeline = async () => {
          try {
            const startRes = await fetch('/api/pipeline/start', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            });
            const startData = await readApiJson<{ run: { runId: string } }>(startRes, 'Failed to start pipeline.');
            setInfoMessage(`Job apply run started successfully (ID: ${startData.run.runId}). Redirecting to dashboard...`);
            setTimeout(() => {
              window.location.href = '/';
            }, 3000);
          } catch (startErr: unknown) {
            setError(startErr instanceof Error ? startErr.message : 'Failed to start job apply pipeline.');
          }
        };

        void startPipeline();
      }
    }
  }, [status, runStatus, resumeUploaded]);

  const handleDebugPing = async () => {
    setInfoMessage('Pinging helper...');
    try {
      const res = await fetch('/api/linkedin-login/debug-ping');
      const data = await res.json();
      alert(JSON.stringify(data, null, 2));
    } catch (e) {
      alert("Ping failed: " + e);
    } finally {
      setInfoMessage(null);
    }
  };

  const handleResetLoginPage = async () => {
    await sendBrowserControl({ action: 'reset_login_page' });
  };

  const sendBrowserControl = async (payload: BrowserControlPayload) => {
    if (payload.action !== 'reset_login_page' && (!username.trim() || !password)) {
      setError('Please enter both email and password before performing browser actions.');
      return;
    }
    setIsControlling(true);
    setError(null);
    try {
      const res = await fetch('/api/linkedin-login/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          email: username.trim(),
          password,
        }),
      });
      const data = await readApiJson<LinkedInStatusResponse>(res, 'Failed to control server browser.');
      if (data.ok !== false) {
        applyLoginState(data);
      } else {
        setError(data.error || 'Server browser control failed.');
      }
    } catch (controlErr: unknown) {
      setError(controlErr instanceof Error ? controlErr.message : 'Failed to control server browser.');
    } finally {
      setIsControlling(false);
      // No forced tick here, the interval will catch it
    }
  };

  const handleFillField = async (type: 'email' | 'password' | 'code') => {
    let value = '';
    if (type === 'email') value = username;
    else if (type === 'password') value = password;
    else if (type === 'code') value = verificationCode;

    if (!value) {
      setError(`Please enter ${type} first.`);
      return;
    }

    setIsControlling(true);
    setError(null);
    try {
      const res = await fetch('/api/linkedin-login/fill-field', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field: type,
          type,
          value,
          email: username.trim(),
          password,
          action: type === 'email' ? 'fill_email' : type === 'password' ? 'fill_password' : 'fill_code',
        }),
      });
      const data = await readApiJson<LinkedInStatusResponse>(res, `Failed to fill ${type}.`);
      if (data.ok !== false) {
        applyLoginState(data);
        setInfoMessage(`${type.charAt(0).toUpperCase() + type.slice(1)} filled successfully.`);
      } else {
        setError(data.error || `Failed to fill ${type}.`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to fill ${type}.`);
    } finally {
      setIsControlling(false);
    }
  };

  const handleClickLogin = async () => {
    const email = username.trim();
    if (!email || !password) {
      setError('Missing email/password. Login not attempted.');
      return;
    }

    setIsControlling(true);
    setError(null);
    setInfoMessage('Filling credentials and clicking Sign In...');
    setTypedEmail(false);
    setTypedPassword(false);
    setSubmitClicked(false);
    try {
      const res = await fetch('/api/linkedin-login/click-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password,
          action: 'login',
          runId,
        }),
      });
      const data = await readApiJson<LinkedInStatusResponse>(res, 'Failed to click login.');
      if (data.ok !== false) {
        applyLoginState(data);
        setInfoMessage('Login button clicked.');
      } else {
        setError(data.error || 'Failed to click login.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to click login.');
    } finally {
      setIsControlling(false);
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (isControlling) return;
    event.preventDefault();
    const deltaY = Math.round(event.deltaY);
    if (Math.abs(deltaY) < 5) return;

    void sendBrowserControl({
      action: 'scroll',
      deltaY: deltaY,
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!browserFocused || isControlling) return;

    const specialKeys: Record<string, string> = {
      'Enter': 'ENTER',
      'Tab': 'TAB',
      'Backspace': 'BACKSPACE',
      'ArrowUp': 'ARROWUP',
      'ArrowDown': 'ARROWDOWN',
      'ArrowLeft': 'ARROWLEFT',
      'ArrowRight': 'ARROWRIGHT',
      'Escape': 'ESCAPE',
      ' ': 'SPACE',
      'Delete': 'DELETE',
    };

    if (specialKeys[event.key]) {
      event.preventDefault();
      void sendBrowserControl({ action: 'key', key: specialKeys[event.key] });
    } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // Normal character
      event.preventDefault();
      void sendBrowserControl({ action: 'type', text: event.key });
    }
  };

  const handleBrowserAction = async (event: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || isLoading || isControlling) return;

    const rect = canvas.getBoundingClientRect();
    
    // Canvas coordinates are 1:1 with windowSize if we set them that way
    const scaleX = windowSize.width / rect.width;
    const scaleY = windowSize.height / rect.height;

    const x = Math.round((event.clientX - rect.left) * scaleX);
    const y = Math.round((event.clientY - rect.top) * scaleY);

    await sendBrowserControl({
      action: 'click',
      x,
      y,
    });
  };

  // 4. Submit login credentials
  const handleSubmitLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resumeUploaded) {
      setError('Upload resume before applying');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setInfoMessage('Submitting credentials login...');
    
    // CLEAR old state
    setTypedEmail(false);
    setTypedPassword(false);
    setSubmitClicked(false);
    setChallengeDetected(false);
    setStatus('LOGIN_REQUIRED');

    try {
      const email = username.trim();
      const res = await fetch('/api/linkedin-login/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, runId, action: 'login' }),
      });
      const data = await readApiJson<LinkedInStatusResponse>(res, 'Failed to submit login.');
      if (data.ok) {
        applyLoginState(data);
        setInfoMessage('Credentials submitted. Waiting for page response...');
        if (data.status === 'LOGIN_SUCCESS') {
          setPassword('');
        }
      } else {
        setError(data.error || 'Failed to submit credentials.');
      }
    } catch (submitErr: unknown) {
      setError(submitErr instanceof Error ? submitErr.message : 'Failed to submit login.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 4b. Submit verification code
  const handleSubmitCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!verificationCode) {
      setError('Please enter the verification code.');
      return;
    }

    setIsSubmittingCode(true);
    setError(null);
    setInfoMessage('Submitting verification code...');
    try {
      const res = await fetch('/api/linkedin-login/submit-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: verificationCode, runId }),
      });
      const data = await readApiJson<LinkedInStatusResponse>(res, 'Failed to submit verification code.');
      if (data.ok) {
        setStatus(data.status);
        setCurrentUrl(data.currentUrl);
        setPageTitle(data.pageTitle);
        setScreenshotTick(Date.now());
        setInfoMessage('Verification code submitted.');
        if (data.status === 'LOGIN_SUCCESS') {
          setVerificationCode('');
        }
      } else {
        setError(data.error || 'Failed to submit verification code.');
      }
    } catch (codeErr: unknown) {
      setError(codeErr instanceof Error ? codeErr.message : 'Failed to submit verification code.');
    } finally {
      setIsSubmittingCode(false);
    }
  };

  // 5. Check Login Status manually
  const handleCheckStatus = async () => {
    setIsChecking(true);
    setError(null);
    setInfoMessage('Checking login status...');
    try {
      const res = await fetch('/api/linkedin-login/status', {
        method: 'GET',
      });
      const data = await readApiJson<LinkedInStatusResponse>(res, 'Failed to check status.');
      if (data.ok) {
        setStatus(data.status);
        setCurrentUrl(data.currentUrl);
        setPageTitle(data.pageTitle);
        setScreenshotTick(Date.now());
        setInfoMessage('Status updated.');
      } else {
        setError(data.error || 'Failed to check status.');
      }
    } catch (checkErr: unknown) {
      setError(checkErr instanceof Error ? checkErr.message : 'Failed to verify LinkedIn login.');
    } finally {
      setIsChecking(false);
    }
  };

  const statusBadgeClass = (s: string) => {
    switch (s) {
      case 'LOGIN_SUCCESS':
        return 'bg-emerald-100 text-emerald-700 border border-emerald-200';
      case 'LOGIN_IN_PROGRESS':
      case 'SOCIAL_LOGIN_IN_PROGRESS':
        return 'bg-sky-100 text-sky-700 border border-sky-200';
      case 'LOGIN_CHALLENGE_REQUIRED':
        return 'bg-amber-100 text-amber-700 border border-amber-200';
      case 'LOGIN_FAILED':
        return 'bg-rose-100 text-rose-700 border border-rose-200';
      case 'CODE_SUBMITTED':
        return 'bg-indigo-100 text-indigo-700 border border-indigo-200';
      case 'CODE_INVALID':
        return 'bg-rose-100 text-rose-700 border border-rose-200';
      case 'CODE_FIELD_NOT_FOUND':
      case 'CODE_SUBMIT_FAILED':
        return 'bg-orange-100 text-orange-700 border border-orange-200';
      default:
        return 'bg-slate-100 text-slate-700 border border-slate-200';
    }
  };

  const screenshotUrl = `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${screenshotTick}`;
  const lastErrorPreview = lastError.length > 900 ? `${lastError.slice(0, 900)}...` : lastError;

  return (
    <div className="workflow-app-shell">
      <aside className="workflow-sidebar">
        <div>
          <div className="brand-lockup">
            <div className="brand-badge">
              <Rocket className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-950">RocketFlow</h1>
              <p className="text-sm text-slate-500">Automation workflows</p>
            </div>
          </div>

          <nav className="mt-10 space-y-2">
            <Link
              href="/"
              className="sidebar-link w-full text-left flex items-center gap-2"
            >
              Dashboard
            </Link>
            <Link
              href="/?tab=login-setup"
              className="sidebar-link w-full text-left flex items-center gap-2"
            >
              LinkedIn Session & Resume
            </Link>
            <Link
              href="/linkedin-login"
              className="sidebar-link sidebar-link-active w-full text-left flex items-center gap-2"
            >
              Manual LinkedIn Login
            </Link>
            <div className="sidebar-link opacity-60 pointer-events-none">Workflows</div>
            <div className="sidebar-link opacity-60 pointer-events-none">CSV Manager</div>
            <div className="sidebar-link opacity-60 pointer-events-none">Logs</div>
            <div className="sidebar-link opacity-60 pointer-events-none">Settings</div>
          </nav>
        </div>

        <div className="rounded-[24px] border border-slate-200 bg-white/80 p-4 text-sm text-slate-600">
          <p className="font-medium text-slate-900">Need attention?</p>
          <p className="mt-2">SMTP stays server-side and the dashboard always reflects the latest pipeline manifest.</p>
        </div>
      </aside>

      <div className="workflow-main">
        <header className="workflow-topbar">
          <div className="flex items-center gap-3">
            <button type="button" className="icon-surface">
              <Menu className="h-5 w-5" />
            </button>
            <div className="search-shell">
              <Search className="h-4 w-4 text-slate-400" />
              <input type="text" placeholder="Search anything..." className="search-input" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setScreenshotTick(Date.now())} className="icon-surface">
              <RefreshCcw className="h-4 w-4" />
            </button>
            <button type="button" className="icon-surface" aria-label="Open settings">
              <Settings className="h-4 w-4" />
            </button>
            <button type="button" className="icon-surface">
              <Bell className="h-4 w-4" />
            </button>
            <div className="avatar-pill">A</div>
          </div>
        </header>

        <main className="workflow-content">
          <section className="mb-8">
            <p className="eyebrow">LinkedIn Browser Controller</p>
            <h2 className="text-4xl font-semibold tracking-tight text-slate-950">Manual LinkedIn Login</h2>
            <p className="mt-2 max-w-3xl text-base text-slate-600">
              Provide LinkedIn credentials to log in using the server&apos;s Chrome instance. If a verification challenge (OTP/CAPTCHA) is triggered, complete it inside the browser or wait for the system to verify the session.
            </p>
          </section>

          {!resumeUploaded && (
            <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 flex items-center gap-3">
              <Ban className="h-5 w-5 text-rose-600 flex-shrink-0" />
              <div>
                <span className="font-semibold">Upload resume before applying</span>. Please go to the &quot;LinkedIn Session &amp; Resume&quot; tab to upload your resume first.
              </div>
            </div>
          )}

          {error && (
            <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              {error}
            </div>
          )}

          {infoMessage && (
            <div className="mb-6 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-800 flex items-center gap-2">
              <LoaderCircle className="h-4 w-4 animate-spin text-sky-600" />
              <span>{infoMessage}</span>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-[minmax(380px,0.9fr)_minmax(560px,1.1fr)] gap-8">
            <div className="space-y-8">
              {/* Control Panel Card */}
              <article className="workflow-card p-6 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-6">
                    <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
                      <KeyRound className="h-5 w-5 text-slate-500" />
                      Session Control
                    </h3>
                    <span className={`px-2.5 py-1 text-xs font-semibold rounded-full uppercase tracking-wider ${statusBadgeClass(status)}`}>
                      {status.replaceAll('_', ' ')}
                    </span>
                  </div>

                  <div className="space-y-6">
                    {/* Granular Credentials Section */}
                    <div className="p-4 border border-slate-200 rounded-xl bg-slate-50/30 space-y-4">
                      <h4 className="text-sm font-bold text-slate-700 uppercase tracking-tight">Step 1: Credentials</h4>
                      <div className="space-y-3">
                        <div className="grid grid-cols-[1fr_auto] gap-2">
                          <input
                            type="email"
                            required
                            disabled={isLoading || isControlling || !resumeUploaded}
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder="LinkedIn Email"
                            className="form-input w-full"
                          />
                          <button
                            type="button"
                            onClick={() => void handleFillField('email')}
                            disabled={isLoading || isControlling || !username}
                            className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
                          >
                            Fill Email
                          </button>
                        </div>

                        <div className="grid grid-cols-[1fr_auto] gap-2">
                          <input
                            type="password"
                            required
                            disabled={isLoading || isControlling || !resumeUploaded}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="LinkedIn Password"
                            className="form-input w-full"
                          />
                          <button
                            type="button"
                            onClick={() => void handleFillField('password')}
                            disabled={isLoading || isControlling || !password}
                            className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
                          >
                            Fill Pass
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleClickLogin()}
                          disabled={isLoading || isControlling || !resumeUploaded || !username.trim() || !password}
                          className="w-full px-4 py-2.5 bg-slate-950 text-white rounded-lg font-bold text-sm hover:bg-slate-800 disabled:opacity-50 flex items-center justify-center gap-2"
                        >
                          Sign In / Submit Form
                        </button>
                      </div>
                    </div>

                    {/* Verification Section */}
                    <div className="p-4 border border-amber-200 rounded-xl bg-amber-50/30 space-y-4">
                      <h4 className="text-sm font-bold text-amber-700 uppercase tracking-tight">Step 2: Verification</h4>
                      <div className="space-y-3">
                        <div className="grid grid-cols-[1fr_auto] gap-2">
                          <input
                            type="text"
                            required
                            disabled={isLoading || isControlling}
                            value={verificationCode}
                            onChange={(e) => setVerificationCode(e.target.value)}
                            placeholder="6-digit Code"
                            className="form-input w-full border-amber-200"
                          />
                          <button
                            type="button"
                            onClick={() => void handleFillField('code')}
                            disabled={isLoading || isControlling || !verificationCode}
                            className="px-3 py-2 bg-white border border-amber-200 rounded-lg text-xs font-semibold hover:bg-amber-50 disabled:opacity-50"
                          >
                            Fill Code
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => void handleSubmitCode(e as unknown as React.FormEvent)}
                          disabled={isLoading || isControlling || !verificationCode}
                          className="w-full px-4 py-2.5 bg-amber-600 text-white rounded-lg font-bold text-sm hover:bg-amber-700 disabled:opacity-50 flex items-center justify-center gap-2"
                        >
                          Submit Verification Code
                        </button>
                      </div>
                    </div>

                    <div className="flex gap-2">
                       <button
                          type="button"
                          onClick={handleCheckStatus}
                          disabled={isLoading || isChecking || isControlling}
                          className="flex-1 px-4 py-2 border border-slate-200 rounded-lg text-slate-700 font-medium text-sm hover:bg-slate-50 disabled:opacity-55 transition-colors flex items-center justify-center gap-2"
                        >
                          <RefreshCcw className={`h-4 w-4 ${isChecking ? 'animate-spin' : ''}`} />
                          Check Login Status
                        </button>
                        <button
                          type="button"
                          onClick={handleDebugPing}
                          className="px-4 py-2 border border-blue-200 rounded-lg text-blue-700 font-medium text-sm hover:bg-blue-50 transition-colors flex items-center justify-center gap-2"
                        >
                          Ping
                        </button>
                    </div>

                    <button
                      type="button"
                      onClick={handleResetLoginPage}
                      disabled={isLoading || isControlling}
                      className="w-full px-4 py-2 border border-rose-200 rounded-lg text-rose-700 font-medium text-sm hover:bg-rose-50 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                    >
                      Reset LinkedIn Login Page
                    </button>
                  </div>
                </div>

                <div className="mt-8 pt-6 border-t border-slate-100 text-xs text-slate-500 space-y-2">
                  <div className="flex justify-between">
                    <span>Current URL:</span>
                    <span className="font-mono truncate max-w-[200px]" title={currentUrl}>
                      {currentUrl || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Page Title:</span>
                    <span className="truncate max-w-[200px]" title={pageTitle}>
                      {pageTitle || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Active Run Status:</span>
                    <span className="font-semibold uppercase text-slate-700">{runStatus}</span>
                  </div>
                </div>
              </article>

              {/* Telemetry & Debug Panel Card */}
              <article className="workflow-card p-6 space-y-4 bg-slate-50/50">
                <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
                  Telemetry &amp; Debug Panel
                </h3>
                
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Selenium URL:</span>
                    <span className="font-mono text-xs truncate max-w-[250px] text-slate-800" title={currentUrl}>
                      {currentUrl || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Page Title:</span>
                    <span className="text-xs truncate max-w-[250px] text-slate-800" title={pageTitle}>
                      {pageTitle || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Last Action:</span>
                    <span className="text-xs text-slate-800">{lastLoginAction}</span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Email Filled:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${typedEmail ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-500'}`}>
                      {typedEmail ? 'YES' : 'NO'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Login Form:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${loginFormDetected ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-500'}`}>
                      {loginFormDetected ? 'YES' : 'NO'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Password Filled:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${typedPassword ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-500'}`}>
                      {typedPassword ? 'YES' : 'NO'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Submit Clicked:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${submitClicked ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-500'}`}>
                      {submitClicked ? 'YES' : 'NO'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Challenge Page:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${challengeDetected ? 'bg-amber-100 text-amber-800 border border-amber-200' : 'bg-slate-100 text-slate-500'}`}>
                      {challengeDetected ? 'YES' : 'NO'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Auth Cookies Exist:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${authCookiesDetected ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-rose-100 text-rose-800 border border-rose-200'}`}>
                      {authCookiesDetected ? 'YES' : 'NO'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 border-b border-slate-200/60">
                    <span className="text-slate-600">Driver Status:</span>
                    <span className={`px-2 py-0.5 text-xs font-semibold rounded ${driverAlive ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-rose-100 text-rose-800 border border-rose-200'}`}>
                      {driverAlive ? 'ALIVE' : 'DEAD'}
                    </span>
                  </div>
                  {lastError && (
                    <div className="mt-2 max-h-44 overflow-auto rounded-lg border border-rose-100 bg-rose-50 p-3 text-xs text-rose-800 font-mono break-words">
                      <strong>Error:</strong> {lastErrorPreview}
                    </div>
                  )}
                </div>
              </article>
            </div>

            {/* Live Screenshot Card */}
            <article className="workflow-card p-6 flex flex-col">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-slate-900">Live Server Chrome View</h3>
                <span className="text-xs text-slate-400 flex items-center gap-1.5">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                  </span>
                  Live view (2s refresh)
                </span>
              </div>

              <div 
                className="relative flex-1 min-h-[500px] border border-slate-200 rounded-xl overflow-hidden bg-slate-50 flex items-center justify-center group outline-none"
                onWheel={handleWheel}
                onKeyDown={handleKeyDown}
                onFocus={() => setBrowserFocused(true)}
                onBlur={() => setBrowserFocused(false)}
                tabIndex={0}
              >
                {isLoading ? (
                  <div className="text-center space-y-3">
                    <LoaderCircle className="mx-auto h-8 w-8 animate-spin text-slate-400" />
                    <p className="text-sm text-slate-500">Connecting to server browser...</p>
                  </div>
                ) : (
                  <>
                    <canvas
                      ref={canvasRef}
                      width={windowSize.width}
                      height={windowSize.height}
                      onClick={handleBrowserAction}
                      className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-300 ${isControlling ? 'cursor-wait opacity-80' : 'cursor-crosshair'}`}
                    />
                    
                    {!browserFocused && !isControlling && (
                       <div className="absolute inset-0 flex items-center justify-center bg-slate-900/10 backdrop-blur-[1px] pointer-events-none group-hover:opacity-100 opacity-0 transition-opacity">
                         <div className="bg-white/90 px-4 py-2 rounded-lg shadow-xl border border-slate-200 text-sm font-semibold text-slate-700 flex items-center gap-2">
                           <MousePointerClick className="h-4 w-4" />
                           Click to Control Browser
                         </div>
                       </div>
                    )}

                    {isControlling && (
                       <div className="absolute top-4 right-4 bg-white/90 backdrop-blur shadow-sm border border-slate-200 px-3 py-1.5 rounded-full flex items-center gap-2 text-[10px] font-bold text-slate-600 animate-pulse transition-all">
                         <div className="h-1.5 w-1.5 rounded-full bg-blue-500"></div>
                         SENDING...
                       </div>
                    )}
                  </>
                )}
              </div>
              <div className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto]">
                  <div className="relative">
                    <Keyboard className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={manualText}
                      onChange={(e) => setManualText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (manualText) {
                             void sendBrowserControl({ action: 'type', text: manualText });
                             setManualText('');
                          }
                        }
                      }}
                      placeholder="Type into active server browser field..."
                      className="form-input w-full pl-9 focus:ring-2 focus:ring-slate-900 focus:border-slate-900 transition-all"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isControlling || !manualText}
                    onClick={() => {
                      void sendBrowserControl({ action: 'type', text: manualText });
                      setManualText('');
                    }}
                    className="px-4 py-2 bg-slate-950 text-white rounded-lg font-medium text-sm hover:bg-slate-800 disabled:opacity-55 transition-all flex items-center justify-center gap-2 active:scale-95"
                  >
                    <Send className="h-4 w-4" />
                    Send
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                  <button type="button" title="Press Enter key" disabled={isControlling} onClick={() => void sendBrowserControl({ action: 'key', key: 'ENTER' })} className="control-btn group">
                    <CornerDownLeft className="h-4 w-4 text-slate-500 group-hover:text-slate-900 transition-colors" />
                    Enter
                  </button>
                  <button type="button" title="Press Tab key" disabled={isControlling} onClick={() => void sendBrowserControl({ action: 'key', key: 'TAB' })} className="control-btn group">
                    <Keyboard className="h-4 w-4 text-slate-500 group-hover:text-slate-900 transition-colors" />
                    Tab
                  </button>
                  <button type="button" title="Scroll Up" disabled={isControlling} onClick={() => void sendBrowserControl({ action: 'scroll', x: 680, y: 380, deltaY: -520 })} className="control-btn group">
                    <ArrowUp className="h-4 w-4 text-slate-500 group-hover:text-slate-900 transition-colors" />
                    Up
                  </button>
                  <button type="button" title="Scroll Down" disabled={isControlling} onClick={() => void sendBrowserControl({ action: 'scroll', x: 680, y: 380, deltaY: 520 })} className="control-btn group">
                    <ArrowDown className="h-4 w-4 text-slate-500 group-hover:text-slate-900 transition-colors" />
                    Down
                  </button>
                  <button type="button" title="Reload Page" disabled={isControlling} onClick={() => void sendBrowserControl({ action: 'refresh' })} className="control-btn group">
                    <RefreshCcw className="h-4 w-4 text-slate-500 group-hover:text-slate-900 transition-colors" />
                    Reload
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto]">
                  <div className="relative">
                    <MousePointerClick className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="url"
                      value={manualUrl}
                      onChange={(e) => setManualUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (manualUrl) void sendBrowserControl({ action: 'navigate', url: manualUrl });
                        }
                      }}
                      placeholder="Open URL (e.g. https://www.linkedin.com/login/)"
                      className="form-input w-full pl-9 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isControlling || !manualUrl}
                    onClick={() => void sendBrowserControl({ action: 'navigate', url: manualUrl })}
                    className="px-4 py-2 border border-blue-200 rounded-lg text-blue-700 font-medium text-sm hover:bg-blue-50 disabled:opacity-55 transition-all flex items-center justify-center gap-2 active:scale-95"
                  >
                    <MousePointerClick className="h-4 w-4" />
                    Open
                  </button>
                </div>

                <style jsx>{`
                  .control-btn {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 0.5rem;
                    padding: 0.5rem 0.75rem;
                    border: 1px solid #e2e8f0;
                    border-radius: 0.5rem;
                    color: #334155;
                    font-weight: 500;
                    font-size: 0.875rem;
                    transition: all 0.2s;
                  }
                  .control-btn:hover:not(:disabled) {
                    background-color: #f8fafc;
                    border-color: #cbd5e1;
                    box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
                  }
                  .control-btn:active:not(:disabled) {
                    transform: scale(0.96);
                  }
                  .control-btn:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                  }
                `}</style>
              </div>
            </article>
          </div>
        </main>
      </div>
    </div>
  );
}
