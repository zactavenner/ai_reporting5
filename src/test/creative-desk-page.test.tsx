// @vitest-environment jsdom
// Review page rules, with synthetic responses only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import CreativeDeskPage from '@/pages/CreativeDeskPage';

const ID = '33333333-3333-4333-8333-333333333333';
const server = vi.hoisted(() => ({ expired: false }));

vi.mock('@/integrations/supabase/client', () => {
  const item = {
    id: '33333333-3333-4333-8333-333333333333', client_id: '11111111-1111-4111-8111-111111111111', client: 'Synthetic Client',
    digest: 'a'.repeat(64), version: 2, headline: 'Synthetic private headline', format: 'feed', status: 'pending',
    submitted_at: '2027-01-01T10:00:00Z', reviewer: null, reviewed_at: null, hold: null,
    primary: 'Primary', cta: 'Learn more', disclosure: 'Disclosure', rationale: 'Why', source_url: '', scope: 'Scope', note: null,
  };
  const answers: Record<string, unknown> = {
    admin_overview: { snapshot: null, last_contact_at: null },
    admin_list: { items: [item], total: 1, counts: { pending: 1, approved: 0, changes: 0, rejected: 0 }, clients: [] },
    admin_detail: { item, events: [] },
    admin_preview: { preview: 'data:image/jpeg;base64,/9j/AA==' },
  };
  return {
    supabase: {
      functions: {
        invoke: async (_name: string, { body }: { body: { action: string } }) =>
          server.expired
            ? { data: null, error: { message: 'non-2xx', context: new Response(JSON.stringify({ ok: false, error: 'Invalid or expired dashboard session' }), { status: 401 }) } }
            : { data: answers[body.action], error: null },
      },
    },
  };
});

afterEach(() => {
  cleanup();
  server.expired = false;
});

function open() {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/creative-desk?id=${ID}`]}>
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
