/**
 * The picture LinkedIn shows for a link post: the link's own preview image.
 *
 *  - a YouTube link → its thumbnail;
 *  - any other https page → the page's `og:image` / `twitter:image`, read with the SSRF-guarded
 *    request (public hosts only, no unguarded redirects, capped body).
 *
 * Null when the link has none we can find, which is common and not an error.
 */
import { safeHttpsRequest } from './url-safety.js';

const YT = /(?:youtube\.com\/watch\?(?:[^#]*&)?v=|youtu\.be\/)([\w-]{11})/;

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? '') : null;
}

function decode(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/** The preview image URL a page's HTML names, made absolute against `base`; https only. */
export function imageFromHtml(html: string, base: string): string | null {
  const wanted = ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src'];
  const found = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? '').toLowerCase();
    const content = attr(tag, 'content');
    if (wanted.includes(key) && content && !found.has(key)) found.set(key, decode(content.trim()));
  }
  for (const key of wanted) {
    const raw = found.get(key);
    if (!raw) continue;
    try {
      const u = new URL(raw, base);
      if (u.protocol === 'https:' && u.href.length <= 2000) return u.href;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

export async function linkPreviewImage(sourceUrl: string | null | undefined): Promise<string | null> {
  const url = String(sourceUrl ?? '').trim();
  if (!url) return null;
  const yt = YT.exec(url);
  if (yt) return `https://img.youtube.com/vi/${yt[1]}/hqdefault.jpg`;
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let res;
    try {
      res = await safeHttpsRequest(current, {
        headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; LinkPreviewBot/1.0)' },
        timeoutMs: 8000,
        maxBytes: 300 * 1024,
      });
    } catch {
      return null; // not https, not public, unreachable
    }
    if (res.status >= 300 && res.status < 400 && res.location) {
      try {
        current = new URL(res.location, current).href;
      } catch {
        return null;
      }
      continue;
    }
    return res.status === 200 ? imageFromHtml(res.body, current) : null;
  }
  return null;
}
