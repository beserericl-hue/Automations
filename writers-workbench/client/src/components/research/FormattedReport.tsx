import { useMemo } from 'react';
import { reportToHtml } from '../../lib/research-format';

/** A research report as formatted text. The stored form is Markdown; the reader never sees it. */
export default function FormattedReport({ content }: { content: string | null }) {
  // reportToHtml sanitizes.
  const html = useMemo(() => reportToHtml(content), [content]);
  return <div className="formatted-text" data-testid="formatted-report" dangerouslySetInnerHTML={{ __html: html }} />;
}
