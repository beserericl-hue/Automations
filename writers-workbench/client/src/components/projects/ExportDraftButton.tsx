/**
 * Export Draft: a hard copy of the outline or of the whole manuscript, as a Word document.
 *
 * Not a publishing export. The outline draft has the premise, characters, every chapter and every
 * chapter's outline. The outline-bible draft is the same with the story bible after it, in one file.
 * The manuscript draft lists the chapter titles, then every chapter in full,
 * whatever its status.
 */
import { useState } from 'react';
import type { SeriesBook } from '../publishing/SeriesPanel';
import { supabase } from '../../config/supabase';
import { useToast } from '../../contexts/ToastContext';

export type DraftPart = 'outline' | 'outline-bible' | 'manuscript';

const PARTS: Record<DraftPart, { what: string; label: string; title: string }> = {
  outline: { what: 'outline', label: 'Export Draft', title: 'Download the complete outline and every chapter outline as a Word document' },
  'outline-bible': {
    what: 'outline and story bible',
    label: 'Export Outline + Story Bible',
    title: 'Download the complete outline and the whole story bible together in one Word document',
  },
  manuscript: { what: 'manuscript', label: 'Export Draft', title: 'Download the chapter titles and the complete manuscript as a Word document' },
};

/** The file name the server sent, or a fallback. */
function fileNameOf(disposition: string | null, fallback: string): string {
  const m = /filename="?([^";]+)"?/i.exec(disposition ?? '');
  return m ? m[1] : fallback;
}

export default function ExportDraftButton({ projectId, part, books = [] }: { projectId: string; part: DraftPart; books?: SeriesBook[] }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const { what, label: idleLabel, title } = PARTS[part];

  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);

  /** Build and download one Word file. `book` limits the manuscript to that one book of the series. */
  const fetchOne = async (book?: number) => {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    const res = await fetch(`/api/export/project/${projectId}/draft/${part}${book ? `?books=${book}` : ''}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } | string };
      throw new Error(typeof body.error === 'string' ? body.error : body.error?.message || 'Could not build the draft');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileNameOf(res.headers.get('Content-Disposition'), `${part}${book ? `_book${book}` : ''}_draft.docx`);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  /** Whole outline or manuscript is one file; every chosen book is its own file, one after another. */
  const run = async (only: number[] = []) => {
    setBusy(true);
    setOpen(false);
    try {
      if (!only.length) {
        await fetchOne();
        addToast(`The ${what} draft is downloading as a Word document.`, 'success');
      } else {
        for (const book of only) await fetchOne(book);
        addToast(
          only.length === 1
            ? `Book ${only[0]} is downloading as a Word document.`
            : `${only.length} Word documents are downloading, one per book (${only.join(', ')}). If your browser asks, allow multiple downloads.`,
          'success',
        );
      }
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Could not build the draft', 'error');
    } finally {
      setBusy(false);
    }
  };

  const label = busy ? 'Building the document…' : idleLabel;
  const btn =
    'rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800';

  // Outline (with or without the bible), or a manuscript that is a single book: one button.
  if (part !== 'manuscript' || books.length < 2) {
    return (
      <button
        type="button"
        data-testid={`export-draft-${part}`}
        onClick={() => run()}
        disabled={busy}
        title={title}
        className={btn}
      >
        {label}
      </button>
    );
  }

  // A series: the whole manuscript, one book, or any set of books.
  const toggle = (i: number) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i].sort((a, b) => a - b)));
  return (
    <div className="relative">
      <button type="button" data-testid="export-draft-manuscript" onClick={() => setOpen((o) => !o)} disabled={busy} aria-expanded={open} className={btn}>
        {label} ▾
      </button>
      {open && (
        <div
          data-testid="export-draft-menu"
          className="absolute right-0 z-20 mt-1 w-96 rounded-lg border border-gray-200 bg-white p-3 text-sm shadow-lg dark:border-gray-700 dark:bg-gray-900"
        >
          <button
            type="button"
            data-testid="export-draft-all"
            onClick={() => run()}
            className="w-full rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700 dark:bg-gray-100 dark:text-gray-900"
          >
            Whole manuscript (all {books.length} books)
          </button>
          <p className="mt-3 text-xs font-medium text-gray-500 dark:text-gray-400">Or pick books. Each book downloads as its own Word file.</p>
          <ul className="mt-1 max-h-72 space-y-1 overflow-y-auto">
            {books.map((b) => (
              <li key={b.index} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-gray-50 dark:hover:bg-gray-800">
                <input
                  type="checkbox"
                  id={`draft-book-${b.index}`}
                  data-testid={`export-draft-book-${b.index}`}
                  checked={picked.includes(b.index)}
                  onChange={() => toggle(b.index)}
                />
                <label htmlFor={`draft-book-${b.index}`} className="min-w-0 flex-1 cursor-pointer text-xs text-gray-700 dark:text-gray-300">
                  <span className="font-medium">Book {b.index}</span>
                  {b.title ? `: ${b.title}` : ''}
                  <span className="block text-gray-500 dark:text-gray-400">
                    Chapters {b.first_chapter}–{b.last_chapter}
                  </span>
                </label>
                <button
                  type="button"
                  data-testid={`export-draft-only-${b.index}`}
                  onClick={() => run([b.index])}
                  className="whitespace-nowrap rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
                >
                  Export this book
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex items-center justify-between gap-2">
            <button type="button" className="text-xs text-gray-500 underline" onClick={() => setPicked(picked.length === books.length ? [] : books.map((b) => b.index))}>
              {picked.length === books.length ? 'Clear' : 'Select all'}
            </button>
            <button
              type="button"
              data-testid="export-draft-selected"
              disabled={!picked.length}
              onClick={() => run(picked)}
              className="rounded-md border border-gray-300 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
            >
              {picked.length ? `Export ${picked.length} book${picked.length === 1 ? '' : 's'} (${picked.length} file${picked.length === 1 ? '' : 's'})` : 'Export selected books'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
