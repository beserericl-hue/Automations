/**
 * The author's note (or acknowledgements) as the pages the book will have, in a large window.
 *
 * The pages come from the server as a PDF made by the same code as the paperback interior, so the
 * type, the trim and the line breaks are the book's, not an imitation in HTML. They are drawn here
 * with pdf.js, loaded only when the window opens, because a PDF in a frame is blocked by the app's
 * security policy and looks different in every browser. It shows the text on the screen, saved or not.
 */

import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../config/supabase';

interface Props {
  projectId: string;
  field: 'authors_note' | 'acknowledgements';
  label: string;
  text: string;
  onClose: () => void;
}

async function fetchPages(projectId: string, field: string, text: string): Promise<ArrayBuffer> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api/publishing/project/${projectId}/matter-preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token}` },
    body: JSON.stringify({ field, text }),
  });
  if (!res.ok) throw new Error('The pages could not be drawn. Try again in a minute.');
  return res.arrayBuffer();
}

export default function PrintedPages({ projectId, field, label, text, onClose }: Props) {
  const pages = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let closed = false;
    let release = () => {};
    void (async () => {
      try {
        const [bytes, pdfjs, worker] = await Promise.all([
          fetchPages(projectId, field, text),
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ]);
        if (closed) return;
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
        release = () => void task.destroy();
        const doc = await task.promise;
        if (closed) return;
        setCount(doc.numPages);
        for (let n = 1; n <= doc.numPages; n += 1) {
          const page = await doc.getPage(n);
          if (closed || !pages.current) return;
          const unit = page.getViewport({ scale: 1 });
          // Drawn at twice the width shown, so the type is sharp on any screen.
          const viewport = page.getViewport({ scale: 1400 / unit.width });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(viewport.width);
          canvas.height = Math.round(viewport.height);
          canvas.className = 'mx-auto mb-6 block w-full max-w-[700px] bg-white shadow-lg';
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', `${label}, page ${n} of ${doc.numPages}`);
          pages.current.appendChild(canvas);
          await page.render({ canvas, viewport }).promise;
        }
      } catch (err) {
        if (!closed) setError(err instanceof Error ? err.message : 'The pages could not be drawn.');
      }
    })();
    const shown = pages.current;
    return () => {
      closed = true;
      release();
      shown?.replaceChildren();
    };
  }, [projectId, field, text, label]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="printed-pages-title"
        data-testid="printed-pages"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-xl dark:bg-gray-900"
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-200 px-4 py-3 dark:border-gray-700">
          <div>
            <h2 id="printed-pages-title" className="text-sm font-semibold text-gray-900 dark:text-white">
              {label}, as printed
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {count ? `${count} page${count === 1 ? '' : 's'}. ` : ''}Page numbers are added when the whole book is built.
            </p>
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            Close
          </button>
        </div>
        <div className="flex-1 overflow-y-auto bg-gray-200 p-6 dark:bg-gray-800">
          {error ? (
            <p role="alert" className="text-center text-sm text-red-700 dark:text-red-300">{error}</p>
          ) : count === null ? (
            <p className="text-center text-sm text-gray-600 dark:text-gray-300">Setting the pages…</p>
          ) : null}
          <div ref={pages} />
        </div>
      </div>
    </div>
  );
}
