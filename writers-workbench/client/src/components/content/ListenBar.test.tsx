/** Hearing a chapter and marking where it lost you: what is asked of the server, and what keeps playing. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRef } from 'react';
import { act } from '@testing-library/react';
import { renderWithProviders, screen, waitFor, fireEvent } from '../../test/test-utils';
import ListenBar, { clock, type ListenBarHandle } from './ListenBar';
import { apiFetch } from '../../lib/api';

vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  apiFetch: vi.fn(),
}));
const api = vi.mocked(apiFetch);

const MARK = { id: 'm1', at_s: 62, quote: 'The rain went on and on.', note: '', state: 'open' };
let state: Record<string, unknown>;
let reads = 0;
const READY = { status: 'ready', url: 'https://x.supabase.co/a.mp3', built_at: 'b1', duration_s: 600 };

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  reads = 0;
  state = { project_id: 'p1', status: 'none', error: null, stale: false, rough: false, url: null, built_at: null, duration_s: null, words: 19000, voice: 'Marin', credits: 160, marks: [] };
  api.mockReset();
  api.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
    if (path.endsWith('/build')) { state = { ...state, status: 'queued' }; return { success: true } as never; }
    if (opts?.method === 'POST') { state = { ...state, marks: [MARK] }; return { success: true, data: MARK } as never; }
    if (opts?.method) return { success: true, data: {} } as never;
    reads += 1;
    // Every read signs a new link, as the server does.
    return { success: true, data: { ...state, url: state.url ? `${state.url}?token=${reads}` : null } } as never;
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
});

const player = () => document.querySelector('audio')!;
const calls = (method: string) => api.mock.calls.filter(([, o]) => (o as { method?: string } | undefined)?.method === method);

describe('ListenBar', () => {
  it('offers the conversion with its length, voice and price, then says it is being made', async () => {
    renderWithProviders(<ListenBar contentId="c1" />);
    const button = await screen.findByRole('button', { name: 'Convert to audio (160 credits)' });
    expect(screen.getByText(/1 h 35 min of listening, read by Marin/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Change the voice' })).toHaveAttribute('href', '/projects/p1/publish');
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Making the audio…' })).toBeDisabled();
  });

  it('shows why a recording failed and offers it again', async () => {
    state = { ...state, status: 'failed', error: '429 rate limited', credits: 0 };
    renderWithProviders(<ListenBar contentId="c1" />);
    expect(await screen.findByText('429 rate limited')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('marks the moment without stopping the reading or reloading the audio, and saves a note', async () => {
    state = { ...state, ...READY };
    renderWithProviders(<ListenBar contentId="c1" />);
    await screen.findByRole('button', { name: 'Listen' });
    const src = player().src;
    fireEvent.play(player());
    player().currentTime = 74.5;
    fireEvent.timeUpdate(player());
    expect(screen.getByText('1:14 / 10:00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'My attention drifted' }));
    expect(await screen.findByText('The rain went on and on.')).toBeInTheDocument();
    const [path, opts] = calls('POST')[0];
    expect(path).toBe('/api/audiobook/chapter/c1/marks');
    expect(JSON.parse(String((opts as { body: string }).body))).toEqual({ at_s: 74.5 });
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(player().src).toBe(src);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Why it lost you'), { target: { value: 'too much weather' } });
    fireEvent.submit(screen.getByTestId('listen-mark'));
    await waitFor(() => expect(calls('PATCH')).toHaveLength(1));
    expect(calls('PATCH')[0][0]).toBe('/api/audiobook/chapter/c1/marks/m1');
  });

  it('plays from a mark when the Review tab asks, and remembers the place for next time', async () => {
    state = { ...state, ...READY, marks: [MARK] };
    const ref = createRef<ListenBarHandle>();
    const { unmount } = renderWithProviders(<ListenBar ref={ref} contentId="c1" />);
    await screen.findByRole('button', { name: 'Go to the mark at 1:02' });
    Object.defineProperty(player(), 'readyState', { value: 4 });
    act(() => { expect(ref.current!.playMark('m1')).toBe(true); });
    expect(player().currentTime).toBe(62);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    fireEvent.timeUpdate(player());
    unmount();
    renderWithProviders(<ListenBar contentId="c1" />);
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.getByText('1:02 / 10:00')).toBeInTheDocument();
  });

  it('says when the chapter has moved on from the recording', async () => {
    state = { ...state, ...READY, stale: true };
    renderWithProviders(<ListenBar contentId="c1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record it again (160 credits)' }));
    await waitFor(() => expect(calls('POST')[0][0]).toBe('/api/audiobook/chapter/c1/build'));
  });

  it('writes times the way a player does', () => {
    expect([clock(0), clock(74.9), clock(3725)]).toEqual(['0:00', '1:14', '1:02:05']);
  });
});
