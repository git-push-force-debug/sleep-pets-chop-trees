import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BotReply } from '../../../../packages/shared/src/blocks.ts';
import { ticketLabel } from '../../../../packages/shared/src/api.ts';
import type { Deps } from '../app.ts';
import { answerQuestion, replyToText } from '../lib/answer.ts';
import { requireAgent } from '../lib/auth.ts';
import { FAQ_DOC_NAME, faqDocument } from '../lib/faq.ts';
import { computeStats, filterSessions, OUTCOMES, PAGES, previousRange, type StatsFilter, type StatsRange } from '../lib/stats.ts';
import { syncSession } from '../lib/sync.ts';

const BATCH_SYNC_LIMIT = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

const ReplyBody = z.object({ text: z.string().trim().min(1).max(2000) });
export const RESOLVE_QUESTION = 'Did this solve your problem?';
const resolveQuestion = (): BotReply => ({ blocks: [{ type: 'text', markdown: RESOLVE_QUESTION }], suggestions: [], sources: [], images: [], ask: 'resolve' });
const FaqBody = z.object({ question: z.string().trim().min(3).max(300), answer: z.string().trim().min(3).max(3000) });
const TeamBody = z.object({
  email: z.string().trim().email().max(200),
  displayName: z.string().trim().min(1).max(60),
  role: z.enum(['admin', 'agent']),
});
const TeamPatch = z.object({ displayName: z.string().trim().min(1).max(60).optional(), role: z.enum(['admin', 'agent']).optional() });
const SettingsBody = z.object({
  botEnabled: z.boolean(),
  greeting: z.string().trim().min(1).max(300),
  starterQuestions: z.array(z.string().trim().min(1).max(80)).max(3),
  offlineMessage: z.string().trim().min(1).max(500),
  greetingZh: z.string().trim().max(300).optional(),
  starterQuestionsZh: z.array(z.string().trim().min(1).max(80)).max(3).optional(),
  offlineMessageZh: z.string().trim().max(500).optional(),
  evidenceThreshold: z.number().min(0).max(1),
  supportHours: z.string().trim().max(120),
});
const VoiceBody = z.object({ voiceMode: z.enum(['free', 'paid']) });
const StatsQuery = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  outcome: z.enum(OUTCOMES).optional(),
  page: z.enum(PAGES).optional(),
  offset: z.coerce.number().int().min(-840).max(840).default(0), // the viewer's time zone, in minutes
});

export const FAQ_SYNC_ERROR = "Saved, but Pip's knowledge didn't update. Save it again in a minute.";

