/**
 * The print interior: a KDP-ready PDF of one volume.
 *
 * This is the file a printer reads, and print is unforgiving in ways a screen is not:
 *
 *  - **The gutter is not the margin.** The inside edge is bound, so part of it disappears into the
 *    spine. KDP's required inside margin grows with page count — 0.375" under 150 pages, 0.875"
 *    past 600 — and a 600-page volume typeset with equal margins has its inside column swallowed.
 *    So margins are asymmetric and MIRRORED: wide on the inside, which is the left on a recto and
 *    the right on a verso.
 *  - **A chapter opens on a recto.** Right-hand page, always, which means a blank verso whenever
 *    the previous chapter ended on one. Those blanks are real pages and they are why an estimate
 *    and a generated interior never quite agree.
 *  - **Fonts must be embedded.** pdfkit embeds the TTF it is given, which is why the body face
 *    ships with the server rather than being named and hoped for.
 *  - **The copyright page is the back of the title page**, and the contents list follows the front
 *    matter with the page numbers the finished book really has.
 *  - **Page numbers and running heads belong on the body, not on front matter**, and never on a
 *    blank or a chapter opener.
 *
 * The page count this returns is authoritative. The spine width of the cover is computed from it,
 * so it has to be the count the printer will see, not an estimate — which is the whole reason this
 * generates the interior before anything makes a cover.
 */

import { isBlockClose, isBlockOpen, type BlockStyle } from './html-prose.js';
import { headingOfBlock, inlineRuns } from './book-text.js';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import type { MatterSection } from './bookmatter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FONT_DIRS = [join(HERE, '../assets/fonts'), join(HERE, '../../assets/fonts')];

const POINTS_PER_INCH = 72;

/** Trim sizes KDP offers, in inches. */
export const TRIM_SIZES: Record<string, { w: number; h: number }> = {
  '5x8': { w: 5, h: 8 },
  '5.06x7.81': { w: 5.06, h: 7.81 },
  '5.25x8': { w: 5.25, h: 8 },
  '5.5x8.5': { w: 5.5, h: 8.5 },
  '6x9': { w: 6, h: 9 },
  '6.14x9.21': { w: 6.14, h: 9.21 },
  '6.69x9.61': { w: 6.69, h: 9.61 },
  '7x10': { w: 7, h: 10 },
  '8.5x11': { w: 8.5, h: 11 },
};

/**
 * KDP's minimum inside (gutter) margin, by page count. Inches.
 *
 * These are requirements, not suggestions — an interior under them is rejected at upload. The
 * binding eats the inside edge, and it eats more of it the thicker the book.
 */
export function gutterInches(pageCount: number): number {
  if (pageCount <= 150) return 0.375;
  if (pageCount <= 300) return 0.5;
  if (pageCount <= 500) return 0.625;
  if (pageCount <= 700) return 0.75;
  return 0.875;
}

export const OUTSIDE_MARGIN_IN = 0.5;
export const TOP_MARGIN_IN = 0.6;
export const BOTTOM_MARGIN_IN = 0.65;

export interface PrintChapter {
  number: number | null;
  title: string | null;
  text: string | null;
}

export interface PrintPdfOptions {
  title: string;
  author: string;
  chapters: PrintChapter[];
  front?: MatterSection[];
  back?: MatterSection[];
  trim?: string;
  /** Used only to pick the gutter. The true count is returned. */
  estimatedPages?: number;
  bodySize?: number;
  leading?: number;
  /**
   * Bleed on every edge, in inches. 0 (the default) is a KDP interior: pages at the trim size. A
   * printer whose product is full-bleed wants each page larger than the trim by this much on all
   * sides, with a TrimBox saying where the knife falls. The text block does not move relative to
   * the trim, so the page count, and with it the spine, is the same either way.
   */
  bleedIn?: number;
  /**
   * Set the back matter on its own, with no chapters: the author's preview of those pages. The page
   * numbers are left off, because where the section falls is only known once the whole book is built.
   */
  matterOnly?: boolean;
}

export interface PrintPdfResult {
  pdf: Buffer;
  /** Authoritative. The cover's spine width is computed from this. */
  pageCount: number;
  trim: string;
  gutterInches: number;
}

const SCENE_BREAK = /^-{3,}$/;

