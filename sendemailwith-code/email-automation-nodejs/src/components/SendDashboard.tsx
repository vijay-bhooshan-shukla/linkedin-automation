'use client';
import React from 'react';
import { SendStatus, EmailLog } from '@/types';
import { Play, Pause, Square, AlertCircle, CheckCircle, Send } from 'lucide-react';

interface SendDashboardProps {
  status: SendStatus;
  total: number;
  sent: number;
  failed: number;
  activeEmail: string | null;
  delayStr: string;
  setDelayStr: (val: string) => void;
  onStart: () => void;
  onPause: () => void;
  onStop: () => void;
  logs: EmailLog[];
  canStart?: boolean;
  blockedReason?: string | null;
}

export default function SendDashboard({
  status, total, sent, failed, activeEmail, delayStr, setDelayStr, onStart, onPause, onStop, logs, canStart = true, blockedReason = null,
}: SendDashboardProps) {
  const pending = total - sent - failed;
  const progressPercent = total > 0 ? ((sent + failed) / total) * 100 : 0;

  return (
    <div className="workflow-card p-6 hover-lift transition-all duration-300">
      <h2 className="text-xl font-semibold mb-4 text-slate-950 font-sans">Send Delivery Engine</h2>

      <div className="flex items-center gap-6 mb-6">
        <div className="flex flex-col">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total</span>
          <span className="text-2xl font-bold text-slate-900">{total}</span>
        </div>
        <div className="h-10 w-px bg-slate-100" />
        <div className="flex flex-col">
          <span className={`text-xs font-bold uppercase tracking-wider text-amber-600 ${status === 'sending' ? 'animate-pulse' : ''}`}>Pending</span>
          <span className="text-2xl font-bold text-amber-700">{pending}</span>
        </div>
        <div className="h-10 w-px bg-slate-100" />
        <div className="flex flex-col">
          <span className="text-xs font-bold uppercase tracking-wider text-green-600">Sent</span>
          <span className="text-2xl font-bold text-green-700">{sent}</span>
        </div>
        <div className="h-10 w-px bg-slate-100" />
        <div className="flex flex-col">
          <span className="text-xs font-bold uppercase tracking-wider text-rose-600">Failed</span>
          <span className="text-2xl font-bold text-rose-750">{failed}</span>
        </div>
        {status === 'sending' && (
          <div className="ml-auto flex items-center gap-2 bg-amber-50 px-3 py-1 rounded-full border border-amber-100 animate-pulse">
            <Send className="w-4 h-4 text-amber-600 animate-bounce" />
            <span className="text-xs font-bold text-amber-600 uppercase tracking-tighter">Sending...</span>
          </div>
        )}
      </div>

      <div className="mb-6 flex items-center">
        <label className="text-sm font-semibold text-slate-700 mr-3">Delay between emails (seconds):</label>
        <input
          type="number"
          min="1"
          value={delayStr}
          onChange={(e) => setDelayStr(e.target.value)}
          className="w-24 border border-slate-200 bg-slate-50 rounded-xl px-4 py-2.5 text-sm focus-glow outline-none font-bold text-slate-800"
          disabled={status === 'sending'}
        />
      </div>

      <div className="w-full bg-slate-100 rounded-full h-2.5 mb-6 overflow-hidden shadow-inner border border-slate-200/50">
        <div className={`${status === 'completed' ? 'bg-green-500' : 'bg-amber-500'} h-2.5 rounded-full transition-all duration-500 ${status === 'sending' ? 'animate-shimmer' : ''}`} style={{ width: `${progressPercent}%` }}></div>
      </div>

      <div className="flex gap-3 mb-6">
        {(status === 'idle' || status === 'paused' || status === 'stopped') && total > 0 && pending > 0 && canStart && (
          <button onClick={onStart} className="flex items-center gap-1.5 bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white px-5 py-2.5 rounded-xl font-semibold transition-all duration-200 shadow-sm hover:shadow-amber-100 btn-press">
            <Play className="w-4 h-4" /> {status === 'idle' ? 'Start Sending' : 'Resume'}
          </button>
        )}
        {status === 'sending' && (
          <button onClick={onPause} className="flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white px-5 py-2.5 rounded-xl font-semibold transition-all duration-200 shadow-sm btn-press">
            <Pause className="w-4 h-4" /> Pause
          </button>
        )}
        {(status === 'sending' || status === 'paused') && (
          <button onClick={onStop} className="flex items-center gap-1.5 bg-slate-600 hover:bg-slate-700 active:bg-slate-800 text-white px-5 py-2.5 rounded-xl font-semibold transition-all duration-200 shadow-sm btn-press">
            <Square className="w-4 h-4" /> Stop
          </button>
        )}
      </div>

      {!canStart && blockedReason ? (
        <div className="mb-6 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {blockedReason}
        </div>
      ) : null}

      {(status === 'sending' && activeEmail) || logs.length > 0 ? (
        <div className="mt-8 border-t border-slate-100 pt-6">
          <h3 className="text-xs font-bold uppercase text-slate-500 tracking-wider mb-4">Delivery Logs</h3>
          <div className="max-h-60 overflow-y-auto space-y-2 border border-slate-100 rounded-2xl p-3 bg-slate-50/50 custom-scrollbar">
            {status === 'sending' && activeEmail && (
              <div className="text-sm flex py-1 border-b border-gray-200 items-start animate-fade-in">
                <span className="w-20 text-gray-400 shrink-0 text-xs mt-0.5">Now</span>
                <Send className="w-4 h-4 text-amber-500 mr-2 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-amber-700 truncate">{activeEmail}</p>
                  <p className="text-xs text-amber-500 break-words">Request started...</p>
                </div>
              </div>
            )}
            {logs.map((log) => (
              <div key={log.id} className="text-sm flex py-1 border-b border-gray-200 last:border-0 items-start animate-fade-in">
                <span className="w-20 text-gray-400 shrink-0 text-xs mt-0.5">{log.timestamp}</span>
                {log.success ? (
                  <CheckCircle className="w-4 h-4 text-green-500 mr-2 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-500 mr-2 shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <p className={`font-medium ${log.success ? 'text-green-700' : 'text-red-700'} truncate`}>{log.email}</p>
                  {!log.success && <p className="text-xs text-red-500 break-words">{log.error}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
