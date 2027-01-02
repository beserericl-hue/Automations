import { useEffect, useState } from 'react';
import CanonSync, { isOutlineMismatch } from './CanonSync';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api';
import { aiTells, summarizeTells } from '../../lib/aiTells';

// S12-13 — shared report-comment surface for chapter editors. Renders
// merged annotations from genre_eval (S12-11), drift_scan (S12-12) and the
// craft Q/A, pinned to spans in the current chapter, with apply/dismiss actions.
//
// craft_qa is here because every attempt to fix craft defects by regenerating prose damaged the
// book: whole-chapter revision came back at 48-80% of the original across six attempts, and
// section-wise revision with deletion forbidden inflated chapters to 123-144% and scored WORSE on
// the dimensions it targeted. Apply does a literal span replacement, so a chapter cannot shrink or
// balloon — the author sees both versions and decides. That is the whole point of routing craft
// findings through this surface instead of a repair loop.
//
// A suggestion can also be EDITED before it is applied. The server has always accepted a
// `replacementText` of the caller's choosing; nothing in the UI ever offered it, so the only two
// answers available were "take the model's wording" and "do nothing". The third answer — the
// author's own words, in the exact span the finding pins — is the one that actually fixes prose.

// 'listening' is the author's own: where their attention drifted while the chapter was read aloud.
type AnnotationSource = 'genre_eval' | 'drift_scan' | 'craft_qa' | 'listening';
type Severity = 'high' | 'medium' | 'low' | 'info';

interface UnifiedAnnotation {
  id: string;
  source: AnnotationSource;
  severity: Severity;
  message: string;
  evidence_quote: string | null;
  evidence_context: string | null;
  chapter_number: number | null;
  /** Every wording offered for the passage, oldest first. */
  alternatives?: string[];
  suggestion?: {
    action: 'replace' | 'note';
    target_text?: string;
    replacement_text?: string;
    delta_chars?: number;
  };
  dismissed: boolean;
  /** The passage it was about has been rewritten since the report — answered, nothing to apply. */
  resolved?: boolean;
}

interface AnnotationsResponse {
  success: boolean;
  annotations: UnifiedAnnotation[];
  counts: {
    total: number;
    active: number;
    by_source: Record<Exclude<AnnotationSource, 'listening'>, number> & { listening?: number };
  };
}

/** What the editor pane can be asked to do with a quoted passage. */
export type RevealResult = 'exact' | 'approximate' | 'missing';

interface AnnotationsPanelProps {
  contentId: string;
  /**
   * Scroll the manuscript to a quoted passage and mark it. Optional, because the panel is also
   * rendered in places with no editor beside it — without one, the rows are simply not clickable
   * rather than clickable and inert.
   */
  onReveal?: (quote: string) => RevealResult;
  /** Send a suggested replacement to the Humanizer tab, to replace the passage it would fix. */
  onHumanize?: (text: string, passage: string) => void;
  /** Called with the new wording once a fix is applied, so the editor can mark it as it does a humanized passage. */
  onApplied?: (replacementText: string) => void;
  /** Play the recording from a listening mark. */
  onPlay?: (markId: string) => void;
}

// Sprint 8: routes through apiFetch so the X-Impersonate-User header is
// auto-attached during impersonation. The server-side annotation routes
// already use req.userId (which is swapped by requireAuth), so honoring
// the header is the only missing piece on the client.
async function fetchAnnotations(contentId: string): Promise<AnnotationsResponse> {
  return apiFetch<AnnotationsResponse>(`/api/content/${contentId}/annotations`);
}

async function applyAnnotation(args: {
  contentId: string;
  annotationId: string;
  source: AnnotationSource;
  replacementText?: string;
}): Promise<string> {
  const res = await apiFetch<{ applied?: { replacement_text?: string } }>(`/api/content/${args.contentId}/annotations/apply`, {
    method: 'POST',
    body: JSON.stringify({
      annotationId: args.annotationId,
      source: args.source,
      ...(args.replacementText ? { replacementText: args.replacementText } : {}),
    }),
  });
  return res?.applied?.replacement_text ?? args.replacementText ?? '';
}

