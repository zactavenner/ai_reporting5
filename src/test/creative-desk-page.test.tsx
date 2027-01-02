// @vitest-environment jsdom
// Review page rules, with synthetic responses only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import CreativeDeskPage from '@/pages/CreativeDeskPage';

const ID = '33333333-3333-4333-8333-333333333333';
const server = vi.hoisted(() => ({
  expired: false, scope: 'REVIEW ONLY concept', sent: [] as any[], stages: [] as string[], watchlistOnly: false,
}));

vi.mock('@/integrations/supabase/client', () => {
  const item = {
    id: '33333333-3333-4333-8333-333333333333', client_id: '11111111-1111-4111-8111-111111111111', client: 'Synthetic Client',
    digest: 'a'.repeat(64), version: 2, headline: 'Synthetic private headline', format: 'feed', status: 'pending',
    submitted_at: '2027-01-01T10:00:00Z', reviewer: null, reviewed_at: null, hold: null,
    primary: 'Primary', cta: 'Learn more', disclosure: 'Disclosure', rationale: 'Why', source_url: '', note: null,
  };
  const answers: Record<string, unknown> = {
    admin_overview: { snapshot: null, last_contact_at: null, active_client_ids: [] },
    admin_jobs: {
      jobs: [{
        id: '55555555-5555-4555-8555-555555555555', kind: 'cycle', status: 'completed', client_id: null, client: null,
        source_id: null, source_title: null, format: null, topic: null, requested_by: 'Synthetic Admin',
        requested_at: '2027-01-01T10:00:00Z', claimed_at: '2027-01-01T10:01:00Z', finished_at: '2027-01-01T10:02:00Z',
        detail: 'Synthetic private outcome', proposal_id: item.id,
      }],
    },
    admin_enqueue: { id: '55555555-5555-4555-8555-555555555556', duplicate: false },
    admin_list: { items: [item], total: 1, counts: { pending: 1, approved: 0, changes: 0, rejected: 0 }, clients: [] },
    admin_preview: { preview: 'data:image/jpeg;base64,/9j/AA==' },
  };
  return {
    supabase: {
      functions: {
        invoke: async (_name: string, { body }: { body: { action: string } }) => {
          server.sent.push(body);
          if (server.expired) {
            return { data: null, error: { message: 'non-2xx', context: new Response(JSON.stringify({ ok: false, error: 'Invalid or expired dashboard session' }), { status: 401 }) } };
          }
          if (body.action === 'admin_detail') {
            const events = server.stages.map((stage) => ({ kind: 'receipt', stage, detail: '', actor: 'workstation', created_at: '2027-01-01T11:00:00Z' }));
            return { data: { item: { ...item, scope: server.scope }, events }, error: null };
          }
          if (server.watchlistOnly && body.action === 'admin_list') {
            return { data: { items: [], total: 0, counts: { pending: 0, approved: 0, changes: 0, rejected: 0 }, clients: [] }, error: null };
          }
          if (server.watchlistOnly && body.action === 'admin_overview') {
            const clientId = '11111111-1111-4111-8111-111111111111';
            const account = { client_id: clientId, name: 'Watchlist Client', metric: 'm', window: 'w', spend: 1, leads: 1, cpl: 1, prior_cpl: 1, target: 1, signal: 's', reason: 'r', coverage: 'c' };
            return { data: { snapshot: { as_of: '2027-01-01T10:00:00Z', accounts: [account], sources: [] }, last_contact_at: null, active_client_ids: [clientId] }, error: null };
          }
          return { data: answers[body.action], error: null };
        },
      },
    },
  };
});

afterEach(() => {
  cleanup();
  server.expired = false;
  server.scope = 'REVIEW ONLY concept';
  server.sent.length = 0;
  server.stages = [];
  server.watchlistOnly = false;
});

// jsdom has no ResizeObserver, which the radio buttons use.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

function open(path = `/creative-desk?id=${ID}`) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <CreativeDeskPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

const approveButton = () => screen.getByRole('button', { name: /approve this version/i }) as HTMLButtonElement;

describe('Creative Desk page', () => {
  it('enables approval only after the preview loaded and the exact version was reviewed', async () => {
    open();
    const image = await screen.findByRole('img', { name: /creative preview/i });
    expect(approveButton().disabled).toBe(true);
    fireEvent.load(image);
    expect(approveButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(approveButton().disabled).toBe(false);
  });

  it('clears private data when the session is refused', async () => {
    const client = open();
    await screen.findByRole('img', { name: /creative preview/i });
    expect(screen.getAllByText('Synthetic private headline').length).toBeGreaterThan(0);

    server.expired = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await screen.findByText('Please sign in again');
    expect(screen.queryByText('Synthetic private headline')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    await vi.waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['creative-desk'] })).toHaveLength(0));
  });
});

