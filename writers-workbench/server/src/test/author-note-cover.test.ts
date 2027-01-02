/**
 * The author's note has no limit and can be seen as printed; the designed cover counts as the book's
 * cover, comes as the PDF KDP takes, and is known to be out of date when the book changes.
 */
import { describe, it, expect } from 'vitest';
import { buildPrompt, lengthProblems, limitOf } from '../lib/copy-assist.js';
import { buildMatterPreview } from '../lib/kdp-package.js';
import { buildDesignedCovers, coverInputsKey } from '../lib/cover-design-build.js';
import { assessReadiness, PUBLISHING_DEFAULTS } from '../routes/publishing.js';
import type { BookSource } from '../lib/book-source.js';

const NOTE = `## Names\n\n*The Ossuary* is a novel.\n\n- One\n\n${'The record is thin here and the book says so. '.repeat(360)}`;

describe("the author's note has no limit", () => {
  it('is never too long, and reaches the screen as null', () => {
    const limit = limitOf('authors_note', 'The Ossuary');
    expect(lengthProblems('authors_note', { value: NOTE, items: [], attribution: '' }, limit)).toEqual([]);
    expect(JSON.parse(JSON.stringify({ limit }))).toEqual({ limit: null });
  });
  it('a revision is told to keep the whole text and its marks, and given no character count', () => {
    const p = buildPrompt({ field: 'authors_note', mode: 'revise', instruction: 'fix the typos', current: NOTE }, limitOf('authors_note', 'T'), 'T');
    expect(p).toContain('return the WHOLE text');
    expect(p).not.toMatch(/at most .* characters/);
    expect(p).not.toContain('Infinity');
  });
  it('the fields a shop does limit keep their limits', () => {
    expect(limitOf('blurb', 'T')).toBe(4000);
    expect(buildPrompt({ field: 'blurb', mode: 'draft' }, 4000, 'T')).toContain('at most 4000 characters');
  });
});

describe('the printed pages of the note', () => {
  it('are set at the trim of the book, as many as it needs', async () => {
    const r = await buildMatterPreview({ field: 'authors_note', text: NOTE, title: 'The Ossuary', author: 'A. Writer', trim: '7x10', bodySize: 11, estimatedPages: 681 });
    expect(r.trim).toBe('7x10');
    expect(r.gutterInches).toBe(0.75);
    expect(r.pageCount).toBeGreaterThan(3);
    const { PDFParse } = (await import('pdf-parse')) as unknown as { PDFParse: new (o: { data: Uint8Array }) => { getText(): Promise<{ text: string }> } };
    const text = (await new PDFParse({ data: new Uint8Array(r.pdf) }).getText()).text;
    expect(text).toContain('Author’s Note');
    expect(text).toContain('Names');
    expect(text).not.toContain('##');
    expect(text).not.toContain('*');
  }, 30_000);
});

const source = (o: Partial<BookSource> = {}): BookSource =>
  ({
    title: 'The Ossuary', author: 'A. Writer', authorBio: 'Writes.', genreSlug: 'ancient-history',
    chapters: [{ title: 'One', chapter_number: 1, content_text: 'A sentence of the book. '.repeat(3000), status: 'draft' }],
    settings: { ...PUBLISHING_DEFAULTS, trim: '7x10', cover_style: 'designed' },
    marketing: { '1': { blurb: 'B', back_cover: 'Back.' } },
    ...o,
  }) as unknown as BookSource;

describe('the designed cover', () => {
  it('is not a missing cover, and was chosen', () => {
    const base = { chapterCount: 1, authorName: 'A', authorBio: 'b', hasCoverArt: false, coverChosen: false };
    const verdict = (cover_style: string) => assessReadiness({ ...base, outline: { _publishing: { cover_style } } });
    expect(JSON.stringify(verdict('designed'))).not.toMatch(/no cover art|cover not chosen/);
    expect(verdict('art').blockers.join()).toContain('no cover art');
  });

  it('comes as a one-page PDF at exactly two trims, the spine and the bleed', async () => {
    const r = await buildDesignedCovers(source(), 'ancient-history', 'paperback', 1, 'rich', { emblem: 'vessel', palette: 'steel' });
    const pdf = r.printPdf!.toString('latin1');
    expect(pdf.startsWith('%PDF')).toBe(true);
    expect(pdf.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(1);
    const [, , w, h] = /\/MediaBox\s*\[([^\]]+)\]/.exec(pdf)![1].trim().split(/\s+/).map(Number);
    expect(w / 72).toBeCloseTo(14 + r.pageCount! * 0.0025 + 0.25, 1);
    expect(h / 72).toBeCloseTo(10.25, 2);
    expect(r.wrap!.dpi).toBeGreaterThanOrEqual(300);
  }, 60_000);

  it('is out of date when the text, the back cover or the trim changes, and not otherwise', () => {
    const key = (s: BookSource, c = {}) => coverInputsKey(s, 'paperback', 1, 'rich', c);
    const now = key(source());
    expect(key(source(), { spine_pct: 55, variant: 0, accent: '' })).toBe(now);
    expect(key(source(), { emblem: 'mound' })).not.toBe(now);
    expect(key(source({ marketing: { '1': { blurb: 'B', back_cover: 'New.' } } as never }))).not.toBe(now);
    expect(key(source({ chapters: [{ title: 'One', chapter_number: 1, content_text: 'Shorter.', status: 'draft' }] as never }))).not.toBe(now);
    expect(key(source({ settings: { ...source().settings, trim: '6x9' } }))).not.toBe(now);
    // Keeping the drawn cover in the settings is not a change to the book.
    expect(key(source({ settings: { ...source().settings, cover_previews: { x: 1 } } as never }))).toBe(now);
  });
});