function loadFont(file: string): Buffer {
  for (const dir of FONT_DIRS) {
    try {
      return readFileSync(join(dir, file));
    } catch {
      /* next */
    }
  }
  throw new Error(`font not found: ${file}`);
}

/** Plain manuscript prose -> paragraphs, scene breaks and section headings. */
export function paragraphsOf(text: string): { kind: 'p' | 'break' | 'heading'; text: string; block?: BlockStyle }[] {
  const out: { kind: 'p' | 'break' | 'heading'; text: string; block?: BlockStyle }[] = [];
  let inBlock: BlockStyle | null = null;
  for (const raw of (text || '').split(/\n\s*\n/)) {
    const block = raw.trim();
    if (!block) continue;
    // A formatting block: its paragraphs carry the block's style; the fence lines are not printed.
    const opening = isBlockOpen(block);
    if (opening) {
      inBlock = opening;
      continue;
    }
    if (inBlock && isBlockClose(block)) {
      inBlock = null;
      continue;
    }
    const heading = headingOfBlock(block);
    if (heading) out.push({ kind: 'heading', text: heading.text });
    else if (SCENE_BREAK.test(block)) out.push({ kind: 'break', text: '' });
    else out.push({ kind: 'p', text: block.replace(/\s*\n\s*/g, ' '), ...(inBlock ? { block: inBlock } : {}) });
  }
  return out;
}

/** The words without their inline marks, for text that is set in one face throughout. */
function plain(s: string): string {
  return inlineRuns(s)
    .map((r) => r.text)
    .join('');
}

interface StyledWord {
  /** One word can change face inside itself: `*Mahsquallen*,` is italic up to the comma. */
  pieces: { text: string; font: string; width: number }[];
  width: number;
  /** False after a dash or hyphen, where a line may break but no space is printed. */
  spaced: boolean;
}

