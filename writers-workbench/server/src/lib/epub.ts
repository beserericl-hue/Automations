/**
 * EPUB 3 builder — the pre-publish "read it as a book" export.
 *
 * Separate from the route so it can be unit-tested without HTTP or Supabase. The .docx export
 * (routes/export.ts) targets KDP print; this targets a reader, so an author can put the manuscript
 * on a Kindle or in Books and read it the way the reader will before committing to publish.
 *
 * Things that are easy to get wrong here, and why the code looks the way it does:
 *
 *  - `mimetype` MUST be the archive's FIRST entry and MUST be STORED, not deflated. Readers sniff
 *    those bytes at a fixed offset. A compressed mimetype is the single commonest reason a
 *    hand-rolled EPUB opens in one reader and silently fails in another.
 *  - Chapter text is plain manuscript prose, not HTML: blank-line paragraphs, `---` for a scene
 *    break, `*word*` for italics. It is HTML-escaped FIRST and marked up SECOND. Reversing that
 *    turns an ampersand or a `<` in the prose into broken XHTML, and a 600,000-word manuscript will
 *    contain both.
 *  - A scene break renders as a centred dinkus, not an `<hr>` — that is what the break means in a
 *    typeset novel and what the Workbench's own `---` convention stands for.
 *  - Every chapter is its own XHTML file. One giant document is valid and makes readers crawl.
 */

import { blockCss, isBlockClose, isBlockOpen } from './html-prose.js';
import { headingOfBlock, inlineRuns } from './book-text.js';
import JSZip from 'jszip';
import type { MatterSection } from './bookmatter.js';

export interface EpubChapter {
  chapter_number: number | null;
  title: string | null;
  content_text: string | null;
  status?: string | null;
}

export interface EpubOptions {
  title: string;
  chapters: EpubChapter[];
  author?: string;
  /** Marks unapproved chapters in the text so a draft read is never mistaken for a final one. */
  markDrafts?: boolean;
  /** Fixed values make the output byte-stable, which is what makes it testable. */
  now?: Date;
  bookId?: string;
  /** Cover image bytes. Declared three ways below because readers disagree about which they honour. */
  cover?: { data: Buffer; ext: 'jpg' | 'png' } | null;
  /** Half title, title page, copyright, dedication, epigraph — the pages that make it a book. */
  frontMatter?: MatterSection[];
  /** Author's note, acknowledgements, about the author, also-by. */
  backMatter?: MatterSection[];
}

const CSS = `@page { margin: 5%; }
body { font-family: Georgia, 'Iowan Old Style', serif; line-height: 1.5; margin: 0; }
h1 { font-size: 1.4em; font-weight: normal; margin: 2em 0 0.2em; text-align: left; }
h1 .num { display: block; font-size: 0.62em; letter-spacing: 0.18em; text-transform: uppercase; color: #777; margin-bottom: 0.6em; }
p { margin: 0; text-indent: 1.3em; text-align: justify; }
p.first { text-indent: 0; }
p.first::first-letter { font-size: 1.6em; line-height: 1; }
.fb p, p.fbp { text-indent: 0; text-align: inherit; margin: 0 0 0.6em; font-size: inherit; }
.fb p:last-child { margin-bottom: 0; }
.dinkus { text-indent: 0; text-align: center; margin: 1.2em 0; color: #666; letter-spacing: 0.5em; }
.sec { font-size: 1.05em; font-weight: normal; text-align: center; margin: 1.8em 0 1em; page-break-after: avoid; }
.draft { color: #999; font-size: 0.8em; font-style: italic; text-indent: 0; margin-bottom: 1em; }
nav ol { list-style: none; padding-left: 0; line-height: 1.9; }
.title-page { text-align: center; margin-top: 25%; }
.title-page h1 { font-size: 2.2em; text-align: center; }
.title-page .sub { color: #666; font-style: italic; }
.matter { margin-top: 12%; }
.matter p { text-indent: 0; text-align: left; margin: 0 0 0.8em; }
.matter h1 { text-align: center; font-size: 1.3em; font-weight: normal; margin-bottom: 1.4em; }
.matter h2 { font-size: 1.15em; text-align: left; margin: 1.8em 0 0.6em; page-break-after: avoid; }
.matter h3 { font-size: 1em; text-align: left; margin: 1.4em 0 0.4em; page-break-after: avoid; }
.matter ul { margin: 0 0 0.8em; padding-left: 1.3em; }
.matter li { margin: 0 0 0.5em; }
.m-title { font-size: 2em; text-align: center; margin-bottom: 0.4em; }
.m-author { font-size: 1.2em; text-align: center; letter-spacing: 0.06em; margin: 1.2em 0; }
.m-centre { text-align: center; }
.m-italic { font-style: italic; text-align: center; }
.m-small { font-size: 0.8em; color: #555; }
`;

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Escaped FIRST, marked up SECOND: `**bold**` and `*italic*` to tags. */
function inlineXhtml(text: string): string {
  return inlineRuns(text)
    .map((r) => (r.bold ? `<strong>${esc(r.text)}</strong>` : r.italic ? `<em>${esc(r.text)}</em>` : esc(r.text)))
    .join('');
}