export function registerAdminRoutes(app: FastifyInstance, deps: Deps) {
  const agent = { preHandler: requireAgent(deps) };
  const admin = { preHandler: requireAgent(deps, 'admin') };
  const { DIFY_PUBLIC_DATASET_ID: dataset, DIFY_ADMIN_FAQ_DOCUMENT_ID: faqDoc } = deps.env;
  // The database is the source of truth; Pip's copy in Dify is rebuilt from it after every change, so a failed
  // rebuild is fixed by the next save.
  const syncFaq = async (reply: FastifyReply, log: FastifyBaseLogger) => {
    try {
      await deps.dify.updateDocumentByText(dataset, faqDoc, FAQ_DOC_NAME, faqDocument(await deps.store.listFaq()));
      return true;
    } catch (error) {
      log.error(error);
      reply.code(502).send({ error: FAQ_SYNC_ERROR });
      return false;
    }
  };

  app.post('/admin/sync', agent, async (req) => {
    const sessions = await deps.store.listSessions(['waiting_human', 'human'], BATCH_SYNC_LIMIT);
    let synced = 0;
    for (const s of sessions) {
      try {
        await syncSession(deps, s.id);
        synced += 1;
      } catch (error) {
        req.log.error(error); // one broken session must not block the others
      }
    }
    return { synced };
  });

  app.post<{ Params: { id: string } }>('/admin/sessions/:id/hand-back', agent, async (req, reply) => {
    const updated = await deps.store.updateSession(req.params.id, { status: 'bot', bot_paused: false });
    if (!updated) return reply.code(404).send({ error: 'Chat not found' });
    await deps.store.insertMessages([{ session_id: updated.id, role: 'system', content: `Handed back to Pip by ${req.agent!.display_name}` }]);
    return { ok: true };
  });

  // Replies from the admin panel go straight to our database (the free Chatwoot plan can't post as an agent);
  // realtime delivers them to the player's chat.
  app.post<{ Params: { id: string } }>('/admin/sessions/:id/reply', agent, async (req, reply) => {
    const body = ReplyBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Replies must be 1 to 2,000 characters.' });
    const session = await deps.store.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (session.status === 'resolved') return reply.code(409).send({ error: 'This chat is resolved.' });
    const [message] = await deps.store.insertMessages([
      { session_id: session.id, role: 'agent', content: body.data.text, agent_name: req.agent!.display_name },
    ]);
    await deps.store.updateSession(session.id, { status: 'human', bot_paused: true });
    return { message };
  });

  app.post<{ Params: { id: string } }>('/admin/sessions/:id/ask-resolved', agent, async (req, reply) => {
    const session = await deps.store.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (session.status === 'resolved') return reply.code(409).send({ error: 'This chat is resolved.' });
    await deps.store.insertMessages([{ session_id: session.id, role: 'bot', content: RESOLVE_QUESTION, reply: resolveQuestion() }]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/admin/sessions/:id/resolve', agent, async (req, reply) => {
    const updated = await deps.store.updateSession(req.params.id, { status: 'resolved', resolved_at: new Date().toISOString() });
    if (!updated) return reply.code(404).send({ error: 'Chat not found' });
    await deps.store.insertMessages([{ session_id: updated.id, role: 'system', content: `Resolved by ${req.agent!.display_name}` }]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/admin/sessions/:id/suggest', agent, async (req, reply) => {
    const messages = await deps.store.listMessages(req.params.id);
    const lastQuestion = messages.filter((m) => m.role === 'user').at(-1);
    if (!lastQuestion) return reply.code(400).send({ error: 'There is no player question to answer yet.' });
    const history = messages
      .filter((m) => m !== lastQuestion && (m.role === 'user' || m.role === 'bot' || m.role === 'agent'))
      .map((m) => ({ role: m.role === 'user' ? ('user' as const) : ('bot' as const), text: m.content }));
    const { reply: suggestion } = await answerQuestion(deps, {
      question: lastQuestion.content,
      history,
      datasetIds: [deps.env.DIFY_PUBLIC_DATASET_ID, deps.env.DIFY_INTERNAL_DATASET_ID],
    });
    return { text: replyToText({ ...suggestion, blocks: suggestion.blocks.filter((b) => b.type !== 'handoff') }) };
  });

  app.get('/admin/faq', agent, async () => ({ entries: await deps.store.listFaq() }));

  app.post('/admin/faq', agent, async (req, reply) => {
    const body = FaqBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Question and answer are required.' });
    const row = await deps.store.createFaq({ ...body.data, created_by: req.userId });
    if (!(await syncFaq(reply, req.log))) return;
    return { entry: row };
  });

  app.patch<{ Params: { id: string } }>('/admin/faq/:id', agent, async (req, reply) => {
    const body = FaqBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Question and answer are required.' });
    const row = await deps.store.updateFaq(req.params.id, body.data);
    if (!row) return reply.code(404).send({ error: 'FAQ entry not found' });
    if (!(await syncFaq(reply, req.log))) return;
    return { entry: row };
  });

  app.delete<{ Params: { id: string } }>('/admin/faq/:id', agent, async (req, reply) => {
    const row = await deps.store.deleteFaq(req.params.id);
    if (!row) return reply.code(404).send({ error: 'FAQ entry not found' });
    if (!(await syncFaq(reply, req.log))) return;
    return reply.code(204).send();
  });

  app.get('/admin/gaps', agent, async () => ({ gaps: await deps.store.listGaps() }));

  app.post<{ Params: { id: string } }>('/admin/gaps/:id/resolve', agent, async (req) => {
    await deps.store.resolveGap(req.params.id);
    return { ok: true };
  });

  // Shared by the dashboard and its CSV export: date range, outcome and starting page.
  const readFilters = (raw: unknown): { range: StatsRange; filter: StatsFilter } | null => {
    const query = StatsQuery.safeParse(raw);
    if (!query.success) return null;
    const { offset, ...filter } = query.data;
    const to = filter.to ?? new Date().toISOString();
    const from = filter.from ?? new Date(new Date(to).getTime() - 30 * DAY_MS).toISOString();
    return from < to ? { range: { from, to, offset }, filter } : null;
  };
  const load = async ({ from, to }: StatsRange, filter: StatsFilter) => {
    const { sessions, messages } = await deps.store.statsData(from, to);
    const kept = filterSessions(sessions, filter);
    const ids = new Set(kept.map((s) => s.id));
    return { sessions: kept, messages: messages.filter((m) => ids.has(m.session_id)) };
  };

  app.get('/admin/stats', agent, async (req, reply) => {
    const filters = readFilters(req.query);
    if (!filters) return reply.code(400).send({ error: 'Invalid filters' });
    const { range, filter } = filters;
    const before = previousRange(range);
    const [now, earlier] = await Promise.all([load(range, filter), load(before, filter)]);
    const { botOnly, handedOff, medianFirstReplyMinutes, medianResolutionMinutes, feedback } = computeStats(earlier.sessions, earlier.messages, before);
    return {
      ...range,
      ...computeStats(now.sessions, now.messages, range),
      previous: { botOnly, handedOff, medianFirstReplyMinutes, medianResolutionMinutes, feedback },
    };
  });

  // One row per message in the filtered chats, for the dashboard's "Export conversations (CSV)".
  app.get('/admin/export/conversations', agent, async (req, reply) => {
    const filters = readFilters(req.query);
    if (!filters) return reply.code(400).send({ error: 'Invalid filters' });
    const { sessions, messages } = await load(filters.range, filters.filter);
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const rows = messages.map((m) => {
      const s = byId.get(m.session_id)!;
      return {
        chat_started: s.created_at,
        ticket: s.chatwoot_display_id ? ticketLabel(s.chatwoot_display_id) : '',
        roblox_username: s.roblox_username ?? '',
        email: s.email ?? '',
        chat_status: s.status,
        asked_from: s.page_url ?? '',
        time: m.created_at,
        role: m.role,
        author: m.role === 'agent' ? (m.agent_name ?? 'Team') : m.role === 'bot' ? 'Pip' : m.role === 'user' ? 'Player' : 'Note',
        message: m.content,
        feedback: m.feedback ?? '',
      };
    });
    return { rows };
  });

  app.get('/admin/team', agent, async () => ({ team: await deps.store.listAgents() }));

  app.post('/admin/team', admin, async (req, reply) => {
    const body = TeamBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Email, name and role are required.' });
    const password = randomBytes(15).toString('base64url'); // 20 characters, shown to the admin once
    let userId: string;
    try {
      userId = await deps.store.createAuthUser(body.data.email, password);
    } catch {
      return reply.code(409).send({ error: 'That email already has an account.' });
    }
    await deps.store.upsertAgent({ user_id: userId, role: body.data.role, display_name: body.data.displayName });
    return { userId, password };
  });

  app.patch<{ Params: { userId: string } }>('/admin/team/:userId', admin, async (req, reply) => {
    const body = TeamPatch.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid change' });
    if (req.params.userId === req.userId && body.data.role === 'agent') return reply.code(400).send({ error: "You can't remove your own admin role." });
    const row = await deps.store.updateAgent(req.params.userId, {
      ...(body.data.role && { role: body.data.role }),
      ...(body.data.displayName && { display_name: body.data.displayName }),
    });
    return row ? { member: row } : reply.code(404).send({ error: 'Team member not found' });
  });

  app.delete<{ Params: { userId: string } }>('/admin/team/:userId', admin, async (req, reply) => {
    if (req.params.userId === req.userId) return reply.code(400).send({ error: "You can't remove yourself." });
    await deps.store.deleteAgent(req.params.userId);
    await deps.store.deleteAuthUser(req.params.userId);
    return reply.code(204).send();
  });

  app.get('/admin/settings', agent, async () => ({ settings: await deps.store.getSettings() }));

  app.put('/admin/settings', admin, async (req, reply) => {
    const body = SettingsBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid settings', fields: body.error.issues.map((i) => i.path.join('.')) });
    // The voice has its own switch below, so keep whatever it is set to now.
    const { voiceMode } = await deps.store.getSettings();
    const settings = { ...body.data, voiceMode };
    await deps.store.saveSettings(settings);
    return { settings };
  });

  // The Free / Paid voice switch. It changes the voice and nothing else.
  app.put('/admin/settings/voice', admin, async (req, reply) => {
    const body = VoiceBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid settings' });
    const { voiceMode } = body.data;
    if (voiceMode === 'paid' && !deps.elevenlabs) {
      return reply.code(409).send({ error: 'Paid voice is not set up yet.' });
    }
    await deps.store.saveSettings({ ...(await deps.store.getSettings()), voiceMode });
    return { voiceMode };
  });
}
