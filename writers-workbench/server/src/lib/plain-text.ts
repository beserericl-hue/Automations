/**
 * The words of a chapter or quote, without markup: tags gone, the common entities decoded, markdown
 * emphasis dropped, whitespace collapsed. A chapter is plain text until the editor saves it, and HTML
 * after; a quote taken from one must still be recognised in the other.
 */
export function plainText(s: string): string {
  return s
    // A block boundary is a word break; an inline tag (<em>) sits inside a word as often as not.
    .replace(/<\/?(p|div|h[1-6]|li|ul|ol|blockquote|br|hr)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
