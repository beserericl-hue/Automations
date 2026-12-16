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

export type Look = 'simple' | 'rich';

/** A spiral flourish curling out of a corner, in design units, pointing into the page. */
function curl(x: number, y: number, sx: number, sy: number, accent: string): string {
  const pt = (dx: number, dy: number): string => `${(x + sx * dx).toFixed(1)} ${(y + sy * dy).toFixed(1)}`;
  return (
    `<g fill="none" stroke="${accent}" stroke-width="2" stroke-linecap="round">` +
    `<path d="M ${pt(26, 26)} C ${pt(70, 20)} ${pt(110, 40)} ${pt(112, 78)} C ${pt(114, 104)} ${pt(92, 112)} ${pt(80, 98)} C ${pt(70, 86)} ${pt(80, 72)} ${pt(92, 76)}"/>` +
    `<path d="M ${pt(26, 26)} C ${pt(20, 70)} ${pt(40, 110)} ${pt(78, 112)} C ${pt(104, 114)} ${pt(112, 92)} ${pt(98, 80)} C ${pt(86, 70)} ${pt(72, 80)} ${pt(76, 92)}"/>` +
    `<path d="M ${pt(40, 12)} C ${pt(70, 8)} ${pt(96, 18)} ${pt(120, 12)}" stroke-opacity="0.6"/>` +
    `<path d="M ${pt(12, 40)} C ${pt(8, 70)} ${pt(18, 96)} ${pt(12, 120)}" stroke-opacity="0.6"/></g>` +
    `<circle cx="${(x + sx * 92).toFixed(1)}" cy="${(y + sy * 92).toFixed(1)}" r="4" fill="${accent}"/>`
  );
}

/**
 * The frame, in design units (a page `W` wide and `H` tall): a double rule with a diamond at each
 * corner and at the middle of each side. The rich look adds a third rule, a spiral flourish at each
 * corner, a chain of dots along the inner rule and a lozenge at the side middles.
 */
export function frameSvg(p: Palette, W: number, H: number, look: Look): string {
  const m = 70;
  const m2 = 92;
  const lo = m;
  const hi = W - m;
  const vhi = H - m;
  let s = `<g fill="none" stroke="${p.accent}" stroke-opacity="0.9">`;
  s += `<rect x="${lo}" y="${lo}" width="${hi - lo}" height="${vhi - lo}" stroke-width="4"/>`;
  s += `<rect x="${m2}" y="${m2}" width="${W - m2 * 2}" height="${H - m2 * 2}" stroke-width="1.5" stroke-opacity="0.7"/>`;
  if (look === 'rich') {
    s += `<rect x="${m2 + 12}" y="${m2 + 12}" width="${W - (m2 + 12) * 2}" height="${H - (m2 + 12) * 2}" stroke-width="1" stroke-opacity="0.45" stroke-dasharray="2 7" stroke-linecap="round"/>`;
  }
  s += '</g>';
  const corner = (x: number, y: number, sx: number, sy: number): string =>
    `<g fill="none" stroke="${p.accent}" stroke-width="2.5"><path d="M ${x} ${y + sy * 70} Q ${x} ${y} ${x + sx * 70} ${y}"/><path d="M ${x + sx * 14} ${y + sy * 90} Q ${x + sx * 14} ${y + sy * 14} ${x + sx * 90} ${y + sy * 14}" stroke-opacity="0.6"/></g>` +
    `<g fill="${p.accent}"><polygon points="${x + sx * 22},${y + sy * 22} ${x + sx * 36},${y + sy * 14} ${x + sx * 50},${y + sy * 22} ${x + sx * 36},${y + sy * 30}"/></g>` +
    (look === 'rich' ? curl(x, y, sx, sy, p.accent) : '');
  s += corner(lo, lo, 1, 1) + corner(hi, lo, -1, 1) + corner(lo, vhi, 1, -1) + corner(hi, vhi, -1, -1);
  const mid = W / 2;
  const midY = H / 2;
  const lozenge = (cx: number, cy: number, rx: number, ry: number): string =>
    `<polygon points="${cx - rx},${cy} ${cx},${cy - ry} ${cx + rx},${cy} ${cx},${cy + ry}"/>`;
  s += `<g fill="${p.accent}">${lozenge(mid, lo, 14, 12)}${lozenge(mid, vhi, 14, 12)}`;
  if (look === 'rich') {
    s += `${lozenge(lo, midY, 12, 14)}${lozenge(hi, midY, 12, 14)}`;
    for (let i = 1; i <= 3; i += 1) {
      const d = 34 * i + 10;
      s += `<circle cx="${mid - d}" cy="${lo}" r="3"/><circle cx="${mid + d}" cy="${lo}" r="3"/><circle cx="${mid - d}" cy="${vhi}" r="3"/><circle cx="${mid + d}" cy="${vhi}" r="3"/>`;
      s += `<circle cx="${lo}" cy="${midY - d}" r="3"/><circle cx="${lo}" cy="${midY + d}" r="3"/><circle cx="${hi}" cy="${midY - d}" r="3"/><circle cx="${hi}" cy="${midY + d}" r="3"/>`;
    }
  }
  return s + '</g>';
}

