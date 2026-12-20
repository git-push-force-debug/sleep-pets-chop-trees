import { describe, expect, it, vi } from 'vitest';
import { buildApp, type Deps } from '../app.ts';
import { createFakeDeps } from '../test/fakes.ts';
import { FAQ_SYNC_ERROR } from './faq.ts';

const as = (user: string) => ({ authorization: `Bearer user:${user}` });

/** `found` is what the AI answers when the team presses "Find common questions". */
function setup(found: object = {}) {
  const dify = { updateDocumentByText: vi.fn(async () => {}) };
  const generate = vi.fn(async (_system: string, _contents: { parts: { text: string }[] }[], parse: (raw: unknown) => unknown) => parse({ unanswered: [], groups: [], ...found }));
  const fake = createFakeDeps({ dify: dify as unknown as Deps['dify'], gemini: { generate } as unknown as Deps['gemini'] });
  fake.agents.push({ user_id: 'agent1', role: 'agent', display_name: 'Maya' });
  const app = buildApp(fake.deps);
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: as('agent1'), payload });
  const website = async () => (await app.inject({ url: '/faq' })).json().entries.map((f: { question: string }) => f.question);
  return { ...fake, app, dify, generate, call, website };
}

/** Each chat asks one question. */
async function addChats({ store, sessions, messages }: ReturnType<typeof setup>, questions: string[]) {
  const now = new Date(Date.now() - 60_000).toISOString();
  for (const content of questions) {
    const s = await store.createSession('p', {});
    await store.insertMessages([{ session_id: s.id, role: 'user', content }]);
  }
  for (const row of [...sessions, ...messages]) row.created_at = now;
}
const group = (question_numbers: number[], over = {}) => ({
  question_numbers, existing_faq: '', section_id: 'rebirth', question: 'How do I rebirth?', answer: 'Open Rebirth.', question_zh: '怎么转生？', answer_zh: '打开转生。', ...over,
});

