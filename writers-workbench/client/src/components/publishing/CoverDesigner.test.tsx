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

describe('CoverDesigner', () => {
  beforeEach(() => apiFetch.mockReset());

  it('names formats by publisher and asks for the chosen one', async () => {
    apiFetch.mockResolvedValue({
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
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toEqual({ format: 'paperback', volume: 1, look: 'simple', variant: 0, spine_pct: 55 });
    expect(screen.getByAltText('Front cover')).toBeTruthy();
    expect(screen.getByAltText(/Full wrap/)).toBeTruthy();
    expect(screen.getByText('No ISBN entered')).toBeTruthy();
  });

  it('saves the chosen design and asks for it', async () => {
    apiFetch.mockResolvedValue({ data: { format: 'ebook', volume: 1, page_count: null, isbn: null, notes: [], front: { url: 'u', width_px: 1, height_px: 1 }, wrap: null } });
    const onSave = setup();
    fireEvent.change(screen.getByLabelText('Design'), { target: { value: 'rich' } });
    expect(onSave).toHaveBeenCalledWith({ cover_look: 'rich' });
    fireEvent.click(screen.getByRole('button', { name: 'Design cover' }));
    await waitFor(() => expect(JSON.parse(apiFetch.mock.calls[0][1].body).look).toBe('rich'));
  });

  it('lets the author direct the art and redo it', async () => {
    apiFetch.mockResolvedValue({ data: { format: 'paperback', volume: 1, page_count: 300, isbn: null, notes: [], front: { url: 'u', width_px: 1, height_px: 1 }, wrap: null, design: { emblem_label: 'Clay vessel', scheme_label: 'Forest green' } } });
    const onSave = setup();
    fireEvent.change(screen.getByLabelText('Emblem'), { target: { value: 'vessel' } });
    fireEvent.change(screen.getByLabelText('Colors'), { target: { value: 'forest' } });
    fireEvent.change(screen.getByPlaceholderText(/clay pot/), { target: { value: 'no soldiers' } });
    fireEvent.change(screen.getByLabelText('Spine type size'), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redo with a new idea' }));
    await waitFor(() => screen.getByTestId('cover-design-chosen'));
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toMatchObject({ emblem: 'vessel', palette: 'forest', direction: 'no soldiers', variant: 1, spine_pct: 80 });
    expect(onSave).toHaveBeenCalledWith({ cover_design: expect.objectContaining({ emblem: 'vessel', variant: 1 }) });
  });

  it('hides the ISBN box for Kindle and saves the toggle', () => {
    const onSave = setup();
    fireEvent.change(screen.getByLabelText('Publisher / format'), { target: { value: 'ebook' } });
    expect(screen.queryByPlaceholderText(/978/)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onSave).toHaveBeenCalledWith({ cover_style: 'designed' });
  });
});
