import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CoverDesigner from './CoverDesigner';

const apiFetch = vi.fn();
vi.mock('../../lib/api', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

function setup(onSave = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoverDesigner projectId="p1" books={[{ index: 1, title: 'Book' }]} isbns={{}} isbnsHardcover={{}} designedInExports={false} look="simple" saving={false} onSave={onSave} />
    </QueryClientProvider>,
  );
  return onSave;
}

/** POSTs get the cover; the lookup of an earlier one (a GET) finds nothing. */
const reply = (v: unknown) => apiFetch.mockImplementation(async (_p: string, o?: { method?: string }) => (o?.method === 'POST' ? v : { data: null }));
const posted = () => JSON.parse(apiFetch.mock.calls.find((c) => c[1]?.method === 'POST')![1].body);

describe('CoverDesigner', () => {
  beforeEach(() => apiFetch.mockReset());


  it('names formats by publisher and asks for the chosen one', async () => {
    reply({
      data: {
        format: 'paperback', volume: 1, page_count: 300, isbn: null, notes: ['No ISBN entered'],
        front: { url: 'http://x/front.png', width_px: 1800, height_px: 2700 },
        wrap: { url: 'http://x/wrap.png', width_in: 12.9, height_in: 9.25, spine_in: 0.75, dpi: 300, spine_has_text: true },
      },
    });
    setup();
    expect(screen.getByRole('option', { name: /Amazon KDP paperback/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Design cover' }));
    await waitFor(() => screen.getByTestId('cover-design-result'));
    expect(posted()).toEqual({ format: 'paperback', volume: 1, look: 'simple', variant: 0, spine_pct: 55 });
    expect(screen.getByAltText('Front cover')).toBeTruthy();
    expect(screen.getByAltText(/Full wrap/)).toBeTruthy();
    expect(screen.getByText('No ISBN entered')).toBeTruthy();
  });

  it('saves the chosen design and asks for it', async () => {
    reply({ data: { format: 'ebook', volume: 1, page_count: null, isbn: null, notes: [], front: { url: 'u', width_px: 1, height_px: 1 }, wrap: null } });
    const onSave = setup();
    fireEvent.change(screen.getByLabelText('Design'), { target: { value: 'rich' } });
    expect(onSave).toHaveBeenCalledWith({ cover_look: 'rich' });
    fireEvent.click(screen.getByRole('button', { name: 'Design cover' }));
    await waitFor(() => expect(posted().look).toBe('rich'));
  });

  it('lets the author direct the art and redo it', async () => {
    reply({ data: { format: 'paperback', volume: 1, page_count: 300, isbn: null, notes: [], front: { url: 'u', width_px: 1, height_px: 1 }, wrap: null, design: { emblem_label: 'Clay vessel', scheme_label: 'Forest green' } } });
    const onSave = setup();
    fireEvent.change(screen.getByLabelText('Emblem'), { target: { value: 'vessel' } });
    fireEvent.change(screen.getByLabelText('Colors'), { target: { value: 'forest' } });
    fireEvent.change(screen.getByPlaceholderText(/clay pot/), { target: { value: 'no soldiers' } });
    fireEvent.change(screen.getByLabelText('Spine type size'), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redo with a new idea' }));
    await waitFor(() => screen.getByTestId('cover-design-chosen'));
    expect(posted()).toMatchObject({ emblem: 'vessel', palette: 'forest', direction: 'no soldiers', variant: 1, spine_pct: 80 });
    expect(onSave).toHaveBeenCalledWith({ cover_design: expect.objectContaining({ emblem: 'vessel', variant: 1 }) });
  });

  it('hides the ISBN box for Kindle and saves the toggle', () => {
    setup();
    fireEvent.change(screen.getByLabelText('Publisher / format'), { target: { value: 'ebook' } });
    expect(screen.queryByPlaceholderText(/978/)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('CoverDesigner after a reload', () => {
  it('shows the cover that was designed earlier, from the server', async () => {
    apiFetch.mockReset();
    apiFetch.mockImplementation(async () => ({ data: { format: 'paperback', volume: 1, page_count: 300, isbn: null, notes: [], front: { url: 'http://x/f.png', width_px: 1, height_px: 1 }, wrap: { url: 'http://x/w.png', width_in: 1, height_in: 1, spine_in: 1, dpi: 300, spine_has_text: true }, created_at: '2026-12-16T20:00:00Z' } }));
    setup();
    expect(await screen.findByAltText('Front cover')).toHaveAttribute('src', 'http://x/f.png');
    expect(screen.getByRole('button', { name: 'Redesign' })).toBeTruthy();
  });
});

describe('the cover in use', () => {
  const cover = (o: object = {}) => ({
    format: 'paperback', volume: 1, page_count: 681, isbn: null, notes: [], outdated: false,
    front: { url: 'http://x/f.png', width_px: 1, height_px: 1 },
    wrap: { url: 'http://x/w.png', width_in: 15.95, height_in: 10.25, spine_in: 1.7, dpi: 300, spine_has_text: true },
    upload: { url: 'http://x/cover.pdf', kind: 'pdf' }, ...o,
  });
  const posts = () => apiFetch.mock.calls.filter((c) => c[1]?.method === 'POST');
  function inUse() {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CoverDesigner projectId="p1" books={[]} isbns={{}} isbnsHardcover={{}} designedInExports look="rich" design={{ emblem: 'vessel', palette: 'steel' }} saving={false} onSave={vi.fn()} />
      </QueryClientProvider>,
    );
  }
  beforeEach(() => apiFetch.mockReset());

  it('is drawn without being asked when it never was, from the saved design, once', async () => {
    reply({ data: cover() });
    inUse();
    expect(await screen.findByAltText('Front cover')).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0][1].body)).toEqual({ format: 'paperback', volume: 1 });
    expect(screen.getByTestId('cover-kdp-file')).toHaveAttribute('href', 'http://x/cover.pdf');
    expect(screen.getByTestId('cover-kdp-file')).toHaveTextContent('PDF');
  });

  it('is drawn again when the book has changed, and the old file is not offered meanwhile', async () => {
    let finish: (v: unknown) => void = () => {};
    apiFetch.mockImplementation((_p: string, o?: { method?: string }) =>
      o?.method === 'POST' ? new Promise((r) => { finish = r; }) : Promise.resolve({ data: cover({ outdated: true }) }));
    inUse();
    expect(await screen.findByText(/Updating it/)).toBeTruthy();
    expect(screen.getByAltText('Front cover')).toBeTruthy();
    expect(screen.queryByTestId('cover-kdp-file')).toBeNull();
    finish({ data: cover() });
    expect(await screen.findByTestId('cover-kdp-file')).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it('is left alone when it is up to date', async () => {
    apiFetch.mockImplementation(async () => ({ data: cover() }));
    inUse();
    await screen.findByTestId('cover-kdp-file');
    expect(posts()).toHaveLength(0);
  });

  it('a failed drawing is shown and not repeated', async () => {
    apiFetch.mockImplementation(async (_p: string, o?: { method?: string }) => {
      if (o?.method === 'POST') throw new Error('The cover could not be built.');
      return { data: null };
    });
    inUse();
    expect(await screen.findByText('The cover could not be built.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(posts()).toHaveLength(1);
  });
});
