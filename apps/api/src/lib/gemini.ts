import { geminiResponseSchema } from '../../../../packages/shared/src/blocks.ts';

export interface GeminiContent {
  role: 'user' | 'model';
  parts: { text: string }[];
}

export class GeminiUnavailableError extends Error {
  constructor() {
    super('Gemini is unavailable');
  }
}

export type GeminiClient = ReturnType<typeof createGeminiClient>;

type Chunk = { candidates?: { content?: { parts?: { text?: string }[] } }[] };

function words(chunk: Chunk) {
  return chunk.candidates?.[0]?.content?.parts?.map(part => part.text ?? '').join('') ?? '';
}

// A network packet can split a line anywhere, even inside a Chinese character.
async function readStream(res: Response, preview: (start: unknown) => void) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let text = '';
  let sent = false;
  while (true) {
    const { done, value } = await reader.read();
    buffer += done ? '\n' : value;
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      text += words(JSON.parse(line.slice(5)));
      if (sent) continue;
      // Only parse the complete fields before the visual blocks begin.
      const cut = text.search(/,\s*"blocks"\s*:/);
      if (cut < 0) continue;
      try {
        preview(JSON.parse(text.slice(0, cut) + '}'));
        sent = true;
      } catch {
        // A different field order can still produce a valid final reply.
      }
    }
    if (done) return text;
  }
}

// Plain REST call (the request shape was verified live); tries the primary model, then the fallback.
// Vercel stops the function at 30 s and Dify can use up to 15 s first, so both models share one 20 s budget.
const BUDGET_MS = 20_000;
const FIRST_TRY_MS = 12_000;

export function createGeminiClient(
  cfg: { apiKey: string; model: string; fallbackModel: string; budgetMs?: number },
  fetchImpl: typeof fetch = fetch,
) {
  const textSchema = geminiResponseSchema();
  const voiceSchema = geminiResponseSchema(true);

  return {
    /** `schema` is the shape of the answer. Leave it out for Pip's normal chat answers. */
    async generate<T>(
      system: string,
      contents: GeminiContent[],
      parse: (raw: unknown) => T | null,
      preview?: (start: unknown) => void,
      schema: Record<string, unknown> = preview ? voiceSchema : textSchema,
    ): Promise<T> {
      const method = preview ? 'streamGenerateContent?alt=sse' : 'generateContent';
      const budget = cfg.budgetMs ?? BUDGET_MS;
      const deadline = Date.now() + budget;
      for (const [i, model] of [cfg.model, cfg.fallbackModel].entries()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`, {
            method: 'POST',
            headers: { 'x-goog-api-key': cfg.apiKey, 'content-type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents,
              generationConfig: {
                temperature: 0.3,
                responseMimeType: 'application/json',
                responseJsonSchema: schema,
                thinkingConfig: { thinkingLevel: 'minimal' },
              },
            }),
            signal: AbortSignal.timeout(i === 0 ? Math.min(remaining, Math.round(budget * (FIRST_TRY_MS / BUDGET_MS))) : remaining),
          });
          if (!res.ok) continue;
          const text = preview ? await readStream(res, preview) : words(await res.json() as Chunk);
          const parsed = parse(JSON.parse(text));
          if (parsed) return parsed;
        } catch {
          // network error, timeout or malformed JSON: try the next model
        }
      }
      throw new GeminiUnavailableError();
    },
  };
}
