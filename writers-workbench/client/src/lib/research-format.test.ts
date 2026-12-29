import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { htmlToMarkdown, reportPreview, reportToEditorHtml, reportToHtml } from './research-format';

const MD = `# Title

Intro with **bold**, *italic* and a [source](https://example.org/a_b?x=1). Cited [3][12].

## 1. A section

**One.** *Two* **Three.**

- **first**  
  line two
- second
  - nested

1. one
2. two

| Kind | Date |
| --- | --- |
| Pot | **800** BCE |
| A \\| B | 400 |

---

> quoted
`;

describe('research report format', () => {
  it('shows Markdown as formatted HTML', () => {
    const html = reportToHtml(MD);
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<table>');
    expect(html).toMatch(/<a [^>]*target="_blank"/);
    expect(html).not.toContain('**');
  });

  it('shows a report already saved as HTML formatted too, and strips scripts', () => {
    const html = reportToHtml('<h1>T</h1><p>x<script>alert(1)</script></p>');
    expect(html).toBe('<h1>T</h1><p>x</p>');
  });

  it('comes back from the editor as the same Markdown', () => {
    const editor = new Editor({ extensions: [StarterKit, TableKit], content: reportToEditorHtml(MD) });
    expect(htmlToMarkdown(editor.getHTML())).toBe(MD);
    editor.destroy();
  });

  it('previews plain words, without the title or any Markdown signs', () => {
    expect(reportPreview('# Title\n\nSome **bold** words.\n\n- a')).toBe('Some bold words. a');
    expect(reportPreview('<h1>T</h1><p>One</p>')).toBe('One');
    expect(reportPreview('word '.repeat(100), 20)).toBe('word word word word…');
  });

  it('handles an empty report', () => {
    expect(reportToHtml(null)).toBe('');
    expect(htmlToMarkdown('<p></p>')).toBe('');
  });
});
