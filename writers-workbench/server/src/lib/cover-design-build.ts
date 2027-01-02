/**
 * The two cover files the Publish tab offers for a format: the FRONT cover on its own, and the full
 * WRAP (back, spine, front) with bleed, spine from the real page count, and the ISBN barcode.
 *
 * Both are cut from the same composition, so the front on its own is exactly the front of the wrap.
 * The picture is the designed art (see cover-design.ts), never a generated image.
 */

import { createHash } from 'node:crypto';
import { composeCover, composeCoverWrap, EBOOK_COVER_H, EBOOK_COVER_W, type WrapLayout } from './cover.js';
import { isbn13Digits } from './barcode.js';
import { designedArt, resolveDesign, EMBLEM_LABELS, COLOR_SCHEMES, type DesignChoice, type DesignSpec } from './cover-design.js';
import { buildInterior, plannedVolumes, volumeParts, wrapTitling } from './kdp-package.js';
import { TRIM_SIZES } from './print-pdf.js';
import { validateCoverWrap } from './kdp-validate.js';
import { outsidePdf } from './cover-pdf.js';
import { EDITIONS, RPI_MAX_PAGES, RPI_MIN_PAGES, coverGeometry, rpiPageCount } from './rpi-print.js';
import type { BookSource } from './book-source.js';

export type CoverFormat = 'paperback' | 'hardcover' | 'ebook';

export class CoverDesignError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface DesignedCovers {
  format: CoverFormat;
  front: { buffer: Buffer; mime: string; ext: string; widthPx: number; heightPx: number };
  wrap?: { buffer: Buffer; mime: string; ext: string; widthIn: number; heightIn: number; spineIn: number; spineCarriesText: boolean; dpi: number };
  /** Paperback: the wrap as the one-page PDF KDP takes. It refuses a PNG. */
  printPdf?: Buffer;
  pageCount?: number;
  isbn: string | null;
  /** Things the author should know: no ISBN yet, spine too thin for type, a finding from the check. */
  notes: string[];
  /** What was drawn, so the screen can say it. */
  design: { emblem: string; emblem_label: string; scheme: string; scheme_label: string; accent: string };
}

export type CoverSettingsChoice = DesignChoice & { spine_pct?: number };

