import { describe, expect, it, vi } from 'vitest';
import { buildApp, type Deps } from '../app.ts';
import { GeminiUnavailableError } from '../lib/gemini.ts';
import { createFakeDeps } from '../test/fakes.ts';

const as = (user: string) => ({ authorization: `Bearer user:${user}` });

/** An app whose AI answers with `markdown`, plus everything that was sent to the AI. */
function setup(markdown = 'You have 1 lead.') {
  const sent: string[] = [];
  const generate = vi.fn(async (system: string, contents: unknown, parse: (raw: unknown) => unknown) => {
    sent.push(system + JSON.stringify(contents));
    return parse({ answer_found: true, intent: 'site_question', blocks: [{ type: 'text', markdown }], suggestions: [], used_section_ids: [] });
  });
  const fake = createFakeDeps({ gemini: { generate } as unknown as Deps['gemini'] });
  fake.agents.push({ user_id: 'agent1', role: 'agent', display_name: 'Maya' });
  const app = buildApp(fake.deps);
  const ask = (question: string, extra = {}, user = 'agent1') =>
    app.inject({ method: 'POST', url: '/admin/ask-ai', headers: as(user), payload: { question, ...extra } });
  return { ...fake, app, ask, sent, generate };
}

/** One chat made a minute ago by a player who asked for a person. */
async function addLead({ store }: Pick<ReturnType<typeof setup>, 'store'>) {
  const now = new Date(Date.now() - 60_000).toISOString();
  const lead = await store.createSession('p1', { page_url: '/support' });
  Object.assign(lead, { id: '3f9a1111-0000', created_at: now, handoff_at: now, status: 'waiting_human', email: 'Kid.Player@example.com', roblox_username: 'sleepy', chatwoot_display_id: 9 });
  await store.insertMessages([
    { session_id: lead.id, role: 'user', content: 'My pet is gone, write to kid.player@example.com', created_at: now },
    { session_id: lead.id, role: 'bot', content: 'A person can help.', created_at: now },
  ]);
  return lead;
}

describe('Ask AI', () => {
  it('is only for the team', async () => {
    const { app, ask } = setup();
    expect((await app.inject({ method: 'POST', url: '/admin/ask-ai', payload: { question: 'hi' } })).statusCode).toBe(401);
    expect((await ask('How many leads?', {}, 'player1')).statusCode).toBe(403);
    expect((await ask('  ')).statusCode).toBe(400);
  });

  it('never sends an email to the AI, and puts it back in the answer', async () => {
    const all = setup('Write to [email-1] about chat #3F9A.');
    const lead = await addLead(all);
    const res = await all.ask('Who is KID.PLAYER@example.com?', { history: [{ role: 'bot', text: 'The email is kid.player@example.com' }] });
    expect(all.sent.join()).not.toMatch(/kid\.player|@example/i);
    expect(all.sent[0]).toContain('| sleepy | [email-1] | #10009 | #3F9A | waiting for a person |');
    expect(res.json().text).toBe('Write to kid.player@example.com about chat #3F9A.');
    expect(res.json().reply.blocks[0].markdown).toContain(`[#3F9A](/?chat=${lead.id})`);
  });

  it('gives the AI the same numbers as Analytics', async () => {
    const all = setup();
    await addLead(all);
    await all.ask('How many leads this week?');
    const stats = (await all.app.inject({ url: `/admin/stats?from=${new Date(Date.now() - 7 * 86_400_000).toISOString()}`, headers: as('agent1') })).json();
    expect([stats.botOnly, stats.handedOff]).toEqual([0, 1]);
    expect(all.sent[0]).toContain(`Last 7 days, today included: 1 chats, ${stats.botOnly} answered by Pip only, ${stats.handedOff} handed to a person (1 still waiting`);
  });

  it('adds the whole chat when the question names its code or ticket', async () => {
    const all = setup();
    await addLead(all);
    await all.ask('How many chats today?');
    expect(all.sent[0]).not.toContain('FULL CHAT');
    await all.ask('What happened in chat #3f9a?');
    await all.ask('What did the player say?', { history: [{ role: 'user', text: 'Show ticket #10009' }] });
    for (const text of all.sent.slice(1)) expect(text).toContain('Pip: A person can help.');
  });

  it('still answers when the guide search is busy, and says so when the AI is busy', async () => {
    const { ask, deps, generate } = setup();
    deps.dify.retrieve = vi.fn(async () => { throw new Error('busy'); });
    expect((await ask('How many chats?')).statusCode).toBe(200);
    generate.mockRejectedValueOnce(new GeminiUnavailableError());
    expect((await ask('How many chats?')).statusCode).toBe(503);
  });

  it('allows 10 questions a minute', async () => {
    const { ask } = setup();
    for (let i = 0; i < 10; i++) expect((await ask('How many chats?')).statusCode).toBe(200);
    expect((await ask('How many chats?')).statusCode).toBe(429);
  });
});