describe('Creative Desk approvals and requests', () => {
  it('needs a second tick and the private release code before a media plan can be approved', async () => {
    server.scope = 'MEDIA PLAN synthetic';
    open();
    fireEvent.load(await screen.findByRole('img', { name: /creative preview/i }));
    const [reviewed, spend] = screen.getAllByRole('checkbox');
    fireEvent.click(reviewed);
    expect(approveButton().disabled).toBe(true);
    fireEvent.click(spend);
    expect(approveButton().disabled).toBe(true);
    const field = screen.getByLabelText('Private release code') as HTMLInputElement;
    expect([field.type, field.autocomplete]).toEqual(['password', 'off']);
    const code = 'z'.repeat(43);
    fireEvent.change(field, { target: { value: code } });
    expect(approveButton().disabled).toBe(false);
    expect(server.sent.some((b) => JSON.stringify(b).includes(code))).toBe(false);
    fireEvent.click(approveButton());
    await vi.waitFor(() =>
      expect(server.sent.find((b) => b.action === 'admin_decide'))
        .toMatchObject({ decision: 'approved', media_plan_ack: true, release_code: code }));
    expect(server.sent.filter((b) => JSON.stringify(b).includes(code))).toHaveLength(1);
    await vi.waitFor(() => expect(field.value).toBe(''));
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(code);
  });

  it('asks for no code on a review-only concept', async () => {
    open();
    fireEvent.load(await screen.findByRole('img', { name: /creative preview/i }));
    expect(screen.queryByLabelText('Private release code')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(approveButton());
    await vi.waitFor(() => expect(server.sent.find((b) => b.action === 'admin_decide')).toBeTruthy());
    expect(server.sent.find((b) => b.action === 'admin_decide')).not.toHaveProperty('release_code');
  });

  it('cannot approve a version that is neither review only nor a media plan', async () => {
    server.scope = 'Something else';
    open();
    fireEvent.load(await screen.findByRole('img', { name: /creative preview/i }));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(approveButton().disabled).toBe(true);
    expect(screen.queryByLabelText('Private release code')).toBeNull();
  });

  it('sends only the chosen request, and drops requests when the session is refused', async () => {
    const client = open('/creative-desk?tab=requests&ask=cycle');
    await screen.findByText('Synthetic private outcome');
    fireEvent.click(screen.getByRole('button', { name: /add to queue/i }));
    await vi.waitFor(() =>
      expect(server.sent.find((b) => b.action === 'admin_enqueue')).toEqual({ action: 'admin_enqueue', kind: 'cycle' }));

    server.expired = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Please sign in again');
    expect(screen.queryByText('Synthetic private outcome')).toBeNull();
    await vi.waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['creative-desk'] })).toHaveLength(0));
  });
});

describe('Creative Desk release status and drafts', () => {
  it('shows no release lifecycle until something was actually released', async () => {
    server.stages = ['media_check', 'concept'];
    open();
    await screen.findByText('Media plan check');
    expect(screen.queryByText('Verified delivery')).toBeNull();
  });

  it('keeps approval, Meta acceptance and verified delivery apart', async () => {
    server.stages = ['meta_accepted', 'staged_paused'];
    open();
    await screen.findByText('Verified delivery');
    expect(screen.getByText('Not verified')).toBeTruthy();
    expect(screen.getByText('Not approved')).toBeTruthy();
    expect(screen.getByText('Staged in Meta, paused — not running')).toBeTruthy();
  });

  it('offers a Stories draft for a watchlist client when there are no proposals', async () => {
    server.watchlistOnly = true;
    // jsdom lacks these, which the dropdown uses to open.
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    open('/creative-desk?tab=requests&ask=draft');
    await screen.findByRole('radio', { name: 'Stories / Reels (1080 × 1920)' });
    const picker = screen.getByRole('combobox', { name: 'Client' });
    await vi.waitFor(() => {
      fireEvent.keyDown(picker, { key: 'ArrowDown' });
      fireEvent.click(screen.getByRole('option', { name: 'Watchlist Client' }));
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Stories / Reels (1080 × 1920)' }));
    fireEvent.click(screen.getByRole('button', { name: /add to queue/i }));
    await vi.waitFor(() => expect(server.sent.find((b) => b.action === 'admin_enqueue')).toEqual({
      action: 'admin_enqueue', kind: 'draft', client_id: '11111111-1111-4111-8111-111111111111', format: 'story', source_id: null,
    }));
  });
});
