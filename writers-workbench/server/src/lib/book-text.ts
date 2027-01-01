/**
 * How manuscript marks become book typography, in one place for every book file (the print interior,
 * the EPUB, the Word file for Kindle Create).
 *
 * The prose form carries `## Heading`, `- item`, `**bold**`, `*italic*` and typewriter quotes. Each
 * export used to interpret its own subset and print the rest as characters: a chapter's "## 18PR8"
 * reached the page with its hash marks, and the paperback lost every italic in the book.
 */

export interface Inline {
  text: string;
  italic?: boolean;
  bold?: boolean;
}

/** `## Heading` on its own. Null for anything else, including "#3 on the list". */
export function headingOfBlock(block: string): { level: number; text: string } | null {
  const m = /^(#{1,6})[ \t]+(\S[^\n]*)$/.exec(block.trim());
  return m ? { level: m[1].length, text: m[2].replace(/\s*#+\s*$/, '').trim() } : null;
}

/**
 * `**bold**` and `*italic*` to runs. The marked text may not start or end with a space, so
 * "5 * 3 and 2 * 4" stays arithmetic.
 */
export function inlineRuns(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*(\S|\S[^*\n]*\S)\*\*|\*(\S|\S[^*\n]*\S)\*/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push(m[1] != null ? { text: m[1], bold: true } : { text: m[2], italic: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Words that open with an apostrophe, not a quotation mark. */
const ELISION = /^(?:em|tis|twas|twere|twill|til|cause|bout|round|n|\d\ds?)(?![A-Za-z])/i;

/**
 * Typewriter quotes to printed ones. Asterisks are looked through, because `*"Go,"* she said` has
 * the mark between the quote and the word it belongs to. Quotes that are already curly are left.
 */
export function curlyQuotes(text: string): string {
  if (!/["']/.test(text)) return text;
  const near = (i: number, step: 1 | -1): string => {
    let j = i + step;
    while (text[j] === '*') j += step;
    return text[j] ?? '';
  };
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c !== '"' && c !== "'") {
      out += c;
      continue;
    }
    // What has been written so far already has its quotes turned, so `"'Go,'` nests correctly.
    const before = out.replace(/\*+$/, '').slice(-1);
    const after = near(i, 1);
    // After a dash it depends on what follows: `she said—"Go"` opens, `"I was—"` closes.
    const opens = /[–—-]/.test(before)
      ? /[\p{L}\p{N}]/u.test(after)
      : (before === '' || /[\s([{/“‘]/.test(before)) && after !== '' && !/\s/.test(after);
    if (c === '"') out += opens ? '“' : '”';
    else out += opens && !ELISION.test(text.slice(i + 1).replace(/^\*+/, '')) ? '‘' : '’';
  }
  return out;
}
