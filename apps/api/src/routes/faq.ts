// The FAQ: players read the published answers, the team finds, edits, publishes and deletes them.
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { PublicFaq } from '../../../../packages/shared/src/api.ts';
import type { Deps } from '../app.ts';
import { requireAgent } from '../lib/auth.ts';
import { FAQ_DOC_NAME, faqDocument, isPublished } from '../lib/faq.ts';
import { findCommonQuestions } from '../lib/faqFinder.ts';
import { GeminiUnavailableError } from '../lib/gemini.ts';
import { limited } from './chat.ts';

const ON_WEBSITE = 10; // the most asked answers shown on the website
const FaqBody = z.object({
  question: z.string().trim().min(3).max(300),
  answer: z.string().trim().max(3000),
  questionZh: z.string().trim().max(300).optional(),
  answerZh: z.string().trim().max(3000).optional(),
  publish: z.boolean().default(true),
});

export const FAQ_SYNC_ERROR = "Saved, but Pip's knowledge didn't update. Save it again in a minute.";
const NEEDS_TEXT = { error: 'Question and answer are required.' };
const NOT_FOUND = { error: 'FAQ entry not found' };

export function registerFaqRoutes(app: FastifyInstance, deps: Deps) {
  const agent = { preHandler: requireAgent(deps) };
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
  const getFaq = async (id: string) => (await deps.store.listFaq()).find((f) => f.id === id && f.status !== 'dismissed');

  // For the website: no sign-in needed, published answers only.
  app.get('/faq', async (_req, reply) => {
    const rows = (await deps.store.listFaq()).filter(isPublished).sort((a, b) => b.asked_count - a.asked_count).slice(0, ON_WEBSITE);
    reply.header('cache-control', 'public, max-age=60');
    return {
      entries: rows.map((f): PublicFaq => ({
        id: f.id, question: f.question, answer: f.answer, questionZh: f.question_zh, answerZh: f.answer_zh, sourceUrl: f.source_url,
      })),
    };
  });

  app.get('/admin/faq', agent, async () => {
    const rows = (await deps.store.listFaq()).filter((f) => f.status !== 'dismissed');
    // The admin is on another address, so its guide links need the website's address in front.
    return { entries: rows.map((f) => ({ ...f, source_url: f.source_url && deps.env.SITE_URL + f.source_url })) };
  });

  // "Find common questions": saves drafts only. Nothing reaches players until the team publishes it.
  app.post('/admin/faq/find', agent, async (_req, reply) => {
    if (await limited(deps, reply, 'faq-find', 3, 60)) return;
    try {
      return await findCommonQuestions(deps);
    } catch (error) {
      if (!(error instanceof GeminiUnavailableError)) throw error;
      return reply.code(503).send({ error: 'The AI is busy right now. Please try again in a minute.' });
    }
  });

  app.post('/admin/faq/publish-all', agent, async (req, reply) => {
    const ready = (await deps.store.listFaq()).filter((f) => f.status === 'draft' && f.answer);
    for (const f of ready) await deps.store.updateFaq(f.id, { status: 'published' });
    if (ready.length && !(await syncFaq(reply, req.log))) return;
    return { published: ready.length };
  });

  app.post('/admin/faq', agent, async (req, reply) => {
    const body = FaqBody.safeParse(req.body);
    if (!body.success || !body.data.answer) return reply.code(400).send(NEEDS_TEXT);
    const { question, answer, questionZh, answerZh } = body.data;
    const row = await deps.store.createFaq({ question, answer, question_zh: questionZh || null, answer_zh: answerZh || null, created_by: req.userId });
    if (!(await syncFaq(reply, req.log))) return;
    return { entry: row };
  });

  // Saves an edit. `publish: false` keeps a draft a draft; a published answer stays published.
  app.patch<{ Params: { id: string } }>('/admin/faq/:id', agent, async (req, reply) => {
    const body = FaqBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send(NEEDS_TEXT);
    const before = await getFaq(req.params.id);
    if (!before) return reply.code(404).send(NOT_FOUND);
    const { question, answer, questionZh, answerZh, publish } = body.data;
    const published = publish || isPublished(before);
    if (published && !answer) return reply.code(400).send(NEEDS_TEXT);
    const row = await deps.store.updateFaq(before.id, {
      question, answer,
      ...(questionZh !== undefined && { question_zh: questionZh || null }),
      ...(answerZh !== undefined && { answer_zh: answerZh || null }),
      ...(published && { status: 'published' as const }),
    });
    if (published && !(await syncFaq(reply, req.log))) return;
    return { entry: row };
  });

  // Deleted entries stay in the database as "dismissed", so the AI doesn't suggest the same question again.
  app.delete<{ Params: { id: string } }>('/admin/faq/:id', agent, async (req, reply) => {
    const before = await getFaq(req.params.id);
    if (!before) return reply.code(404).send(NOT_FOUND);
    await deps.store.updateFaq(before.id, { status: 'dismissed' });
    if (isPublished(before) && !(await syncFaq(reply, req.log))) return;
    return reply.code(204).send();
  });
}
