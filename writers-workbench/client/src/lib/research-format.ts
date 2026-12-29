/**
 * Research reports are stored as Markdown and shown as formatted text. This is both directions:
 * Markdown to HTML for reading and for opening the editor, and the editor's HTML back to Markdown.
 */
import TurndownService from 'turndown';
import { contentToHtml } from './content-utils';

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

/** Sanitized HTML for a stored report. Links open in a new tab, so a source never replaces the page. */
export function reportToHtml(content: string | null): string {
  const doc = parse(contentToHtml(content));
  doc.querySelectorAll('a[href]').forEach((a) => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
  return doc.body.innerHTML;
}

/**
 * The same HTML, for opening the editor. The editor drops a space that stands alone between two marked
 * phrases (`**One.** *Two*` became "One.Two"), so the space is moved to the end of the first of them.
 */
export function reportToEditorHtml(content: string | null): string {
  const doc = parse(reportToHtml(content));
  doc.querySelectorAll('strong, em, a, code, s, del').forEach((el) => {
    const space = el.nextSibling;
    if (space?.nodeType === 3 && space.nextSibling?.nodeType === 1 && /^\s+$/.test(space.textContent ?? '')) {
      el.append(' ');
      space.remove();
    }
  });
  return doc.body.innerHTML;
}

/** The first words of a report as plain text, without Markdown signs, for a collapsed row. */
export function reportPreview(content: string | null, max = 200): string {
  const doc = parse(contentToHtml(content));
  // The title is already on the row.
  doc.querySelector('h1')?.remove();
  const text = Array.from(doc.body.children)
    .map((el) => el.textContent ?? '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

const turndown = new TurndownService({
  headingStyle: 'atx',
  hr: '---',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  emDelimiter: '*',
});

// Citation marks such as [3] are everywhere in reports, and need no escaping to stay as they are.
const escape = turndown.escape.bind(turndown);
turndown.escape = (text) => escape(text).replace(/\\([[\]])/g, '$1');

// "## 1. Title" cannot be read as a list, so the number needs no escaping there.
turndown.addRule('heading', {
  filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  replacement: (content, node) =>
    content.trim()
      ? `\n\n${'#'.repeat(Number(node.nodeName[1]))} ${content.trim().replace(/^(\d+)\\\./, '$1.')}\n\n`
      : '',
});

turndown.addRule('strikethrough', {
  filter: ['s', 'del'],
  replacement: (content) => `~~${content}~~`,
});

// Turndown pads a list marker to four columns; one space is the usual form.
turndown.addRule('listItem', {
  filter: 'li',
  replacement: (content, node) => {
    const parent = node.parentNode as HTMLElement;
    let marker = '- ';
    if (parent.nodeName === 'OL') {
      const index = Array.prototype.indexOf.call(parent.children, node);
      marker = `${Number(parent.getAttribute('start') ?? 1) + index}. `;
    }
    const body = content.trim().replace(/\n/g, `\n${' '.repeat(marker.length)}`).replace(/^[ \t]+$/gm, '');
    return `${marker}${body}${node.nextSibling ? '\n' : ''}`;
  },
});

turndown.addRule('table', {
  filter: 'table',
  replacement: (_content, node) => {
    const rows = Array.from((node as HTMLTableElement).rows).map((row) =>
      Array.from(row.cells).map((cell) =>
        turndown
          .turndown(cell.innerHTML)
          .replace(/\|/g, '\\|')
          .replace(/\s*\n\s*/g, ' ')
          .trim(),
      ),
    );
    if (!rows.length) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const line = (cells: string[]) =>
      `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
    const [head, ...body] = rows;
    return `\n\n${[line(head), line(Array(width).fill('---')), ...body.map(line)].join('\n')}\n\n`;
  },
});

/** The editor's HTML as Markdown, for storing. */
export function htmlToMarkdown(html: string): string {
  const doc = parse(html);
  // The editor puts a paragraph inside every list item. Unwrapped, the list stays tight.
  doc.querySelectorAll('li > p:first-child').forEach((p) => p.replaceWith(...Array.from(p.childNodes)));
  const md = turndown.turndown(doc.body).trim();
  return md ? `${md}\n` : '';
}
