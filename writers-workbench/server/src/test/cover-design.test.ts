import { describe, it, expect } from 'vitest';
import { ean13Modules, isbn13Digits } from '../lib/barcode.js';
import { designedArt } from '../lib/cover-design.js';
import { composeCoverWrap } from '../lib/cover.js';

describe('ISBN barcode', () => {
  it('accepts a valid ISBN-13 and rejects a bad check digit or an ISBN-10', () => {
    expect(isbn13Digits('978-0-306-40615-7')).toBe('9780306406157');
    expect(isbn13Digits('9780306406158')).toBeNull();
    expect(isbn13Digits('0306406152')).toBeNull();
  });
  it('encodes 95 modules with guard bars', () => {
    const m = ean13Modules('9780306406157');
    expect(m).toHaveLength(95);
    expect(m.startsWith('101')).toBe(true);
    expect(m.endsWith('101')).toBe(true);
    expect(m.slice(45, 50)).toBe('01010');
  });
});

describe('designed cover art', () => {
  it('is deterministic per title and needs no image model', async () => {
    const a = await designedArt({ title: 'The Ossuary', genreSlug: 'post-apocalyptic' });
    const b = await designedArt({ title: 'The Ossuary', genreSlug: 'post-apocalyptic' });
    const c = await designedArt({ title: 'Another', genreSlug: 'scifi-romance' });
    expect(a && b && c).toBeTruthy();
    expect(a!.equals(b!)).toBe(true);
    expect(a!.equals(c!)).toBe(false);
  });

  it('draws the ISBN barcode into the wrap only when an ISBN is given', async () => {
    const art = (await designedArt({ title: 'The Ossuary', genreSlug: null }))!;
    const base = { art, title: 'The Ossuary', author: 'A. Writer', pageCount: 300, trimWidthIn: 6, trimHeightIn: 9, blurb: 'A short blurb.' };
    const plain = await composeCoverWrap(base);
    const withIsbn = await composeCoverWrap({ ...base, isbn: '9780306406157' });
    expect(plain && withIsbn).toBeTruthy();
    expect(withIsbn!.png.equals(plain!.png)).toBe(false);
    expect(withIsbn!.widthIn).toBeCloseTo(plain!.widthIn, 5);
  });

  it('has a richer look, and a back-cover frame that repeats the front', async () => {
    const simple = (await designedArt({ title: 'T', genreSlug: 'scifi-romance', look: 'simple' }))!;
    const rich = (await designedArt({ title: 'T', genreSlug: 'scifi-romance', look: 'rich' }))!;
    expect(rich.equals(simple)).toBe(false);
    const base = { art: simple, title: 'T', author: 'A', pageCount: 300, trimWidthIn: 6, trimHeightIn: 9, blurb: 'Blurb.' };
    const plain = (await composeCoverWrap(base))!;
    const framed = (await composeCoverWrap({ ...base, backFrame: { genreSlug: 'scifi-romance', look: 'rich' } }))!;
    expect(framed.png.equals(plain.png)).toBe(false);
    expect(framed.widthIn).toBeCloseTo(plain.widthIn, 5);
  });
});
