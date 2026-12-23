import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders, screen, fireEvent, waitFor, within } from '../../test/test-utils';
import ContentStudio from './ContentStudio';
import { apiFetch } from '../../lib/api';
import { parseRanks } from '../../lib/studio';

vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), apiFetch: vi.fn() }));
vi.mock('../../lib/studio', async (orig) => ({
  ...(await orig<typeof import('../../lib/studio')>()),
  waitForJob: () => new Promise(() => {}),
}));

const EDITION = { edition_id: 'ai-dev-roundup', name: 'AI Dev Roundup', radar: 'dev', channels: ['li_agile'], cadence: 'weekly' };
const TOPICS = [
  { id: 't1', rank: 1, title: 'Agents in CI', url: 'https://x/1', source: 'HN', item_type: 'article', angle: 'why', score: null, summary: '', also_covered_by: [], week_of: '2026-11-02', post: null },
  { id: 't2', rank: 2, title: 'A talk', url: 'https://youtube.com/watch?v=a', source: 'YT', item_type: 'video', angle: '', score: null, summary: '', also_covered_by: [], week_of: '2026-11-02',
    post: { id: 'p1', display_number: 7, state: 'draft', scheduled_date: null, slot: 'morning', edition_id: 'ai-dev-roundup' } },
  { id: 't3', rank: 3, title: 'Third', url: 'https://x/3', source: 'HN', item_type: 'article', angle: '', score: null, summary: '', also_covered_by: [], week_of: '2026-11-02', post: null },
];
const DRAFT = {
  id: 'p1', display_number: 7, external_id: 'studio-dev', title: 'A talk', body_md: '', linkedin_content: 'Hook\n🔗 Watch: https://youtube.com/watch?v=a',
  seo_title: '', meta_description: '', category: 'VIDEO', include_image: false, image_url: null, channels: ['li_agile'], scheduled_date: null,
  slot: 'morning', scheduled_at: null, post_at: null, state: 'draft', last_error: null, source: 'studio', item_type: 'video', source_url: 'https://www.youtube.com/watch?v=NBZmxhcz5Io',
  radar_topic_id: 't2', studio: { rank: 2, revisions: [] }, deliveries: [],
};

let editions: unknown[] = [EDITION];

function render(path: string) {
  window.history.pushState({}, '', path);
  return renderWithProviders(
    <Routes>
      <Route path="/newsletter/studio" element={<ContentStudio />} />
      <Route path="/newsletter/studio/:editionId" element={<ContentStudio />} />
    </Routes>,
  );
}

beforeEach(() => {
  editions = [EDITION];
  vi.mocked(apiFetch).mockReset().mockImplementation(async (path: string) => {
    if (path === '/api/studio/editions') return { data: editions };
    if (path === '/api/studio/ai-dev-roundup') return { data: { edition: EDITION, channels: [{ channel: 'li_agile', kind: 'linkedin', label: 'Agile page', enabled: true }, { channel: 'website', kind: 'website', label: 'TechAhir blog', enabled: true }], weeks: ['2026-11-02'], run: null } };
    if (path.startsWith('/api/studio/ai-dev-roundup/slate')) return { data: { radar: 'dev', week_of: '2026-11-02', topics: TOPICS } };
    if (path.startsWith('/api/studio/ai-dev-roundup/posts')) return { data: [DRAFT] };
    if (path === '/api/studio/ai-dev-roundup/generate') return { jobId: 'job-1', creditsCharged: 6 };
    if (path === '/api/studio/ai-dev-roundup/assistant') return { data: { kind: 'data', op: 'queue', message: '', jobId: null, result: { message: '#7 | not scheduled | draft | A talk' }, error: null, creditsCharged: 0 } };
    if (path === '/api/studio/ai-dev-roundup/posts/actions') return { data: { message: 'Approved: #7.' } };
    if (path === '/api/studio/ai-dev-roundup/history') return { data: { radar: 'dev', totals: { not_drafted: 2, drafted: 1, discarded: 1 }, weeks: [
      { week_of: '2026-11-02', counts: { not_drafted: 1, drafted: 1 }, topics: [
        { ...TOPICS[0], bucket: 'not_drafted', post: null },
        { ...TOPICS[1], bucket: 'drafted', post: { id: 'p1', display_number: 7, state: 'draft', scheduled_date: null, slot: 'morning', post_at: null, posted_at: null, edition_id: 'ai-dev-roundup' } },
      ] },
      { week_of: '2026-10-26', counts: { not_drafted: 1, discarded: 1 }, topics: [
        { id: 'o1', rank: 1, title: 'Old never drafted', url: 'https://x/o1', source: 'HN', item_type: 'article', angle: '', week_of: '2026-10-26', bucket: 'not_drafted', post: null },
        { id: 'o2', rank: 2, title: 'Old discarded', url: 'https://x/o2', source: 'HN', item_type: 'article', angle: '', week_of: '2026-10-26', bucket: 'discarded', post: { id: 'p9', display_number: 3, state: 'cancelled', scheduled_date: null, slot: 'morning', post_at: null, posted_at: null, edition_id: 'ai-dev-roundup' } },
      ] },
    ] } };
    if (path === '/api/studio/ai-dev-roundup/topics') return { data: { id: 't-own', rank: 4, title: 'My own idea', week_of: '2026-11-02' } };
    return { data: {} };
  });
});

