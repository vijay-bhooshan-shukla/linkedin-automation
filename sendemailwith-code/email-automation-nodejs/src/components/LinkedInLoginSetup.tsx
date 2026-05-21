'use client';

/* eslint-disable @next/next/no-img-element -- This live browser screenshot must bypass Next image optimization/caching. */

import React, { useState, useEffect, useRef } from 'react';
import { Shield, Key, FileText, CheckCircle2, AlertTriangle, RefreshCw, Upload, Eye, Image as ImageIcon } from 'lucide-react';

export default function LinkedInLoginSetup() {
  const [loginStatus, setLoginStatus] = useState<string>('UNKNOWN');
  const [currentUrl, setCurrentUrl] = useState<string>('');
  const [pageTitle, setPageTitle] = useState<string>('');
  const [cookiesJson, setCookiesJson] = useState<string>('');
  const [isStatusLoading, setIsStatusLoading] = useState<boolean>(false);
  const [isLoginLoading, setIsLoginLoading] = useState<boolean>(false);
  const [isCookiesLoading, setIsCookiesLoading] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [linkedinEmail, setLinkedinEmail] = useState<string>('');
  const [linkedinPassword, setLinkedinPassword] = useState<string>('');

  // Screenshot polling
  const [screenshotTime, setScreenshotTime] = useState<number>(Date.now());
  const [liveStream, setLiveStream] = useState<boolean>(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Resume Upload
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [isResumeUploading, setIsResumeUploading] = useState<boolean>(false);
  const [resumeSuccess, setResumeSuccess] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeExists, setResumeExists] = useState<boolean>(false);
  const [resumePath, setResumePath] = useState<string>('/app/data/resumes/default/resume.pdf');

  const checkResumeStatus = async () => {
    try {
      const res = await fetch('/api/resume/status');
      if (res.ok) {
        const data = await res.json();
        setResumeExists(data.uploaded);
        if (data.path) {
          setResumePath(data.path);
        }
      }
    } catch (e) {
      console.error('Failed to fetch resume status:', e);
    }
  };

  // Fetch initial status on load
  useEffect(() => {
    handleCheckStatus();
    checkResumeStatus();
  }, []);

  // Poll screenshot every 3 seconds if livestream is active or any action is loading
  useEffect(() => {
    const shouldPoll = liveStream || isStatusLoading || isLoginLoading || isCookiesLoading;
    if (shouldPoll) {
      timerRef.current = setInterval(() => {
        setScreenshotTime(Date.now());
      }, 3000);
    } else {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    }

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, [liveStream, isStatusLoading, isLoginLoading, isCookiesLoading]);

  const handleCheckStatus = async () => {
    setIsStatusLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch('/api/pipeline/login-status');
      const data = await res.json();
      if (res.ok) {
        setLoginStatus(data.status || 'LOGIN_REQUIRED');
        setCurrentUrl(data.currentUrl || '');
        setPageTitle(data.pageTitle || '');
        setScreenshotTime(Date.now());
        setActionSuccess('Login status checked successfully.');
      } else {
        setActionError(data.error || 'Failed to check login status');
      }
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Connection error checking login status');
    } finally {
      setIsStatusLoading(false);
    }
  };

  const handleTriggerLogin = async () => {
    setIsLoginLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch('/api/linkedin-login/credentials', { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: linkedinEmail.trim(),
          password: linkedinPassword,
          action: 'login',
        }) 
      });
      const data = await res.json();
      if (res.ok) {
        setLoginStatus(data.status || 'LOGIN_REQUIRED');
        setCurrentUrl(data.currentUrl || '');
        setPageTitle(data.pageTitle || '');
        setScreenshotTime(Date.now());
        if (data.status === 'LOGIN_SUCCESS') {
          setActionSuccess('LinkedIn Credentials Login successful!');
        } else {
          setActionError(`Login did not succeed. Status: ${data.status}. Check screenshot below for captcha or verification.`);
        }
      } else {
        setActionError(data.error || 'Failed to trigger login credentials flow');
      }
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Connection error triggering credentials login');
    } finally {
      setIsLoginLoading(false);
    }
  };

  const handleImportCookies = async () => {
    if (!cookiesJson.trim()) {
      setActionError('Please paste your cookies JSON first.');
      return;
    }

    try {
      const parsed = JSON.parse(cookiesJson.trim());
      if (!Array.isArray(parsed)) {
        setActionError('Paste cookies as a valid JSON array.');
        return;
      }
    } catch {
      setActionError('Paste cookies as a valid JSON array.');
      return;
    }

    setIsCookiesLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch('/api/pipeline/login-cookies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookies: cookiesJson }),
      });
      const data = await res.json();
      if (res.ok) {
        setLoginStatus(data.status || 'LOGIN_REQUIRED');
        setCurrentUrl(data.currentUrl || '');
        setPageTitle(data.pageTitle || '');
        setScreenshotTime(Date.now());
        if (data.status === 'LOGIN_SUCCESS') {
          setActionSuccess('LinkedIn cookies imported and verified successfully!');
          setCookiesJson('');
        } else {
          setActionError(`Cookies imported, but LinkedIn did not verify login. Status: ${data.status}. Check screenshot below.`);
        }
      } else {
        setActionError(data.error || 'Failed to import LinkedIn cookies');
      }
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Connection error importing LinkedIn cookies');
    } finally {
      setIsCookiesLoading(false);
    }
  };

  const handleResumeUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resumeFile) {
      setResumeError('Please select a PDF file to upload.');
      return;
    }

    setIsResumeUploading(true);
    setResumeSuccess(null);
    setResumeError(null);

    const formData = new FormData();
    formData.append('file', resumeFile);

    try {
      const res = await fetch('/api/resume/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (res.ok) {
        setResumeSuccess(`Resume uploaded successfully to: ${data.path}`);
        setResumeFile(null);
        setResumeExists(true);
        if (data.path) {
          setResumePath(data.path);
        }
      } else {
        setResumeError(data.error || 'Failed to upload resume');
      }
    } catch (err: unknown) {
      setResumeError(err instanceof Error ? err.message : 'Connection error uploading resume');
    } finally {
      setIsResumeUploading(false);
    }
  };

  const handleValidateSession = async () => {
    setIsStatusLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch('/api/linkedin-login/validate-session');
      const data = await res.json();
      if (res.ok && data.authenticated) {
        setLoginStatus('LOGIN_SUCCESS');
        setActionSuccess('Session validated: You are authenticated on LinkedIn.');
      } else {
        setLoginStatus('LOGIN_REQUIRED');
        setActionError('Session invalid: You are not authenticated or session expired.');
      }
      if (data.currentUrl) setCurrentUrl(data.currentUrl);
      if (data.pageTitle) setPageTitle(data.pageTitle);
      setScreenshotTime(Date.now());
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Error validating session');
    } finally {
      setIsStatusLoading(false);
    }
  };

  return (
    <div className="space-y-8 animate-fade-in">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="eyebrow">LinkedIn Setup</p>
          <h2 className="text-4xl font-semibold tracking-tight text-slate-950">Login & Resume Setup</h2>
          <p className="mt-2 max-w-3xl text-base text-slate-600">
            Configure your LinkedIn authentication session and upload your default resume. These settings are stored securely on the Render server.
          </p>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        {/* LinkedIn Authentication Card */}
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-slate-900 font-sans">LinkedIn Authentication</h3>
              <p className="text-xs text-slate-500">Configure or verify your session</p>
            </div>
          </div>

          <div className="mt-6 space-y-4">
            <div className="flex items-center justify-between rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <span className="text-sm font-medium text-slate-700">Status</span>
              <div className="flex items-center gap-2">
                {loginStatus === 'LOGIN_SUCCESS' || loginStatus === 'SESSION_REUSED' ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" />
                    CONNECTED (SESSION_REUSED)
                  </span>
                ) : loginStatus === 'LOGIN_IN_PROGRESS' || loginStatus === 'LOGIN_SUBMITTED' ? (
                   <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                    <RefreshCw className="h-3 w-3 animate-spin" />
                    IN PROGRESS
                  </span>
                ) : loginStatus === 'LOGIN_CHALLENGE_REQUIRED' ? (
                   <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700">
                    <Key className="h-3 w-3" />
                    OTP REQUIRED
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">
                    <AlertTriangle className="h-3 w-3" />
                    {loginStatus.replace('_', ' ')}
                  </span>
                )}
              </div>
            </div>

            {currentUrl && (
              <div className="text-xs text-slate-500 break-all space-y-1">
                <div><strong>Current URL:</strong> {currentUrl}</div>
                <div><strong>Page Title:</strong> {pageTitle}</div>
              </div>
            )}

            {actionSuccess && <div className="rounded-xl bg-emerald-50 p-3 text-xs text-emerald-700 font-medium">{actionSuccess}</div>}
            {actionError && <div className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 font-medium">{actionError}</div>}

            <div className="space-y-3 border-t border-slate-100 pt-4">
              <label className="block text-xs font-semibold text-slate-700">LinkedIn Credentials Login</label>
              <div className="grid gap-2">
                <input
                  type="email"
                  placeholder="LinkedIn Email"
                  value={linkedinEmail}
                  onChange={(e) => setLinkedinEmail(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 p-2 text-xs focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                />
                <input
                  type="password"
                  placeholder="LinkedIn Password"
                  value={linkedinPassword}
                  onChange={(e) => setLinkedinPassword(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 p-2 text-xs focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                />
                <button
                  type="button"
                  onClick={handleTriggerLogin}
                  disabled={isStatusLoading || isLoginLoading || isCookiesLoading || !linkedinEmail || !linkedinPassword}
                  className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 transition disabled:opacity-50"
                >
                  <Key className={`h-3 w-3 ${isLoginLoading ? 'animate-spin' : ''}`} />
                  Attempt Credentials Login
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                onClick={handleCheckStatus}
                disabled={isStatusLoading || isLoginLoading || isCookiesLoading}
                className="flex items-center gap-2 rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 transition disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${isStatusLoading ? 'animate-spin' : ''}`} />
                Check Status
              </button>
              <button
                type="button"
                onClick={handleValidateSession}
                disabled={isStatusLoading || isLoginLoading || isCookiesLoading}
                className="flex items-center gap-2 rounded-xl bg-emerald-100 px-4 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-200 transition disabled:opacity-50"
              >
                <CheckCircle2 className={`h-3 w-3 ${isStatusLoading ? 'animate-spin' : ''}`} />
                Validate Session
              </button>
            </div>

            <div className="border-t border-slate-100 pt-4">
              <label className="block text-xs font-semibold text-slate-700">Import Session Cookies (JSON array)</label>
              <p className="mt-1 text-[11px] text-slate-500">
                Paste the exported cookies array from a cookie editor extension (e.g. EditThisCookie)
              </p>
              <textarea
                value={cookiesJson}
                onChange={(e) => setCookiesJson(e.target.value)}
                placeholder='[{"name": "li_at", "value": "AQED...", "domain": ".linkedin.com"}, ...]'
                rows={5}
                className="mt-2 w-full rounded-xl border border-slate-200 p-3 text-xs font-mono focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
              />
              <button
                type="button"
                onClick={handleImportCookies}
                disabled={isStatusLoading || isLoginLoading || isCookiesLoading || !cookiesJson.trim()}
                className="mt-2 flex w-full justify-center items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-850 transition disabled:opacity-50"
              >
                <Upload className={`h-3 w-3 ${isCookiesLoading ? 'animate-spin' : ''}`} />
                Import Cookies
              </button>
            </div>
          </div>
        </div>

        {/* Resume PDF Upload Card */}
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                <FileText className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-lg font-semibold text-slate-900 font-sans">Resume Settings</h3>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-xs text-slate-500">Upload your default application resume</span>
                  {resumeExists ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      Uploaded
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      Missing
                    </span>
                  )}
                </div>
              </div>
            </div>

            <form onSubmit={handleResumeUpload} className="mt-6 space-y-4">
              <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50 p-6 text-center hover:bg-slate-100/55 transition relative">
                <input
                  type="file"
                  accept=".pdf"
                  onChange={(e) => setResumeFile(e.target.files?.[0] || null)}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
                <div className="space-y-2">
                  <Upload className="mx-auto h-8 w-8 text-slate-400" />
                  <div className="text-xs font-semibold text-slate-700">
                    {resumeFile ? `Selected: ${resumeFile.name}` : 'Click or drag PDF here to upload'}
                  </div>
                  <div className="text-[10px] text-slate-400">PDF documents only, max size 10MB</div>
                </div>
              </div>

              {resumeSuccess && <div className="rounded-xl bg-emerald-50 p-3 text-xs text-emerald-700 font-medium">{resumeSuccess}</div>}
              {resumeError && <div className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 font-medium">{resumeError}</div>}

              <button
                type="submit"
                disabled={isResumeUploading || !resumeFile}
                className="flex w-full justify-center items-center gap-2 rounded-xl bg-slate-950 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-850 transition disabled:opacity-50"
              >
                <Upload className={`h-3 w-3 ${isResumeUploading ? 'animate-spin' : ''}`} />
                {isResumeUploading ? 'Uploading...' : 'Upload PDF'}
              </button>
            </form>
          </div>

          <div className="mt-6 border-t border-slate-100 pt-4 text-xs text-slate-500 space-y-1">
            <div><strong>Active Resume Path:</strong></div>
            <div className="font-mono text-[10px] break-all bg-slate-50 p-2 rounded-lg border border-slate-100">
              /app/data/resumes/default/resume.pdf
            </div>
          </div>
        </div>
      </div>

      {/* Headless Browser View Card */}
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
              <ImageIcon className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-slate-900 font-sans">Live Viewport</h3>
              <p className="text-xs text-slate-500">Real-time browser screenshot from the server</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={liveStream}
                onChange={(e) => setLiveStream(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500"
              />
              Enable Live Screenshot (3s)
            </label>
            <button
              type="button"
              onClick={() => setScreenshotTime(Date.now())}
              className="flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200 transition"
            >
              <Eye className="h-3 w-3" />
              Capture Now
            </button>
          </div>
        </div>

        <div className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 p-2">
          <img
            src={`/api/pipeline/login-screenshot?t=${screenshotTime}`}
            alt="LinkedIn Server Browser Screenshot"
            className="w-full rounded-xl object-contain bg-slate-900 aspect-video shadow-inner"
            onError={(e) => {
              // Hide error console log spam
              e.currentTarget.style.display = 'none';
            }}
            onLoad={(e) => {
              e.currentTarget.style.display = 'block';
            }}
          />
        </div>
      </div>
    </div>
  );
}
