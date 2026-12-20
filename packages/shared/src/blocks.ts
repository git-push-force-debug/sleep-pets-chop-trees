import { z } from 'zod';
import { GuideImageSchema } from './guide.ts';

export const IntentSchema = z.enum([
  'game_question',
  'site_question',
  'wants_human',
  'account_or_purchase',
  'bug_report',
  'smalltalk',
  'off_topic',
]);

const label = z.string().min(1).max(80);
const short = z.string().min(1).max(400);

// z.union (not discriminatedUnion) so the JSON schema uses anyOf, which Gemini structured output supports.
export const BlockSchema = z.union([
  z.object({ type: z.literal('text'), markdown: z.string().min(1).max(2000) }),
  z.object({
    type: z.literal('steps'),
    title: label.optional(),
    items: z.array(z.object({ title: short, detail: short.optional() })).min(1).max(12),
  }),
  z.object({
    type: z.literal('table'),
    title: label.optional(),
    columns: z.array(label).min(1).max(8),
    rows: z.array(z.array(z.string().max(200))).max(40),
  }),
  z.object({
    type: z.literal('stats'),
    items: z.array(z.object({ label, value: label, hint: short.optional() })).min(1).max(6),
  }),
  z.object({ type: z.literal('images'), imageIds: z.array(z.string()).min(1).max(6) }),
  z.object({ type: z.literal('callout'), tone: z.enum(['tip', 'warning', 'info']), text: short }),
  z.object({
    type: z.literal('card'),
    title: label,
    subtitle: label.optional(),
    imageId: z.string().optional(),
    facts: z.array(z.object({ label, value: label })).max(8),
  }),
  z.object({ type: z.literal('handoff'), reason: short }),
  // Smart Question: Pip asks back and the player taps an answer.
  z.object({ type: z.literal('choices'), question: short, options: z.array(label).min(2).max(6) }),
]);

// Voice replies put the short answer first so the guide cards can follow.
export const VoiceStart = z.object({
  answer_found: z.boolean(),
  intent: IntentSchema,
  used_section_ids: z.array(z.string()),
  spoken: z.string().trim().min(1).max(320),
});

export const GeminiAnswerSchema = z.object({
  spoken: VoiceStart.shape.spoken.optional(),
  answer_found: z.boolean(),
  intent: IntentSchema,
  blocks: z.array(BlockSchema).min(1).max(8),
  suggestions: z.array(label).max(3),
  used_section_ids: z.array(z.string()),
});

export const SourceSchema = z.object({ title: z.string(), url: z.string() });

export const BotReplySchema = z.object({
  spoken: VoiceStart.shape.spoken.optional(),
  blocks: z.array(BlockSchema),
  suggestions: z.array(z.string()),
  sources: z.array(SourceSchema),
  images: z.array(GuideImageSchema),
  /** Set only by the server (never by the model): 'resolve' shows the player "solved? Yes / No" buttons. */
  ask: z.literal('resolve').optional(),
});

export type Intent = z.infer<typeof IntentSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type GeminiAnswer = z.infer<typeof GeminiAnswerSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type BotReply = z.infer<typeof BotReplySchema>;

const GEMINI_DROP = new Set(['$schema', 'minLength', 'maxLength', 'minItems', 'maxItems']);
const stripLimits = (node: unknown): unknown =>
  Array.isArray(node)
    ? node.map(stripLimits)
    : node && typeof node === 'object'
      ? Object.fromEntries(
          Object.entries(node)
            .filter(([k]) => !GEMINI_DROP.has(k))
            // Gemini ignores `const` but enforces `enum`.
            .map(([k, v]) => (k === 'const' ? ['enum', [v]] : [k, stripLimits(v)])),
        )
      : node;

// Gemini fills this in first, so it decides whether to ask a Smart Question before it starts answering. Not saved.
const MissingDetail = z.enum(['none', 'biome', 'animal', 'gun', 'rarity', 'rebirth_stage', 'other']);

// Gemini rejects schemas with many length limits ("too many states"); the server clamps and re-validates instead.
export const toGeminiSchema = (schema: z.ZodType) => stripLimits(z.toJSONSchema(schema)) as Record<string, unknown>;

export function geminiResponseSchema(voice = false) {
  const { spoken: _, ...text } = GeminiAnswerSchema.shape;
  return toGeminiSchema(z.object({ missing_detail: MissingDetail, ...(voice && VoiceStart.shape), ...text }));
}