/** Plain manuscript prose -> XHTML paragraphs. Exported for tests: this is where the bodies are buried. */
export function proseToXhtml(text: string): string {
  const out: string[] = [];
  let first = true;
  let inBlock = false;
  for (const raw of (text || '').split(/\n\s*\n/)) {
    const block = raw.trim();
    if (!block) continue;
    // A formatting block: a styled run of paragraphs fenced by ":::block {style}" and ":::".
    const style = isBlockOpen(block);
    if (style) {
      out.push(`<div class="fb" style="${esc(blockCss(style))}">`);
      inBlock = true;
      continue;
    }
    if (inBlock && isBlockClose(block)) {
      out.push('</div>');
      inBlock = false;
      first = true;
      continue;
    }
    if (/^-{3,}$/.test(block) || /^(\*\s*){3,}$/.test(block)) {
      out.push('<p class="dinkus">* * *</p>');
      first = true; // the paragraph after a break opens a new scene
      continue;
    }
    const heading = headingOfBlock(block);
    if (heading) {
      out.push(`<h2 class="sec">${inlineXhtml(heading.text)}</h2>`);
      first = true;
      continue;
    }
    const body = inlineXhtml(block.replace(/\n/g, ' '));
    out.push(`<p${first && !inBlock ? ' class="first"' : inBlock ? ' class="fbp"' : ''}>${body}</p>`);
    first = false;
  }
  if (inBlock) out.push('</div>');
  return out.join('\n');
}

function xhtmlDoc(title: string, body: string, isNav = false): string {
  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">\n' +
    `<head><meta charset="utf-8"/><title>${esc(title)}</title>` +
    '<link rel="stylesheet" type="text/css" href="style.css"/></head>\n' +
    `<body${isNav ? ' epub:type="toc"' : ''}>\n${body}\n</body>\n</html>`
  );
}

/**
 * One front- or back-matter page.
 *
 * The same sections the print interior renders, set for a screen instead of a page. Writing them
 * twice — once per format — is how the copyright line in the paperback stops matching the ebook's,
 * so both formats read the one structure.
 */
function matterDoc(section: MatterSection): string {
  const html: string[] = [];
  let list = false;
  for (const b of section.blocks) {
    const text = inlineXhtml(b.text).replace(/\n/g, '<br/>');
    if ((b.style === 'bullet') !== list) {
      html.push(list ? '</ul>' : '<ul>');
      list = !list;
    }
    if (b.style === 'bullet') html.push(`<li>${text}</li>`);
    else if (b.style === 'h2' || b.style === 'h3') html.push(`<${b.style}>${text}</${b.style}>`);
    else html.push(`<p${b.style && b.style !== 'left' ? ` class="m-${b.style}"` : ''}>${text}</p>`);
  }
  if (list) html.push('</ul>');
  const body = html.join('\n');
  const heading = section.heading ? `<h1>${esc(section.heading)}</h1>\n` : '';
  return `<div class="matter matter-${section.kind}">\n${heading}${body}\n</div>`;
}

function chapterLabel(n: number | null, index: number): string {
  if (n === 0) return 'Prologue';
  return `Chapter ${n ?? index + 1}`;
}

/**
 * Should the label be printed above the title?
 *
 * Not when the title already opens with it. Chapter 0 of a real book is titled "Prologue: The
 * Surface", and the heading rendered as "Prologue / Prologue: The Surface". The label exists to say
 * where you are; when the title already says it, it is just a stutter.
 */
export function labelIsRedundant(label: string, title: string): boolean {
  const l = label.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  if (!l || !t) return false;
  // "Prologue" vs "Prologue: The Surface" or plain "Prologue" — but NOT "Chapter 1" vs
  // "Chapter and Verse", which is a different word that merely starts the same way.
  return t === l || t.startsWith(`${l}:`) || t.startsWith(`${l} —`) || t.startsWith(`${l} -`);
}

