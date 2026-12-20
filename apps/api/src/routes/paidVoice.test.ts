import { describe, expect, it, vi } from 'vitest';
import { buildApp, type Deps } from '../app.ts';
import { createElevenLabsClient } from '../lib/elevenlabs.ts';
import { createFakeDeps, evidence } from '../test/fakes.ts';

const call = {
  agent_id: 'pip', status: 'done', metadata: { start_time_unix_secs: 1_800_000_000 },
  transcript: [
    { role: 'agent', message: 'Hey!', time_in_call_secs: 0 },
    { role: 'user', message: 'Hi Pip', time_in_call_secs: 0 },
    { role: 'user', message: '...', time_in_call_secs: 1 }, // the player was quiet
    { role: 'agent', message: null, time_in_call_secs: 2 }, // a guide lookup, with nothing said
  ],
};

async function setup(record: object = call) {
  const elevenFetch = vi.fn(async (url: string) => Response.json(url.includes('/token') ? { token: 'pass' } : record));
  const fake = createFakeDeps({ elevenlabs: createElevenLabsClient({ apiKey: 'secret', agentId: 'pip' }, elevenFetch as unknown as typeof fetch) });
  fake.settings.voiceMode = 'paid';
  const session = await fake.store.createSession('player', {});
  const app = buildApp(fake.deps);
  const post = (path: string, payload: object = {}, user = 'player') =>
    app.inject({ method: 'POST', url: `/chat/sessions/${session.id}/paid-voice${path}`, headers: { authorization: `Bearer user:${user}` }, payload });
  return { ...fake, elevenFetch, post };
}

describe('paid voice', () => {
  it('starts a call without showing the secret key', async () => {
    const { post } = await setup();
    const res = await post('');
    expect(res.json()).toEqual({ token: 'pass' });
    expect(res.body).not.toContain('secret');
  });

  it('never starts a call when the switch is on Free', async () => {
    const { post, settings, elevenFetch } = await setup();
    settings.voiceMode = 'free';
    expect((await post('')).statusCode).toBe(409);
    delete settings.voiceMode;
    expect((await post('')).statusCode).toBe(409);
    expect(elevenFetch).not.toHaveBeenCalled();
  });

  it('keeps other players out and limits calls per day', async () => {
    const { post } = await setup();
    for (const path of ['', '/guide', '/person', '/save']) {
      expect((await post(path, { question: 'Hi', reason: 'wants_human', conversationId: 'conv_1' }, 'stranger')).statusCode).toBe(404);
    }
    for (let i = 0; i < 20; i++) await post('');
    expect((await post('')).statusCode).toBe(429);
  });

  it('gives Pip the guide facts and puts a card with the source in the chat', async () => {
    const { post, messages } = await setup();
    const { facts, card } = (await post('/guide', { question: 'How do I rebirth?' })).json();
    expect(facts).toContain('Stage 1 costs $280,000.');
    expect(card.reply.sources[0].url).toBe('https://site.test/guide/player-guide#rebirth');
    expect(messages).toHaveLength(1);
  });

  it('tells Pip when the guide has no good answer', async () => {
    const { post, deps, messages } = await setup();
    deps.dify = { retrieve: vi.fn(async () => [evidence('rebirth', 0.1)]) } as unknown as Deps['dify'];
    const body = (await post('/guide', { question: 'Who won the cup?' })).json();
    expect(body.facts).toContain('does not cover');
    expect(body.card).toBeUndefined();
    expect(messages).toHaveLength(0);
  });

  it('shows no picture for a weak match, and never lets Pip guess when the guide is busy', async () => {
    const { post, deps, messages } = await setup();
    const retrieve = vi.fn(async () => [evidence('rebirth', 0.55)]);
    deps.dify = { retrieve } as unknown as Deps['dify'];
    expect((await post('/guide', { question: 'How big is the moon?' })).json().card).toBeUndefined();
    retrieve.mockRejectedValue(new Error('busy'));
    expect((await post('/guide', { question: 'Another one' })).json().facts).toContain('Do not answer from memory');
    expect(messages).toHaveLength(0);
  });

  it('offers a person with the same words as the free voice, and notes the question for the team', async () => {
    const { post, gaps } = await setup();
    const { card } = (await post('/person', { reason: 'not_in_guide', question: 'How big is the moon?' })).json();
    expect(card.reply.blocks).toEqual([{ type: 'handoff', reason: "I couldn't find that in the game guide." }]);
    expect(gaps).toMatchObject([{ question: 'How big is the moon?' }]);
    const human = (await post('/person', { reason: 'wants_human' })).json();
    expect(human.card.content).toBe('Sure — a person from the team can help.');
    expect(gaps).toHaveLength(1);
  });

  it('saves a finished call once, in order', async () => {
    const { post, messages } = await setup();
    await post('/save', { conversationId: 'conv_1' });
    await post('/save', { conversationId: 'conv_1' });
    expect(messages.map((m) => [m.role, m.content])).toEqual([['bot', 'Hey!'], ['user', 'Hi Pip']]);
    expect(messages[0]!.created_at < messages[1]!.created_at).toBe(true);
  });

  it.each([{ ...call, status: 'processing' }, { ...call, agent_id: 'someone-else' }])('does not save an unfinished call or another agent’s call', async (record) => {
    const { post, messages } = await setup(record);
    expect((await post('/save', { conversationId: 'conv_1' })).statusCode).toBe(409);
    expect(messages).toHaveLength(0);
  });
});