describe('parseRanks', () => {
  it('expands ranges, keeps order, drops numbers not on the slate', () => {
    expect(parseRanks('1-3, 8 and 12-13', [1, 2, 3, 4, 8, 12])).toEqual([1, 2, 3, 8, 12]);
    expect(parseRanks('5-3', [3, 4, 5])).toEqual([3, 4, 5]);
    expect(parseRanks('x, 99', [1])).toEqual([]);
  });
});

describe('ContentStudio', () => {
  it('says there is nothing for a user without a radar edition', async () => {
    editions = [];
    render('/newsletter/studio');
    expect(await screen.findByTestId('studio-empty')).toBeInTheDocument();
  });

  it('says not found for an edition that is not the user\'s', async () => {
    render('/newsletter/studio/someone-elses');
    expect(await screen.findByTestId('studio-not-found')).toBeInTheDocument();
  });

  it('shows the slate with what each topic became, selects by range text, and drafts the selection', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    expect(await screen.findByTestId('slate-topic-1')).toHaveTextContent('Agents in CI');
    expect(screen.getByTestId('slate-topic-2-post')).toHaveTextContent('#7 · Draft');
    fireEvent.change(screen.getByTestId('slate-range'), { target: { value: '1, 3' } });
    fireEvent.click(screen.getByTestId('slate-range-apply'));
    fireEvent.click(screen.getByTestId('slate-generate'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/generate', expect.objectContaining({ method: 'POST' })));
    const call = vi.mocked(apiFetch).mock.calls.find((c) => c[0] === '/api/studio/ai-dev-roundup/generate')!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ topic_ids: ['t1', 't3'], week_of: '2026-11-02' });
    expect(await screen.findByTestId('studio-activity')).toHaveTextContent('Drafting 2 topics');
    // While the job runs the button says so (not just dims); the selection is cleared, so it then asks for a new one.
    expect(screen.getByTestId('slate-generate')).toHaveTextContent(/Drafting/);
    expect(screen.getByTestId('slate-generate')).toBeDisabled();
  });

  it('Slate: with nothing ticked and nothing running, the button says what to do, not just "Generate drafts"', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    await screen.findByTestId('slate-topic-1');
    expect(screen.getByTestId('slate-generate')).toHaveTextContent(/Select topics to draft|All topics drafted/);
  });

  it('Slate: "Select all" ticks every topic on the slate, and Clear unticks them', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    await screen.findByTestId('slate-topic-1');
    fireEvent.click(screen.getByTestId('slate-select-all'));
    const boxes = screen.getAllByRole('checkbox', { name: /Select topic/ }) as HTMLInputElement[];
    expect(boxes.length).toBeGreaterThan(1);
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(screen.getByTestId('slate-generate')).toHaveTextContent(`Generate ${boxes.length} drafts`);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(boxes.some((b) => b.checked)).toBe(false);
  });

  it('Review: "Generate image" and "Generate sketch note" act on every ticked draft', async () => {
    const base = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/studio/ai-dev-roundup/posts/images/link-preview') return { data: { set: [7], message: 'Set the link\'s own preview image on 1 post (#7).' } };
      if (path === '/api/studio/ai-dev-roundup/posts/images/sketchnotes') return { jobs: [{ jobId: 'j-a', numbers: [7] }], count: 1 };
      return base(path, init);
    });
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    await screen.findByTestId('draft-7');
    // nothing ticked: both are off
    expect(screen.getByTestId('bulk-image')).toBeDisabled();
    expect(screen.getByTestId('bulk-sketchnote')).toBeDisabled();
    fireEvent.click(screen.getByTestId('review-select-all'));
    expect(screen.getByTestId('bulk-image')).toHaveTextContent('Generate image for 1 selected');
    expect(screen.getByTestId('bulk-sketchnote')).toHaveTextContent('Generate sketch note for 1 selected');
    fireEvent.click(screen.getByTestId('bulk-image'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/posts/images/link-preview', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['p1'] }) })));
    expect(await screen.findByTestId('studio-activity')).toHaveTextContent('preview image on 1 post');
    fireEvent.click(screen.getByTestId('bulk-sketchnote'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/posts/images/sketchnotes', expect.objectContaining({ body: JSON.stringify({ ids: ['p1'] }) })));
    expect(await screen.findByTestId('studio-activity')).toHaveTextContent('Making sketchnotes for #7');
    // while the job runs the button says so
    await waitFor(() => expect(screen.getByTestId('bulk-sketchnote')).toHaveTextContent('Making sketchnotes…'));
    expect(screen.getByTestId('bulk-sketchnote')).toBeDisabled();
  });

  it('reviews a draft with its LinkedIn count and approves it', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    expect(await screen.findByTestId('draft-7-count')).toHaveTextContent(`${DRAFT.linkedin_content.length} / 3000`);
    fireEvent.click(screen.getByTestId('draft-7-approve'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/posts/actions', expect.objectContaining({ body: JSON.stringify({ ids: ['p1'], action: 'approve' }) })));
  });

  it('shows each draft\'s text and image without a click: LinkedIn text, the link preview, and why there is no blog', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    expect(await screen.findByTestId('draft-7-linkedin')).toHaveTextContent('Hook');
    expect(screen.getByTestId('draft-7-noblog')).toHaveTextContent('LinkedIn post only');
    expect(screen.getByTestId('draft-7-image')).toHaveAttribute('src', 'https://img.youtube.com/vi/NBZmxhcz5Io/hqdefault.jpg');
    expect(screen.queryByTestId('draft-7-publish-toggle')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('draft-7-open'));
    expect(screen.queryByTestId('draft-7-linkedin')).not.toBeInTheDocument();
  });

  it('Make image starts the engine image job for that post', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    fireEvent.click(await screen.findByTestId('draft-7-make-image'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/posts/p1/image', { method: 'POST' }));
  });

  it('sends the assistant a command and shows the answer', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.change(await screen.findByTestId('assistant-input'), { target: { value: 'list my drafts' } });
    fireEvent.click(screen.getByTestId('assistant-send'));
    expect(await screen.findByTestId('assistant-reply')).toHaveTextContent('#7 | not scheduled | draft | A talk');
  });

  it('shows the record of the last slate email (to, week, Postal id) and says nothing is sent before the send step', async () => {
    const base = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (path: string, opts?: RequestInit) => {
      if (path === '/api/studio/ai-dev-roundup/digest/emails') {
        return { data: [{ id: 'e1', to_email: 'eric@example.com', subject: 'S', postal_message_id: 'postal-77', sent_at: '2026-11-03T18:00:00Z', week_of: '2026-11-02' }] };
      }
      if (path === '/api/studio/ai-dev-roundup/issue') return { data: { selection_id: null, items: [], last_issue: null } };
      if (path === '/api/studio/ai-dev-roundup/feeds') return { data: { items: 'https://f/items.xml', digest: 'https://f/digest.xml', enabled: true } };
      return base(path, opts);
    });
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-issue'));
    const last = await screen.findByTestId('slate-email-last');
    expect(last).toHaveTextContent('week of 2026-11-02 to eric@example.com');
    expect(last).toHaveTextContent('postal-77');
    expect(screen.getByText(/Nothing reaches subscribers until you approve the final/i)).toBeInTheDocument();
  });
});