export async function buildEpub(opts: EpubOptions): Promise<Buffer> {
  const { title, author, markDrafts = true } = opts;
  const chapters = (opts.chapters || []).filter((c) => (c.content_text || '').trim().length > 0);
  if (chapters.length === 0) throw new Error('NO_CHAPTERS');

  const now = (opts.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const bookId = opts.bookId ?? `urn:uuid:${crypto.randomUUID()}`;
  const words = chapters.reduce((a, c) => a + (c.content_text || '').split(/\s+/).filter(Boolean).length, 0);

  const docs: { name: string; xhtml: string }[] = [];
  const navItems: string[] = [];
  const cover = opts.cover ?? null;

  // The cover page goes FIRST in the spine so the book opens on the artwork.
  if (cover) {
    docs.push({
      name: 'cover.xhtml',
      xhtml: xhtmlDoc(
        title,
        '<div style="text-align:center;margin:0;padding:0;">' +
          `<img src="cover.${cover.ext}" alt="${esc(title)}" style="max-width:100%;max-height:100vh;"/>` +
          '</div>',
      ),
    });
  }

  const front = opts.frontMatter ?? [];
  const back = opts.backMatter ?? [];

  // When real front matter is supplied it REPLACES the generated title page — otherwise the book
  // opens with two different title pages, which is what happened the first time this was wired.
  if (front.length) {
    front.forEach((section, i) => {
      const name = `front${String(i + 1).padStart(2, '0')}.xhtml`;
      docs.push({ name, xhtml: xhtmlDoc(section.heading || title, matterDoc(section)) });
      if (section.inToc) navItems.push(`<li><a href="${name}">${esc(section.heading)}</a></li>`);
    });
  }

  if (!front.length) docs.push({
    name: 'title.xhtml',
    xhtml: xhtmlDoc(
      title,
      `<div class="title-page"><h1>${esc(title)}</h1>` +
        (author ? `<p class="sub">${esc(author)}</p>` : '') +
        `<p class="sub">${chapters.length} chapters · ${words.toLocaleString('en-US')} words</p>` +
        `<p class="sub">Exported ${now.slice(0, 10)} from Writer's Workbench</p></div>`,
    ),
  });

  chapters.forEach((c, i) => {
    const n = c.chapter_number;
    const name = `ch${String(n ?? i + 1).padStart(3, '0')}.xhtml`;
    const label = chapterLabel(n, i);
    const chTitle = (c.title || label).trim();
    const isDraft = c.status !== 'approved' && c.status !== 'published';
    const draftNote = markDrafts && isDraft ? '<p class="draft">Draft — not yet approved</p>\n' : '';
    const showLabel = !labelIsRedundant(label, chTitle);
    const body =
      `<h1>${showLabel ? `<span class="num">${esc(label)}</span>` : ''}${esc(chTitle)}</h1>\n` +
      draftNote +
      proseToXhtml(c.content_text || '');
    docs.push({ name, xhtml: xhtmlDoc(`${label} — ${chTitle}`, body) });
    navItems.push(`<li><a href="${name}">${esc(label)}. ${esc(chTitle)}</a></li>`);
  });

  back.forEach((section, i) => {
    const name = `back${String(i + 1).padStart(2, '0')}.xhtml`;
    docs.push({ name, xhtml: xhtmlDoc(section.heading || title, matterDoc(section)) });
    if (section.inToc) navItems.push(`<li><a href="${name}">${esc(section.heading)}</a></li>`);
  });

  const navDoc = xhtmlDoc(
    'Contents',
    `<nav epub:type="toc" id="toc"><h1>Contents</h1>\n<ol>\n${navItems.join('\n')}\n</ol>\n</nav>`,
    true,
  );

  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    ...(cover
      ? [
          `<item id="cover-image" href="cover.${cover.ext}" ` +
            `media-type="${cover.ext === 'png' ? 'image/png' : 'image/jpeg'}" properties="cover-image"/>`,
        ]
      : []),
    ...docs.map((d, i) => `<item id="x${i}" href="${d.name}" media-type="application/xhtml+xml"/>`),
  ].join('\n');
  // The contents page is a page of the book, after the front matter, as well as the reader's menu.
  const firstChapter = docs.findIndex((d) => d.name.startsWith('ch'));
  const spine = docs
    .map((_, i) => `${i === firstChapter ? '<itemref idref="nav"/>\n' : ''}<itemref idref="x${i}"/>`)
    .join('\n');

  const opf =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">\n' +
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n' +
    `<dc:identifier id="bookid">${esc(bookId)}</dc:identifier>\n` +
    `<dc:title>${esc(title)}</dc:title>\n` +
    (author ? `<dc:creator>${esc(author)}</dc:creator>\n` : '') +
    '<dc:language>en</dc:language>\n' +
    `<meta property="dcterms:modified">${now}</meta>\n` +
    // The legacy EPUB 2 form. Several readers — including some Kindle paths — still look for it
    // when choosing the shelf thumbnail, and declaring both costs one line.
    (cover ? '<meta name="cover" content="cover-image"/>\n' : '') +
    '</metadata>\n' +
    `<manifest>\n${manifest}\n</manifest>\n` +
    `<spine>\n${spine}\n</spine>\n` +
    '</package>';

  const zip = new JSZip();
  // FIRST and STORED. JSZip writes entries in insertion order, so this must be added before
  // anything else, and with compression explicitly disabled.
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0" encoding="utf-8"?>\n' +
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n' +
      '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n' +
      '</container>',
  );
  zip.file('OEBPS/content.opf', opf);
  zip.file('OEBPS/style.css', CSS);
  zip.file('OEBPS/nav.xhtml', navDoc);
  // Already a compressed image format; deflating again costs time and saves nothing.
  if (cover) zip.file(`OEBPS/cover.${cover.ext}`, cover.data, { compression: 'STORE' });
  for (const d of docs) zip.file(`OEBPS/${d.name}`, d.xhtml);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function epubFilename(title: string): string {
  const safe = (title || 'book').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'book';
  return `${safe}.epub`;
}
