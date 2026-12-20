// The paid voice (ElevenLabs). The free voice never uses this file.
//   1. start  the browser asks to start a call
//   2. guide  Pip looks up a game fact during the call
//   3. person Pip can't help, so the chat offers a person from the team
//   4. save   the finished call is saved to the chat
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { handoffReason, replyToText, retrieveEvidence, sanitize } from '../lib/answer.ts';
import { requireUser } from '../lib/auth.ts';
import { limited, toChatMessage } from './chat.ts';

const DAY = 24 * 60 * 60;
// Real game questions match the guide at about 0.7. Anything else gets about 0.55.
const SHOW_CARD_SCORE = 0.65;
const GuideBody = z.object({ question: z.string().trim().min(1).max(1000), lang: z.enum(['en', 'zh']).optional() });
const PersonBody = z.object({
  reason: z.enum(['not_in_guide', 'account_or_purchase', 'bug_report', 'wants_human']),
  question: z.string().trim().max(1000).optional(),
  lang: z.enum(['en', 'zh']).optional(),
});
const SaveBody = z.object({ conversationId: z.string().regex(/^\w{1,100}$/) });

export function registerPaidVoiceRoutes(app: FastifyInstance, deps: Deps) {
  const auth = { preHandler: requireUser(deps) };

  // Players can only use their own chat.
  const ownSession = async (userId: string, id: string) => {
    const session = await deps.store.getSession(id);
    return session?.user_id === userId ? session : null;
  };

  // 1. Start a call. This is where Free / Paid is enforced, so a browser can't skip it.
  app.post<{ Params: { id: string } }>('/chat/sessions/:id/paid-voice', auth, async (req, reply) => {
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    const settings = await deps.store.getSettings();
    if (!deps.elevenlabs || settings.voiceMode !== 'paid' || !settings.botEnabled || session.status !== 'bot') {
      return reply.code(409).send({ error: 'Paid voice is off.' });
    }
    if (await limited(deps, reply, `paid-voice:user:${req.userId}`, 20, DAY)) return;
    if (await limited(deps, reply, `paid-voice:ip:${req.ip}`, 40, DAY)) return;
    return { token: await deps.elevenlabs.callToken() };
  });

  // 2. Look up a game fact. Pip gets the facts to say. The chat gets a card with the picture and source.
  app.post<{ Params: { id: string } }>('/chat/sessions/:id/paid-voice/guide', auth, async (req, reply) => {
    const body = GuideBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid request' });
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (await limited(deps, reply, `paid-voice-guide:user:${req.userId}`, 15, 60)) return;

    const { question, lang = 'en' } = body.data;
    // The player is waiting on a live call, so do both of these at the same time.
    const [{ evidenceThreshold }, sections] = await Promise.all([
      deps.store.getSettings(),
      retrieveEvidence(deps, question, [deps.env.DIFY_PUBLIC_DATASET_ID]).catch((error) => {
        req.log.error(error);
        return null;
      }),
    ]);
    if (!sections) return { facts: 'The guide is busy. Do not answer from memory. Ask them to try again in a minute.' };
    const best = sections[0];
    if (!best || best.score < evidenceThreshold) return { facts: 'The guide does not cover this. Use offer_a_person.' };
    const facts = sections.map((s) => s.content).join('\n\n');
    if (best.score < SHOW_CARD_SCORE) return { facts }; // A weak match, so its picture may not fit the question.

    const zh = lang === 'zh';
    const title = (zh && deps.guideZh.titles[best.sectionId]) || best.title;
    const card = sanitize(
      { answer_found: true, intent: 'game_question', used_section_ids: [best.sectionId], blocks: [{ type: 'text', markdown: title }], suggestions: [] },
      sections, zh ? deps.guideZh.images : deps.guideImages, deps.env.SITE_URL, false, lang, zh ? deps.guideZh.titles : {},
    );
    const [saved] = await deps.store.insertMessages([{ session_id: session.id, role: 'bot', content: replyToText(card), reply: card }]);
    return { facts, card: toChatMessage(saved!) };
  });

  // 3. Pip can't help with this. Show the same "talk to a person" card as the free voice.
  app.post<{ Params: { id: string } }>('/chat/sessions/:id/paid-voice/person', auth, async (req, reply) => {
    const body = PersonBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid request' });
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    if (await limited(deps, reply, `paid-voice-person:user:${req.userId}`, 15, 60)) return;

    const { reason, question, lang } = body.data;
    const notInGuide = reason === 'not_in_guide';
    const text = handoffReason({ intent: notInGuide ? 'off_topic' : reason, answer_found: !notInGuide }, lang);
    const card = { blocks: [{ type: 'handoff' as const, reason: text }], suggestions: [], sources: [], images: [] };
    const [[saved]] = await Promise.all([
      deps.store.insertMessages([{ session_id: session.id, role: 'bot', content: text, reply: card }]),
      // The team sees these questions in the admin page and can add answers.
      notInGuide && question ? deps.store.addGap({ session_id: session.id, question, top_score: 0 }) : undefined,
    ]);
    return { card: toChatMessage(saved!) };
  });

  // 4. Save the call. We read the words from ElevenLabs and never trust words sent by a browser.
  app.post<{ Params: { id: string } }>('/chat/sessions/:id/paid-voice/save', auth, async (req, reply) => {
    const body = SaveBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid request' });
    const session = await ownSession(req.userId, req.params.id);
    if (!session) return reply.code(404).send({ error: 'Chat not found' });
    const lines = await deps.elevenlabs?.finishedCall(body.data.conversationId);
    if (!lines) return reply.code(409).send({ error: 'This call is not ready yet.' });

    // Saving the same call twice must not repeat its lines.
    const savedTimes = new Set((await deps.store.listMessages(session.id)).map((m) => Date.parse(m.created_at)));
    const rows = await deps.store.insertMessages(
      lines
        .filter((line) => !savedTimes.has(line.saidAt.getTime()))
        .map((line) => ({
          session_id: session.id,
          role: line.role === 'user' ? ('user' as const) : ('bot' as const),
          content: line.text,
          created_at: line.saidAt.toISOString(),
        })),
    );
    return { messages: rows.map(toChatMessage) };
  });
}
