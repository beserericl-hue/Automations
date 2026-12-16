/**
 * EAN-13 barcodes for the back cover.
 *
 * A book's ISBN-13 IS an EAN-13 (the "Bookland" prefix 978/979), so the printed barcode is the ISBN
 * encoded in the standard retail symbology. Drawn as plain rectangles in an SVG, so it needs no
 * barcode font and rasterises identically everywhere.
 */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
/** Which of the left six digits use the G set, chosen by the first digit. */
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** The 13 digits of an ISBN-13, or null when it is not a valid one (wrong length or check digit). */
export function isbn13Digits(raw: string): string | null {
  const s = String(raw ?? '').replace(/[\s-]/g, '');
  if (!/^97[89]\d{10}$/.test(s)) return null;
  const sum = [...s.slice(0, 12)].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(s[12]) ? s : null;
}

/** The 95 modules of an EAN-13 as a string of 0/1. */
export function ean13Modules(digits: string): string {
  const first = Number(digits[0]);
  const parity = PARITY[first];
  let out = '101';
  for (let i = 0; i < 6; i += 1) {
    const d = Number(digits[i + 1]);
    out += parity[i] === 'L' ? L[d] : G[d];
  }
  out += '01010';
  for (let i = 0; i < 6; i += 1) out += R[Number(digits[i + 7])];
  return out + '101';
}

/**
 * The barcode as SVG rectangles on a white block, at (x, y) with the given outer size in pixels.
 * Returns the bars only; the digits underneath are set by the caller as glyph outlines.
 * `barBottom` is where the bars end, leaving the strip below for the printed number.
 */
export function ean13Bars(digits: string, x: number, y: number, w: number, h: number): { svg: string; barBottom: number } {
  const modules = ean13Modules(digits);
  const quiet = w * 0.09; // quiet zone each side
  const mw = (w - quiet * 2) / modules.length;
  const barTop = y + h * 0.1;
  const barBottom = y + h * 0.78;
  let svg = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff"/>`;
  for (let i = 0; i < modules.length; ) {
    if (modules[i] !== '1') {
      i += 1;
      continue;
    }
    let j = i;
    while (j < modules.length && modules[j] === '1') j += 1;
    svg += `<rect x="${(x + quiet + i * mw).toFixed(2)}" y="${barTop.toFixed(2)}" width="${((j - i) * mw).toFixed(2)}" height="${(barBottom - barTop).toFixed(2)}" fill="#000000"/>`;
    i = j;
  }
  return { svg, barBottom };
}
