/**
 * A designed cover picture, with no image generation anywhere.
 *
 * WHY. Amazon and other publishers question or refuse AI-generated art, so the picture on the cover
 * is built here from geometry: a genre palette, a starfield or grain, an ornamental frame and a
 * single emblem, all as SVG paths rasterised by sharp. The same title always gives the same cover
 * (the seed is the title), so a rebuild never changes a cover the author has already approved.
 *
 * It returns the SQUARE art the rest of the cover pipeline already expects (cover.ts places it under
 * the title block and sets the title and author as outlined type), so the ebook cover, the paperback
 * wrap and the hardcover wrap all use it unchanged. The outer colour is the pipeline's own
 * background so the join is invisible.
 */

const OUTER = '#130c07';
const SIZE = 1024;
/** The drawing's height inside the square canvas. The pipeline stretches the art to a square, and the author line sits over its bottom edge, so the frame stops short of it. */
const HEIGHT = 860;

export type Emblem = 'celestial' | 'ring' | 'skyline' | 'mountain' | 'columns' | 'hourglass';

interface Palette {
  glow: string;
  accent: string;
  accent2: string;
  emblem: Emblem;
}

const PALETTES: Record<string, Palette> = {
  'post-apocalyptic': { glow: '#4a2a14', accent: '#e0a458', accent2: '#8a5a2b', emblem: 'skyline' },
  'political-scifi': { glow: '#16283f', accent: '#9fc4e8', accent2: '#4d6f96', emblem: 'ring' },
  'historical-time-travel': { glow: '#2d2415', accent: '#d9b873', accent2: '#8c7440', emblem: 'hourglass' },
  'ai-marketing': { glow: '#0f2c33', accent: '#6fe0d0', accent2: '#2f8a83', emblem: 'ring' },
  'political-history': { glow: '#2f1a1a', accent: '#d9a0a0', accent2: '#8d4f4f', emblem: 'columns' },
  'ancient-history': { glow: '#33281a', accent: '#e3c27a', accent2: '#947a3c', emblem: 'columns' },
  'metaphysical-romance': { glow: '#2a1838', accent: '#e6c2f0', accent2: '#8c5aa5', emblem: 'celestial' },
  'scifi-romance': { glow: '#1d1a40', accent: '#f0c98b', accent2: '#6f63b5', emblem: 'celestial' },
};
const FALLBACK: Palette = { glow: '#1f2433', accent: '#d8c9a3', accent2: '#7d7355', emblem: 'mountain' };