async function dismissAnnotation(args: {
  contentId: string;
  annotationId: string;
  source: AnnotationSource;
}): Promise<void> {
  await apiFetch(`/api/content/${args.contentId}/annotations/dismiss`, {
    method: 'POST',
    body: JSON.stringify({ annotationId: args.annotationId, source: args.source }),
  });
}

async function suggestAnnotation(args: { contentId: string; annotationId: string; another?: boolean }): Promise<unknown> {
  return apiFetch(`/api/content/${args.contentId}/annotations/suggest`, {
    method: 'POST',
    body: JSON.stringify({ annotationId: args.annotationId, ...(args.another ? { another: true } : {}) }),
  });
}

/** Chapter-level "the manuscript is the source of truth" action. Always first, whatever the findings say. */
function CanonSyncBar({ contentId, annotations, onDismiss }: {
  contentId: string;
  annotations: UnifiedAnnotation[];
  onDismiss: (a: UnifiedAnnotation) => void;
}) {
  const mismatch = annotations.find((a) => isOutlineMismatch(a.message));
  return (
    <div className="border-b border-gray-200 bg-emerald-50/40 px-4 pb-3 pt-1 dark:border-gray-700 dark:bg-emerald-950/10" data-testid="canon-sync-bar">
      <CanonSync
        contentId={contentId}
        finding={mismatch?.message ?? ''}
        onDone={() => {
          if (mismatch && !mismatch.dismissed && !mismatch.resolved) onDismiss(mismatch);
        }}
      />
    </div>
  );
}