describe('FAQ', () => {
  const lastDoc = (dify: ReturnType<typeof setup>['dify']) => dify.updateDocumentByText.mock.calls.at(-1)! as unknown as string[];

  it('rebuilds the whole admin-faq Dify document after add, edit and delete', async () => {
    const { app, dify } = setup();
    const res = await app.inject({
      method: 'POST', url: '/admin/faq', headers: as('agent1'),
      payload: { question: 'Is there a trading system?', answer: 'Not yet — trading is planned.' },
    });
    expect(res.statusCode).toBe(200);
    const [datasetId, documentId, name, text] = lastDoc(dify);
    expect([datasetId, documentId, name]).toEqual(['ds-public', 'doc-faq', 'admin-faq']);
    expect(text).toMatch(/\n\n=====\n\n\[section:faq-[a-z0-9-]+\] \[chapter:faq-admin\] \[images:\]\n### Team answers › Is there a trading system\?\n\nNot yet — trading is planned\.$/);

    const id = res.json().entry.id;
    await app.inject({ method: 'PATCH', url: `/admin/faq/${id}`, headers: as('agent1'), payload: { question: 'Can I trade pets?', answer: 'Not yet.' } });
    expect(lastDoc(dify)[3]).toContain('### Team answers › Can I trade pets?');
    expect((await app.inject({ method: 'DELETE', url: `/admin/faq/${id}`, headers: as('agent1') })).statusCode).toBe(204);
    expect(lastDoc(dify)[3]).not.toContain('Team answers › Can I trade');
  });

  it('keeps the answer and says so when Dify rejects the rebuild', async () => {
    const { app, dify, store } = setup();
    dify.updateDocumentByText.mockRejectedValueOnce(new Error('Dify down'));
    const res = await app.inject({ method: 'POST', url: '/admin/faq', headers: as('agent1'), payload: { question: 'Hello there?', answer: 'Hi!' } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe(FAQ_SYNC_ERROR);
    expect((await store.listFaq()).map((f) => f.question)).toEqual(['Hello there?']);
  });

  it('saves common questions as drafts that players and Pip never see until they are published', async () => {
    const all = setup({ groups: [group([1, 2])] });
    await addChats(all, ['How do I rebirth?', 'rebirth how??', 'rebirth how']);
    expect((await all.call('POST', '/admin/faq/find')).json()).toEqual({ added: 1, updated: 0 });
    expect(all.generate.mock.calls[0]![1][0]!.parts[0]!.text).toContain('[section:rebirth]');
    expect(all.faq).toMatchObject([{ status: 'draft', asked_count: 3, question: 'How do I rebirth?', question_zh: '怎么转生？', source_url: '/guide/player-guide#rebirth' }]);
    expect(await all.website()).toEqual([]);
    await all.call('POST', '/admin/faq', { question: 'Another one?', answer: 'Yes.' });
    expect(lastDoc(all.dify)[3]).not.toContain('How do I rebirth?');

    expect((await all.call('POST', '/admin/faq/publish-all')).json()).toEqual({ published: 1 });
    expect(await all.website()).toEqual(['How do I rebirth?', 'Another one?']); // the most asked first
    expect(lastDoc(all.dify)[3]).toContain('How do I rebirth?');
  });

  it('skips questions from one chat only, and never trusts an answer without a guide section', async () => {
    const all = setup({ groups: [group([1], { section_id: 'made-up' }), group([2], { question: 'Only one player asked?' })] });
    await addChats(all, ['When is the next update?', 'When is the next update', 'Is there a secret code?']);
    await all.call('POST', '/admin/faq/find');
    expect(all.faq).toMatchObject([{ question: 'How do I rebirth?', answer: '', answer_zh: null, source_url: null }]);
    // Without an answer it can be saved, but not published.
    const { id } = all.faq[0]!;
    const save = (answer: string, publish: boolean) => all.call('PATCH', `/admin/faq/${id}`, { question: 'When is the next update?', answer, publish });
    expect((await all.call('POST', '/admin/faq/publish-all')).json()).toEqual({ published: 0 });
    expect((await save('', true)).statusCode).toBe(400);
    expect((await save('', false)).statusCode).toBe(200);
    expect(all.faq[0]!.status).toBe('draft');
    expect((await save('Follow us on Roblox.', true)).statusCode).toBe(200);
    expect(await all.website()).toEqual(['When is the next update?']);
  });

  it('fills in a blank draft on the next search, but leaves one the team wrote alone', async () => {
    const all = setup({ unanswered: ['F1', 'F2'].map((faq) => ({ faq, section_id: 'section:rebirth', answer: 'Open Rebirth.', answer_zh: '打开转生。' })) });
    await addChats(all, ['How do I rebirth?', 'How do I get Wood?']);
    await all.store.createFaq({ question: 'How do I rebirth?', answer: '', status: 'draft', created_by: null });
    await all.store.createFaq({ question: 'How do I get Wood?', answer: 'Written by the team.', status: 'draft', created_by: null });
    expect((await all.call('POST', '/admin/faq/find')).json()).toMatchObject({ added: 1 });
    expect(all.generate.mock.calls[0]![1][0]!.parts[0]!.text).toMatch(/EXISTING FAQ\nF2\. How do I get Wood\?\n\nUNANSWERED FAQ\nF1\. How do I rebirth\?$/);
    expect(all.faq).toMatchObject([
      { status: 'draft', answer: 'Open Rebirth.', answer_zh: '打开转生。', source_url: '/guide/player-guide#rebirth' },
      { status: 'draft', answer: 'Written by the team.' },
    ]);
  });

  it('does not bring a deleted draft back, and only refreshes the counts of known answers', async () => {
    const all = setup({ groups: [group([1], { existing_faq: 'F1' }), group([2], { existing_faq: 'F2' })] });
    await addChats(all, ['How do I rebirth?', 'How can I rebirth', 'How do I get Wood?', 'How do I get Wood fast?']);
    await all.store.createFaq({ question: 'How do I rebirth?', answer: 'Old draft', status: 'draft', created_by: null });
    await all.store.createFaq({ question: 'How do I get Wood?', answer: 'Chop trees.', created_by: null });
    await all.store.createFaq({ question: 'Not mentioned?', answer: 'Yes.', asked_count: 7, created_by: null });
    expect((await all.call('DELETE', `/admin/faq/${all.faq[0]!.id}`)).statusCode).toBe(204);
    expect((await all.call('POST', '/admin/faq/find')).json()).toEqual({ added: 0, updated: 1 });
    expect(all.faq).toMatchObject([{ status: 'dismissed' }, { status: 'published', answer: 'Chop trees.', asked_count: 1 }, { asked_count: 7 }]);
    expect((await all.call('GET', '/admin/faq')).json().entries).toHaveLength(2);
  });

  it('never sends a question with an email to the AI', async () => {
    const all = setup();
    await addChats(all, ['My email is kid@example.com please help', 'How do I rebirth?']);
    await all.call('POST', '/admin/faq/find');
    expect(all.generate.mock.calls[0]![1][0]!.parts[0]!.text).not.toContain('kid@example.com');
  });
});
