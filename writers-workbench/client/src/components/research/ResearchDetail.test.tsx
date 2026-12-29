import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ apiFetch }));
vi.mock('../../contexts/UserContext', () => ({
  useUser: () => ({ profile: { user_id: 'u1' }, isImpersonating: true }),
}));

import ResearchDetail from './ResearchDetail';

const report = {
  id: 'r1234567890', user_id: 'u1', topic: 'Pots', genre_slug: null, status: 'draft',
  content: '# Pots\n\n**Recorded** in 1899. **See [MHT](https://example.org) too**\n\n| Kind | Date |\n| --- | --- |\n| Pot | 800 |\n',
  created_at: '2026-12-28T00:00:00Z', updated_at: '2026-12-28T00:00:00Z', deleted_at: null,
};

const open = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/research/r1234567890']}>
        <Routes><Route path="/research/:id" element={<ResearchDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('ResearchDetail', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    let content = report.content;
    apiFetch.mockImplementation(async (_url: string, o?: { method?: string; body?: string }) => {
      if (o?.method === 'PATCH') content = JSON.parse(o.body!).content;
      return { success: true, data: { ...report, content } };
    });
  });

  it('opens as formatted text, and opening, editing and closing without typing saves nothing', async () => {
    const { container } = open();
    const view = await screen.findByTestId('formatted-report');
    expect(view.querySelector('strong')?.textContent).toBe('Recorded');
    expect(view.querySelectorAll('td')).toHaveLength(2);
    expect(view.textContent).not.toMatch(/\*\*|\| ---|<h1>/);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(container.querySelector('.ProseMirror table')).toBeTruthy());
    await act(() => new Promise((r) => setTimeout(r, 2300))); // past the auto-save
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await screen.findByTestId('formatted-report');
    expect(apiFetch.mock.calls.filter(([, o]) => o?.method === 'PATCH')).toHaveLength(0);
  });

  it('saves Markdown, not HTML', async () => {
    const { container } = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(container.querySelector('.ProseMirror table')).toBeTruthy());
    const { editor } = container.querySelector('.ProseMirror') as unknown as { editor: Editor };
    act(() => { editor.commands.insertContentAt(editor.state.doc.content.size, '<p>Typed <em>last</em>.</p>'); });
    // Done straight after typing, before the two-second auto-save.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(apiFetch.mock.calls.some(([, o]) => o?.method === 'PATCH')).toBe(true));
    const patch = apiFetch.mock.calls.find(([, o]) => o?.method === 'PATCH')!;
    expect(JSON.parse(patch[1].body).content).toMatch(/^# Pots\n\n\*\*Recorded\*\* in 1899[^]*\| Pot \| 800 \|\n\nTyped \*last\*\.\n$/);
    await waitFor(() => expect(screen.getByTestId('formatted-report').textContent).toContain('Typed last.'));
  });
});
