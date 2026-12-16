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

export type Emblem = 'celestial' | 'ring' | 'skyline' | 'mountain' | 'columns' | 'hourglass' | 'mound' | 'vessel' | 'point' | 'strata';
export const EMBLEMS: Emblem[] = ['mound', 'vessel', 'point', 'strata', 'columns', 'hourglass', 'skyline', 'mountain', 'ring', 'celestial'];
export const EMBLEM_LABELS: Record<Emblem, string> = {
  mound: 'Burial mound under the sun',
  vessel: 'Clay vessel with a woven band',
  point: 'Stone projectile point',
  strata: 'Dig site: layers with a buried vessel',
  columns: 'Columns (ancient world)',
  hourglass: 'Hourglass (time)',
  skyline: 'Ruined skyline',
  mountain: 'Mountain and moon',
  ring: 'Rings (signal, network)',
  celestial: 'Crescent and star',
};

export interface Palette {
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
/** Colour schemes the author can pick by name. 'auto' follows the genre (or the emblem's own earthy scheme). */
export const COLOR_SCHEMES: Record<string, { label: string; glow: string; accent: string; accent2: string }> = {
  gold: { label: 'Gold on dark brown', glow: '#4a2a14', accent: '#e0a458', accent2: '#8a5a2b' },
  clay: { label: 'Terracotta clay', glow: '#3a1a12', accent: '#d9825b', accent2: '#8d3f26' },
  ochre: { label: 'Ochre and earth', glow: '#33281a', accent: '#d9b873', accent2: '#8c7440' },
  bone: { label: 'Bone on charcoal', glow: '#22221f', accent: '#e8e0cd', accent2: '#8d8672' },
  forest: { label: 'Forest green', glow: '#10281c', accent: '#8fd1a2', accent2: '#3d7a55' },
  river: { label: 'River teal', glow: '#0f2c33', accent: '#6fe0d0', accent2: '#2f8a83' },
  dusk: { label: 'Dusk violet', glow: '#2a1838', accent: '#d9b8f0', accent2: '#7d5aa5' },
  steel: { label: 'Steel blue', glow: '#16283f', accent: '#9fc4e8', accent2: '#4d6f96' },
  crimson: { label: 'Crimson', glow: '#3a1218', accent: '#e88f98', accent2: '#9a3a45' },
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
    case 'mound': {
      const base = cy + 175;
      const dome = (k: number): string => {
        const top = cy - 45 + k * 46;
        const l = c - 290 + k * 52;
        const r = c + 290 - k * 52;
        return `M ${l} ${base} C ${l + 100 - k * 12} ${base}, ${c - 135 + k * 24} ${top}, ${c} ${top} C ${c + 135 - k * 24} ${top}, ${r - 100 + k * 12} ${base}, ${r} ${base}`;
      };
      let s = `<circle cx="${c}" cy="${cy - 70}" r="150" fill="${B}" fill-opacity="0.5" stroke="${A}" stroke-width="3"/>`;
      s += `<circle cx="${c}" cy="${cy - 70}" r="176" fill="none" stroke="${A}" stroke-opacity="0.45" stroke-width="1.5" stroke-dasharray="3 8"/>`;
      s += `<g fill="#0c0805" stroke="${A}" stroke-width="2.5" stroke-opacity="0.7"><path d="M ${c - 350} ${base} C ${c - 330} ${base}, ${c - 320} ${cy + 80}, ${c - 285} ${cy + 80} C ${c - 250} ${cy + 80}, ${c - 240} ${base}, ${c - 220} ${base} Z"/>` +
        `<path d="M ${c + 220} ${base} C ${c + 240} ${base}, ${c + 250} ${cy + 95}, ${c + 285} ${cy + 95} C ${c + 320} ${cy + 95}, ${c + 330} ${base}, ${c + 350} ${base} Z"/></g>`;
      s += `<path d="${dome(0)} Z" fill="#0c0805" stroke="${A}" stroke-width="4"/>`;
      s += `<g fill="none" stroke="${A}" stroke-width="2" stroke-opacity="0.65">${dome(1)} ${dome(2)} ${dome(3)}</g>`;
      s += `<line x1="${c - 355}" y1="${base}" x2="${c + 355}" y2="${base}" stroke="${A}" stroke-width="3"/>`;
      let dots = '';
      for (let i = 0; i < 26; i += 1) dots += `<circle cx="${(c - 250 + rand() * 500).toFixed(1)}" cy="${(cy + 40 + rand() * 120).toFixed(1)}" r="${(1.5 + rand() * 2.5).toFixed(1)}"/>`;
      return s + `<g fill="${A}" fill-opacity="0.55">${dots}</g>`;
    }
    case 'vessel': {
      const body = `M ${c - 82} ${cy - 170} C ${c - 82} ${cy - 130}, ${c - 215} ${cy - 105}, ${c - 220} ${cy - 5} C ${c - 225} ${cy + 85}, ${c - 135} ${cy + 150}, ${c - 98} ${cy + 182} L ${c + 98} ${cy + 182} C ${c + 135} ${cy + 150}, ${c + 225} ${cy + 85}, ${c + 220} ${cy - 5} C ${c + 215} ${cy - 105}, ${c + 82} ${cy - 130}, ${c + 82} ${cy - 170} Z`;
      let zig = '';
      const y0 = cy - 62;
      for (let x = c - 230; x < c + 230; x += 34) zig += `<polygon points="${x},${y0 + 36} ${x + 17},${y0} ${x + 34},${y0 + 36}"/>`;
      let cord = '';
      for (let x = c - 260; x < c + 260; x += 22) cord += `<line x1="${x}" y1="${cy + 50}" x2="${x + 70}" y2="${cy + 190}"/>`;
      return (
        `<defs><clipPath id="pot"><path d="${body}"/></clipPath></defs>` +
        `<ellipse cx="${c}" cy="${cy + 188}" rx="150" ry="18" fill="${B}" fill-opacity="0.4"/>` +
        `<path d="${body}" fill="${B}" fill-opacity="0.45" stroke="${A}" stroke-width="4"/>` +
        `<g clip-path="url(#pot)"><g fill="${A}" fill-opacity="0.8">${zig}</g>` +
        `<g stroke="${A}" stroke-width="3"><line x1="${c - 260}" y1="${y0 - 12}" x2="${c + 260}" y2="${y0 - 12}"/><line x1="${c - 260}" y1="${y0 + 48}" x2="${c + 260}" y2="${y0 + 48}"/></g>` +
        `<g stroke="${A}" stroke-width="1.5" stroke-opacity="0.45">${cord}</g></g>` +
        `<ellipse cx="${c}" cy="${cy - 170}" rx="96" ry="17" fill="#0c0805" stroke="${A}" stroke-width="4"/>` +
        `<circle cx="${c}" cy="${cy - 20}" r="262" fill="none" stroke="${A}" stroke-opacity="0.4" stroke-width="1.5" stroke-dasharray="3 9"/>`
      );
    }
    case 'point': {
      const pt = `M ${c} ${cy - 215} C ${c + 62} ${cy - 135}, ${c + 124} ${cy - 40}, ${c + 114} ${cy + 40} L ${c + 62} ${cy + 96} L ${c + 80} ${cy + 124} L ${c + 38} ${cy + 132} L ${c + 30} ${cy + 198} L ${c - 30} ${cy + 198} L ${c - 38} ${cy + 132} L ${c - 80} ${cy + 124} L ${c - 62} ${cy + 96} L ${c - 114} ${cy + 40} C ${c - 124} ${cy - 40}, ${c - 62} ${cy - 135}, ${c} ${cy - 215} Z`;
      let flakes = '';
      for (let i = 0; i < 7; i += 1) {
        const y = cy - 130 + i * 38;
        const w = Math.min(100, 28 + i * 16);
        flakes += `<line x1="${c}" y1="${y + 24}" x2="${c + w}" y2="${y - 6}"/><line x1="${c}" y1="${y + 24}" x2="${c - w}" y2="${y - 6}"/>`;
      }
      return (
        `<circle cx="${c}" cy="${cy - 5}" r="255" fill="none" stroke="${A}" stroke-opacity="0.5" stroke-width="2"/>` +
        `<circle cx="${c}" cy="${cy - 5}" r="270" fill="none" stroke="${A}" stroke-opacity="0.3" stroke-width="1" stroke-dasharray="3 9"/>` +
        `<path d="${pt}" fill="${B}" fill-opacity="0.5" stroke="${A}" stroke-width="4" stroke-linejoin="round"/>` +
        `<g stroke="${A}" stroke-width="1.8" stroke-opacity="0.6" fill="none"><line x1="${c}" y1="${cy - 200}" x2="${c}" y2="${cy + 190}"/>${flakes}</g>`
      );
    }
    case 'strata': {
      const x0 = c - 290;
      const x1 = c + 290;
      const top = cy - 150;
      const bot = cy + 185;
      const layers = [0, 58, 120, 190, 262];
      let bands = '';
      layers.forEach((off, i) => {
        const y = top + off;
        let d = `M ${x0} ${y}`;
        for (let x = x0; x < x1; x += 58) d += ` Q ${x + 29} ${y + (i % 2 ? 9 : -9)} ${x + 58} ${y}`;
        bands += `<path d="${d}" fill="none" stroke="${A}" stroke-width="${i === 0 ? 4 : 2}" stroke-opacity="${i === 0 ? 1 : 0.6}"/>`;
      });
      let stones = '';
      for (let i = 0; i < 40; i += 1) stones += `<circle cx="${(x0 + 14 + rand() * 552).toFixed(1)}" cy="${(top + 14 + rand() * 330).toFixed(1)}" r="${(1.5 + rand() * 3).toFixed(1)}"/>`;
      const vx = c + 40;
      const vy = top + 205;
      return (
        `<defs><clipPath id="cut"><rect x="${x0}" y="${top}" width="${x1 - x0}" height="${bot - top}"/></clipPath></defs>` +
        `<rect x="${x0}" y="${top}" width="${x1 - x0}" height="${bot - top}" fill="${B}" fill-opacity="0.22"/>` +
        `<g clip-path="url(#cut)">${bands}<g fill="${A}" fill-opacity="0.45">${stones}</g></g>` +
        `<path d="M ${vx - 34} ${vy - 52} C ${vx - 34} ${vy - 36}, ${vx - 74} ${vy - 28}, ${vx - 74} ${vy + 6} C ${vx - 74} ${vy + 40}, ${vx - 48} ${vy + 58}, ${vx - 40} ${vy + 62} L ${vx + 40} ${vy + 62} C ${vx + 48} ${vy + 58}, ${vx + 74} ${vy + 40}, ${vx + 74} ${vy + 6} C ${vx + 74} ${vy - 28}, ${vx + 34} ${vy - 36}, ${vx + 34} ${vy - 52} Z" fill="#0c0805" stroke="${A}" stroke-width="3"/>` +
        `<rect x="${x0}" y="${top}" width="${x1 - x0}" height="${bot - top}" fill="none" stroke="${A}" stroke-width="3"/>` +
        `<g stroke="${A}" stroke-width="4"><line x1="${x0 - 34}" y1="${top - 6}" x2="${x0 - 34}" y2="${top - 90}"/><line x1="${x1 + 34}" y1="${top - 6}" x2="${x1 + 34}" y2="${top - 90}"/></g>` +
        `<line x1="${x0 - 34}" y1="${top - 70}" x2="${x1 + 34}" y2="${top - 70}" stroke="${A}" stroke-width="2" stroke-opacity="0.7"/>` +
        `<g fill="${A}"><polygon points="${x0 - 34},${top - 96} ${x0 - 22},${top - 80} ${x0 - 46},${top - 80}"/><polygon points="${x1 + 34},${top - 96} ${x1 + 46},${top - 80} ${x1 + 22},${top - 80}"/></g>`
      );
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

// --- What the author can direct -------------------------------------------------------------

/** The author's direction for a redo. Anything left out is chosen from the book itself. */
export interface DesignChoice {
  /** An emblem name, or 'auto' / absent to choose from the description. */
  emblem?: string;
  /** A colour scheme name from COLOR_SCHEMES, or 'auto' / absent. */
  palette?: string;
  /** A custom accent colour (#rrggbb); wins over `palette`. */
  accent?: string;
  /** Redo counter: a new number gives a new variation (and, in auto, the next-best emblem). */
  variant?: number;
  /** Free words: "a burial mound at dawn, green". Matched against emblems and colour names. */
  direction?: string;
}

/** Everything needed to draw the front art and the frame, so the front, back and exports agree. */
export interface DesignSpec {
  palette: Palette;
  emblem: Emblem;
  look: Look;
  seed: string;
  /** Name of the colour scheme used, or 'genre' / 'custom'. */
  scheme: string;
}

const EMBLEM_WORDS: Record<Emblem, string[]> = {
  mound: ['mound', 'burial', 'earthwork', 'tumulus', 'grave', 'cemeter', 'ossuar', 'bones', 'remains', 'repatriat', 'ancestor', 'indigenous', 'native', 'tribal', 'tribe', 'piscataway', 'algonquin', 'haudenosaunee', 'cherokee', 'navajo', 'dine', 'ancestral', 'sacred'],
  vessel: ['ceramic', 'pottery', 'potter', 'clay', 'vessel', 'urn', 'sherd', 'basket', 'weav'],
  point: ['arrowhead', 'projectile', 'flint', 'lithic', 'spear', 'knap', 'chert', 'obsidian', 'stone tool', 'hunter'],
  strata: ['excavat', 'dig', 'archaeolog', 'anthropolog', 'stratigraph', 'artifact', 'museum', 'trowel', 'layers', 'millennia', 'thousand years', 'archive'],
  columns: ['roman', 'rome', 'empire', 'republic', 'senate', 'temple', 'greek', 'athens', 'pharaoh', 'ancient'],
  hourglass: ['time travel', 'clock', 'century', 'centuries', 'hourglass', 'timeline'],
  skyline: ['city', 'ruin', 'apocalyp', 'wasteland', 'collapse', 'survivor'],
  mountain: ['mountain', 'expedition', 'frontier', 'wilderness', 'summit', 'trail'],
  ring: ['network', 'signal', 'algorithm', 'data', 'machine', 'orbit', 'artificial'],
  celestial: ['star', 'moon', 'cosmic', 'galaxy', 'planet', 'romance', 'love'],
};

const COLOR_WORDS: [string, string[]][] = [
  ['crimson', ['crimson', 'blood', 'scarlet', 'maroon', 'red']],
  ['clay', ['terracotta', 'orange', 'rust', 'copper']],
  ['ochre', ['ochre', 'sand', 'yellow', 'tan']],
  ['gold', ['gold', 'golden', 'brown', 'amber']],
  ['bone', ['bone', 'ivory', 'white', 'grey', 'gray', 'charcoal', 'silver']],
  ['forest', ['green', 'forest', 'moss', 'olive']],
  ['river', ['teal', 'turquoise', 'river', 'aqua', 'cyan']],
  ['dusk', ['purple', 'violet', 'lavender', 'dusk', 'plum']],
  ['steel', ['blue', 'navy', 'steel', 'indigo']],
];

/** An emblem's own earthy scheme when the author has not chosen colours, so a dig does not come out as a space opera. */
const EMBLEM_SCHEME: Partial<Record<Emblem, string>> = { mound: 'ochre', vessel: 'clay', point: 'bone', strata: 'gold' };

function words(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ')} `;
}

function score(text: string, list: string[]): number {
  let n = 0;
  for (const w of list) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(w, from);
      if (at < 0) break;
      n += 1;
      from = at + w.length;
    }
  }
  return n;
}

function mix(hex: string, toward: string, t: number): string {
  const a = hex.replace('#', '');
  const b = toward.replace('#', '');
  const ch = (i: number): string =>
    Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0');
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}

/**
 * The emblems that suit a book, best first, from its words. Direction counts twelve times a word in
 * the description. Always at least one entry (the genre's own emblem when the words say nothing).
 */
export function rankEmblems(text: string, direction: string, genreSlug: string | null | undefined): Emblem[] {
  const body = words(text);
  const dir = words(direction);
  const scored = EMBLEMS.map((e, i) => ({ e, i, n: score(body, EMBLEM_WORDS[e]) + score(dir, EMBLEM_WORDS[e]) * 12 }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.e);
  return scored.length ? scored.slice(0, 4) : [paletteFor(genreSlug).emblem];
}

/**
 * Turn the author's choices (all optional) and the book's own words into one concrete design.
 * Nothing is random except what the title and redo counter seed, so the same inputs always draw
 * the same cover.
 */
export function resolveDesign(opts: {
  title: string;
  genreSlug?: string | null;
  look?: Look;
  /** The book's description or back-cover copy: what `auto` reads. */
  text?: string;
  choice?: DesignChoice;
}): DesignSpec {
  const ch = opts.choice ?? {};
  const variant = Math.max(0, Math.floor(Number(ch.variant) || 0));
  const direction = String(ch.direction ?? '').slice(0, 300);
  const known = EMBLEMS.includes(ch.emblem as Emblem);
  const ranked = rankEmblems(`${opts.title} ${opts.text ?? ''}`, direction, opts.genreSlug);
  const emblem: Emblem = known ? (ch.emblem as Emblem) : ranked[variant % ranked.length];

  const base = paletteFor(opts.genreSlug);
  let palette: Palette = { ...base, emblem };
  let scheme = 'genre';
  const accent = /^#[0-9a-fA-F]{6}$/.test(String(ch.accent ?? '')) ? String(ch.accent).toLowerCase() : null;
  let name: string | null = ch.palette && ch.palette !== 'auto' && COLOR_SCHEMES[ch.palette] ? ch.palette : null;
  if (!accent && !name && direction) {
    const dir = words(direction);
    name = COLOR_WORDS.find(([, list]) => list.some((w) => dir.includes(` ${w} `)))?.[0] ?? null;
  }
  if (accent) {
    palette = { glow: mix(accent, '#000000', 0.82), accent, accent2: mix(accent, '#000000', 0.5), emblem };
    scheme = 'custom';
  } else {
    if (!name && EMBLEM_SCHEME[emblem] && ranked.includes(emblem)) name = EMBLEM_SCHEME[emblem]!;
    if (name && COLOR_SCHEMES[name]) {
      const c = COLOR_SCHEMES[name];
      palette = { glow: c.glow, accent: c.accent, accent2: c.accent2, emblem };
      scheme = name;
    }
  }
  return {
    palette,
    emblem,
    look: opts.look === 'rich' ? 'rich' : 'simple',
    seed: `${opts.title}|${opts.genreSlug ?? ''}${variant ? `|v${variant}` : ''}`,
    scheme,
  };
}

type Sharp = (b: Buffer) => { png(): { toBuffer(): Promise<Buffer> } };
async function loadSharp(): Promise<Sharp> {
  const mod = (await import('sharp')) as unknown as { default?: Sharp };
  return mod.default ?? (mod as unknown as Sharp);
}

/** Make the emblem fill more of the page now that no frame shares the canvas. */
const EMBLEM_SCALE = 1.18;

/** The square cover picture, as PNG, or null when sharp is unavailable. The frame is drawn separately, around the whole panel. */
export async function designedArt(spec: DesignSpec): Promise<Buffer | null> {
  try {
    const sharp = await loadSharp();
    const p = spec.palette;
    const rand = rng(spec.seed);
    const cx = SIZE / 2;
    const cy = HEIGHT / 2 + 16;
    let dust = '';
    for (let i = 0; i < (spec.look === 'rich' ? 320 : 170); i += 1) {
      const x = 60 + rand() * (SIZE - 120);
      const y = 60 + rand() * (SIZE - 120);
      const r = rand() < 0.08 ? 2.6 : rand() * 1.4 + 0.5;
      dust += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${p.accent}" fill-opacity="${(0.2 + rand() * 0.55).toFixed(2)}"/>`;
    }
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
      `<defs><radialGradient id="g" cx="50%" cy="46%" r="62%"><stop offset="0" stop-color="${p.glow}"/><stop offset="0.7" stop-color="${OUTER}"/><stop offset="1" stop-color="${OUTER}"/></radialGradient></defs>` +
      `<rect width="${SIZE}" height="${SIZE}" fill="url(#g)"/>` +
      dust +
      (spec.look === 'rich' ? richBackdrop(p) : '') +
      `<g transform="translate(${cx} ${cy}) scale(${EMBLEM_SCALE}) translate(${-cx} ${-cy})">${emblemSvg(spec.emblem, p, rand)}</g>` +
      '</svg>';
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    return null;
  }
}

/**
 * The frame, sized to a whole cover panel on a transparent ground. The back and the front use the
 * very same call at the very same size, so they match exactly.
 */
export async function designedFrame(spec: DesignSpec, widthPx: number, heightPx: number): Promise<Buffer | null> {
  try {
    const sharp = await loadSharp();
    const scale = widthPx / SIZE;
    const hUnits = heightPx / scale;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${SIZE} ${hUnits.toFixed(2)}">` +
      frameSvg(spec.palette, SIZE, hUnits, spec.look) +
      '</svg>';
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    return null;
  }
}
