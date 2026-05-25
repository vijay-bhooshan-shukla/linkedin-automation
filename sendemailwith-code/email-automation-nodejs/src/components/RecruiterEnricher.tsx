'use client';

import React, { useState } from 'react';
import { FileSearch, LoaderCircle } from 'lucide-react';
import { readApiJson } from '@/lib/api-client';
import type { ManualRecruiterEnrichmentResponse } from '@/types';

interface RecruiterEnricherProps {
  onEnriched: (payload: ManualRecruiterEnrichmentResponse) => void;
  bridgeUrl?: string;
}

export default function RecruiterEnricher({ onEnriched, bridgeUrl }: RecruiterEnricherProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ManualRecruiterEnrichmentResponse | null>(null);

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const baseUrl = bridgeUrl?.trim() || '';
      const url = baseUrl ? `${baseUrl.replace(/\/$/, '')}/api/pipeline/enrich` : '/api/pipeline/enrich';

      const headers: Record<string, string> = {};
      if (baseUrl) {
        headers['ngrok-skip-browser-warning'] = 'any';
      }

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: formData,
      });
      const payload = await readApiJson<ManualRecruiterEnrichmentResponse>(response, 'Failed to enrich recruiter CSV.');

      setSummary(payload);
      onEnriched(payload);
      event.target.value = '';
    } catch (uploadError: unknown) {
      setError(uploadError instanceof Error ? uploadError.message : 'Failed to enrich recruiter CSV.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="workflow-card p-6 hover-lift">
      <div className="flex items-center gap-3 mb-4">
        <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center border border-amber-100">
          <FileSearch className="w-5 h-5" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-slate-950 font-sans">Recruiter Enrichment</h2>
          <p className="text-xs text-slate-500">Upload a CSV with HR profile links and generate a fresh recruiter CSV.</p>
        </div>
      </div>

      <label className="block text-sm text-slate-600 mb-4 font-medium">
        Expected input: CSV containing <code className="bg-slate-100 px-1.5 py-0.5 rounded font-mono text-xs">HR Profile Link</code> and optional job columns.
      </label>

      <input
        type="file"
        accept=".csv"
        disabled={isSubmitting}
        onChange={handleUpload}
        className="w-full text-sm file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-amber-50 file:text-amber-700 hover:file:bg-amber-100 cursor-pointer disabled:cursor-not-allowed transition-all"
      />

      {isSubmitting ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-amber-700 font-medium">
          <LoaderCircle className="w-4 h-4 animate-spin" />
          Running LinkedIn Automation Job Applier and building recruiter CSV...
        </div>
      ) : null}

      {error ? <p className="mt-4 text-sm text-rose-600 font-mono">{error}</p> : null}

      {summary ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3 text-xs text-amber-900 space-y-1.5 font-medium">
          <p><strong>Run folder:</strong> <code className="bg-white/80 px-1 rounded font-mono">{summary.runDir}</code></p>
          <p><strong>Recruiter CSV:</strong> <code className="bg-white/80 px-1 rounded font-mono">{summary.recruitersCsvPath}</code></p>
          <p><strong>Total rows:</strong> {summary.stats.total} | <strong>Matched:</strong> {summary.stats.matched} | <strong>Sendable:</strong> {summary.stats.sendable_rows}</p>
          <p><strong>Profile only:</strong> {summary.stats.profile_only} | <strong>No match:</strong> {summary.stats.no_match} | <strong>Quota reached:</strong> {summary.stats.lookup_quota_reached}</p>
        </div>
      ) : null}
    </div>
  );
}