/** Extra background for the rich look: rays and rings behind the emblem, and swags beneath it. */
function richBackdrop(p: Palette): string {
  const cx = SIZE / 2;
  const cy = HEIGHT / 2 + 16;
  let s = `<g stroke="${p.accent}" stroke-opacity="0.16" stroke-width="1.5">`;
  for (let i = 0; i < 48; i += 1) {
    const a = (Math.PI * 2 * i) / 48;
    s += `<line x1="${(cx + Math.cos(a) * 260).toFixed(1)}" y1="${(cy + Math.sin(a) * 260).toFixed(1)}" x2="${(cx + Math.cos(a) * 372).toFixed(1)}" y2="${(cy + Math.sin(a) * 372).toFixed(1)}"/>`;
  }
  s += '</g>';
  s += `<g fill="none" stroke="${p.accent}"><circle cx="${cx}" cy="${cy}" r="256" stroke-opacity="0.5" stroke-width="2"/><circle cx="${cx}" cy="${cy}" r="268" stroke-opacity="0.3" stroke-width="1" stroke-dasharray="3 9"/></g>`;
  // A vine along the lower rule, mirrored.
  const y0 = HEIGHT - 150;
  const vine = (dir: number): string => {
    const x0 = cx;
    let d = `M ${x0} ${y0}`;
    for (let i = 0; i < 4; i += 1) {
      const x1 = x0 + dir * (60 + i * 90);
      d += ` Q ${x0 + dir * (30 + i * 90)} ${y0 + (i % 2 ? -26 : 26)} ${x1} ${y0}`;
    }
    let leaves = '';
    for (let i = 0; i < 4; i += 1) {
      const lx = x0 + dir * (60 + i * 90);
      leaves += `<ellipse cx="${lx}" cy="${y0 - 16}" rx="7" ry="14" transform="rotate(${dir * 30} ${lx} ${y0 - 16})"/>`;
    }
    return `<path d="${d}" fill="none" stroke="${p.accent}" stroke-opacity="0.7" stroke-width="2.5"/><g fill="${p.accent2}" fill-opacity="0.8">${leaves}</g>`;
  };
  return s + vine(1) + vine(-1);
}

/** The genre key a project's slug maps to; anything unknown gets the neutral design. */
export function paletteFor(genreSlug: string | null | undefined): Palette {
  return PALETTES[String(genreSlug ?? '')] ?? FALLBACK;
}

/** The square cover picture, as PNG, or null when sharp is unavailable. */
export async function designedArt(opts: { title: string; genreSlug?: string | null; look?: Look }): Promise<Buffer | null> {
  try {
    const mod = (await import('sharp')) as unknown as { default?: (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } } };
    const sharp = mod.default ?? (mod as unknown as (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } });
    const p = paletteFor(opts.genreSlug);
    const look: Look = opts.look === 'rich' ? 'rich' : 'simple';
    const rand = rng(`${opts.title}|${opts.genreSlug ?? ''}`);
    let dust = '';
    for (let i = 0; i < (opts.look === 'rich' ? 320 : 170); i += 1) {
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
      (look === 'rich' ? richBackdrop(p) : '') +
      emblemSvg(p.emblem, p, rand) +
      frameSvg(p, SIZE, HEIGHT, look) +
      '</svg>';
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    return null;
  }
}

/**
 * The same frame, sized to a whole back-cover panel, on a transparent ground. The panel keeps the
 * front's frame design (scaled to the panel's width) so the two covers read as one object.
 */
export async function designedBackFrame(opts: {
  genreSlug?: string | null;
  look?: Look;
  widthPx: number;
  heightPx: number;
}): Promise<Buffer | null> {
  try {
    const mod = (await import('sharp')) as unknown as { default?: (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } } };
    const sharp = mod.default ?? (mod as unknown as (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } });
    const p = paletteFor(opts.genreSlug);
    const look: Look = opts.look === 'rich' ? 'rich' : 'simple';
    const scale = opts.widthPx / SIZE;
    const hUnits = opts.heightPx / scale;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${opts.widthPx}" height="${opts.heightPx}" viewBox="0 0 ${SIZE} ${hUnits.toFixed(2)}">` +
      frameSvg(p, SIZE, hUnits, look) +
      '</svg>';
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    return null;
  }
}
