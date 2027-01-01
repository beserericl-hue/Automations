/**
 * The book as Kindle Create wants it: one Word file, and the cover beside it.
 *
 * Kindle Create is Amazon's editing app. It opens Word files (not EPUBs) and finds the chapters by
 * their Heading 1 style, so real heading styles matter here more than looks: it restyles the text
 * itself. The whole book is in the file — title page, copyright, a linked contents list, every
 * chapter, the author's note and the rest of the back matter.
 *
 * The cover is a separate picture, not a page of the Word file. Amazon asks for it on its own upload
 * and puts it at the front of the Kindle book; a second copy inside would show the cover twice.
 */

import {
  AlignmentType,
  Bookmark,
  Document,
  HeadingLevel,
  InternalHyperlink,
  Packer,
  Paragraph,
  TextRun,
  type ParagraphChild,
} from 'docx';
import JSZip from 'jszip';
import { headingOfBlock, inlineRuns } from './book-text.js';
import type { MatterBlock, MatterSection } from './bookmatter.js';
import { composeCover } from './cover.js';
import { chapterLabel } from './draft-docx.js';
import { BLOCK_DEFAULTS, isBlockClose, isBlockOpen, type BlockStyle } from './html-prose.js';
import { plannedVolumes, volumeParts, wrapTitling, type BuildPackageOptions, type PackageChapter } from './kdp-package.js';

const FONT = 'Georgia';
const SIZE = 24; // half-points

function runs(text: string, o: { size?: number; italics?: boolean; font?: string } = {}): TextRun[] {
  return inlineRuns(text).map(
    (r) =>
      new TextRun({
        text: r.text,
        bold: r.bold,
        italics: (r.italic ?? false) !== (o.italics ?? false),
        // Word's heading styles are blue unless told otherwise.
        color: '000000',
        size: o.size ?? SIZE,
        font: o.font ?? FONT,
      }),
  );
}

const BLOCK_FONT: Record<BlockStyle['font'], string> = { serif: FONT, sans: 'Arial', typewriter: 'Courier New', handwriting: 'Segoe Script' };
const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };

/** One chapter's prose: indented paragraphs, scene breaks, section headings and styled blocks. */
export function kindleParagraphs(text: string): Paragraph[] {
  const out: Paragraph[] = [];
  let block: BlockStyle | null = null;
  let first = true;
  for (const raw of text.split(/\n\s*\n/)) {
    const part = raw.trim();
    if (!part) continue;
    const opening = isBlockOpen(part);
    if (opening) {
      block = { ...BLOCK_DEFAULTS, ...opening };
      continue;
    }
    if (block && isBlockClose(part)) {
      block = null;
      first = true;
      continue;
    }
    if (/^-{3,}$/.test(part) || /^(\*\s*){3,}$/.test(part)) {
      out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 240, after: 240 }, children: [new TextRun({ text: '* * *', size: SIZE, font: FONT })] }));
      first = true;
      continue;
    }
    const heading = headingOfBlock(part);
    if (heading) {
      out.push(new Paragraph({ heading: HeadingLevel.HEADING_2, alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 360, after: 200 }, children: runs(heading.text, { size: 26 }) }));
      first = true;
      continue;
    }
    const line = part.replace(/\s*\n\s*/g, ' ');
    if (block) {
      out.push(
        new Paragraph({
          alignment: ALIGN[block.align],
          indent: { left: Math.round(block.indent * 240) },
          spacing: { after: 120 },
          children: runs(line, { font: BLOCK_FONT[block.font], size: Math.round((SIZE * block.size) / 100), italics: block.italic }),
        }),
      );
      continue;
    }
    out.push(new Paragraph({ alignment: AlignmentType.JUSTIFIED, indent: first ? undefined : { firstLine: 360 }, children: runs(line) }));
    first = false;
  }
  return out;
}

function matterParagraph(b: MatterBlock): Paragraph {
  switch (b.style) {
    case 'h2':
      return new Paragraph({ heading: HeadingLevel.HEADING_2, keepNext: true, spacing: { before: 360, after: 120 }, children: runs(b.text, { size: 28 }) });
    case 'h3':
      return new Paragraph({ heading: HeadingLevel.HEADING_3, keepNext: true, spacing: { before: 240, after: 100 }, children: runs(b.text, { size: 25 }) });
    case 'bullet':
      return new Paragraph({ bullet: { level: 0 }, spacing: { after: 100 }, children: runs(b.text) });
    case 'left':
      return new Paragraph({ spacing: { after: 160 }, children: runs(b.text.replace(/\n/g, ' ')) });
    case 'title':
      return new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 2400, after: 360 }, children: runs(b.text, { size: 56 }) });
    default:
      return new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 160 },
        children: runs(b.text, { size: b.style === 'author' ? 32 : b.style === 'small' ? 18 : SIZE, italics: b.style === 'italic' }),
      });
  }
}

/** A heading the contents list can jump to, on a new page. */
function opener(id: string, text: string): Paragraph {
  const children: ParagraphChild[] = [new Bookmark({ id, children: [new TextRun({ text, bold: true, size: 32, font: FONT, color: '000000' })] })];
  return new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, alignment: AlignmentType.CENTER, spacing: { before: 480, after: 360 }, keepNext: true, children });
}