export default function AnnotationsPanel({ contentId, onReveal, onHumanize, onApplied, onPlay }: AnnotationsPanelProps) {
  const queryClient = useQueryClient();
  // Which finding the manuscript is currently showing, and how well its quote matched.
  const [shown, setShown] = useState<{ id: string; result: RevealResult } | null>(null);

  const reveal = (a: UnifiedAnnotation): void => {
    if (!onReveal) return;
    const quote = a.evidence_quote || a.suggestion?.target_text || '';
    if (!quote.trim()) {
      setShown({ id: a.id, result: 'missing' });
      return;
    }
    setShown({ id: a.id, result: onReveal(quote) });
  };
  const { data, isLoading, error } = useQuery({
    queryKey: ['chapter-annotations', contentId],
    queryFn: () => fetchAnnotations(contentId),
  });

  const apply = useMutation({
    mutationFn: applyAnnotation,
    onSuccess: (replacement) => {
      // Before the refetch, so the reloaded chapter arrives with the new wording already waiting to be shown.
      if (replacement) onApplied?.(replacement);
      queryClient.invalidateQueries({ queryKey: ['chapter-annotations', contentId] });
      queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
      queryClient.invalidateQueries({ queryKey: ['chapter-audio', contentId] });
    },
  });

  // A finding that arrives with no wording of its own: ask the engine to write it, for that passage only.
  const suggest = useMutation({
    mutationFn: suggestAnnotation,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['chapter-annotations', contentId] });
    },
  });

  // Left alone by the author: gone from the list at the click, not when the server and a reload have
  // answered. Put back, with the reason, if it could not be saved.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const dismiss = useMutation({
    mutationFn: dismissAnnotation,
    // One at a time: each save rewrites the chapter's whole list, so two at once lost one of them.
    scope: { id: `annotations-dismiss-${contentId}` },
    onMutate: ({ annotationId }) => setLeft((prev) => new Set(prev).add(annotationId)),
    onError: (_err, { annotationId }) =>
      setLeft((prev) => {
        const next = new Set(prev);
        next.delete(annotationId);
        return next;
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['chapter-audio', contentId] });
      queryClient.invalidateQueries({ queryKey: ['chapter-annotations', contentId] });
    },
  });

  if (isLoading) {
    return (
      <div className="rounded-lg border border-gray-200 px-4 py-3 text-sm text-gray-500 dark:border-gray-700">
        Loading review annotations…
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
        {(error as Error).message}
      </div>
    );
  }
  if (!data) return null;

  const active = data.annotations.filter((a) => !a.dismissed && !a.resolved && !left.has(a.id));
  const fixed = data.annotations.filter((a) => !a.dismissed && a.resolved && !left.has(a.id));
  // Group by source for stable ordering: drift_scan first (concrete fixes),
  // craft_qa second (the common case — pacing and prose, with a suggested replacement),
  // genre_eval last (craft suggestions).
  const listenAnnotations = active.filter((a) => a.source === 'listening');
  const driftAnnotations = active.filter((a) => a.source === 'drift_scan');
  const craftAnnotations = active.filter((a) => a.source === 'craft_qa');
  const genreAnnotations = active.filter((a) => a.source === 'genre_eval');

  const bar = (
    <CanonSyncBar contentId={contentId} annotations={data.annotations} onDismiss={(a) => dismiss.mutate({ contentId, annotationId: a.id, source: a.source })} />
  );

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
      <div className="flex items-center justify-between bg-gray-50 px-4 py-2 dark:bg-gray-800/50">
        <div className="flex items-center gap-2">
          <svg className="h-5 w-5 text-brand-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
          </svg>
          <span className="text-sm font-medium text-gray-900 dark:text-white">Review Annotations</span>
          <span className="rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-brand-700 dark:bg-brand-900 dark:text-brand-300">
            {active.length} active
          </span>
        </div>
        <span className="text-xs text-gray-500">
          drift {driftAnnotations.length} · craft {craftAnnotations.length} · genre {genreAnnotations.length}
          {listenAnnotations.length ? ` · listening ${listenAnnotations.length}` : ''}
        </span>
      </div>

      {bar}

      {dismiss.isError && (
        <p role="alert" className="px-4 py-2 text-xs text-red-500">
          Couldn’t save “Leave alone”, so the finding is back in the list: {(dismiss.error as Error).message}
        </p>
      )}

      {active.length === 0 && (
        <div className="px-4 py-3 text-sm text-gray-500">
          {fixed.length
            ? 'Every finding in this chapter’s report has been dealt with.'
            : 'No active review annotations for this chapter. Run the Q/A check from the Q/A tab, or a genre evaluation or character-drift scan from the chat, to populate.'}
        </div>
      )}

      <div className="divide-y divide-gray-100 dark:divide-gray-800">
        {listenAnnotations.length > 0 && (
          <SourceSection
            title="Where your attention drifted"
            description="Marked while you listened. Hear it again, then rewrite the passage or leave it alone."
            annotations={listenAnnotations}
            onApply={(a, replacementText) =>
              apply.mutate({ contentId, annotationId: a.id, source: a.source, replacementText })
            }
            onDismiss={(a) => dismiss.mutate({ contentId, annotationId: a.id, source: a.source })}
            applyState={apply}
            dismissState={dismiss}
            onSuggest={(a, another) => suggest.mutate({ contentId, annotationId: a.id, another })}
            suggestState={suggest}
            onReveal={onReveal ? reveal : undefined}
            onHumanize={onHumanize}
            onPlay={onPlay}
            shown={shown}
          />
        )}
        {driftAnnotations.length > 0 && (
          <SourceSection
            title="Character drift"
            description="Names that don't match the canonical roster."
            annotations={driftAnnotations}
            onApply={(a, replacementText) =>
              apply.mutate({ contentId, annotationId: a.id, source: a.source, replacementText })
            }
            onDismiss={(a) => dismiss.mutate({ contentId, annotationId: a.id, source: a.source })}
            applyState={apply}
            dismissState={dismiss}
            onSuggest={(a, another) => suggest.mutate({ contentId, annotationId: a.id, another })}
            suggestState={suggest}
            onReveal={onReveal ? reveal : undefined}
            onHumanize={onHumanize}
            shown={shown}
          />
        )}
        {craftAnnotations.length > 0 && (
          <SourceSection
            title="Craft Q/A"
            description="Pacing, flat paragraphs and prose clarity — each pinned to the passage it refers to. Apply swaps that passage only; undo from the Versions tab."
            annotations={craftAnnotations}
            onApply={(a, replacementText) =>
              apply.mutate({ contentId, annotationId: a.id, source: a.source, replacementText })
            }
            onDismiss={(a) => dismiss.mutate({ contentId, annotationId: a.id, source: a.source })}
            applyState={apply}
            dismissState={dismiss}
            onSuggest={(a, another) => suggest.mutate({ contentId, annotationId: a.id, another })}
            suggestState={suggest}
            onReveal={onReveal ? reveal : undefined}
            onHumanize={onHumanize}
            shown={shown}
          />
        )}
        {genreAnnotations.length > 0 && (
          <SourceSection
            title="Genre compliance"
            description="Per-rule scores, evidence quotes, and rewrite suggestions."
            annotations={genreAnnotations}
            onApply={(a, replacementText) =>
              apply.mutate({ contentId, annotationId: a.id, source: a.source, replacementText })
            }
            onDismiss={(a) => dismiss.mutate({ contentId, annotationId: a.id, source: a.source })}
            applyState={apply}
            dismissState={dismiss}
            onSuggest={(a, another) => suggest.mutate({ contentId, annotationId: a.id, another })}
            suggestState={suggest}
            onReveal={onReveal ? reveal : undefined}
            onHumanize={onHumanize}
            shown={shown}
          />
        )}
      </div>
      <FixedList fixed={fixed} />
    </div>
  );
}

