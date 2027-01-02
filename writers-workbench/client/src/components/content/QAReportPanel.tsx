import { useEffect, useState } from 'react';
import { supabase } from '../../config/supabase';
import { useEngineJobQueue } from '../../hooks/useEngineJobQueue';
import type { QAReport, QACheck } from '../../types/database';
import ShowInChapter, { type Reveal } from './ShowInChapter';
import { driftQuotes } from '../../lib/driftQuotes';

interface QAReportPanelProps {
  metadata: Record<string, unknown>;
  contentId: string;
  contentTitle: string;
  chapterNumber: number | null;
  projectId: string | null;
  userId: string;
  /** The prose currently on screen, so a report describing REPLACED prose can be called out. */
  contentText?: string;
  /** Scroll the editor to a passage and highlight it; a flagged check offers its quoted passages. */
  onReveal?: Reveal;
}

/** What to tell the author when a click did not start a job, or null when it did. */
function whyNotStarted(status: number, body: { jobId?: string; error?: { message?: string } }): string | null {
  if (body.jobId) return null;
  if (status === 402) return `Not enough credits: ${body.error?.message ?? 'buy more on the Billing page.'}`;
  return `It did not start${body.error?.message ? `: ${body.error.message}` : ''}. Try again.`;
}

export default function QAReportPanel({ metadata, contentId, userId, contentText = '', onReveal }: QAReportPanelProps) {
  const [expanded, setExpanded] = useState(true);
  const report = metadata?.qa_report as QAReport | undefined;
  // The findings behind the report, stored beside it with their verified quotes. A report written
  // before 2026-11-04 has no `quotes` on its checks; the findings still say where they were looking.
  const craftFindings = (metadata?.craft_findings as { findings?: { dimension?: string; quote?: string }[] } | undefined)?.findings ?? [];

  // Is this report describing the chapter you are reading, or one that has since been replaced?
  // It is not a hypothetical: the book run's repair pass rewrote chapters at 20:52 and left reports
  // generated at 20:40 in place, so this panel showed a "5/8 passed" badge and a list of findings
  // against prose that no longer existed. The engine now fingerprints the text each report scored;
  // reports written before that carry no fingerprint and are flagged as unverifiable rather than
  // silently trusted.
  const [staleness, setStaleness] = useState<'current' | 'stale' | 'unknown'>('unknown');
  // Why a click started nothing: no credits (402), or the server or engine refused. Never silent.
  const [startError, setStartError] = useState<string | null>(null);
  useEffect(() => {
    const scored = report?.scored_sha256;
    if (!report) return;
    if (!scored) {
      setStaleness('unknown');
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contentText));
        const hex = Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
          .slice(0, 16);
        if (!cancelled) setStaleness(hex === scored ? 'current' : 'stale');
      } catch {
        // crypto.subtle needs a secure context; on http the panel just doesn't claim either way.
        if (!cancelled) setStaleness('unknown');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [report, contentText]);

  // Queue the Q/A op so the click returns immediately; the content refetches when the engine job
  // completes (and the panel shows the new report). The hook also handles a sync engine response.
  // Scoped to this chapter, so its jobs survive the panel unmounting (a tab switch) and never
  // collide with another chapter's.
  const jobQueue = useEngineJobQueue(userId, contentId);
  const qaState = jobQueue.stateOf('qa');
  const qaRunning = qaState === 'queued';
  const qaError = qaState === 'error';
  const qaMessage = qaError ? `The Q/A check did not work. ${jobQueue.jobs?.qa?.message ?? 'Try again.'}` : '';

  // Queue the Q/A as a background engine job (POST returns immediately with a job_id; the arq worker runs
  // it independent of this request/tab, so navigating away can't kill it). Poll + refetch via trackJob.
  async function runQACheck() {
    if (qaRunning) return;
    const { data: s } = await supabase.auth.getSession();
    const token = s?.session?.access_token;
    try {
      const res = await fetch(`/api/content/${contentId}/run-qa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const body = (await res.json()) as { jobId?: string; error?: { message?: string } };
      setStartError(whyNotStarted(res.status, body));
      if (body.jobId) jobQueue.trackJob('qa', body.jobId, [['content-detail', contentId]]);
    } catch {
      setStartError('It did not start: the server could not be reached. Try again.');
    }
  }

  // One-click "Rewrite to fix Q/A": queues a chapter rewrite that targets the flagged checks. The
  // chapter refetches when the engine job completes (trackJob polls /api/jobs/engine/:id).
  const fixState = jobQueue.stateOf('qa-fix');
  const fixRunning = fixState === 'queued';
  async function fixQA() {
    if (fixRunning) return;
    const { data: s } = await supabase.auth.getSession();
    const token = s?.session?.access_token;
    try {
      const res = await fetch(`/api/content/${contentId}/rewrite-to-fix-qa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const body = (await res.json()) as { jobId?: string; error?: { message?: string } };
      setStartError(whyNotStarted(res.status, body));
      if (body.jobId) jobQueue.trackJob('qa-fix', body.jobId, [['content-detail', contentId], ['content-versions', contentId]]);
    } catch {
      setStartError('It did not start: the server could not be reached. Try again.');
    }
  }

  if (!report || !report.checks?.length) {
    return (
      <div className="rounded-lg border border-gray-200 px-4 py-3 dark:border-gray-700">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            No consistency report available
          </div>
          <button
            onClick={() => void runQACheck()}
            disabled={qaRunning}
            className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {qaRunning ? 'Running...' : qaError ? 'Retry Q/A Check' : 'Run Q/A Check'}
          </button>
        </div>
        {qaRunning && (
          <p className="mt-2 text-xs text-green-600 dark:text-green-400">
            Q/A check queued — results will appear here when it finishes.
          </p>
        )}
        {qaError && (
          <p className="mt-2 text-xs text-red-500">
            {qaMessage}
          </p>
        )}
        {startError && <p className="mt-2 text-xs text-red-600" role="alert" data-testid="qa-credit-error">{startError}</p>}
      </div>
    );
  }

  const passCount = report.checks.filter((c) => c.status === 'PASS').length;
  const totalCount = report.checks.length;
  const allPass = passCount === totalCount;

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
      {startError && <p className="px-4 py-2 text-xs text-red-600" role="alert" data-testid="qa-credit-error">{startError}</p>}
      {staleness !== 'current' && (
        <div
          className={`px-4 py-2 text-xs ${
            staleness === 'stale'
              ? 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
              : 'bg-gray-50 text-gray-600 dark:bg-gray-800/50 dark:text-gray-400'
          }`}
        >
          {staleness === 'stale' ? (
            <>
              <strong>This report is out of date.</strong> The chapter has been rewritten since it was
              scored{report.scored_words ? ` (it read ${report.scored_words.toLocaleString()} words)` : ''} — the
              findings below describe the earlier draft. Re-run the Q/A check for the text on screen.
            </>
          ) : (
            <>This report predates checked scoring, so it cannot be confirmed against the current text. Re-run the Q/A check to be sure it describes what you are reading.</>
          )}
        </div>
      )}
      {/* Header — always visible, click to expand */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-gray-50 dark:hover:bg-gray-800/50 transition"
      >
        <div className="flex items-center gap-2">
          <QAStatusIcon allPass={allPass} />
          <span className="text-sm font-medium text-gray-900 dark:text-white">
            Q/A Consistency Report
          </span>
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            allPass
              ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300'
              : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900 dark:text-yellow-300'
          }`}>
            {passCount}/{totalCount} passed
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!allPass && (
            <button
              onClick={(e) => { e.stopPropagation(); void fixQA(); }}
              disabled={fixRunning}
              title="Rewrite this chapter to address the flagged Q/A findings — queues in the background"
              className="rounded px-2 py-1 text-[10px] font-medium bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {fixRunning ? 'Rewriting…' : 'Rewrite to fix Q/A'}
            </button>
          )}
          <button
            onClick={(e) => { e.stopPropagation(); void runQACheck(); }}
            disabled={qaRunning}
            className="rounded px-2 py-1 text-[10px] font-medium border border-gray-300 text-gray-600 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            {qaRunning ? 'Running...' : 'Re-run'}
          </button>
          <svg
            className={`h-4 w-4 text-gray-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {qaRunning && (
        <div className="px-4 py-2 text-xs text-green-600 dark:text-green-400 border-t border-gray-200 dark:border-gray-700 bg-green-50 dark:bg-green-950/20">
          Q/A re-check queued — results will refresh when it finishes.
        </div>
      )}
      {qaError && <p className="border-t border-gray-200 px-4 py-2 text-xs text-red-600 dark:border-gray-700" role="alert">{qaMessage}</p>}
      {fixRunning && (
        <div className="px-4 py-2 text-xs text-brand-700 dark:text-brand-300 border-t border-gray-200 dark:border-gray-700 bg-brand-50 dark:bg-brand-950/20">
          Rewrite-to-fix-Q/A queued — the chapter (and its Q/A report) refresh when it finishes (~2–4 min).
        </div>
      )}

      {/* Expanded checks list */}
      {expanded && (
        <div className="border-t border-gray-200 dark:border-gray-700">
          <div className="divide-y divide-gray-100 dark:divide-gray-800">
            {report.checks.map((check, i) => (
              <CheckRow key={i} check={check} quotes={quotesFor(check, craftFindings)} onReveal={onReveal} />
            ))}
          </div>
          {report.generated_at && (
            <div className="px-4 py-2 text-xs text-gray-400 bg-gray-50 dark:bg-gray-800/30">
              Report generated: {new Date(report.generated_at).toLocaleString()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The engine's dimension key for each check name, for reports stored before checks carried one. */
const DIMENSION_OF: Record<string, string> = {
  'Character craft': 'character_follows_guide',
  'Follows the outline': 'outline_follows_guide',
  Dialogue: 'dialogue_follows_guide',
  'Prose clarity': 'prose_transparent',
  'Story turns / pacing': 'story_turn_density',
  'No flat paragraphs': 'no_boring_paragraphs',
  'Period language': 'period_language_ok',
  'Character consistency': 'character_consistency',
};

/**
 * Where a flagged check points. The engine now writes the passages its findings quote onto the
 * check; an older check is matched to the stored findings by dimension; failing both, whatever the
 * advice itself quotes. A passing check points nowhere — there is nothing to fix.
 */
export function quotesFor(check: QACheck, findings: { dimension?: string; quote?: string }[]): string[] {
  if (check.status === 'PASS') return [];
  if (check.quotes) return check.quotes;
  const dim = check.dimension ?? DIMENSION_OF[check.name];
  const fromFindings = findings.filter((f) => f.dimension === dim && f.quote).map((f) => f.quote as string);
  if (fromFindings.length) return Array.from(new Set(fromFindings)).slice(0, 5);
  if (check.name === 'Character consistency') {
    // "Possible renames: Meara→Mara; missing: …" — the variants are what is in the chapter.
    return Array.from(check.details.matchAll(/([^\s,:;]+)→/g), (m) => m[1]);
  }
  return driftQuotes(check.details);
}

function CheckRow({ check, quotes, onReveal }: { check: QACheck; quotes: string[]; onReveal?: Reveal }) {
  const isPass = check.status === 'PASS';
  return (
    <div className="flex items-start gap-3 px-4 py-2.5">
      {isPass ? (
        <svg className="h-4 w-4 mt-0.5 text-green-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      ) : (
        <svg className="h-4 w-4 mt-0.5 text-yellow-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
        </svg>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-gray-700 dark:text-gray-300">{check.name}</p>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{check.details}</p>
        {!isPass && onReveal && (
          <p className="mt-1 text-xs">
            <ShowInChapter quotes={quotes} onReveal={onReveal} />
          </p>
        )}
      </div>
    </div>
  );
}

function QAStatusIcon({ allPass }: { allPass: boolean }) {
  if (allPass) {
    return (
      <svg className="h-5 w-5 text-green-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    );
  }
  return (
    <svg className="h-5 w-5 text-yellow-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
    </svg>
  );
}
