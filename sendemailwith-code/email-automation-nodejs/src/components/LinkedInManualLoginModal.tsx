'use client';

/* eslint-disable @next/next/no-img-element -- This live browser screenshot must bypass Next image optimization/caching. */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, KeyRound, LoaderCircle, RefreshCcw, X, LogIn, Mail, Lock, RotateCcw, Cookie } from 'lucide-react';
import { readApiJson } from '@/lib/api-client';

type LinkedInLoginResult = {
  ok?: boolean;
  status?: string;
  currentUrl?: string;
  pageTitle?: string;
  screenshotUrl?: string;
  error?: string;
};

type LinkedInManualLoginModalProps = {
  runId: string;
  bridgeUrl: string;
  onCompleted: () => Promise<void> | void;
  onCancelled: () => Promise<void> | void;
};

function normalizeBridgeUrl(value: string) {
  return value.trim().replace(/\/$/, '');
}

function buildBridgeHeaders(baseUrl: string, headers: Record<string, string> = {}) {
  return baseUrl ? { ...headers, 'ngrok-skip-browser-warning': 'any' } : headers;
}

export default function LinkedInManualLoginModal({
  runId,
  bridgeUrl,
  onCompleted,
  onCancelled,
}: LinkedInManualLoginModalProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState('LOGIN_REQUIRED');
  const [currentUrl, setCurrentUrl] = useState('');
  const [pageTitle, setPageTitle] = useState('');
  const [message, setMessage] = useState('Opening LinkedIn login...');
  const [error, setError] = useState<string | null>(null);
  const [screenshotTick, setScreenshotTick] = useState(Date.now());
  const [isStarting, setIsStarting] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isFillingEmail, setIsFillingEmail] = useState(false);
  const [isFillingPassword, setIsFillingPassword] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [isSubmittingCode, setIsSubmittingCode] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const baseUrl = useMemo(() => normalizeBridgeUrl(bridgeUrl), [bridgeUrl]);
  const apiUrl = useCallback((pathname: string) => `${baseUrl}${pathname}`, [baseUrl]);
  const screenshotUrl = `${apiUrl('/api/linkedin-login/screenshot')}?runId=${encodeURIComponent(runId)}&t=${screenshotTick}`;

  const applyResult = useCallback((result: LinkedInLoginResult) => {
    const nextStatus = result.status || 'LOGIN_REQUIRED';
    setStatus(nextStatus);
    setCurrentUrl(result.currentUrl || '');
    setPageTitle(result.pageTitle || '');
    setScreenshotTick(Date.now());
    
    if (nextStatus === 'LOGIN_SUCCESS' || nextStatus === 'AUTHENTICATED') {
      setMessage('LOGIN_SUCCESS');
      console.log('LOGIN_MODAL_SUPPRESSED_AUTHENTICATED');
      // Automatically close modal when authenticated
      onCompleted();
    } else if (nextStatus === 'LOGIN_CHALLENGE_REQUIRED') {
      setMessage('LOGIN_CHALLENGE_REQUIRED');
    } else {
      setMessage('MANUAL_LOGIN_REQUIRED');
    }
  }, [onCompleted]);

  const postJson = useCallback(async (pathname: string, payload: Record<string, unknown>) => {
    const headers = buildBridgeHeaders(baseUrl, { 'Content-Type': 'application/json' });
    const response = await fetch(apiUrl(pathname), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    return readApiJson<LinkedInLoginResult>(response, 'LinkedIn manual login request failed.');
  }, [apiUrl, baseUrl]);

  useEffect(() => {
    let isActive = true;

    const start = async () => {
      setIsStarting(true);
      setError(null);
      try {
        const result = await postJson('/api/linkedin-login/start', { runId, action: 'start_login' });
        if (!isActive) {
          return;
        }
        applyResult(result);
      } catch (startError: unknown) {
        if (isActive) {
          setError(startError instanceof Error ? startError.message : 'Failed to open LinkedIn login.');
        }
      } finally {
        if (isActive) {
          setIsStarting(false);
        }
      }
    };

    void start();
    return () => {
      isActive = false;
    };
  }, [applyResult, postJson, runId]);

  // Periodic polling removed to optimize memory. Refresh occurs automatically on actions or via manual button.

  const handleFillEmail = async () => {
    setIsFillingEmail(true);
    setError(null);
    try {
      const result = await postJson('/api/linkedin-login/fill-field', {
        runId,
        field: 'email',
        value: username.trim(),
      });
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to fill email.');
      } else {
        applyResult(result);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fill email.');
    } finally {
      setIsFillingEmail(false);
    }
  };

  const handleFillPassword = async () => {
    setIsFillingPassword(true);
    setError(null);
    try {
      const result = await postJson('/api/linkedin-login/fill-field', {
        runId,
        field: 'password',
        value: password,
      });
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to fill password.');
      } else {
        applyResult(result);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fill password.');
    } finally {
      setIsFillingPassword(false);
    }
  };

  const handleClickLogin = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      setStatus('LOGIN_REQUIRED');
      const payload = { runId, email: username.trim(), password, action: 'login' };
      const result = await postJson('/api/linkedin-login/click-login', payload);
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to submit login.');
      } else {
        applyResult(result);
        if (result.status === 'LOGIN_SUCCESS') {
          setPassword('');
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit login.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetLoginPage = async () => {
    setIsResetting(true);
    setError(null);
    try {
      const result = await postJson('/api/linkedin-login/control', {
        runId,
        action: 'reset_login_page',
      });
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to reset login page.');
      } else {
        applyResult(result);
        setUsername('');
        setPassword('');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reset login page.');
    } finally {
      setIsResetting(false);
    }
  };

  const [cookieValue, setCookieValue] = useState('');
  const [isInjectingCookie, setIsInjectingCookie] = useState(false);

  const handleSubmitVerificationCode = async () => {
    setIsSubmittingCode(true);
    setError(null);
    try {
      const result = await postJson('/api/linkedin-login/submit-code', {
        runId,
        code: verificationCode.trim(),
      });
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to submit verification code.');
      } else {
        applyResult(result);
        if (result.status === 'LOGIN_SUCCESS') {
          setVerificationCode('');
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit verification code.');
    } finally {
      setIsSubmittingCode(false);
    }
  };

  const handleInjectCookie = async () => {
    setIsInjectingCookie(true);
    setError(null);
    try {
      setStatus('LOGIN_REQUIRED');
      const result = await postJson('/api/linkedin-login/inject-cookie', {
        runId,
        cookie: cookieValue.trim(),
      });
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to inject cookie.');
      } else {
        applyResult(result);
        if (result.status === 'LOGIN_SUCCESS') {
          setCookieValue('');
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to inject cookie.');
    } finally {
      setIsInjectingCookie(false);
    }
  };

  const handleSubmitLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password.trim() || busy) return;
    await handleClickLogin();
  };

  const handleCompletedLogin = async () => {
    setIsChecking(true);
    setError(null);
    try {
      const res = await fetch(`/api/linkedin-login/status?runId=${encodeURIComponent(runId)}`, { method: 'GET' });
      const result = await res.json();
      if (result.ok === false || result.error) {
        setError(result.error || 'Failed to verify LinkedIn login status.');
      } else {
        applyResult(result);
        if (result.status === 'LOGIN_SUCCESS') {
          await onCompleted();
        }
      }
    } catch (checkError: unknown) {
      setError(checkError instanceof Error ? checkError.message : 'Failed to verify LinkedIn login.');
    } finally {
      setIsChecking(false);
    }
  };

  const handleCloseModal = () => {
    console.log('CLOSE_MODAL_ONLY_NO_CANCEL');
    onCancelled(); // Just closes the UI without hitting the cancel API
  };

  const handleCancelRun = async () => {
    if (!window.confirm("Are you sure you want to stop this automation run?")) return;
    setIsCancelling(true);
    setError(null);
    try {
      await postJson('/api/linkedin-login/cancel', { runId });
      await onCancelled();
    } catch (cancelError: unknown) {
      setError(cancelError instanceof Error ? cancelError.message : 'Failed to cancel this run.');
    } finally {
      setIsCancelling(false);
    }
  };

  const busy = isStarting || isSubmitting || isChecking || isCancelling || isFillingEmail || isFillingPassword || isSubmittingCode || isResetting;

  return (
    <div className="settings-overlay" role="dialog" aria-modal="true" aria-labelledby="linkedin-manual-login-title">
      <div className="settings-panel animate-scale-up max-w-5xl">
        <div className="settings-panel-head">
          <div>
            <p className="eyebrow">LinkedIn Login</p>
            <h3 id="linkedin-manual-login-title" className="mt-2 text-2xl font-semibold text-slate-950">
              LinkedIn Manual Login Required
            </h3>
            <p className="mt-2 text-sm font-medium text-slate-500">{message}</p>
          </div>
          <button type="button" className="icon-surface" onClick={handleCloseModal} disabled={busy} aria-label="Close modal">
            <X className="h-4 w-4" />
          </button>
        </div>

        {error ? <div className="message-banner message-banner-error mt-5">{error}</div> : null}

        <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 p-2">
            <img
              src={screenshotUrl}
              alt="LinkedIn server browser screenshot"
              className="aspect-video w-full rounded-xl bg-slate-900 object-contain"
            />
            <div className="flex justify-between items-center mt-2 px-1 pb-1">
              <span className="text-[10px] font-medium text-slate-400">Headless Browser Active</span>
              <button
                type="button"
                onClick={() => setScreenshotTick(Date.now())}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-950/50 hover:bg-sky-950 border border-sky-800 text-sky-400 hover:text-sky-300 transition-all shadow-sm cursor-pointer"
                disabled={busy}
              >
                <RefreshCcw className="h-3 w-3" />
                Refresh Preview
              </button>
            </div>
          </div>

          <form onSubmit={handleSubmitLogin} className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 text-xs text-slate-600">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-slate-900">{status}</span>
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin text-sky-600" /> : <RefreshCcw className="h-4 w-4 text-slate-400" />}
              </div>
              {currentUrl ? <p className="mt-3 break-all">{currentUrl}</p> : null}
              {pageTitle ? <p className="mt-2 text-slate-500">{pageTitle}</p> : null}
            </div>

            <div className="space-y-2">
              <label className="config-field">
                <span>Username</span>
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="stage-action-btn stage-action-secondary w-full justify-center disabled:cursor-not-allowed disabled:opacity-60 text-xs py-1.5"
                onClick={handleFillEmail}
                disabled={busy || !username.trim()}
              >
                {isFillingEmail ? <LoaderCircle className="h-3 w-3 animate-spin mr-1" /> : <Mail className="h-3 w-3 mr-1" />}
                Fill Email
              </button>
            </div>

            <div className="space-y-2">
              <label className="config-field">
                <span>Password</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="stage-action-btn stage-action-secondary w-full justify-center disabled:cursor-not-allowed disabled:opacity-60 text-xs py-1.5"
                onClick={handleFillPassword}
                disabled={busy || !password.trim()}
              >
                {isFillingPassword ? <LoaderCircle className="h-3 w-3 animate-spin mr-1" /> : <Lock className="h-3 w-3 mr-1" />}
                Fill Password
              </button>
            </div>

            <div className="pt-2 space-y-2">
              <button
                type="submit"
                className="stage-action-btn stage-action-primary w-full justify-center disabled:cursor-not-allowed disabled:opacity-60"
                disabled={busy || !username.trim() || !password.trim()}
              >
                {isSubmitting ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : <LogIn className="h-4 w-4 mr-2" />}
                Submit Login
              </button>

              <label className="config-field">
                <span>Verification Code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={verificationCode}
                  onChange={(event) => setVerificationCode(event.target.value)}
                />
              </label>

              <button
                type="button"
                className="stage-action-btn stage-action-secondary w-full justify-center disabled:cursor-not-allowed disabled:opacity-60"
                onClick={handleSubmitVerificationCode}
                disabled={busy || !verificationCode.trim()}
              >
                {isSubmittingCode ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : <KeyRound className="h-4 w-4 mr-2" />}
                Submit Verification Code
              </button>

              <div className="border-t border-slate-200 my-4 pt-4">
                <p className="text-xs text-slate-500 mb-2 font-medium">Alternative: Bypass login with Cookie</p>
                <label className="config-field">
                  <span>li_at Cookie Value</span>
                  <input
                    type="password"
                    value={cookieValue}
                    onChange={(event) => setCookieValue(event.target.value)}
                    placeholder="Paste your li_at cookie here..."
                  />
                </label>
                <button
                  type="button"
                  className="stage-action-btn stage-action-secondary w-full justify-center disabled:cursor-not-allowed disabled:opacity-60 mt-2"
                  onClick={handleInjectCookie}
                  disabled={busy || !cookieValue.trim()}
                >
                  {isInjectingCookie ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : <Cookie className="h-4 w-4 mr-2" />}
                  Inject Cookie & Login
                </button>
              </div>

              <div className="border-t border-slate-200 my-4 pt-4 space-y-2">
                <button
                  type="button"
                  className="stage-action-btn stage-action-secondary w-full justify-center disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={handleCompletedLogin}
                  disabled={busy}
                >
                  {isChecking ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : <CheckCircle2 className="h-4 w-4 mr-2" />}
                  Check Login Status
                </button>

                <button
                  type="button"
                  className="stage-action-btn stage-action-danger w-full justify-center disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={handleResetLoginPage}
                  disabled={busy}
                >
                  {isResetting ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : <RotateCcw className="h-4 w-4 mr-2" />}
                  Reset Login Page
                </button>
              </div>

              <div className="border-t border-slate-200 my-2 pt-2">
                <button
                  type="button"
                  className="stage-action-btn stage-action-danger w-full justify-center disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={handleCancelRun}
                  disabled={busy}
                >
                  <Ban className="h-4 w-4 mr-2" />
                  Cancel Automation Run
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
