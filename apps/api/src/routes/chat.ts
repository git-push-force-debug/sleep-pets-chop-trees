import { quickAnswer } from '../../../../packages/shared/src/quickAnswers.ts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BotReply } from '../../../../packages/shared/src/blocks.ts';
import { ticketLabel, ZH_DEFAULTS, type ChatMessage, type ChatSession } from '../../../../packages/shared/src/api.ts';
import type { Deps } from '../app.ts';
import { answerQuestion, replyToText } from '../lib/answer.ts';
import { requireUser } from '../lib/auth.ts';
import { ChatwootClosedError } from '../lib/chatwoot.ts';
import { contactToken, startHandoff } from '../lib/handoff.ts';
import { replyLang } from '../lib/prompt.ts';
import { smartOptions } from '../lib/questions.ts';
import { syncSession } from '../lib/sync.ts';
import { DifyRateLimitError } from '../lib/dify.ts';
import { GeminiUnavailableError } from '../lib/gemini.ts';
import type { MessageRow, SessionRow } from '../lib/store.ts';

// Server-written chat lines, in the player's site language.
const COPY = {
  en: {
    busy: 'Lots of players are asking right now — try again in a minute, or talk to a person.',
    outage: "I'm having trouble answering right now. A person from the team can help.",
    person: 'A person from the team can help.',
    resolvedBack: (ticket: string) => `Ticket ${ticket} is resolved. You're back with Pip — ask me anything!`,
    stillNeedHelp: 'No, I still need help.',
  },
  zh: {
    busy: '现在提问的玩家很多，请一分钟后再试，或者联系团队成员。',
    outage: '我现在暂时无法回答。团队成员可以帮你。',
    person: '团队成员可以帮你。',
    resolvedBack: (ticket: string) => `工单 ${ticket} 已解决。你回到了 Pip 这里，有问题随时问我！`,
    stillNeedHelp: '没有，我还需要帮助。',
  },
};
export const BUSY_COPY = COPY.en.busy;
export const OUTAGE_COPY = COPY.en.outage;
const LangField = z.enum(['en', 'zh']).optional();

export const toChatSession = (s: SessionRow): ChatSession => ({
  id: s.id,
  status: s.status,
  botPaused: s.bot_paused,
  ticket: s.chatwoot_display_id,
  createdAt: s.created_at,
});

export const toChatMessage = (m: MessageRow): ChatMessage => ({
  id: m.id,
  role: m.role,
  content: m.content,
  reply: m.reply,
  agentName: m.agent_name,
  createdAt: m.created_at,
  feedback: m.feedback,
});

const MessageBody = z.object({ text: z.string().trim().min(1).max(1000), voice: z.boolean().optional(), lang: LangField });
const SessionBody = z.object({ pageUrl: z.string().max(500).optional(), fresh: z.boolean().optional(), lang: LangField }).optional();
const ResolveBody = z.object({ solved: z.boolean(), lang: LangField });
const FeedbackBody =z.object({ value: z.union([z.literal(1), z.literal(-1)]) });
const HandoffBody = z.object({
  robloxUsername: z.string().trim().max(50).optional(),
  email: z.union([z.literal(''), z.string().trim().email().max(200)]).optional(),
  summary: z.string().trim().min(1).max(1000),
});

const handoffOnly = (text: string, reason: string): BotReply => ({
  blocks: [{ type: 'text', markdown: text }, { type: 'handoff', reason }],
  suggestions: [],
  sources: [],
  images: [],
});

export async function limited(deps: Deps, reply: FastifyReply, key: string, limit: number, windowSeconds: number) {
  if (!(await deps.store.hitRateLimit(key, limit, windowSeconds))) return false;
  reply.code(429).send({ error: 'Too many requests', retryAfterSeconds: windowSeconds });
  return true;
}

