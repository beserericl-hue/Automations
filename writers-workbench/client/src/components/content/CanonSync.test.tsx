import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, waitFor, fireEvent } from '../../test/test-utils';
import { apiFetch } from '../../lib/api';
import CanonSync, { isOutlineMismatch } from './CanonSync';

vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), apiFetch: vi.fn() }));
const mockFetch = vi.mocked(apiFetch);

const PROPOSAL = {
  summary: 'The chapter is told by Yaowana.',
  outline: { pov_character: { from: 'Maka-Roan', to: 'Yaowana' }, beat: { from: 'Maka-Roan meets a trader', to: 'Yaowana meets Soan' }, reason: '' },
  characters: [],
  bible: [{ id: 'b1', action: 'update', entry_type: 'character', name: 'Maka-Roan', new_name: 'Yaowana', reason: '' }],
  skipped: [],
};

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (path: string) =>
    String(path).endsWith('/preview') ? ({ data: { proposal: PROPOSAL, empty: false } } as never) : ({ data: { outline_changed: true, bible_written: 1 } } as never),
  );
});

describe('outline mismatch findings', () => {
  it('recognises the "Follows the outline" finding and nothing else', () => {
    expect(isOutlineMismatch('Follows the outline: The planned beat names the POV character')).toBe(true);
    expect(isOutlineMismatch('Flat paragraph: the pot')).toBe(false);
  });
});

describe('update outline and story bible from the chapter', () => {
  it('shows what would change, saves nothing until confirmed, and leaves out what is unticked', async () => {
    renderWithProviders(<CanonSync contentId="c1" finding="Follows the outline: x" onDone={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Update outline & story bible/ }));
    expect(await screen.findByTestId('canon-sync-preview')).toHaveTextContent('Yaowana meets Soan');
    expect(mockFetch.mock.calls.some(([p]) => String(p).endsWith('/apply'))).toBe(false);

    fireEvent.click(screen.getAllByRole('checkbox')[1]); // leave the bible rename out
    fireEvent.click(screen.getByRole('button', { name: 'Confirm changes' }));
    await waitFor(() => expect(screen.getByTestId('canon-sync-done')).toBeInTheDocument());
    const call = mockFetch.mock.calls.find(([p]) => String(p).endsWith('/apply'))!;
    const body = JSON.parse(String((call[1] as { body: string }).body));
    expect(body.proposal.outline.pov_character).toBe('Yaowana');
    expect(body.proposal.bible).toEqual([]);
  });
});