describe('ContentStudio: what Eric asked for on 2026-11-05', () => {
  it('History: every week, bucketed, filterable, and an undrafted old topic can be drafted from there', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-history'));
    expect(await screen.findByTestId('history-week-2026-11-02')).toBeInTheDocument();
    expect(screen.getByTestId('history-week-2026-10-26')).toBeInTheDocument();
    expect(screen.getByTestId('history-topic-2026-10-26-2-bucket')).toHaveTextContent('Discarded');
    expect(screen.getByTestId('history-topic-2026-11-02-2')).toHaveTextContent('#7 · Draft');
    fireEvent.click(screen.getByTestId('history-filter-not_drafted'));
    expect(screen.queryByTestId('history-topic-2026-11-02-2')).toBeNull();
    expect(screen.getByTestId('history-topic-2026-10-26-1')).toHaveTextContent('Old never drafted');
    fireEvent.click(screen.getByTestId('history-draft-2026-10-26-1'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/generate', expect.objectContaining({ method: 'POST' })));
    const call = vi.mocked(apiFetch).mock.calls.find((c) => c[0] === '/api/studio/ai-dev-roundup/generate')!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ topic_ids: ['o1'], week_of: '2026-10-26' });
  });

  it('Assistant: "Commands" lists every command by group, "help" opens it, and the chat survives a reload', async () => {
    // jsdom in this vitest config has no working localStorage: a Map-backed stub, as s10b3-chat-queue.test does.
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() },
      configurable: true, writable: true,
    });
    const { unmount } = render('/newsletter/studio/ai-dev-roundup');
    await screen.findByTestId('studio-assistant');
    expect(screen.queryByTestId('assistant-commands')).toBeNull();
    fireEvent.click(screen.getByText('help'));
    const panel = await screen.findByTestId('assistant-commands');
    for (const cmd of ['schedule all approved', 'write about <topic>', 'discard #3', 'put 1-6 in the newsletter', 'requeue #4', 'email the digest']) {
      expect(panel).toHaveTextContent(cmd);
    }
    expect(panel).toHaveTextContent('Scheduling');
    fireEvent.change(screen.getByTestId('assistant-input'), { target: { value: 'list the queue' } });
    fireEvent.click(screen.getByTestId('assistant-send'));
    expect(await screen.findByTestId('assistant-reply')).toHaveTextContent('#7 | not scheduled | draft | A talk');
    unmount();
    render('/newsletter/studio/ai-dev-roundup');
    expect(await screen.findByTestId('assistant-reply')).toHaveTextContent('#7 | not scheduled');
    expect(screen.getByTestId('assistant-said')).toHaveTextContent('list the queue');
  });

  it('Slate: your own topic joins the slate and is drafted at once', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    await screen.findByTestId('slate-topic-1');
    fireEvent.change(screen.getByTestId('own-topic-title'), { target: { value: 'My own idea' } });
    fireEvent.change(screen.getByTestId('own-topic-url'), { target: { value: 'https://example.com/a' } });
    fireEvent.click(screen.getByTestId('own-topic-draft'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/topics', expect.objectContaining({ method: 'POST', body: JSON.stringify({ title: 'My own idea', url: 'https://example.com/a' }) })));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/generate', expect.objectContaining({ body: JSON.stringify({ topic_ids: ['t-own'], week_of: '2026-11-02' }) })));
    expect(await screen.findByTestId('studio-activity')).toHaveTextContent('Drafting “My own idea” (slate #4)');
  });

  // A Dev Radar roundup post has no blog article, so the blog refuses it with HTTP 400 and the post
  // reads "partly posted" for ever. The channel is shown but locked, with the reason (DEV 2026-12-23).
  it('Review: a link post cannot be sent to the blog, and says why', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    fireEvent.click(await screen.findByTestId('review-select-all'));
    const bar = screen.getByTestId('publish-bar');
    expect(within(bar).getByLabelText('Channel TechAhir blog')).toBeDisabled();
    expect(within(bar).getByLabelText('Channel Agile page')).not.toBeDisabled();
    expect(within(bar).getByTestId('no-blog-note')).toHaveTextContent('no blog article');
    // Scheduling sends only the channels it can actually post to.
    fireEvent.click(within(bar).getByLabelText('Channel Agile page'));
    fireEvent.click(within(bar).getByLabelText('Channel Agile page'));
    fireEvent.click(within(bar).getByTestId('bulk-schedule'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/posts/schedule',
      expect.objectContaining({ body: JSON.stringify({ ids: ['p1'], mode: 'next', channels: ['li_agile'] }) })));
  });

  it('Review: a draft with a blog article keeps the blog channel', async () => {
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (path === '/api/studio/editions') return { data: editions };
      if (path === '/api/studio/ai-dev-roundup') return { data: { edition: EDITION, channels: [{ channel: 'li_agile', kind: 'linkedin', label: 'Agile page', enabled: true }, { channel: 'website', kind: 'website', label: 'TechAhir blog', enabled: true }], weeks: ['2026-11-02'], run: null } };
      if (path.startsWith('/api/studio/ai-dev-roundup/posts')) return { data: [{ ...DRAFT, body_md: '## A real article\n\nwith a body.' }] };
      if (path.startsWith('/api/studio/ai-dev-roundup/slate')) return { data: { radar: 'dev', week_of: '2026-11-02', topics: TOPICS } };
      return { data: null };
    });
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    fireEvent.click(await screen.findByTestId('review-select-all'));
    const bar = screen.getByTestId('publish-bar');
    expect(within(bar).getByLabelText('Channel TechAhir blog')).not.toBeDisabled();
    expect(within(bar).queryByTestId('no-blog-note')).toBeNull();
  });

  it('Review: select all, then the bulk bar acts on every draft', async () => {
    render('/newsletter/studio/ai-dev-roundup');
    fireEvent.click(await screen.findByTestId('studio-tab-review'));
    fireEvent.click(await screen.findByTestId('review-select-all'));
    expect(screen.getByTestId('publish-bar')).toHaveTextContent('1 selected');
    fireEvent.click(screen.getByTestId('bulk-approve'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/studio/ai-dev-roundup/posts/actions', expect.objectContaining({ body: JSON.stringify({ ids: ['p1'], action: 'approve' }) })));
  });
});