/** Small deterministic PRNG so a title always draws the same sky. */
function rng(seed: string): () => number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function star(cx: number, cy: number, r: number, points: number, inner: number): string {
  const pts: string[] = [];
  for (let i = 0; i < points * 2; i += 1) {
    const ang = (Math.PI * i) / points - Math.PI / 2;
    const rad = i % 2 ? r * inner : r;
    pts.push(`${(cx + Math.cos(ang) * rad).toFixed(1)},${(cy + Math.sin(ang) * rad).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(' ')}"/>`;
}

function emblemSvg(kind: Emblem, p: Palette, rand: () => number): string {
  const c = SIZE / 2;
  const cy = HEIGHT / 2 + 16;
  const A = p.accent;
  const B = p.accent2;
  switch (kind) {
    case 'celestial':
      return (
        `<g fill="none" stroke="${A}" stroke-width="5">` +
        `<path d="M ${c + 70} ${cy - 210} A 230 230 0 1 0 ${c + 70} ${cy + 210} A 175 175 0 1 1 ${c + 70} ${cy - 210} Z" fill="${B}" fill-opacity="0.35"/>` +
        `<path d="M ${c + 70} ${cy - 175} A 195 195 0 1 0 ${c + 70} ${cy + 175}" stroke-opacity="0.6" stroke-width="2"/></g>` +
        `<g fill="${A}">${star(c + 60, cy, 150, 8, 0.28)}</g>` +
        `<g fill="${A}" fill-opacity="0.9">${star(c + 60, cy, 38, 4, 0.5)}</g>`
      );
    case 'ring': {
      let s = `<g fill="none" stroke="${A}">`;
      for (let i = 0; i < 5; i += 1) s += `<circle cx="${c}" cy="${cy}" r="${70 + i * 38}" stroke-width="${i === 2 ? 5 : 2}" stroke-opacity="${1 - i * 0.14}"/>`;
      for (let i = 0; i < 12; i += 1) {
        const a = (Math.PI * 2 * i) / 12;
        s += `<line x1="${c + Math.cos(a) * 50}" y1="${cy + Math.sin(a) * 50}" x2="${c + Math.cos(a) * 225}" y2="${cy + Math.sin(a) * 225}" stroke-width="1.5" stroke-opacity="0.55"/>`;
      }
      return s + `</g><circle cx="${c}" cy="${cy}" r="18" fill="${A}"/>`;
    }
    case 'skyline': {
      let s = `<circle cx="${c}" cy="${cy - 60}" r="150" fill="${B}" fill-opacity="0.45"/><circle cx="${c}" cy="${cy - 60}" r="150" fill="none" stroke="${A}" stroke-width="3"/><g fill="#0c0805" stroke="${A}" stroke-width="2.5">`;
      let x = c - 260;
      while (x < c + 250) {
        const w = 30 + Math.floor(rand() * 40);
        const h = 70 + Math.floor(rand() * 190);
        const lean = rand() < 0.35 ? Math.floor(rand() * 18) : 0;
        s += `<polygon points="${x},${cy + 170} ${x},${cy + 170 - h} ${x + w - lean},${cy + 170 - h - lean} ${x + w},${cy + 170 - h * 0.8} ${x + w},${cy + 170}"/>`;
        x += w + 4;
      }
      return s + `</g><line x1="${c - 290}" y1="${cy + 170}" x2="${c + 290}" y2="${cy + 170}" stroke="${A}" stroke-width="3"/>`;
    }
    case 'mountain':
      return (
        `<circle cx="${c}" cy="${cy - 90}" r="95" fill="${B}" fill-opacity="0.5" stroke="${A}" stroke-width="3"/>` +
        `<g fill="#0c0805" stroke="${A}" stroke-width="3"><polygon points="${c - 290},${cy + 170} ${c - 120},${cy - 70} ${c - 30},${cy + 30} ${c + 90},${cy - 120} ${c + 290},${cy + 170}"/></g>` +
        `<polygon points="${c + 90},${cy - 120} ${c + 55},${cy - 60} ${c + 90},${cy - 75} ${c + 120},${cy - 55}" fill="${A}"/>`
      );
    case 'columns': {
      let s = `<g stroke="${A}" stroke-width="3" fill="${B}" fill-opacity="0.35">`;
      s += `<polygon points="${c - 270},${cy - 130} ${c},${cy - 230} ${c + 270},${cy - 130}" fill-opacity="0.6"/>`;
      for (let i = 0; i < 5; i += 1) s += `<rect x="${c - 235 + i * 100}" y="${cy - 110}" width="52" height="270" rx="4"/>`;
      return s + `<rect x="${c - 285}" y="${cy + 165}" width="570" height="26"/><rect x="${c - 300}" y="${cy + 191}" width="600" height="22"/></g>`;
    }
    case 'hourglass':
    default:
      return (
        `<g stroke="${A}" stroke-width="4" fill="${B}" fill-opacity="0.35">` +
        `<polygon points="${c - 130},${cy - 210} ${c + 130},${cy - 210} ${c + 16},${cy} ${c + 130},${cy + 210} ${c - 130},${cy + 210} ${c - 16},${cy}"/></g>` +
        `<g stroke="${A}" stroke-width="7"><line x1="${c - 160}" y1="${cy - 215}" x2="${c + 160}" y2="${cy - 215}"/><line x1="${c - 160}" y1="${cy + 215}" x2="${c + 160}" y2="${cy + 215}"/></g>` +
        `<polygon points="${c - 70},${cy + 205} ${c + 70},${cy + 205} ${c},${cy + 90}" fill="${A}" fill-opacity="0.8"/>`
      );
  }
}

/** The frame: a double rule with a diamond at each corner and a flourish at the middle of each side. */
function frameSvg(p: Palette): string {
  const m = 70;
  const m2 = 92;
  const lo = m;
  const hi = SIZE - m;
  const vhi = HEIGHT - m;
  let s = `<g fill="none" stroke="${p.accent}" stroke-opacity="0.9">`;
  s += `<rect x="${lo}" y="${lo}" width="${hi - lo}" height="${vhi - lo}" stroke-width="4"/>`;
  s += `<rect x="${m2}" y="${m2}" width="${SIZE - m2 * 2}" height="${HEIGHT - m2 * 2}" stroke-width="1.5" stroke-opacity="0.7"/>`;
  s += '</g>';
  const corner = (x: number, y: number, sx: number, sy: number): string =>
    `<g fill="none" stroke="${p.accent}" stroke-width="2.5"><path d="M ${x} ${y + sy * 70} Q ${x} ${y} ${x + sx * 70} ${y}"/><path d="M ${x + sx * 14} ${y + sy * 90} Q ${x + sx * 14} ${y + sy * 14} ${x + sx * 90} ${y + sy * 14}" stroke-opacity="0.6"/></g>` +
    `<g fill="${p.accent}"><polygon points="${x + sx * 22},${y + sy * 22} ${x + sx * 36},${y + sy * 14} ${x + sx * 50},${y + sy * 22} ${x + sx * 36},${y + sy * 30}"/></g>`;
  s += corner(lo, lo, 1, 1) + corner(hi, lo, -1, 1) + corner(lo, vhi, 1, -1) + corner(hi, vhi, -1, -1);
  const mid = SIZE / 2;
  s += `<g fill="${p.accent}"><polygon points="${mid - 14},${lo} ${mid},${lo - 12} ${mid + 14},${lo} ${mid},${lo + 12}"/><polygon points="${mid - 14},${vhi} ${mid},${vhi - 12} ${mid + 14},${vhi} ${mid},${vhi + 12}"/></g>`;
  return s;
}

/** The genre key a project's slug maps to; anything unknown gets the neutral design. */
export function paletteFor(genreSlug: string | null | undefined): Palette {
  return PALETTES[String(genreSlug ?? '')] ?? FALLBACK;
}

/** The square cover picture, as PNG, or null when sharp is unavailable. */
export async function designedArt(opts: { title: string; genreSlug?: string | null }): Promise<Buffer | null> {
  try {
    const mod = (await import('sharp')) as unknown as { default?: (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } } };
    const sharp = mod.default ?? (mod as unknown as (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } });
    const p = paletteFor(opts.genreSlug);
    const rand = rng(`${opts.title}|${opts.genreSlug ?? ''}`);
    let dust = '';
    for (let i = 0; i < 170; i += 1) {
      const x = 110 + rand() * (SIZE - 220);
      const y = 110 + rand() * (HEIGHT - 220);
      const r = rand() < 0.08 ? 2.6 : rand() * 1.4 + 0.5;
      dust += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${p.accent}" fill-opacity="${(0.25 + rand() * 0.6).toFixed(2)}"/>`;
    }
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
      `<defs><radialGradient id="g" cx="50%" cy="42%" r="62%"><stop offset="0" stop-color="${p.glow}"/><stop offset="0.7" stop-color="${OUTER}"/><stop offset="1" stop-color="${OUTER}"/></radialGradient></defs>` +
      `<rect width="${SIZE}" height="${SIZE}" fill="url(#g)"/>` +
      dust +
      emblemSvg(p.emblem, p, rand) +
      frameSvg(p) +
      '</svg>';
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    return null;
  }
}