export function registerChatRoutes(app: FastifyInstance, deps: Deps) {
  const auth = { preHandler: requireUser(deps) };

  const ownSession = async (userId: string, id: string) => {
    const session = await deps.store.getSession(id);
    return session && session.user_id === userId ? session : null;
  };

  app.get('/chat/settings', async () => {
    const { greeting, starterQuestions, offlineMessage, botEnabled, greetingZh, starterQuestionsZh, offlineMessageZh, voiceMode } = await deps.store.getSettings();
    return { greeting, starterQuestions, offlineMessage, botEnabled, greetingZh, starterQuestionsZh, offlineMessageZh, voiceMode };
  });

  app.post('/chat/sessions', auth, async (req, reply) => {
    const body = SessionBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid request' });
    // Return the newest chat even if resolved, so a returning player sees how it ended; `fresh` starts a new one.
    const existing = await deps.store.latestSession(req.userId);
    if (existing && (!body.data?.fresh || existing.status !== 'resolved')) return { session: toChatSession(existing) };
    if (await limited(deps, reply, `session:ip:${req.ip}`, 10, 3600)) return;
    const created = await deps.store.createSession(req.userId, {
      page_url: body.data?.pageUrl ?? null,
      user_agent: req.headers['user-agent']?.slice(0, 300) ?? null,
    });
    if (existing?.status === 'resolved' && existing.chatwoot_display_id) {
      const text = COPY[body.data?.lang ?? 'en'].resolvedBack(ticketLabel(existing.chatwoot_display_id));
      await deps.store.insertMessages([{ session_id: created.id, role: 'bot', content: text, reply: { blocks: [{ type: 'text', markdown: text }], suggestions: [], sources: [], images: [] } }]);
    }
    return { session: toChatSession(created) };
  });

  app.get<{ Params: { id: string } }>('/chat/sessions/:id', auth, async (req, reply) => {
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (session.status !== 'bot') {
      try {
        await syncSession(deps, session.id);
      } catch (error) {
        req.log.error(error); // Chatwoot down: still show what we have
      }
    }
    const [current, messages] = await Promise.all([deps.store.getSession(session.id), deps.store.listMessages(session.id)]);
    return { session: toChatSession(current!), messages: messages.map(toChatMessage) };
  });

  app.post<{ Params: { id: string } }>('/chat/sessions/:id/messages', auth, async (req, reply) => {
    const body = MessageBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Messages must be 1 to 1,000 characters.' });
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (session.status === 'resolved') return reply.code(409).send({ error: 'This chat is closed.' });
    if (await limited(deps, reply, `msg:user:${req.userId}`, 8, 60)) return;
    if (await limited(deps, reply, `msg:ip:${req.ip}`, 40, 60)) return;

    const question = body.data.text;
    if (session.bot_paused) {
      try {
        const sent = await deps.chatwoot.sendMessage(await contactToken(deps, req.userId), question);
        const rows = await deps.store.insertMessages([
          { session_id: session.id, role: 'user', content: question, chatwoot_message_id: sent.id },
        ]);
        return { messages: rows.map(toChatMessage) };
      } catch (error) {
        if (!(error instanceof ChatwootClosedError)) throw error;
        await deps.store.updateSession(session.id, { status: 'resolved', resolved_at: new Date().toISOString() });
        return reply.code(409).send({ error: 'This chat is closed.' });
      }
    }
    // The first line carries speech. The last carries the saved chat and cards.
    let streaming = false;
    function say(spoken: string) {
      if (streaming || reply.raw.destroyed) return;
      streaming = true;
      reply.hijack();
      for (const [key, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(key, value);
      }
      reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      reply.raw.write(JSON.stringify({ spoken }) + '\n');
    }

    // Match the question again on the server. Never save an answer sent by a browser.
    const quick = body.data.voice && quickAnswer(question, body.data.lang ?? 'en', deps.env.SITE_URL);
    const [past, settings] = await Promise.all([
      quick ? [] : deps.store.listMessages(session.id),
      deps.store.getSettings(),
    ]);
    const history = past
      .filter((m) => m.role === 'user' || m.role === 'bot')
      .map((m) => ({ role: m.role as 'user' | 'bot', text: m.content, options: smartOptions(m.reply) }));
    const lang = replyLang(question, body.data.lang);
    const copy = COPY[lang];

    // Fallback replies store their one-line copy as content; normal answers store a text version of the blocks.
    const fallback = (text: string) => ({ reply: handoffOnly(text, copy.person), content: text });
    let bot: { reply: BotReply; content: string };
    if (!settings.botEnabled) {
      bot = fallback(lang === 'zh' ? settings.offlineMessageZh || ZH_DEFAULTS.offlineMessage : settings.offlineMessage);
    } else if (quick) {
      bot = { reply: quick, content: replyToText(quick) };
    } else {
      try {
        const result = await answerQuestion(deps, {
          question, history, lang, threshold: settings.evidenceThreshold,
          onVoice: body.data.voice ? say : undefined,
        });
        bot = { reply: result.reply, content: replyToText(result.reply) };
        if (result.offerHuman && !result.answerFound) {
          await deps.store.addGap({ session_id: session.id, question: result.searched, top_score: result.topScore });
        }
      } catch (error) {
        if (error instanceof DifyRateLimitError) bot = fallback(copy.busy);
        else {
          if (!(error instanceof GeminiUnavailableError)) req.log.error(error);
          bot = fallback(copy.outage); // any other failure still gets a polite reply and a person
        }
      }
    }

    if (body.data.voice && reply.raw.destroyed) return;
    try {
      const rows = await deps.store.insertMessages([
        { session_id: session.id, role: 'user', content: question },
        { session_id: session.id, role: 'bot', content: bot.content, reply: bot.reply },
      ]);
      const result = { messages: rows.map(toChatMessage) };
      if (!streaming) return result;
      reply.raw.end(JSON.stringify(result) + '\n');
    } catch (error) {
      if (!streaming) throw error;
      req.log.error(error);
      reply.raw.end('{"error":"save"}\n');
    }
  });

  app.post<{ Params: { id: string } }>('/chat/sessions/:id/handoff', auth, async (req, reply) => {
    const body = HandoffBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Please tell us what you need help with.' });
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (session.status === 'resolved') return reply.code(409).send({ error: 'This chat is closed.' });
    if (await limited(deps, reply, `handoff:user:${req.userId}`, 3, 3600)) return;
    try {
      return { session: toChatSession(await startHandoff(deps, session.id, body.data)) };
    } catch (error) {
      req.log.error(error);
      return reply.code(502).send({ error: "We couldn't reach the team right now. Please try again in a minute." });
    }
  });

  // The player's answer to "Did this solve your problem?" — Yes closes the ticket, No tells the team.
  app.post<{ Params: { id: string } }>('/chat/sessions/:id/resolve', auth, async (req, reply) => {
    const body = ResolveBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid request' });
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (session.status === 'resolved') return reply.code(409).send({ error: 'This chat is closed.' });
    if (await limited(deps, reply, `resolve:user:${req.userId}`, 10, 3600)) return;
    if (body.data.solved) {
      await deps.store.updateSession(session.id, { status: 'resolved', resolved_at: new Date().toISOString() });
      await deps.store.insertMessages([{ session_id: session.id, role: 'system', content: 'Player confirmed it’s solved' }]);
    } else {
      const text = COPY[body.data.lang ?? 'en'].stillNeedHelp;
      let chatwootId: number | null = null;
      if (session.bot_paused) {
        try {
          chatwootId = (await deps.chatwoot.sendMessage(await contactToken(deps, req.userId), text)).id;
        } catch (error) {
          req.log.error(error); // best effort: the admin panel still shows it
        }
      }
      await deps.store.insertMessages([{ session_id: session.id, role: 'user', content: text, chatwoot_message_id: chatwootId }]);
    }
    const [current, messages] = await Promise.all([deps.store.getSession(session.id), deps.store.listMessages(session.id)]);
    return { session: toChatSession(current!), messages: messages.map(toChatMessage) };
  });

  app.post<{ Params: { id: string } }>('/chat/sessions/:id/sync', auth, async (req, reply) => {
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    const { added } = await syncSession(deps, session.id);
    return { session: toChatSession((await deps.store.getSession(session.id))!), added };
  });

  app.post<{ Params: { id: string } }>('/chat/messages/:id/feedback', auth, async (req, reply) => {
    const body = FeedbackBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid feedback' });
    const message = await deps.store.getMessage(req.params.id);
    const session = message && message.role === 'bot' ? await ownSession(req.userId, message.session_id) : null;
    if (!message || !session) return reply.code(404).send({ error: 'Message not found' });
    await deps.store.setFeedback(message.id, body.data.value);
    return reply.code(204).send();
  });
}
