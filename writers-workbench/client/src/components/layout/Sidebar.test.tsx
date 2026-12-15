/**
 * The "My Projects" badge is the user's project count. It used to be the length of the sidebar's
 * list, which was capped at the 20 most recent, so a user with 37 projects saw "20" next to a
 * dashboard that said 37. The list is no longer capped: every project is listed under the badge.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders, screen, within } from '../../test/test-utils';
import Sidebar from './Sidebar';

const ROWS = Array.from({ length: 37 }, (_, i) => ({
  id: `p${i}`, title: `Project ${i}`, status: 'outlined', updated_at: '2026-11-01T00:00:00Z',
}));

vi.mock('../../contexts/UserContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/UserContext')>()),
  useUser: () => ({ profile: { user_id: 'u1', role: 'user' }, isImpersonating: false, subscription: null }),
}));

vi.mock('../../config/supabase', () => {
  const chain = (table: string): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'in', 'not', 'order', 'limit']) c[m] = () => c;
    // Chapter p5 was edited after every project row was last touched.
    const data = table === 'published_content_v2' ? [{ project_id: 'p5', updated_at: '2026-12-14T00:00:00Z' }] : ROWS;
    c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve({ data, error: null, count: 37 }));
    return c;
  };
  return {
    supabase: {
      from: (t: string) => chain(t),
      auth: {
        getSession: () => Promise.resolve({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    },
  };
});

describe('Sidebar My Projects', () => {
  it('badges the real project count and lists every project, not just the most recent 20', async () => {
    renderWithProviders(<Sidebar open onToggle={() => {}} />);
    const header = await screen.findByRole('button', { name: /My Projects\s*37/ });
    expect(within(header).getByText('37')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Project \d+$/ })).toHaveLength(37);
    expect(screen.getByRole('link', { name: /All Projects \(37\)/ })).toBeInTheDocument();
  });

  it('lists the project whose chapter was edited most recently first', async () => {
    renderWithProviders(<Sidebar open onToggle={() => {}} />);
    await screen.findByRole('button', { name: /My Projects\s*37/ });
    const first = screen.getAllByRole('link', { name: /^Project \d+$/ })[0];
    expect(first).toHaveTextContent('Project 5');
  });
});