export async function buildPrintPdf(opts: PrintPdfOptions): Promise<PrintPdfResult> {
  const trimName = opts.trim && TRIM_SIZES[opts.trim] ? opts.trim : '6x9';
  const trim = TRIM_SIZES[trimName];
  const bodySize = opts.bodySize ?? 11;
  const leading = opts.leading ?? bodySize * 1.32;
  const chapters = (opts.chapters || []).filter((c) => (c.text || '').trim());
  if (!chapters.length && !(opts.matterOnly && opts.back?.length)) throw new Error('NO_CHAPTERS');

  const gutter = gutterInches(opts.estimatedPages ?? 400);
  const pageW = trim.w * POINTS_PER_INCH;
  const pageH = trim.h * POINTS_PER_INCH;
  // Every margin is measured from the page edge, so with bleed each grows by the bleed and the text
  // block stays exactly where it was relative to the trim.
  const bleed = Math.max(0, opts.bleedIn ?? 0) * POINTS_PER_INCH;
  const fullW = pageW + bleed * 2;
  const fullH = pageH + bleed * 2;
  const topM = TOP_MARGIN_IN * POINTS_PER_INCH + bleed;
  const botM = BOTTOM_MARGIN_IN * POINTS_PER_INCH + bleed;
  const insideM = gutter * POINTS_PER_INCH + bleed;
  const outsideM = OUTSIDE_MARGIN_IN * POINTS_PER_INCH + bleed;
  const textW = fullW - insideM - outsideM;

  const { default: PDFDocument } = await import('pdfkit');
  const serif = loadFont('EBGaramond-Variable.ttf');
  // A fixed weight: pdfkit sets a variable font at its default, and Raleway's default is Thin — a
  // hairline that all but vanishes in print.
  const sans = loadFont('Raleway-Medium.ttf');

  const doc = new PDFDocument({
    size: [fullW, fullH],
    margins: { top: topM, bottom: botM, left: insideM, right: outsideM },
    autoFirstPage: false,
    bufferPages: true,
    info: { Title: opts.title, Author: opts.author },
  });
  doc.registerFont('body', serif);
  doc.registerFont('italic', loadFont('EBGaramond-Italic.ttf'));
  doc.registerFont('bold', loadFont('EBGaramond-SemiBold.ttf'));
  doc.registerFont('display', sans);
  doc.registerFont('typewriter', loadFont('CourierPrime-Regular.ttf'));

  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));

  let physical = 0; // pages emitted so far
  // Which pages carry a running head and a folio. Front matter and blanks do not, and a chapter
  // opener does not — a page number under a chapter title is a manuscript, not a book.
  const bodyPages = new Set<number>();

  const isRecto = () => physical % 2 === 1; // page 1 is a recto

  // PAGES PDFKIT ADDS BY ITSELF. A paragraph that runs past the bottom margin is continued on a
  // page pdfkit creates — not through newPage() — and pdfkit sets its lines at the x the paragraph
  // STARTED at. Unhandled, that page was not counted (so every later recto/verso decision was off
  // by the number of such pages, and a chapter could open on a verso), and a verso continuing a
  // recto's paragraph had its gutter on the outside edge. So every page, however it was added, is
  // counted and margined here, and a continued paragraph is shifted onto the correct side.
  let inNewPage = false;
  let flowStartX = 0;
  let shift = 0; // translation applied to the current page for a continued paragraph
  // A page a paragraph ran THROUGH (it continued again onto the next) is left translated; the
  // folio pass draws on it later and has to take that back.
  const residual = new Map<number, number>();
  doc.on('pageAdded', () => {
    if (shift) residual.set(physical, shift);
    physical = doc.bufferedPageRange().count;
    shift = 0; // a new page starts with a fresh coordinate system
    // Mirrored margins: the gutter is on the left of a recto and the right of a verso.
    const recto = isRecto();
    doc.page.margins.left = recto ? insideM : outsideM;
    doc.page.margins.right = recto ? outsideM : insideM;
    if (bleed > 0) {
      // Where the knife falls. A preflight that finds no TrimBox measures the page as the trim
      // and calls it oversized.
      const dict = doc.page.dictionary.data;
      dict.TrimBox = [bleed, bleed, bleed + pageW, bleed + pageH];
      dict.BleedBox = [0, 0, fullW, fullH];
    }
    if (!inNewPage) {
      bodyPages.add(physical);
      const dx = (recto ? insideM : outsideM) - flowStartX;
      if (dx) {
        doc.translate(dx, 0);
        shift = dx;
      }
    }
  });
  // Every text call records where its lines start, and undoes a continuation's shift when it ends,
  // so whatever is drawn next on that page — the next paragraph, a folio — lands where it says.
  const rawText = doc.text.bind(doc);
  doc.text = ((text: string, x?: number, y?: number, options?: Parameters<typeof rawText>[3]) => {
    flowStartX = typeof x === 'number' ? x : doc.x;
    rawText(text, x, y, options);
    if (shift) {
      doc.translate(-shift, 0);
      shift = 0;
    }
    return doc;
  }) as typeof doc.text;

  function newPage(): void {
    inNewPage = true;
    doc.addPage();
    inNewPage = false;
  }

  /** Start a page that must be on the right-hand side, leaving a blank verso if needed. */
  function newRecto(): void {
    newPage();
    if (!isRecto()) newPage();
  }

  function textLeft(): number {
    return isRecto() ? insideM : outsideM;
  }

  const widths = new Map<string, number>();
  function widthOf(font: string, size: number, text: string): number {
    const key = `${font}|${size}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      w = doc.font(font).fontSize(size).widthOfString(text);
      widths.set(key, w);
    }
    return w;
  }

  /**
   * A paragraph that mixes faces. pdfkit sets flowed text in one font, which is how the paperback
   * lost every italic in the manuscript, so a paragraph with marks in it is broken into lines here.
   * Starts at the current y and leaves doc.y beneath its last line, turning pages as it goes.
   */
  function flowMixed(
    text: string,
    o: { size: number; width: number; align: string; lineGap: number; base?: string; left?: number; indent?: number },
  ): void {
    const base = o.base ?? 'body';
    const left = o.left ?? 0;
    const words: StyledWord[] = [];
    let open = false; // the next piece joins the word before it
    let spaced = false;
    for (const run of inlineRuns(text.replace(/\s+/g, ' '))) {
      // The sans and typewriter faces have no italic here, so a marked word in them stays upright.
      const font = base === 'body' || base === 'italic'
        ? run.bold ? 'bold' : (run.italic ?? false) !== (base === 'italic') ? 'italic' : 'body'
        : base;
      // A line may break at a space, and after a dash between two words (where no space is printed).
      const marked = run.text.split(/ /).map((w) => w.split(/(?<=[\p{L}\p{N}][—–-])(?=[\p{L}\p{N}])/u));
      const parts = marked.flatMap((w, i) => [...(i ? [{ gap: true, text: '' }] : []), ...w.map((text, j) => ({ gap: false, breaks: j > 0, text }))]);
      for (const { gap, text: part, ...rest } of parts) {
        if (gap) {
          open = false;
          spaced = true;
          continue;
        }
        if (!part) continue;
        if ('breaks' in rest && rest.breaks) {
          open = false;
          spaced = false;
        }
        const piece = { text: part, font, width: widthOf(font, o.size, part) };
        const word = open ? words[words.length - 1] : undefined;
        if (word) {
          word.pieces.push(piece);
          word.width += piece.width;
        } else {
          words.push({ pieces: [piece], width: piece.width, spaced });
          open = true;
        }
      }
    }
    const space = widthOf(base, o.size, ' ');
    const lineHeight = doc.font(base).fontSize(o.size).currentLineHeight(true);
    for (let i = 0, lineNo = 0; i < words.length; lineNo += 1) {
      const inset = lineNo === 0 ? (o.indent ?? 0) : 0;
      const room = o.width - inset;
      let natural = words[i].width;
      let gaps = 0;
      let end = i + 1;
      for (; end < words.length; end += 1) {
        const next = words[end].width + (words[end].spaced ? space : 0);
        if (natural + next > room) break;
        natural += next;
        if (words[end].spaced) gaps += 1;
      }
      if (doc.y + lineHeight > fullH - botM) newPage();
      bodyPages.add(physical);
      const stretch = o.align === 'justify' && end < words.length && gaps ? (room - natural) / gaps : 0;
      const shiftX = o.align === 'center' ? (room - natural) / 2 : o.align === 'right' ? room - natural : 0;
      let x = textLeft() + left + inset + shiftX;
      const y = doc.y;
      for (let w = i; w < end; w += 1) {
        if (w > i && words[w].spaced) x += space + stretch;
        for (const piece of words[w].pieces) {
          doc.font(piece.font).fontSize(o.size).text(piece.text, x, y, { lineBreak: false });
          x += piece.width;
        }
      }
      doc.y = y + lineHeight + o.lineGap;
      i = end;
    }
    doc.font('body').fontSize(bodySize);
  }

  // ---- front matter -------------------------------------------------------------------------
  for (const section of opts.front ?? []) {
    // The copyright page goes on the back of the title page, where a reader and a librarian look.
    if (section.kind === 'copyright' && isRecto()) newPage();
    else newRecto();
    let y = topM + pageH * (section.kind === 'copyright' ? 0.42 : 0.14);
    for (const b of section.blocks) {
      const style = b.style ?? 'centre';
      const size = style === 'title' ? 26 : style === 'author' ? 15 : style === 'small' ? 8.5 : bodySize;
      doc.font(style === 'title' || style === 'author' ? 'display' : style === 'italic' ? 'italic' : 'body').fontSize(size);
      const align = style === 'left' ? 'left' : 'center';
      doc.text(plain(b.text), textLeft(), y, { width: textW, align });
      y = doc.y + (style === 'title' ? 24 : style === 'small' ? 7 : 12);
    }
  }

  // ---- contents -----------------------------------------------------------------------------
  // Set now, so its own pages are counted, and given its page numbers at the end, when every opener's
  // page is known.
  const openerPage = new Map<string, number>();
  const tocRows: { key: string; page: number; y: number }[] = [];
  const entries = [
    ...chapters.map((c, i) => ({ key: `c${i}`, number: c.number, title: (c.title || (c.number === 0 ? 'Prologue' : `Chapter ${c.number ?? i + 1}`)).trim() })),
    ...(opts.back ?? []).flatMap((b, i) => (b.inToc && b.heading ? [{ key: `b${i}`, number: null, title: b.heading }] : [])),
  ];
  if (chapters.length > 1) {
    newRecto();
    doc.font('display').fontSize(14).fillColor('#000');
    doc.text('Contents', textLeft(), topM + pageH * 0.06, { width: textW, align: 'center' });
    doc.y += 22;
    const numberW = 28;
    const titleW = textW - numberW - 40;
    for (const e of entries) {
      doc.font('body').fontSize(bodySize);
      const h = doc.heightOfString(plain(e.title), { width: titleW });
      if (doc.y + h > fullH - botM) newPage();
      const y = doc.y;
      const numbered = e.number != null && e.number !== 0 && e.number !== 999;
      if (numbered) doc.text(String(e.number), textLeft(), y, { lineBreak: false });
      doc.text(plain(e.title), textLeft() + numberW, y, { width: titleW });
      tocRows.push({ key: e.key, page: physical, y });
      doc.y = y + h + 7;
    }
  }

  // ---- chapters -----------------------------------------------------------------------------
  const chapterStarts: { page: number; title: string }[] = [];
  for (const [chIndex, ch] of chapters.entries()) {
    newRecto();
    openerPage.set(`c${chIndex}`, physical);
    const label =
      ch.number === 0 ? 'Prologue' : ch.number == null ? '' : `Chapter ${ch.number}`;
    const title = (ch.title || label).trim();
    chapterStarts.push({ page: physical, title });

    // Chapter openers sink: the title sits a third of the way down, which is what a printed novel
    // does and what tells a reader at a glance that a new chapter has begun.
    let y = topM + pageH * 0.18;
    const showLabel = label && !title.toLowerCase().startsWith(label.toLowerCase());
    if (showLabel) {
      doc.font('display').fontSize(9).fillColor('#444');
      doc.text(label.toUpperCase(), textLeft(), y, { width: textW, align: 'center', characterSpacing: 2.2 });
      y = doc.y + 10;
    }
    doc.font('display').fontSize(15).fillColor('#000');
    doc.text(title, textLeft(), y, { width: textW, align: 'center' });
    // The text starts a clear space below its title; every block after this one follows doc.y.
    doc.y += 26;
    y = 0;

    doc.font('body').fontSize(bodySize).fillColor('#000');
    let first = true;
    for (const block of paragraphsOf(ch.text || '')) {
      if (doc.y > fullH - botM - leading * 2) {
        newPage();
        bodyPages.add(physical);
        y = topM;
      }
      if (block.kind === 'break') {
        doc.moveDown(0.6);
        doc.text('* * *', textLeft(), doc.y, { width: textW, align: 'center', characterSpacing: 3 });
        doc.moveDown(0.6);
        first = true;
        continue;
      }
      if (block.kind === 'heading') {
        // Never the last thing on a page: a heading keeps at least three lines of its section with it.
        if (doc.y > fullH - botM - leading * 6) newPage();
        else doc.moveDown(1.1);
        doc.font('display').fontSize(bodySize * 0.95);
        doc.text(plain(block.text), textLeft(), doc.y, { width: textW, align: 'center' });
        doc.font('body').fontSize(bodySize);
        doc.moveDown(0.8);
        bodyPages.add(physical);
        first = true;
        y = 0;
        continue;
      }
      if (block.block) {
        // A styled block: its own face, size, alignment, indent and line spacing. Serif and sans are the
        // book's faces; typewriter is Courier Prime. Handwriting has no matching face in the print
        // file, so it prints in the serif.
        const b = block.block;
        const size = (bodySize * b.size) / 100;
        const indent = b.indent * size;
        const face = b.font === 'sans' ? 'display' : b.font === 'typewriter' ? 'typewriter' : b.italic ? 'italic' : 'body';
        doc.font(face).fontSize(size);
        doc.moveDown(0.5);
        if (block.text.includes('*')) {
          flowMixed(block.text, { size, base: face, left: indent, width: textW - indent, align: b.align, lineGap: size * b.spacing - size });
          doc.y += size * 0.4;
          first = true;
          y = 0;
          continue;
        }
        doc.text(plain(block.text), textLeft() + indent, y === topM ? topM : doc.y, {
          width: textW - indent,
          align: b.align,
          lineGap: size * b.spacing - size,
          paragraphGap: size * 0.4,
        });
        doc.font('body').fontSize(bodySize);
        bodyPages.add(physical);
        first = true;
        y = 0;
        continue;
      }
      if (block.text.includes('*')) {
        flowMixed(block.text, { size: bodySize, width: textW, align: 'justify', indent: first ? 0 : bodySize * 1.2, lineGap: leading - bodySize });
        first = false;
        y = 0;
        continue;
      }
      doc.text(block.text, textLeft(), y === topM ? topM : doc.y, {
        width: textW,
        align: 'justify',
        indent: first ? 0 : bodySize * 1.2,
        lineGap: leading - bodySize,
        paragraphGap: 0,
      });
      // Every page the flow touched is a body page.
      bodyPages.add(physical);
      first = false;
      y = 0;
    }
  }

  // ---- back matter --------------------------------------------------------------------------
  for (const [i, section] of (opts.back ?? []).entries()) {
    newRecto();
    openerPage.set(`b${i}`, physical);
    doc.y = topM + pageH * 0.18;
    if (section.heading) {
      doc.font('display').fontSize(14).fillColor('#000').text(section.heading, textLeft(), doc.y, { width: textW, align: 'center' });
      doc.y += 20;
    }
    for (const b of section.blocks) {
      const isHeading = b.style === 'h2' || b.style === 'h3';
      if (isHeading) {
        if (doc.y > fullH - botM - leading * 6) newPage();
        else doc.y += b.style === 'h2' ? 12 : 6;
      }
      const inset = b.style === 'bullet' ? bodySize * 1.3 : 0;
      if (inset) {
        if (doc.y + leading > fullH - botM) newPage();
        const y = doc.y;
        doc.font('body').fontSize(bodySize).text('•', textLeft(), y, { lineBreak: false });
        doc.y = y;
      }
      flowMixed(b.text, {
        size: b.style === 'h2' ? bodySize * 1.15 : bodySize,
        base: b.style === 'h2' ? 'display' : b.style === 'h3' ? 'bold' : b.style === 'italic' ? 'italic' : 'body',
        left: inset,
        width: textW - inset,
        align: b.style === 'centre' || b.style === 'title' || b.style === 'author' ? 'center' : 'left',
        lineGap: leading - bodySize,
      });
      doc.y += isHeading ? 4 : b.style === 'bullet' ? 5 : 8;
    }
  }

  // ---- running heads and folios ---------------------------------------------------------------
  // Added last, over the finished pages, because only now is it known which pages carry body text
  // and which are blanks or openers.
  const openers = new Set([...chapterStarts.map((c) => c.page), ...openerPage.values()]);
  const range = doc.bufferedPageRange();
  // Headers and folios sit OUTSIDE the text block, above the top margin and below the bottom one.
  // pdfkit paginates whenever text crosses a margin, so writing a folio there adds a page — and
  // then numbers the page it just created. Caught by the page tree reporting 54 pages while this
  // function returned 51: a three-page error in the number the cover's spine width is computed
  // from. Dropping the vertical margins for this pass, and disabling line breaking, keeps the
  // numbering pass from changing what it is numbering.
  const savedTop = doc.page.margins.top;
  const savedBottom = doc.page.margins.bottom;
  for (let i = 0; i < range.count; i += 1) {
    const pageNo = range.start + i + 1;
    if (!bodyPages.has(pageNo) || openers.has(pageNo)) continue;
    doc.switchToPage(range.start + i);
    doc.page.margins.top = 0;
    doc.page.margins.bottom = 0;
    const recto = pageNo % 2 === 1;
    const left = (recto ? insideM : outsideM) - (residual.get(pageNo) ?? 0);
    doc.font('display').fontSize(8).fillColor('#555');
    // Verso carries the author, recto the title — the convention, and it tells a reader which book
    // they are holding when a volume has been put down for a week.
    doc.text(recto ? opts.title : opts.author, left, topM - 22, {
      width: textW,
      align: 'center',
      characterSpacing: 1,
      lineBreak: false,
    });
    if (!opts.matterOnly) {
      doc.fontSize(9).fillColor('#000');
      doc.text(String(pageNo), left, fullH - botM + 16, {
        width: textW,
        align: 'center',
        lineBreak: false,
      });
    }
    doc.page.margins.top = savedTop;
    doc.page.margins.bottom = savedBottom;
  }

  for (const row of tocRows) {
    doc.switchToPage(row.page - 1);
    const text = String(openerPage.get(row.key) ?? '');
    doc.font('body').fontSize(bodySize).fillColor('#000');
    const left = row.page % 2 === 1 ? insideM : outsideM;
    doc.text(text, left + textW - doc.widthOfString(text), row.y, { lineBreak: false });
  }

  // Re-read the count AFTER the numbering pass rather than trusting the earlier snapshot.
  const finalCount = doc.bufferedPageRange().count;
  doc.end();
  await done;
  return {
    pdf: Buffer.concat(chunks),
    pageCount: finalCount,
    trim: trimName,
    gutterInches: gutter,
  };
}