/**
 * Findings whose passage has been rewritten since the report — by Apply, the Humanizer or by hand.
 * They are answered, so they leave the active list and lose their Apply Fix (the passage it would
 * replace is gone). Kept here, folded, so the author can see the report was dealt with rather than
 * watching findings silently vanish.
 */
function FixedList({ fixed }: { fixed: UnifiedAnnotation[] }) {
  if (!fixed.length) return null;
  return (
    <details data-testid="fixed-annotations" className="border-t border-gray-100 px-4 py-2 text-xs dark:border-gray-800">
      <summary className="cursor-pointer text-green-700 dark:text-green-400">
        ✓ {fixed.length} fixed since the report
      </summary>
      <ul className="mt-2 space-y-1.5">
        {fixed.map((a) => (
          <li key={a.id} className="text-gray-500 dark:text-gray-400">
            <span className="mr-1.5 rounded bg-green-100 px-1.5 py-0.5 font-medium text-green-800 dark:bg-green-900/40 dark:text-green-300">
              Fixed
            </span>
            {a.message}
          </li>
        ))}
      </ul>
    </details>
  );
}

function SourceSection({
  title,
  description,
  annotations,
  onApply,
  onDismiss,
  applyState,
  dismissState,
  onSuggest,
  suggestState,
  onReveal,
  onHumanize,
  onPlay,
  shown,
}: {
  title: string;
  description: string;
  annotations: UnifiedAnnotation[];
  onApply: (a: UnifiedAnnotation, replacementText?: string) => void;
  onDismiss: (a: UnifiedAnnotation) => void;
  applyState: { isPending: boolean; isError: boolean; error: unknown; variables?: { annotationId?: string } };
  dismissState: { isPending: boolean; variables?: { annotationId?: string } };
  onSuggest: (a: UnifiedAnnotation, another?: boolean) => void;
  suggestState: { isPending: boolean; isError: boolean; error: unknown; variables?: { annotationId?: string } };
  onReveal?: (a: UnifiedAnnotation) => void;
  onHumanize?: (text: string, passage: string) => void;
  onPlay?: (markId: string) => void;
  shown: { id: string; result: RevealResult } | null;
}) {
  return (
    <div>
      <div className="px-4 py-2 bg-gray-50/50 dark:bg-gray-800/20">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{title}</h4>
        <p className="text-xs text-gray-400">{description}</p>
      </div>
      <ul className="divide-y divide-gray-100 dark:divide-gray-800">
        {annotations.map((a) => (
          <AnnotationRow
            key={a.id}
            annotation={a}
            onApply={(replacementText) => onApply(a, replacementText)}
            onDismiss={() => onDismiss(a)}
            applyPending={applyState.isPending && applyState.variables?.annotationId === a.id}
            applyError={applyState.isError && applyState.variables?.annotationId === a.id ? (applyState.error as Error)?.message : undefined}
            dismissPending={dismissState.isPending && dismissState.variables?.annotationId === a.id}
            onSuggest={
              (a.source === 'craft_qa' || a.source === 'listening') && a.evidence_quote
                ? (another) => {
                    // Mark the passage as the rewrite is asked for, so the author sees what it is about.
                    onReveal?.(a);
                    onSuggest(a, another);
                  }
                : undefined
            }
            suggestPending={suggestState.isPending && suggestState.variables?.annotationId === a.id}
            suggestError={suggestState.isError && suggestState.variables?.annotationId === a.id ? (suggestState.error as Error)?.message : undefined}
            onReveal={onReveal ? () => onReveal(a) : undefined}
            onHumanize={onHumanize}
            onPlay={
              onPlay && a.source === 'listening'
                ? () => {
                    onReveal?.(a);
                    onPlay(a.id.replace(/^listening:/, ''));
                  }
                : undefined
            }
            revealed={shown?.id === a.id ? shown.result : null}
          />
        ))}
      </ul>
    </div>
  );
}

