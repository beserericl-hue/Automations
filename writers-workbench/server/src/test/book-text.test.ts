/** Manuscript marks to book typography: what used to reach the page as "##", "*" and straight quotes. */
import { describe, expect, it } from 'vitest';
import { curlyQuotes, headingOfBlock, inlineRuns } from '../lib/book-text.js';
import { matterBlocks } from '../lib/bookmatter.js';
import { proseToXhtml } from '../lib/epub.js';
import { paragraphsOf } from '../lib/print-pdf.js';

describe('headings', () => {
  it('reads a heading line, and nothing that only looks like one', () => {
    expect(headingOfBlock('## 18PR8 The Ossuary')).toEqual({ level: 2, text: '18PR8 The Ossuary' });
    expect(headingOfBlock('#3 on the list')).toBeNull();
    expect(headingOfBlock('## Two\nlines')).toBeNull();
  });

  it('never prints the hash marks, in the EPUB or the paperback', () => {
    const text = 'Before.\n\n## 18PR8 The Ossuary\n\n"Read it again."';
    expect(proseToXhtml(text)).toContain('<h2 class="sec">18PR8 The Ossuary</h2>');
    expect(proseToXhtml(text)).not.toContain('##');
    expect(paragraphsOf(text).map((b) => [b.kind, b.text])).toEqual([
      ['p', 'Before.'],
      ['heading', '18PR8 The Ossuary'],
      ['p', '"Read it again."'],
    ]);
  });
});

describe('inline marks', () => {
  it('splits bold and italic and leaves arithmetic alone', () => {
    expect(inlineRuns('a *b* and **c d**.')).toEqual([{ text: 'a ' }, { text: 'b', italic: true }, { text: ' and ' }, { text: 'c d', bold: true }, { text: '.' }]);
    expect(inlineRuns('5 * 3 and 2 * 4')).toEqual([{ text: '5 * 3 and 2 * 4' }]);
  });
});

describe('curly quotes', () => {
  it.each([
    ['"Go," she said. "Now."', '“Go,” she said. “Now.”'],
    ["It's the dogs' bowl.", 'It’s the dogs’ bowl.'],
    ['"He said \'no,\'" she said.', '“He said ‘no,’” she said.'],
    ["'Tis late, and 'em too, in the '90s.", '’Tis late, and ’em too, in the ’90s.'],
    ['"I was—" He stopped.', '“I was—” He stopped.'],
    ['she said—"Go"', 'she said—“Go”'],
    ['"—and then?"', '“—and then?”'],
    ['*"Stray."* and "*Stray.*"', '*“Stray.”* and “*Stray.*”'],
    ['("Yes")', '(“Yes”)'],
  ])('%s', (a, b) => expect(curlyQuotes(a)).toBe(b));
});

describe("the author's note", () => {
  it('has headings, paragraphs and list items', () => {
    expect(matterBlocks('## One\n\nText\nwrapped.\n\n- **A**, x\n- B\n\n### Two')).toEqual([
      { text: 'One', style: 'h2' },
      { text: 'Text\nwrapped.', style: 'left' },
      { text: '**A**, x', style: 'bullet' },
      { text: 'B', style: 'bullet' },
      { text: 'Two', style: 'h3' },
    ]);
  });
});
