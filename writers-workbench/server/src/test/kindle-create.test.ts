/** The Word file for Kindle Create: everything in the book is in it, and nothing prints as marks. */
import JSZip from 'jszip';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildKindleCreatePackage } from '../lib/kindle-create.js';
import type { BuildPackageOptions } from '../lib/kdp-package.js';

const book = (over: Partial<BuildPackageOptions> = {}): BuildPackageOptions => ({
  title: 'The Ossuary',
  author: 'A. Writer',
  authorBio: 'Lives by the river.',
  chapters: [
    { chapter_number: 1, title: 'The Bank', content_text: 'She said *no*.\n\n---\n\n## 18PR8\n\n"Again," he said.', status: 'draft' },
    { chapter_number: 2, title: 'The Pit', content_text: 'The end.', status: 'draft' },
  ],
  settings: {
    trim: '7x10', paper: 'cream', publisher: '', isbns: {}, dedication: 'For them.', epigraph: '', epigraph_attribution: '',
    authors_note: '## Names\n\nEvery **name** is real.\n\n- One', acknowledgements: '', body_size: 11,
  },
  ...over,
});

async function open(opts: BuildPackageOptions) {
  const pkg = await buildKindleCreatePackage(opts);
  const zip = await JSZip.loadAsync(pkg.zip);
  const name = Object.keys(zip.files).find((n) => n.endsWith('.docx'))!;
  const xml = await (await JSZip.loadAsync(await zip.file(name)!.async('nodebuffer'))).file('word/document.xml')!.async('string');
  return { pkg, files: Object.keys(zip.files), xml, text: xml.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '') };
}

describe('Kindle Create package', () => {
  it('holds the whole book in order', async () => {
    const { text } = await open(book());
    const order = ['Copyright ©', 'For them.', 'Contents', 'She said no.', 'The end.', 'Every name is real.', 'Lives by the river.'].map((t) => text.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toMatch(/##|\*\*|Draft/);
    expect(text).toContain('“Again,” he said.');
  });

  it('marks each chapter and the author’s note as Heading 1, and links them from the contents', async () => {
    const { xml } = await open(book());
    expect((xml.match(/w:val="Heading1"/g) ?? []).length).toBe(4); // 2 chapters, note, about the author
    for (const id of ['chapter_1', 'chapter_2', 'back_1', 'back_2']) {
      expect(xml).toContain(`w:anchor="${id}"`);
      expect(xml).toContain(`w:name="${id}"`);
    }
  });

  it('puts the cover beside the Word file, and says so when there is none', async () => {
    const bare = await open(book());
    expect(bare.pkg.missing).toEqual(['no cover yet']);
    const art = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#345' } }).png().toBuffer();
    const full = await open(book({ art }));
    expect(full.files).toContain('The-Ossuary-cover.jpg');
    expect(full.pkg.missing).toEqual([]);
  });

  it('refuses an empty book', async () => {
    await expect(buildKindleCreatePackage(book({ chapters: [] }))).rejects.toThrow('NO_CHAPTERS');
  });
});