const pageBreak = (): Paragraph => new Paragraph({ pageBreakBefore: true, children: [] });

export async function buildKindleDocx(o: {
  title: string;
  author: string;
  chapters: PackageChapter[];
  front: MatterSection[];
  back: MatterSection[];
}): Promise<Buffer> {
  const chapters = o.chapters.filter((c) => String(c.content_text ?? '').trim());
  if (!chapters.length) throw new Error('NO_CHAPTERS');
  const body: Paragraph[] = [];
  // The half title is a print habit: on a Kindle it is a second title page before the title page.
  o.front
    .filter((s) => s.kind !== 'half-title')
    .forEach((s, i) => {
      if (i) body.push(pageBreak());
      body.push(...s.blocks.map(matterParagraph));
    });

  const openers = [
    ...chapters.map((c, i) => ({ id: `chapter_${i + 1}`, text: chapterLabel(c.chapter_number, c.title) })),
    ...o.back.map((s, i) => ({ id: `back_${i + 1}`, text: s.heading, skip: !s.heading || !s.inToc })),
  ];
  // Plain style, not Heading 1: Kindle Create would otherwise count the contents list as a chapter.
  body.push(
    new Paragraph({ pageBreakBefore: body.length > 0, alignment: AlignmentType.CENTER, spacing: { before: 480, after: 360 }, children: [new TextRun({ text: 'Contents', bold: true, size: 32, font: FONT })] }),
    ...openers
      .filter((e) => !('skip' in e && e.skip))
      .map((e) => new Paragraph({ spacing: { after: 120 }, children: [new InternalHyperlink({ anchor: e.id, children: [new TextRun({ text: e.text, size: SIZE, font: FONT })] })] })),
  );

  chapters.forEach((c, i) => body.push(opener(`chapter_${i + 1}`, openers[i].text), ...kindleParagraphs(c.content_text ?? '')));
  o.back.forEach((s, i) => body.push(s.heading ? opener(`back_${i + 1}`, s.heading) : pageBreak(), ...s.blocks.map(matterParagraph)));

  return Buffer.from(
    await Packer.toBuffer(new Document({ creator: o.author || undefined, title: o.title, sections: [{ children: body }] })),
  );
}

const fileBase = (title: string): string => title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'book';

export interface KindleCreatePackage {
  zip: Buffer;
  filename: string;
  /** What the author still has to supply, in words the screen can show. */
  missing: string[];
}

/** The Word file and the cover for each book (or for one of a series), zipped with short instructions. */
export async function buildKindleCreatePackage(opts: BuildPackageOptions): Promise<KindleCreatePackage> {
  const all = opts.chapters.filter((c) => String(c.content_text ?? '').trim());
  if (!all.length) throw new Error('NO_CHAPTERS');
  const planned = plannedVolumes(opts, all);
  const wanted = opts.onlyVolume ? planned.filter((v) => v.index === opts.onlyVolume) : planned;
  if (!wanted.length) throw new Error('NO_SUCH_VOLUME');

  const zip = new JSZip();
  const missing: string[] = [];
  const names: string[] = [];
  for (const v of wanted) {
    const parts = volumeParts(opts, planned, all, v);
    const say = wanted.length > 1 ? `Book ${v.index}: ` : '';
    if (!parts.bookRows.length) {
      missing.push(`${say}no chapters with text`);
      continue;
    }
    const base = fileBase(parts.fullTitle);
    const docx = await buildKindleDocx({ title: parts.fullTitle, author: opts.author, chapters: parts.bookRows, front: parts.matter.front, back: parts.matter.back });
    zip.file(`${base}.docx`, docx);
    names.push(`${base}.docx`);

    const art = opts.artByVolume?.[String(v.index)] ?? opts.art;
    const t = wrapTitling(opts.title, parts.volume);
    const jacket = art?.length
      ? await composeCover({ art, title: t.title, author: opts.author, seriesLine: t.seriesLine, design: opts.settings.cover_style === 'designed' ? opts.design : undefined })
      : null;
    if (jacket) {
      zip.file(`${base}-cover.jpg`, jacket);
      names.push(`${base}-cover.jpg`);
    } else missing.push(`${say}no cover yet`);
    if (!parts.matter.back.some((s) => s.kind === 'authors-note')) missing.push(`${say}no author’s note`);
  }
  if (!names.length) throw new Error('NO_CHAPTERS');

  zip.file(
    'HOW-TO.txt',
    [
      `${opts.title}: files for Kindle Create`,
      '',
      ...names.map((n) => `  ${n}`),
      '',
      '1. Open Kindle Create and start a new reflowable book from the .docx file.',
      '2. Accept the chapter titles it finds. They are the lines marked Heading 1.',
      '3. Look through the book, choose a theme if you want one, and export the .kpf file.',
      '4. On kdp.amazon.com, open your Kindle eBook, upload the .kpf as the manuscript,',
      '   and upload the cover .jpg in the cover section.',
      '',
      'The cover is a separate file on purpose. Amazon adds it to the front of the Kindle book',
      'itself, so a copy inside the Word file would show it twice.',
      ...(missing.length ? ['', 'Still missing:', ...missing.map((m) => `  - ${m}`)] : []),
    ].join('\r\n'),
  );
  return { zip: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), filename: `${fileBase(opts.title)}-kindle-create.zip`, missing };
}
