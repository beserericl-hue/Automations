/**
 * Cover designer — the front cover and the full wrap, drawn by the app (no AI imagery), for the
 * format of the publisher the book is going to.
 *
 * Two files per format: the front cover on its own, and back + spine + front with bleed, the spine
 * from the real page count and the ISBN barcode where the printer wants it. Amazon and other
 * publishers question AI-generated art, so the picture is built from geometry.
 */

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, type ApiEnvelope } from '../../lib/api';

type Format = 'paperback' | 'hardcover' | 'ebook';

/** Named by where the file goes, because that is how an author thinks about it. */
const TARGETS: { format: Format; label: string; hint: string }[] = [
  { format: 'paperback', label: 'Amazon KDP paperback', hint: 'Back, spine and front with 0.125″ bleed, as one PDF.' },
  { format: 'ebook', label: 'Amazon Kindle ebook', hint: 'Front only, 1600 × 2560. No spine, no barcode.' },
  { format: 'hardcover', label: 'RPI Print hardcover (case wrap)', hint: 'Sized from the printer’s own template at this page count.' },
];

export interface DesignChoice {
  emblem?: string;
  palette?: string;
  accent?: string;
  variant?: number;
  direction?: string;
  spine_pct?: number;
}

const EMBLEMS: [string, string][] = [
  ['mound', 'Burial mound under the sun'],
  ['vessel', 'Clay vessel with a woven band'],
  ['point', 'Stone projectile point'],
  ['strata', 'Dig site: layers with a buried vessel'],
  ['columns', 'Columns (ancient world)'],
  ['hourglass', 'Hourglass (time)'],
  ['skyline', 'Ruined skyline'],
  ['mountain', 'Mountain and moon'],
  ['ring', 'Rings (signal, network)'],
  ['celestial', 'Crescent and star'],
];

const SCHEMES: [string, string][] = [
  ['gold', 'Gold on dark brown'],
  ['clay', 'Terracotta clay'],
  ['ochre', 'Ochre and earth'],
  ['bone', 'Bone on charcoal'],
  ['forest', 'Forest green'],
  ['river', 'River teal'],
  ['dusk', 'Dusk violet'],
  ['steel', 'Steel blue'],
  ['crimson', 'Crimson'],
];

interface Result {
  format: Format;
  volume: number;
  front: { url: string; width_px: number; height_px: number };
  wrap: { url: string; width_in: number; height_in: number; spine_in: number; dpi: number; spine_has_text: boolean } | null;
  page_count: number | null;
  isbn: string | null;
  notes: string[];
  design?: { emblem_label: string; scheme_label: string };
  created_at?: string;
  /** The file to upload to KDP, in the format it takes. */
  upload?: { url: string; kind: 'pdf' | 'jpg' } | null;
  /** The book or the design has changed since it was drawn. */
  outdated?: boolean;
}

interface Props {
  projectId: string;
  books: { index: number; title: string }[];
  isbns: Record<string, string>;
  isbnsHardcover: Record<string, string>;
  designedInExports: boolean;
  look: 'simple' | 'rich';
  design?: DesignChoice;
  saving: boolean;
  onSave: (patch: { isbns?: Record<string, string>; isbns_hardcover?: Record<string, string>; cover_style?: 'art' | 'designed'; cover_look?: 'simple' | 'rich'; cover_design?: DesignChoice }) => void;
}

