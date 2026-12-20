import { describe, it, expect } from 'vitest';
import { imageFromHtml, linkPreviewImage } from '../lib/link-preview.js';

describe('link preview picture', () => {
  it('reads og:image in either attribute order, resolves relative URLs, decodes &amp;', () => {
    expect(imageFromHtml('<meta property="og:image" content="https://cdn.example/a.png?x=1&amp;y=2">', 'https://s.example/p')).toBe('https://cdn.example/a.png?x=1&y=2');
    expect(imageFromHtml("<meta content='/img/c.jpg' property='og:image'>", 'https://s.example/p/q')).toBe('https://s.example/img/c.jpg');
  });
  it('falls back to twitter:image and refuses non-https pictures', () => {
    expect(imageFromHtml('<meta name="twitter:image" content="https://cdn.example/t.png">', 'https://s.example/')).toBe('https://cdn.example/t.png');
    expect(imageFromHtml('<meta property="og:image" content="http://insecure.example/a.png">', 'https://s.example/')).toBeNull();
    expect(imageFromHtml('<html><title>no tags</title></html>', 'https://s.example/')).toBeNull();
  });
  it('uses the YouTube thumbnail, and never fetches a non-https or private address', async () => {
    expect(await linkPreviewImage('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(await linkPreviewImage('http://example.com/a')).toBeNull();
    expect(await linkPreviewImage('https://127.0.0.1/a')).toBeNull();
    expect(await linkPreviewImage('')).toBeNull();
  });
});
