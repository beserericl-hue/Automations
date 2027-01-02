/**
 * Clicking "Run Q/A Check" always says something when nothing starts.
 *
 * Only a credit refusal was shown before. Any other refusal, or a server that could not be reached,
 * left the button looking as if it had never been pressed.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderWithProviders, screen, fireEvent, waitFor } from '../../test/test-utils';
import QAReportPanel from './QAReportPanel';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe('QAReportPanel: a click that starts nothing says why', () => {
  it.each([
    ['a refusal', reply(502, { error: { message: 'The engine is busy' } }), /It did not start: The engine is busy/],
    ['no credits', reply(402, { error: { message: 'You need 5 credits' } }), /Not enough credits: You need 5 credits/],
    ['no connection', vi.fn(async () => { throw new Error('offline'); }) as typeof fetch, /server could not be reached/],
  ])('%s', async (_name, fetchStub, text) => {
    globalThis.fetch = fetchStub;
    renderWithProviders(<QAReportPanel metadata={{}} contentId="c1" contentTitle="Ch" chapterNumber={3} projectId="p" userId="u" contentText="x" />);
    fireEvent.click(screen.getByRole('button', { name: /Run Q\/A/ }));
    await waitFor(() => expect(screen.getByTestId('qa-credit-error')).toHaveTextContent(text));
  });
});