export default function CoverDesigner({ projectId, books, isbns, isbnsHardcover, designedInExports, look: savedLook, design: savedDesign, saving, onSave }: Props) {
  const [format, setFormat] = useState<Format>('paperback');
  const [volume, setVolume] = useState(books[0]?.index ?? 1);
  const [isbnDraft, setIsbnDraft] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const [look, setLook] = useState<'simple' | 'rich'>(savedLook);
  const [emblem, setEmblem] = useState(savedDesign?.emblem ?? 'auto');
  const [palette, setPalette] = useState(savedDesign?.accent ? 'custom' : savedDesign?.palette ?? 'auto');
  const [accent, setAccent] = useState(savedDesign?.accent || '#d9b873');
  const [direction, setDirection] = useState(savedDesign?.direction ?? '');
  const [variant, setVariant] = useState(savedDesign?.variant ?? 0);
  const [spinePct, setSpinePct] = useState(savedDesign?.spine_pct ?? 55);

  /** The author's direction, as the server takes it. Left-out fields are chosen from the book. */
  const choice = (v: number): DesignChoice => ({
    ...(emblem !== 'auto' ? { emblem } : {}),
    ...(palette === 'custom' ? { accent } : palette !== 'auto' ? { palette } : {}),
    ...(direction.trim() ? { direction: direction.trim() } : {}),
    variant: v,
    spine_pct: spinePct,
  });

  const target = TARGETS.find((t) => t.format === format)!;
  const print = format !== 'ebook';
  const savedIsbn = (format === 'hardcover' ? isbnsHardcover : isbns)[String(volume)] ?? '';
  const isbnValue = isbnDraft ?? savedIsbn;

  // The last cover designed for this format and book lives on the server, so a reload shows it.
  const saved = useQuery({
    queryKey: ['cover-design', projectId, format, volume],
    queryFn: async () => (await apiFetch<ApiEnvelope<Result | null>>(`/api/publishing/project/${projectId}/cover-design?format=${format}&volume=${volume}`)).data ?? null,
    staleTime: 30 * 60 * 1000, // the links last an hour
  });
  const result = saved.data?.front ? saved.data : null;

  const generate = useMutation({
    // Null draws the design already saved; a number, the one set on this screen.
    mutationFn: async (v: number | null) => (await apiFetch<ApiEnvelope<Result>>(`/api/publishing/project/${projectId}/cover-design`, {
      method: 'POST',
      body: JSON.stringify(v === null ? { format, volume } : { format, volume, look, ...choice(v) }),
    })).data!,
    onSuccess: async (r) => {
      const key = ['cover-design', projectId, r.format, r.volume];
      // A lookup sent before this finished would put the older cover back.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, r);
    },
  });

  // The cover in use is always on the screen: drawn by itself when it never was, and again when the
  // book has changed since. Once per answer from the server, so a failure is shown and not repeated.
  const drawnFor = useRef('');
  const needsDrawing = designedInExports && saved.isSuccess && !saved.isFetching && (!saved.data?.front || Boolean(saved.data.outdated));
  const answer = `${format}-${volume}-${saved.dataUpdatedAt}`;
  const { mutate: draw, isPending: isDrawing } = generate;
  useEffect(() => {
    if (!needsDrawing || isDrawing || saving || drawnFor.current === answer) return;
    drawnFor.current = answer;
    draw(null);
  }, [needsDrawing, isDrawing, saving, answer, draw]);
  const drawing = designedInExports && isDrawing;

  /** Draw with the current direction, and remember it so the KDP package and printed copies match. */
  const run = (v: number) => {
    setVariant(v);
    saveIsbn();
    onSave({ cover_design: choice(v) });
    generate.mutate(v);
  };

  const saveIsbn = () => {
    if (isbnDraft === null || isbnDraft === savedIsbn) return;
    onSave(format === 'hardcover' ? { isbns_hardcover: { [String(volume)]: isbnDraft } } : { isbns: { [String(volume)]: isbnDraft } });
    setIsbnDraft(null);
  };

  const sel = 'rounded border border-gray-300 bg-white px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800';
  return (
    <div className="space-y-3" data-testid="cover-designer">
      {drawing && (
        <p role="status" className="rounded bg-gray-100 px-3 py-2 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-200">
          {result ? 'The book has changed since this cover was drawn. Updating it…' : 'Drawing your cover at the book’s real page count. This takes a moment…'}
        </p>
      )}
      {result && (
        <div className="space-y-3" data-testid="cover-design-result">
          <div className="flex flex-wrap items-start gap-4">
            <figure className="w-48">
              <img src={result.front.url} alt="Front cover" className="w-full rounded border border-gray-300 dark:border-gray-600" />
              <figcaption className="mt-1 text-[11px] text-gray-500">
                Front cover only · {result.front.width_px}×{result.front.height_px}px ·{' '}
                <a className="text-brand-600 underline" href={result.front.url} download>download</a>
              </figcaption>
            </figure>
            {result.wrap && (
              <figure className="min-w-[16rem] flex-1">
                <img src={result.wrap.url} alt="Full wrap: back, spine and front" className="w-full rounded border border-gray-300 dark:border-gray-600" />
                <figcaption className="mt-1 text-[11px] text-gray-500">
                  Front, spine and back · {result.wrap.width_in.toFixed(3)}″ × {result.wrap.height_in.toFixed(3)}″ at {result.wrap.dpi}dpi ·
                  spine {result.wrap.spine_in.toFixed(3)}″ ({result.page_count} pages) ·{' '}
                  <a className="text-brand-600 underline" href={result.wrap.url} download>download</a>
                </figcaption>
              </figure>
            )}
          </div>
          {result.upload && !result.outdated && !generate.isPending && (
            <p className="flex flex-wrap items-center gap-3 text-xs text-gray-600 dark:text-gray-300">
              <a
                data-testid="cover-kdp-file"
                href={result.upload.url}
                className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
              >
                {result.upload.kind === 'pdf' ? 'Download the KDP cover (PDF)' : 'Download the Kindle cover (JPEG)'}
              </a>
              {result.upload.kind === 'pdf'
                ? 'Back, spine and front on one page, with the bleed KDP asks for. Upload this file as the paperback cover.'
                : 'Front only. Upload this file as the Kindle cover.'}
            </p>
          )}
          {designedInExports ? (
            <p className="rounded bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300" data-testid="cover-in-use">
              In use. This design (the one you chose above, drawn again for each file) goes in the KDP package, the Kindle ebook, printed copies and the book’s page.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" data-testid="cover-not-in-use">
              <span>Not in use yet: the book still goes out with the picture from the Art gallery.</span>
              <button type="button" disabled={saving} onClick={() => onSave({ cover_style: 'designed' })} className="rounded bg-brand-600 px-3 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-50">
                Use this cover for the book
              </button>
            </div>
          )}
          {result.notes.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-700 dark:text-amber-300">
              {result.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
        </div>
      )}
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Drawn by the app from your title and genre, not generated by AI, so there is nothing to disclose to the publisher.
        Choose where the book is going; each destination gets its own size.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs">
          <span className="mb-0.5 block font-medium">Publisher / format</span>
          <select className={sel} value={format} onChange={(e) => { setFormat(e.target.value as Format); setIsbnDraft(null); }}>
            {TARGETS.map((t) => <option key={t.format} value={t.format}>{t.label}</option>)}
          </select>
        </label>
        <label className="text-xs">
          <span className="mb-0.5 block font-medium">Design</span>
          <select
            className={sel}
            value={look}
            onChange={(e) => {
              const v = e.target.value as 'simple' | 'rich';
              setLook(v);
             
              onSave({ cover_look: v });
            }}
          >
            <option value="simple">Simple: clean line art</option>
            <option value="rich">Richer: ornate frame, rays, flourishes</option>
          </select>
        </label>
        {books.length > 1 && (
          <label className="text-xs">
            <span className="mb-0.5 block font-medium">Book</span>
            <select className={sel} value={volume} onChange={(e) => { setVolume(Number(e.target.value)); setIsbnDraft(null); }}>
              {books.map((b) => <option key={b.index} value={b.index}>{b.title || `Book ${b.index}`}</option>)}
            </select>
          </label>
        )}
        {print && (
          <label className="text-xs">
            <span className="mb-0.5 block font-medium">ISBN-13 for this format</span>
            <input
              className={`${sel} w-48`}
              value={isbnValue}
              placeholder="978-…  (blank: KDP assigns one)"
              onChange={(e) => setIsbnDraft(e.target.value)}
              onBlur={saveIsbn}
            />
          </label>
        )}
        <button
          type="button"
          onClick={() => run(variant)}
          disabled={generate.isPending || saving}
          className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {generate.isPending ? 'Designing…' : result ? 'Redesign' : 'Design cover'}
        </button>
      </div>
      <div className="flex flex-wrap items-end gap-3" data-testid="cover-direction">
        <label className="text-xs">
          <span className="mb-0.5 block font-medium">Emblem</span>
          <select className={sel} value={emblem} onChange={(e) => { setEmblem(e.target.value); }}>
            <option value="auto">Choose from the book’s description</option>
            {EMBLEMS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label className="text-xs">
          <span className="mb-0.5 block font-medium">Colors</span>
          <select className={sel} value={palette} onChange={(e) => { setPalette(e.target.value); }}>
            <option value="auto">Automatic</option>
            {SCHEMES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            <option value="custom">Pick my own…</option>
          </select>
        </label>
        {palette === 'custom' && (
          <label className="text-xs">
            <span className="mb-0.5 block font-medium">Accent color</span>
            <input type="color" aria-label="Accent color" className="h-8 w-14 cursor-pointer rounded border border-gray-300 dark:border-gray-600" value={accent} onChange={(e) => setAccent(e.target.value)} />
          </label>
        )}
        <label className="min-w-[14rem] flex-1 text-xs">
          <span className="mb-0.5 block font-medium">Direction (optional)</span>
          <input
            className={`${sel} w-full`}
            value={direction}
            maxLength={300}
            placeholder="e.g. a clay pot, deep green, nothing military"
            onChange={(e) => setDirection(e.target.value)}
          />
        </label>
        {print && (
          <label className="text-xs">
            <span className="mb-0.5 block font-medium">Spine type size: {spinePct}%</span>
            <input type="range" aria-label="Spine type size" min={25} max={90} step={5} value={spinePct} onChange={(e) => setSpinePct(Number(e.target.value))} />
          </label>
        )}
        <button
          type="button"
          onClick={() => run(variant + 1)}
          disabled={generate.isPending || saving}
          className="rounded-lg border border-brand-600 px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50 disabled:opacity-50 dark:text-brand-300 dark:hover:bg-gray-800"
          title="A different fitting idea. With the emblem on automatic, this tries the next-best match for your book."
        >
          Redo with a new idea
        </button>
      </div>
      <p className="text-[11px] text-gray-500">{target.hint}</p>
      {result?.design && (
        <p className="text-[11px] text-gray-500" data-testid="cover-design-chosen">
          Drawn: {result.design.emblem_label} · {result.design.scheme_label}
          {result.created_at ? ` · saved ${new Date(result.created_at).toLocaleString()}` : ''}
        </p>
      )}
      {generate.isError && <p className="text-xs text-red-500">{(generate.error as Error).message}</p>}
    </div>
  );
}
