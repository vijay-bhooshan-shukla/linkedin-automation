'use client';
import React from 'react';
import { ContactRow } from '@/types';

interface TemplateEditorProps {
  templateBody: string;
  setTemplateBody: (val: string) => void;
  templateSubject: string;
  setTemplateSubject: (val: string) => void;
  previewContact: ContactRow | null;
  senderName: string;
}

export default function TemplateEditor({
  templateBody,
  setTemplateBody,
  templateSubject,
  setTemplateSubject,
  previewContact,
  senderName
}: TemplateEditorProps) {
  
  const insertVariable = (variable: string) => {
    setTemplateBody(templateBody + `{{${variable}}}`);
  };

  const getPreviewText = (text: string) => {
    if (!previewContact) return text;
    let preview = text;
    const regex = /\{\{(\w+)\}\}/g;
    preview = preview.replace(regex, (match, p1) => {
      if (p1.toLowerCase() === 'sendername') return senderName || match;
      const replacement = previewContact[p1.toLowerCase()];
      return typeof replacement === 'string' && replacement.trim() ? replacement : match;
    });
    return preview;
  };

  return (
    <div className="workflow-card p-6 hover-lift active:bg-slate-50/10 transition-colors">
      <h2 className="text-xl font-semibold mb-4 text-slate-950 font-sans">Email Template</h2>
      
      <div className="mb-4">
        <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Subject</label>
        <input 
          type="text" 
          value={templateSubject}
          onChange={(e) => setTemplateSubject(e.target.value)}
          className="w-full border border-slate-200 bg-white rounded-2xl px-4 py-3 text-sm focus-glow outline-none text-slate-800" 
          placeholder="e.g. Application for {{position}} at {{company}}"
        />
      </div>

      <div className="mb-4">
        <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Body</label>
        <div className="flex flex-wrap gap-2 mb-3">
          {['name', 'company', 'position', 'sendername'].map(v => (
            <button 
              key={v} 
              type="button"
              onClick={() => insertVariable(v)}
              className="text-xs bg-slate-100 hover:bg-amber-50 hover:text-amber-700 hover:border-amber-200 border border-transparent text-slate-600 font-bold px-2.5 py-1.5 rounded-xl transition-all btn-press"
            >
              +{`{{${v}}}`}
            </button>
          ))}
        </div>
        <textarea 
          rows={6}
          value={templateBody}
          onChange={(e) => setTemplateBody(e.target.value)}
          className="w-full border border-slate-200 bg-white rounded-2xl p-4 text-sm focus-glow outline-none text-slate-800 leading-relaxed font-sans"
          placeholder="Hi {{name}},&#10;&#10;I am writing to..."
        />
      </div>

      {previewContact && (
        <div className="mt-6 bg-slate-50/80 p-5 rounded-2xl border border-slate-200">
          <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">Live Preview (First Row)</h3>
          <div className="text-xs text-slate-600 space-y-2">
            <p className="font-medium"><strong>To:</strong> <code className="bg-white/80 px-1.5 py-0.5 rounded font-mono border border-slate-100">{previewContact.email}</code></p>
            <p className="font-medium"><strong>Subject:</strong> <span className="text-slate-900">{getPreviewText(templateSubject)}</span></p>
            <div className="whitespace-pre-wrap text-slate-800 border-t pt-4 border-slate-200 leading-relaxed font-sans mt-3">
              {getPreviewText(templateBody)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