/** The same direction always reads the same: blanks dropped, defaults spelled out, keys in one order. */
function normalChoice(c: CoverSettingsChoice | undefined): Record<string, unknown> {
  const o: Record<string, unknown> = { variant: 0, spine_pct: 55 };
  for (const [k, v] of Object.entries(c ?? {})) if (v !== undefined && v !== null && v !== '') o[k] = v;
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Everything a drawn cover depends on, as one short key. A cover kept for the screen carries the key
 * it was drawn with; once the text, the trim, the back-cover copy or the design changes, the keys
 * differ and the kept cover (and above all its spine width) is out of date.
 */
export function coverInputsKey(
  source: BookSource,
  format: CoverFormat,
  volume: number,
  look: 'simple' | 'rich' | undefined,
  choice: CoverSettingsChoice | undefined,
): string {
  const s = source.settings as unknown as Record<string, unknown>;
  const used = ['trim', 'paper', 'body_size', 'publisher', 'isbns', 'isbns_hardcover', 'dedication', 'epigraph', 'epigraph_attribution', 'authors_note', 'acknowledgements'];
  const h = createHash('sha1');
  h.update(
    JSON.stringify([
      format, volume, look ?? 'simple', normalChoice(choice),
      source.title, source.author, source.authorBio, source.genreSlug ?? null, source.series ?? null, source.copy ?? null, source.alsoBy ?? null,
      source.volumes ?? null, source.marketing ?? null, used.map((k) => s[k] ?? null),
    ]),
  );
  for (const c of source.chapters) h.update(JSON.stringify([c.chapter_number, c.title, c.content_text]));
  return h.digest('hex');
}

function describe(d: DesignSpec): DesignedCovers['design'] {
  return {
    emblem: d.emblem,
    emblem_label: EMBLEM_LABELS[d.emblem],
    scheme: d.scheme,
    scheme_label: d.scheme === 'custom' ? 'Custom colour' : d.scheme === 'genre' ? 'Genre colours' : COLOR_SCHEMES[d.scheme]?.label ?? d.scheme,
    accent: d.palette.accent,
  };
}

export async function buildDesignedCovers(
  source: BookSource,
  genreSlug: string | null,
  format: CoverFormat,
  volumeIndex: number,
  look: 'simple' | 'rich' = 'simple',
  choice: DesignChoice & { spine_pct?: number } = {},
): Promise<DesignedCovers> {
  const sharp = ((await import('sharp')) as unknown as {
    default: (b: Buffer) => {
      extract(r: { left: number; top: number; width: number; height: number }): { png(): { toBuffer(): Promise<Buffer> } };
      metadata(): Promise<{ width?: number; height?: number }>;
    };
  }).default;

  const all = source.chapters.filter((c) => String(c.content_text ?? '').trim());
  if (!all.length) throw new CoverDesignError('NO_CHAPTERS', 'This project has no chapters with text yet, so the page count (and so the spine) is unknown.');
  const planned = plannedVolumes(source, all);
  const v = planned.find((p) => p.index === volumeIndex);
  if (!v) throw new CoverDesignError('NO_SUCH_VOLUME', 'That book is not in the current plan.');
  const parts = volumeParts({ ...source }, planned, all, v);
  if (!parts.rows.length) throw new CoverDesignError('NO_CHAPTERS', 'That book has no chapters with text.');

  const first = (source.marketing?.['1'] ?? {}) as { back_cover?: string; blurb?: string };
  const description = `${parts.marketing?.back_cover ?? ''} ${parts.marketing?.blurb ?? ''} ${first.back_cover ?? ''} ${first.blurb ?? ''}`;
  const design: DesignSpec = resolveDesign({ title: source.title, genreSlug, look, text: description, choice });
  const art = await designedArt(design);
  if (!art) throw new CoverDesignError('NO_RENDERER', 'The cover could not be drawn on this server.');
  const titling = wrapTitling(source.title, parts.volume);
  const notes: string[] = [];

  if (format === 'ebook') {
    const jacket = await composeCover({ art, title: titling.title, author: source.author, seriesLine: titling.seriesLine, design });
    if (!jacket) throw new CoverDesignError('COVER_FAILED', 'The cover could not be composed.');
    return {
      format,
      front: { buffer: jacket, mime: 'image/jpeg', ext: 'jpg', widthPx: EBOOK_COVER_W, heightPx: EBOOK_COVER_H },
      isbn: null,
      design: describe(design),
      notes: ['Kindle covers are the front only. Amazon assigns the ebook its own identifier, so there is no barcode.'],
    };
  }

  const hard = format === 'hardcover';
  const edition = EDITIONS.hardcover_wrap;
  const trimName = hard ? edition.trim : TRIM_SIZES[source.settings.trim] ? source.settings.trim : '6x9';
  if (hard && source.settings.trim !== edition.trim) {
    throw new CoverDesignError('TRIM_NOT_OFFERED', `The hardcover is ${edition.trim}″; this book is set to ${source.settings.trim}″. Change the trim size first.`);
  }
  const trim = TRIM_SIZES[trimName];
  const interior = await buildInterior({
    title: source.title,
    author: source.author,
    chapters: parts.printChapters,
    matter: parts.matter,
    trim: trimName,
    bodySize: source.settings.body_size,
    bleedIn: hard ? edition.interiorBleedIn : undefined,
  });
  // The printer pads an odd page count; the spine is measured on the padded count.
  const pageCount = hard ? rpiPageCount(interior.pageCount) : interior.pageCount;
  if (hard && (pageCount < RPI_MIN_PAGES || pageCount > RPI_MAX_PAGES)) {
    throw new CoverDesignError('PAGE_COUNT', `This book is ${interior.pageCount} pages; the hardcover is made for ${RPI_MIN_PAGES}–${RPI_MAX_PAGES}.`);
  }
  let layout: WrapLayout | undefined;
  if (hard) {
    try {
      layout = await coverGeometry(edition, interior.pageCount);
    } catch {
      throw new CoverDesignError('TEMPLATE_UNAVAILABLE', 'The printer’s hardcover template could not be read just now. Try again in a minute.');
    }
  }
  const isbnRaw = String((hard ? source.settings.isbns_hardcover : source.settings.isbns)?.[String(v.index)] ?? '').trim();
  const wrap = await composeCoverWrap({
    art,
    author: source.author,
    pageCount,
    trimWidthIn: trim.w,
    trimHeightIn: trim.h,
    paper: source.settings.paper,
    blurb: parts.marketing?.back_cover || parts.marketing?.blurb || undefined,
    authorBio: parts.bio || undefined,
    isbn: isbnRaw || undefined,
    design,
    spineSizePct: choice.spine_pct,
    layout,
    ...titling,
  });
  if (!wrap) throw new CoverDesignError('COVER_FAILED', 'The wrap could not be composed (the back-cover copy may be too long to fit).');

  const L = layout ?? {
    edgeIn: 0.125,
    panelWIn: trim.w,
    panelHIn: trim.h,
    flapIn: 0,
  };
  const DPI = wrap.dpi;
  const px = (i: number) => Math.round(i * DPI);
  const frontLeft = px(L.edgeIn + L.flapIn + L.panelWIn + wrap.spineIn);
  const frontTop = px(L.edgeIn);
  const meta = await sharp(wrap.png).metadata();
  const fw = Math.min(px(L.panelWIn), (meta.width ?? 0) - frontLeft);
  const fh = Math.min(px(L.panelHIn), (meta.height ?? 0) - frontTop);
  const front = await sharp(wrap.png).extract({ left: frontLeft, top: frontTop, width: fw, height: fh }).png().toBuffer();

  if (!wrap.spineCarriesText) notes.push(`At ${pageCount} pages the spine is too thin to carry type (printers want at least 100), so it is left plain.`);
  if (isbnRaw && !isbn13Digits(isbnRaw)) notes.push('The ISBN entered is not an ISBN-13, so no barcode was drawn. Use the 13-digit number (it starts 978 or 979).');
  if (!isbnRaw) {
    notes.push('No ISBN entered for this format, so the barcode is not drawn. The white box on the back cover is reserved for it: KDP or the printer prints a free barcode there. Enter your ISBN-13 above to see yours.');
  }
  if (!hard) {
    const check = validateCoverWrap({
      widthIn: wrap.widthIn,
      heightIn: wrap.heightIn,
      pageCount,
      trimWidthIn: trim.w,
      trimHeightIn: trim.h,
      spineIn: wrap.spineIn,
      bleedIn: 0.125,
      dpi: wrap.dpi,
    });
    for (const f of check.findings) notes.push(f.message);
  }
  // KDP takes a paperback cover only as a PDF: back, spine and front on one page, with the bleed.
  const printPdf = hard ? undefined : await outsidePdf(wrap.png, { widthIn: wrap.widthIn, heightIn: wrap.heightIn, edgeIn: 0.125 });
  return {
    format,
    printPdf,
    front: { buffer: front, mime: 'image/png', ext: 'png', widthPx: fw, heightPx: fh },
    wrap: { buffer: wrap.png, mime: 'image/png', ext: 'png', widthIn: wrap.widthIn, heightIn: wrap.heightIn, spineIn: wrap.spineIn, spineCarriesText: wrap.spineCarriesText, dpi: wrap.dpi },
    pageCount,
    isbn: isbnRaw || null,
    notes,
    design: describe(design),
  };
}
