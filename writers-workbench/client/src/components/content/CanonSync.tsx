/**
 * "The manuscript is right, the outline is wrong."
 *
 * After an editor's revision is imported, the chapter is the source of truth. A review finding such
 * as "the beat names Maka-Roan but the chapter uses Yaowana" is the outline and story bible lagging
 * behind it, and the fix is to change them, not the chapter. This reads the chapter against its
 * outline entry and the story bible, lists what would change (each with the wording it replaces),
 * and writes only the changes the author leaves ticked.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch, type ApiEnvelope } from '../../lib/api';

interface Change { from: string; to: string }
interface Proposal {
  summary: string;
  outline: { title?: Change; beat?: Change; pov_character?: Change; reason: string } | null;
  characters: { name: string; new_name?: string; description?: Change; reason: string }[];
  bible: { id?: string; action: 'update' | 'add'; entry_type: string; name: string; new_name?: string; description?: Change; reason: string }[];
  skipped: string[];
}

/** A finding that says the outline and the chapter disagree. */
export function isOutlineMismatch(message: string): boolean {
  return /^follows the outline/i.test(message.trim());
}

function Diff({ label, c }: { label: string; c: Change }) {
  return (
    <div className="mt-1 text-[11px]">
      <div className="font-medium text-gray-600 dark:text-gray-300">{label}</div>
      {c.from && <div className="rounded bg-red-50 px-1.5 py-0.5 text-red-800 line-through decoration-red-300 dark:bg-red-950/30 dark:text-red-300">{c.from}</div>}
      <div className="mt-0.5 rounded bg-green-50 px-1.5 py-0.5 text-green-900 dark:bg-green-950/30 dark:text-green-200">{c.to}</div>
    </div>
  );
}

export default function CanonSync({ contentId, finding, onDone }: { contentId: string; finding: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [empty, setEmpty] = useState(false);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<string | null>(null);

  const preview = useMutation({
    mutationFn: async () =>
      (await apiFetch<ApiEnvelope<{ proposal: Proposal; empty: boolean }>>(`/api/content/${contentId}/canon-sync/preview`, {
        method: 'POST',
        body: JSON.stringify({ finding }),
      })).data!,
    onSuccess: (d) => {
      setProposal(d.proposal);
      setEmpty(d.empty);
      setSkip(new Set());
    },
  });

  const apply = useMutation({
    mutationFn: async (p: Proposal) =>
      (await apiFetch<ApiEnvelope<{ outline_changed: boolean; bible_written: number }>>(`/api/content/${contentId}/canon-sync/apply`, {
        method: 'POST',
        body: JSON.stringify({ proposal: p }),
      })).data!,
    onSuccess: (d) => {
      setDone(`${d.outline_changed ? 'Outline updated' : 'Outline unchanged'}; ${d.bible_written} story bible ${d.bible_written === 1 ? 'entry' : 'entries'} written.`);
      setProposal(null);
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey.some((k) => typeof k === 'string' && /outline|bible|project/i.test(k)) });
      onDone();
    },
  });

  const toggle = (key: string) => {
    const next = new Set(skip);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSkip(next);
  };

  /** The ticked changes, in the plain form the apply route takes. */
  const chosen = (p: Proposal) => ({
    summary: p.summary,
    outline: skip.has('outline') || !p.outline ? null : {
      title: p.outline.title?.to, beat: p.outline.beat?.to, pov_character: p.outline.pov_character?.to, reason: p.outline.reason,
    },
    characters: p.characters.filter((_, i) => !skip.has(`c${i}`)).map((c) => ({ name: c.name, new_name: c.new_name, description: c.description?.to, reason: c.reason })),
    bible: p.bible.filter((_, i) => !skip.has(`b${i}`)).map((b) => ({
      action: b.action, entry_type: b.entry_type, name: b.name, new_name: b.new_name, description: b.description?.to, reason: b.reason,
    })),
  });

  if (done) {
    return (
      <p className="mt-1 text-xs text-green-700 dark:text-green-400" data-testid="canon-sync-done">
        {done}{' '}
        <button type="button" className="underline" onClick={() => { setDone(null); setProposal(null); }}>Check again</button>
      </p>
    );
  }

  if (!proposal) {
    return (
      <div className="mt-2">
        <button
          type="button"
          onClick={() => preview.mutate()}
          disabled={preview.isPending}
          className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          title="The manuscript is the source of truth: read this chapter and correct the outline and story bible to match it"
        >
          {preview.isPending ? 'Reading the chapter…' : 'Update outline & story bible to match this chapter'}
        </button>
        {preview.isError && <p className="mt-1 text-xs text-red-500">{(preview.error as Error).message}</p>}
      </div>
    );
  }

  const nothing = empty;
  return (
    <div className="mt-2 rounded-lg border border-emerald-300 bg-emerald-50/50 p-2 dark:border-emerald-800 dark:bg-emerald-950/20" data-testid="canon-sync-preview">
      <p className="text-xs font-medium text-gray-800 dark:text-gray-200">
        {nothing ? 'Nothing to change: the outline and story bible already match this chapter.' : 'Untick anything you do not want changed, then confirm.'}
      </p>
      {proposal.summary && !nothing && <p className="mt-0.5 text-[11px] text-gray-600 dark:text-gray-400">{proposal.summary}</p>}

      {proposal.outline && (
        <label className="mt-2 block text-xs">
          <input type="checkbox" className="mr-1.5" checked={!skip.has('outline')} onChange={() => toggle('outline')} />
          <span className="font-semibold">This chapter&apos;s outline entry</span>
          {proposal.outline.pov_character && <Diff label="Point of view" c={proposal.outline.pov_character} />}
          {proposal.outline.title && <Diff label="Title" c={proposal.outline.title} />}
          {proposal.outline.beat && <Diff label="Beat" c={proposal.outline.beat} />}
        </label>
      )}
      {proposal.characters.map((c, i) => (
        <label key={`c${i}`} className="mt-2 block text-xs">
          <input type="checkbox" className="mr-1.5" checked={!skip.has(`c${i}`)} onChange={() => toggle(`c${i}`)} />
          <span className="font-semibold">Outline cast: {c.name}{c.new_name ? ` → ${c.new_name}` : ''}</span>
          {c.description && <Diff label="Description" c={c.description} />}
        </label>
      ))}
      {proposal.bible.map((b, i) => (
        <label key={`b${i}`} className="mt-2 block text-xs">
          <input type="checkbox" className="mr-1.5" checked={!skip.has(`b${i}`)} onChange={() => toggle(`b${i}`)} />
          <span className="font-semibold">
            Story bible, {b.action === 'add' ? 'add' : 'update'} {b.entry_type}: {b.name}{b.new_name ? ` → ${b.new_name}` : ''}
          </span>
          {b.description && <Diff label="Description" c={b.description} />}
        </label>
      ))}
      {proposal.skipped.map((s) => (
        <p key={s} className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">{s}</p>
      ))}

      <div className="mt-2 flex items-center gap-2">
        {!nothing && (
          <button
            type="button"
            onClick={() => apply.mutate(chosen(proposal) as unknown as Proposal)}
            disabled={apply.isPending}
            className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {apply.isPending ? 'Saving…' : 'Confirm changes'}
          </button>
        )}
        <button type="button" onClick={() => setProposal(null)} className="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-600 dark:border-gray-600 dark:text-gray-300">
          {nothing ? 'Close' : 'Cancel'}
        </button>
      </div>
      {apply.isError && <p className="mt-1 text-xs text-red-500">{(apply.error as Error).message}</p>}
    </div>
  );
}
