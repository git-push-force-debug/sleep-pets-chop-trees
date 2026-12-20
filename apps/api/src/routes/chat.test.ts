import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.ts';
import { DifyRateLimitError } from '../lib/dify.ts';
import { GeminiUnavailableError } from '../lib/gemini.ts';
import type { Deps } from '../app.ts';
import { createFakeDeps, goodAnswer } from '../test/fakes.ts';
import { ZH_DEFAULTS } from '../../../../packages/shared/src/api.ts';
import { OUTAGE_COPY } from './chat.ts';

const auth = (user = 'u1') => ({ authorization: `Bearer user:${user}` });

async function setup(over = {}) {
  const fake = createFakeDeps(over);
  const app = buildApp(fake.deps);
  const res = await app.inject({ method: 'POST', url: '/chat/sessions', headers: auth(), payload: {} });
  return { ...fake, app, sessionId: res.json().session.id as string };
}
const send = (app: Awaited<ReturnType<typeof setup>>['app'], sessionId: string, text: string, user = 'u1') =>
  app.inject({ method: 'POST', url: `/chat/sessions/${sessionId}/messages`, headers: auth(user), payload: { text } });

describe('chat routes', () => {
  it('serves health and public settings without a token', async () => {
    const { app } = await setup();
    expect((await app.inject({ url: '/health' })).json()).toEqual({ ok: true });
    expect((await app.inject({ url: '/chat/settings' })).json()).toEqual({
      greeting: 'Hi!', starterQuestions: ['How do I rebirth?'], offlineMessage: 'The team will reply soon.', botEnabled: true,
    });
  });

  it('rejects requests without a valid token', async () => {
    const { app } = await setup();
    expect((await app.inject({ method: 'POST', url: '/chat/sessions', payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/chat/sessions', headers: { authorization: 'Bearer nope' }, payload: {} })).statusCode).toBe(401);
  });

  it('returns the same open session on a second call', async () => {
    const { app, sessionId } = await setup();
    const again = await app.inject({ method: 'POST', url: '/chat/sessions', headers: auth(), payload: {} });
    expect(again.json().session).toMatchObject({ id: sessionId, status: 'bot', ticket: null });
  });

  it('hides another user’s session as not found', async () => {
    const { app, sessionId } = await setup();
    expect((await app.inject({ url: `/chat/sessions/${sessionId}`, headers: auth('u2') })).statusCode).toBe(404);
    expect((await send(app, sessionId, 'hi', 'u2')).statusCode).toBe(404);
  });

  it('rejects an empty or over-long message', async () => {
    const { app, sessionId } = await setup();
    expect((await send(app, sessionId, '   ')).statusCode).toBe(400);
    expect((await send(app, sessionId, 'x'.repeat(1001))).statusCode).toBe(400);
  });

  it('refuses messages to a resolved session', async () => {
    const { app, sessionId, sessions } = await setup();
    sessions[0]!.status = 'resolved';
    expect((await send(app, sessionId, 'hello?')).statusCode).toBe(409);
  });

  it('answers with blocks and a guide source, and stores both messages', async () => {
    const { app, sessionId, messages } = await setup();
    const res = await send(app, sessionId, 'how do I rebirth?');
    expect(res.statusCode).toBe(200);
    const [user, bot] = res.json().messages;
    expect(user).toMatchObject({ role: 'user', content: 'how do I rebirth?' });
    expect(bot.reply.blocks[0]).toMatchObject({ type: 'table' });
    expect(bot.reply.sources).toEqual([{ title: 'Unlock the six ranch tiers', url: 'https://site.test/guide/player-guide#rebirth' }]);
    expect(messages).toHaveLength(2);
  });

  it('asks a Smart Question, then must answer, searching with both messages', async () => {
    const ask = { type: 'choices', question: 'Which biome are you going to?', options: ['Savanna', 'Desert'] };
    const raw = { ...goodAnswer, blocks: [ask, { type: 'text', markdown: 'Savanna opens at Rebirth 1.' }] }; // Gemini asks every time
    const generate = vi.fn(async (_s: string, _c: unknown, parse: (raw: unknown) => unknown) => parse(structuredClone(raw)));
    const { app, sessionId, deps } = await setup({ gemini: { generate } as unknown as Deps['gemini'] });

    const first = (await send(app, sessionId, 'Do I need a flying animal for another biome?')).json().messages[1];
    expect(first.reply).toEqual({ blocks: [ask], suggestions: [], sources: [], images: [] });
    expect(first.content).toBe('Which biome are you going to? (Savanna / Desert)');

    const second = (await send(app, sessionId, 'Savanna')).json().messages[1];
    expect(second.reply.blocks).toEqual([{ type: 'text', markdown: 'Savanna opens at Rebirth 1.' }]);
    expect((deps.dify.retrieve as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1]).toBe('Do I need a flying animal for another biome? Savanna');

    // Now Pip may ask again, and a new question is searched on its own.
    expect((await send(app, sessionId, 'Which gun is best for me?')).json().messages[1].reply.blocks).toEqual([ask]);
    await send(app, sessionId, 'Actually, how do I rebirth my ranch?');
    expect((deps.dify.retrieve as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1]).toBe('Actually, how do I rebirth my ranch?');
  });

  it('limits a player to 8 messages a minute', async () => {
    const { app, sessionId } = await setup();
    for (let i = 0; i < 8; i++) expect((await send(app, sessionId, `q${i}`)).statusCode).toBe(200);
    const res = await send(app, sessionId, 'q9');
    expect(res.statusCode).toBe(429);
    expect(res.json().retryAfterSeconds).toBe(60);
  });

  it('answers a Dify rate limit with the busy copy and a hand-off', async () => {
    const { app, sessionId } = await setup({
      dify: { retrieve: vi.fn(async () => { throw new DifyRateLimitError(); }) },
    });
    const bot = (await send(app, sessionId, 'how do I rebirth?')).json().messages[1];
    expect(bot.content).toBe('Lots of players are asking right now — try again in a minute, or talk to a person.');
    expect(bot.reply.blocks.at(-1).type).toBe('handoff');
  });

  it('answers a Gemini outage with an apology and a hand-off', async () => {
    const { app, sessionId } = await setup({
      gemini: { generate: vi.fn(async () => { throw new GeminiUnavailableError(); }) },
    });
    const res = await send(app, sessionId, 'how do I rebirth?');
    expect(res.statusCode).toBe(200);
    const bot = res.json().messages[1];
    expect(bot.content).toBe("I'm having trouble answering right now. A person from the team can help.");
    expect(bot.reply.blocks.at(-1).type).toBe('handoff');
  });

  it('answers a repeated question from cache without calling Dify again', async () => {
    const fake = await setup();
    await send(fake.app, fake.sessionId, 'How do I  rebirth?');
    await send(fake.app, fake.sessionId, 'how do i rebirth?');
    expect(fake.deps.dify.retrieve).toHaveBeenCalledTimes(1);
  });

  it('logs a knowledge gap when the bot cannot answer', async () => {
    const { app, sessionId, gaps } = await setup({ dify: { retrieve: vi.fn(async () => []) } });
    await send(app, sessionId, 'what is the meaning of life');
    expect(gaps).toEqual([{ session_id: sessionId, question: 'what is the meaning of life', top_score: 0 }]);
  });

  it('skips the bot and offers a person when the bot is switched off', async () => {
    const { app, sessionId, settings, deps } = await setup();
    settings.botEnabled = false;
    const bot = (await send(app, sessionId, 'hi')).json().messages[1];
    expect(bot.content).toBe('The team will reply soon.');
    expect(bot.reply.blocks.at(-1).type).toBe('handoff');
    expect(deps.gemini.generate).not.toHaveBeenCalled();
  });

  it('records feedback only on the caller’s own bot messages', async () => {
    const { app, sessionId, messages } = await setup();
    const botId = (await send(app, sessionId, 'how do I rebirth?')).json().messages[1].id;
    expect((await app.inject({ method: 'POST', url: `/chat/messages/${botId}/feedback`, headers: auth('u2'), payload: { value: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/chat/messages/${botId}/feedback`, headers: auth(), payload: { value: -1 } })).statusCode).toBe(204);
    expect(messages.find((m) => m.id === botId)?.feedback).toBe(-1);
  });

  it('allows the admin site to send PUT, PATCH and DELETE (CORS preflight)', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'OPTIONS', url: '/admin/settings', headers: { origin: 'https://admin.test', 'access-control-request-method': 'PUT' } });
    expect(res.headers['access-control-allow-methods']).toMatch(/PUT/);
    expect(res.headers['access-control-allow-methods']).toMatch(/PATCH/);
    expect(res.headers['access-control-allow-methods']).toMatch(/DELETE/);
  });

  it('lets the player answer "solved?": No tells the team, Yes closes the ticket', async () => {
    const { app, sessionId, sessions, messages } = await setup();
    sessions[0]!.status = 'human';
    const resolve = (solved: boolean, user = 'u1') =>
      app.inject({ method: 'POST', url: `/chat/sessions/${sessionId}/resolve`, headers: auth(user), payload: { solved } });
    expect((await resolve(true, 'u2')).statusCode).toBe(404);
    const no = await resolve(false);
    expect(no.json().session.status).toBe('human');
    expect(messages.at(-1)).toMatchObject({ role: 'user', content: 'No, I still need help.' });
    const yes = await resolve(true);
    expect(yes.json().session.status).toBe('resolved');
    expect(messages.at(-1)).toMatchObject({ role: 'system' });
    expect((await resolve(true)).statusCode).toBe(409);
  });

  it('opens the fresh chat after a resolved ticket with Pip saying the ticket is resolved', async () => {
    const { app, sessions } = await setup();
    Object.assign(sessions[0]!, { status: 'resolved', chatwoot_display_id: 4 });
    const fresh = await app.inject({ method: 'POST', url: '/chat/sessions', headers: auth(), payload: { fresh: true } });
    const full = await app.inject({ url: `/chat/sessions/${fresh.json().session.id}`, headers: auth() });
    expect(full.json().messages).toEqual([expect.objectContaining({ role: 'bot', content: "Ticket #10004 is resolved. You're back with Pip — ask me anything!" })]);
  });

  it('brings a returning player back to their resolved chat, and starts fresh only when asked', async () => {
    const { app, sessionId, sessions } = await setup();
    sessions[0]!.status = 'resolved';
    const back = await app.inject({ method: 'POST', url: '/chat/sessions', headers: auth(), payload: {} });
    expect(back.json().session).toMatchObject({ id: sessionId, status: 'resolved' });
    const fresh = await app.inject({ method: 'POST', url: '/chat/sessions', headers: auth(), payload: { fresh: true } });
    expect(fresh.json().session.id).not.toBe(sessionId);
    expect(fresh.json().session.status).toBe('bot');
  });

  it('answers any other retrieval failure with the outage copy and a hand-off', async () => {
    const { app, sessionId } = await setup({ dify: { retrieve: vi.fn(async () => { throw new Error('Dify 502'); }) } });
    const res = await send(app, sessionId, 'how do I rebirth?');
    expect(res.statusCode).toBe(200);
    expect(res.json().messages[1].content).toBe(OUTAGE_COPY);
  });
});


describe('chat in Chinese', () => {
  const sendLang = (app: Awaited<ReturnType<typeof setup>>['app'], sessionId: string, text: string, lang: unknown) =>
    app.inject({ method: 'POST', url: `/chat/sessions/${sessionId}/messages`, headers: auth(), payload: { text, lang } });

  it('asks Gemini for a Chinese reply when the site is in 中文', async () => {
    const { app, sessionId, deps } = await setup();
    expect((await sendLang(app, sessionId, 'how do I rebirth?', 'zh')).statusCode).toBe(200);
    const contents = vi.mocked(deps.gemini.generate).mock.calls[0]![1];
    expect(contents.at(-1)!.parts[0]!.text).toContain('REPLY LANGUAGE: Simplified Chinese');
  });

  it('rejects an unknown language', async () => {
    const { app, sessionId } = await setup();
    expect((await sendLang(app, sessionId, 'hi', 'fr')).statusCode).toBe(400);
  });

  it('uses the Chinese offline text when the bot is off', async () => {
    const { app, sessionId, settings } = await setup();
    settings.botEnabled = false;
    const bot = (await sendLang(app, sessionId, 'hello', 'zh')).json().messages[1];
    expect(bot.content).toBe(ZH_DEFAULTS.offlineMessage);
    expect(bot.reply.blocks[1]).toEqual({ type: 'handoff', reason: '团队成员可以帮你。' });
  });
});

it('streams a sourced spoken answer once and keeps the full visual reply for history', async () => {
  const { app, sessionId, deps, messages } = await setup();
  const start = { answer_found: true, intent: 'game_question', used_section_ids: ['rebirth'], spoken: 'Open Rebirth.' };
  deps.gemini.generate = vi.fn(async (_system, _contents, parse, preview) => {
    preview({ ...start, used_section_ids: ['unknown'] });
    preview(start);
    preview(start);
    return parse({ ...start, blocks: [{ type: 'text', markdown: 'Full instructions' }], suggestions: [] });
  });
  const response = await app.inject({ method: 'POST', url: `/chat/sessions/${sessionId}/messages`, headers: auth(),
    payload: { text: 'What does the next rebirth cost?', voice: true } });
  const lines = response.body.trim().split('\n').map(line => JSON.parse(line));
  expect(lines).toHaveLength(2);
  expect(lines[0]).toEqual({ spoken: start.spoken });
  expect(lines[1].messages[1].reply.sources[0].url).toContain('#rebirth');
  expect(messages[1]?.reply?.spoken).toBe(start.spoken);
  expect(messages[1]?.content).toBe('Full instructions');
});

it('saves reviewed voice answers without a model request and ignores client-supplied answers', async () => {
  const { app, sessionId, deps, messages } = await setup();
  for (const text of ['Hey Pip, what’s this game all about?', 'How do I rebirth?']) {
    const response = await app.inject({ method: 'POST', url: `/chat/sessions/${sessionId}/messages`, headers: auth(),
      payload: { text, voice: true, spoken: 'untrusted' } });
    expect(response.statusCode).toBe(200);
  }
  expect(messages[1]?.reply?.spoken).toContain('collect pets');
  expect(messages[1]?.reply?.sources[0]?.url).toContain('/guide/player-guide#start');
  expect(messages[1]?.reply?.images.length).toBe(1);
  expect(messages[3]?.reply?.blocks[1]).toMatchObject({ type: 'table' });
  expect(deps.dify.retrieve).not.toHaveBeenCalled();
  expect(deps.gemini.generate).not.toHaveBeenCalled();
});

it('recognizes conversational phrasing but leaves personal and follow-up questions to the full chat', async () => {
  const { quickAnswer } = await import('../../../../packages/shared/src/quickAnswers.ts');
  const lookup = (text: string) => quickAnswer(text, 'en', 'https://site.test');
  expect(lookup('Hello Pip, how do I rebirth in this game?')).toBe(lookup('How do I rebirth?'));
  expect(lookup('What happens to my pets after rebirth?')).toBeUndefined();
  expect(lookup('Can you check my account?')).toBeUndefined();
  expect(lookup('What about the second one?')).toBeUndefined();
  expect(quickAnswer('How do I rebirth?', 'zh', 'https://site.test')).toBeUndefined();
});
