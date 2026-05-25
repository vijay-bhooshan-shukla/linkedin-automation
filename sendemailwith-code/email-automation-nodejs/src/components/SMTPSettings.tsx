'use client';
import React from 'react';

export default function SMTPSettings() {
  return (
    <div className="workflow-card p-6 hover-lift active:bg-slate-50/10 transition-colors">
      <h2 className="text-xl font-semibold mb-4 text-slate-950 font-sans">SMTP Settings</h2>
      <div className="space-y-3 text-sm text-slate-700">
        <p>
          This app now reads SMTP credentials from server-side environment variables only.
        </p>
        <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 text-amber-900 font-medium">
          Add your Gmail SMTP values to <code className="bg-white/80 px-1.5 py-0.5 rounded font-mono text-xs">.env.local</code> before sending emails.
        </div>
        <div className="rounded-2xl border border-slate-200 bg-slate-50/50 p-4 text-xs space-y-1">
          <p><strong>Required:</strong> <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_SECURE</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code></p>
          <p className="mt-1"><strong>Optional:</strong> <code>SMTP_FROM</code> to override the sender address shown in outgoing emails.</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-slate-50/20 p-4 font-mono text-xs leading-relaxed text-slate-800 overflow-x-auto">
          <div>SMTP_HOST=smtp.gmail.com</div>
          <div>SMTP_PORT=587</div>
          <div>SMTP_SECURE=false</div>
          <div>SMTP_USER=9jobsapplicationservice@gmail.com</div>
          <div>SMTP_PASS=your-new-16-character-app-password</div>
          <div>SMTP_FROM=9jobsapplicationservice@gmail.com</div>
        </div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Revoke the app password shared earlier and create a fresh one before adding it to your local environment file.
        </p>
      </div>
    </div>
  );
}