function AnnotationRow({
  annotation,
  onApply,
  onDismiss,
  applyPending,
  applyError,
  dismissPending,
  onSuggest,
  suggestPending,
  suggestError,
  onReveal,
  onHumanize,
  onPlay,
  revealed,
}: {
  annotation: UnifiedAnnotation;
  onApply: (replacementText?: string) => void;
  onDismiss: () => void;
  applyPending: boolean;
  applyError?: string;
  dismissPending: boolean;
  onSuggest?: (another?: boolean) => void;
  suggestPending?: boolean;
  suggestError?: string;
  onReveal?: () => void;
  onHumanize?: (text: string, passage: string) => void;
  onPlay?: () => void;
  revealed: RevealResult | null;
}) {
  const canApply = annotation.suggestion?.action === 'replace' && !!annotation.suggestion.target_text;
  // null = not editing. The draft starts from the model's wording when there is one, otherwise from
  // the passage itself, because rewriting a sentence is easier than typing it out again first.
  const [draft, setDraft] = useState<string | null>(null);
  const target = annotation.suggestion?.target_text ?? '';
  const alternatives = annotation.alternatives?.length ? annotation.alternatives : annotation.suggestion?.replacement_text ? [annotation.suggestion.replacement_text] : [];
  // null = the newest wording; a number = the author picked an earlier one.
  const [pick, setPick] = useState<number | null>(null);
  useEffect(() => setPick(null), [alternatives.length]);
  const chosenIdx = pick ?? alternatives.length - 1;
  const suggested = alternatives[chosenIdx] ?? annotation.suggestion?.replacement_text ?? '';
  const delta = draft !== null ? draft.length - target.length : 0;

  const quote = annotation.evidence_quote || target;
  const canReveal = Boolean(onReveal && quote.trim());

  return (
    <li
      className={`px-4 py-3 transition-colors ${
        revealed ? 'bg-amber-50/60 dark:bg-amber-950/20' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs">
            <SeverityBadge severity={annotation.severity} />
            {annotation.chapter_number != null && (
              <span className="text-gray-400">ch {annotation.chapter_number}</span>
            )}
          </div>
          <p className="mt-1 text-sm text-gray-800 dark:text-gray-200">{annotation.message}</p>
          {/* The quote IS the link. A suggested sentence cannot be judged on its own — the question
              is whether it still joins up with the sentences on either side — and those are in the
              editor pane, not here. Clicking takes you to them. */}
          {annotation.evidence_quote && (
            <blockquote
              onClick={canReveal ? onReveal : undefined}
              onKeyDown={
                canReveal
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onReveal?.();
                      }
                    }
                  : undefined
              }
              role={canReveal ? 'button' : undefined}
              tabIndex={canReveal ? 0 : undefined}
              title={canReveal ? 'Show this passage in the manuscript' : undefined}
              className={`mt-2 whitespace-pre-line border-l-2 pl-3 text-xs italic text-gray-600 dark:text-gray-400 ${
                canReveal
                  ? 'cursor-pointer rounded-r border-brand-400 hover:bg-brand-50/60 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:border-brand-600 dark:hover:bg-brand-950/30'
                  : 'border-gray-300 dark:border-gray-600'
              }`}
            >
              {annotation.evidence_quote}
            </blockquote>
          )}
          {canReveal && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
              <button
                onClick={onReveal}
                className="rounded border border-gray-300 px-2 py-0.5 text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-800"
              >
                {revealed ? 'Show again' : 'Show in manuscript'}
              </button>
              {onPlay && (
                <button
                  onClick={onPlay}
                  className="rounded border border-amber-400 px-2 py-0.5 text-amber-800 hover:bg-amber-50 dark:border-amber-600 dark:text-amber-300 dark:hover:bg-amber-950"
                >
                  Play from here
                </button>
              )}
              {/* The three outcomes are said plainly. "Approximate" is the one that matters: the
                  chapter has been edited since the report was written, so the suggestion may be
                  answering a sentence that no longer exists. */}
              {revealed === 'approximate' && (
                <span className="text-amber-700 dark:text-amber-400">
                  only the opening matched — this passage has changed since the report was written
                </span>
              )}
              {revealed === 'missing' && (
                <span className="text-red-600 dark:text-red-400">
                  not found in the current text — re-run the Q/A check for this chapter
                </span>
              )}
            </div>
          )}
          {annotation.suggestion?.action === 'replace' && annotation.suggestion.replacement_text && (
            <div className="mt-2 rounded bg-green-50 px-2 py-1 text-xs text-green-800 dark:bg-green-900/30 dark:text-green-300">
              {alternatives.length > 1 && (
                <div className="mb-1 flex flex-wrap items-center gap-1" data-testid="alternatives">
                  <span className="text-[11px]">Wording:</span>
                  {alternatives.map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setPick(i)}
                      className={`rounded px-1.5 py-0.5 text-[11px] ${i === chosenIdx ? 'bg-green-700 text-white' : 'bg-green-100 text-green-900 dark:bg-green-900/40 dark:text-green-200'}`}
                    >
                      Option {i + 1}
                    </button>
                  ))}
                </div>
              )}
              Suggested replacement: <span className="whitespace-pre-line font-mono">{suggested}</span>
              {typeof annotation.suggestion.delta_chars === 'number' && annotation.suggestion.delta_chars !== 0 && (
                // Say what accepting costs. Every automated repair this engine tried failed by
                // silently removing prose — whole-chapter rewrites came back at 48-80% of the
                // original — so a suggestion that deletes most of a passage must say so before it
                // is accepted, not after.
                <span
                  className={`ml-2 whitespace-nowrap rounded px-1.5 py-0.5 font-medium ${
                    annotation.suggestion.delta_chars < -200
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                      : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'
                  }`}
                  title="Change in length if you accept this suggestion"
                >
                  {annotation.suggestion.delta_chars > 0 ? '+' : '−'}
                  {Math.abs(annotation.suggestion.delta_chars).toLocaleString()} characters
                </span>
              )}
              {/* Every suggestion is written by a model; say so, and say what gives it away. */}
              <AiWrittenFlag
                text={annotation.suggestion.replacement_text}
                onHumanize={onHumanize && target ? () => onHumanize(annotation.suggestion!.replacement_text!, target) : undefined}
              />
            </div>
          )}
          {/* Edit the fix before taking it. What replaces the passage is whatever is in this box —
              the model's wording, the author's, or the model's with one word changed. */}
          {canApply && draft !== null && (
            <div className="mt-2 space-y-1.5 rounded border border-brand-200 bg-brand-50/40 p-2 dark:border-brand-800 dark:bg-brand-950/20">
              <p className="text-[11px] font-medium text-brand-700 dark:text-brand-300">
                This text will replace the quoted passage exactly.
              </p>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={Math.min(10, Math.max(2, Math.ceil(draft.length / 70)))}
                className="block w-full rounded border border-gray-300 px-2 py-1 text-xs shadow-sm focus:border-brand-500 focus:outline-none dark:border-gray-700 dark:bg-gray-800 dark:text-white"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => onApply(draft)}
                  disabled={applyPending || !draft.trim()}
                  className="rounded bg-brand-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  {applyPending ? 'Applying…' : 'Apply my version'}
                </button>
                <button
                  onClick={() => setDraft(null)}
                  className="rounded border border-gray-300 px-2 py-1 text-[11px] text-gray-600 dark:border-gray-600 dark:text-gray-400"
                >
                  Cancel
                </button>
                {suggested && draft !== suggested && (
                  <button
                    onClick={() => setDraft(suggested)}
                    className="text-[11px] text-gray-500 underline hover:text-gray-700 dark:text-gray-400"
                  >
                    reset to suggestion
                  </button>
                )}
                <span className="text-[11px] text-gray-500 dark:text-gray-400">
                  {delta === 0 ? 'same length' : `${delta > 0 ? '+' : '−'}${Math.abs(delta)} characters`}
                </span>
              </div>
            </div>
          )}
          {applyError && (
            <p className="mt-1 text-xs text-red-500">{applyError}</p>
          )}
          {suggestError && <p className="mt-1 text-xs text-red-500">{suggestError}</p>}
        </div>
        <div className="flex shrink-0 flex-col gap-1.5">
          {canApply && draft === null && (
            <>
              <button
                onClick={() => onApply(alternatives.length > 1 && chosenIdx !== alternatives.length - 1 ? suggested : undefined)}
                disabled={applyPending}
                className="rounded-lg bg-brand-600 px-3 py-1 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {applyPending ? 'Applying…' : 'Apply Fix'}
              </button>
              <button
                onClick={() => {
                  setDraft(suggested || target);
                  // Reveal on the way in. Rewriting a sentence is the moment you most need to see
                  // the two it sits between, so opening the box without scrolling there would make
                  // the author do the lookup by hand anyway.
                  onReveal?.();
                }}
                className="rounded-lg border border-brand-300 px-3 py-1 text-xs text-brand-700 hover:bg-brand-50 dark:border-brand-700 dark:text-brand-300 dark:hover:bg-brand-950/40"
              >
                Edit first
              </button>
            </>
          )}
          {/* A finding with no wording of its own: ask the engine to write a replacement for this
              passage. It then shows as the suggested replacement, with Apply Fix, Edit first and
              Open in Humanizer. */}
          {onSuggest && !annotation.suggestion?.replacement_text && (
            <button
              onClick={() => onSuggest()}
              disabled={suggestPending}
              className="rounded-lg bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50"
            >
              {suggestPending ? 'Writing…' : 'Suggest a change'}
            </button>
          )}
          {onSuggest && annotation.suggestion?.replacement_text && draft === null && (
            <button
              onClick={() => onSuggest(true)}
              disabled={suggestPending}
              className="rounded-lg border border-violet-300 px-3 py-1 text-xs text-violet-700 hover:bg-violet-50 disabled:opacity-50 dark:border-violet-700 dark:text-violet-300 dark:hover:bg-violet-950/40"
              title="Write a different rewrite of the same passage; earlier wordings stay available"
            >
              {suggestPending ? 'Writing…' : 'Suggest another'}
            </button>
          )}
          <button
            onClick={onDismiss}
            disabled={dismissPending}
            title="Keep the passage as it is and clear this finding"
            className="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            {dismissPending ? '…' : 'Leave alone'}
          </button>
        </div>
      </div>
    </li>
  );
}

function AiWrittenFlag({ text, onHumanize }: { text: string; onHumanize?: () => void }) {
  const tells = aiTells(text);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-gray-700 dark:text-gray-300" data-testid="ai-written-flag">
      <span className="rounded bg-violet-100 px-1.5 py-0.5 font-medium text-violet-800 dark:bg-violet-900/40 dark:text-violet-200">
        AI-written
      </span>
      {tells.length ? (
        <span className="text-amber-800 dark:text-amber-300" title={tells.flatMap((t) => t.examples).join('\n')}>
          reads as machine-written: {summarizeTells(tells)}
        </span>
      ) : (
        <span className="text-gray-500 dark:text-gray-400">no common tells found</span>
      )}
      {onHumanize ? (
        <button
          onClick={onHumanize}
          className="rounded border border-violet-300 px-2 py-0.5 text-violet-700 hover:bg-violet-50 dark:border-violet-700 dark:text-violet-300 dark:hover:bg-violet-950/30"
        >
          Open in Humanizer
        </button>
      ) : null}
    </div>
  );
}

function SeverityBadge({ severity }: { severity: Severity }) {
  const map: Record<Severity, string> = {
    high: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300',
    medium: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900 dark:text-yellow-300',
    low: 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300',
    info: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400',
  };
  return (
    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${map[severity]}`}>
      {severity}
    </span>
  );
}
