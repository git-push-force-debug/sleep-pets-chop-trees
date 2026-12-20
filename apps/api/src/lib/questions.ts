// Finds the questions players ask most. Used by Analytics, Ask AI and the FAQ finder.
import type { BotReply } from '../../../../packages/shared/src/blocks.ts';
import type { MessageRow } from './store.ts';

export interface AskedQuestion {
  /** The wording players used most. */
  question: string;
  /** How many different chats asked it, so one player repeating a question counts once. */
  chats: number;
}

const GREETING = /^(hi|hello|hey|yo|thanks|thank you|ok|okay|yes|no|bye|你好|谢谢|好的|再见)( pip| there| you| so much)*$/;

/** Makes small differences disappear: "Hey Pip, how can I rebirth??" and "How do I rebirth" become the same text. */
export function tidyQuestion(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^((hi|hello|hey|ok|okay) )?pip /, '')
    .replace(/ in (this|the) game$/, '')
    .replace(/^how (do|can|would|should|to)( i| you| we)? /, 'how ');
}

/** A real question, not a greeting or a one-word reply such as "Savanna". */
function isQuestion(tidy: string): boolean {
  if (GREETING.test(tidy)) return false;
  return /\p{Script=Han}/u.test(tidy) ? tidy.length >= 4 : tidy.split(' ').length >= 2;
}

/** True when a player's message answers Pip's Smart Question, and is not a new question of their own. */
export function answersSmartQuestion(text: string, options: string[]): boolean {
  const said = text.toLowerCase();
  return text.trim().length <= 20 || options.some((o) => said.includes(o.toLowerCase()));
}

/** The answer buttons of a reply, if Pip asked something back. */
export const smartOptions = (reply: BotReply | null): string[] | undefined => reply?.blocks.find((b) => b.type === 'choices')?.options;

/** The most asked questions first. `messages` must be oldest first. */
export function topQuestions(messages: MessageRow[], limit = 8): AskedQuestion[] {
  const groups = new Map<string, { chats: Set<string>; wordings: Map<string, number> }>();
  const options = new Map<string, string[] | undefined>(); // per chat: the buttons Pip showed last
  for (const m of messages) {
    if (m.role === 'bot') options.set(m.session_id, smartOptions(m.reply));
    if (m.role !== 'user') continue;
    const shown = options.get(m.session_id);
    if (shown && answersSmartQuestion(m.content, shown)) continue; // "Savanna" is an answer, not a question
    const tidy = tidyQuestion(m.content);
    if (!isQuestion(tidy)) continue;
    const group = groups.get(tidy) ?? { chats: new Set(), wordings: new Map() };
    const wording = m.content.trim();
    group.chats.add(m.session_id);
    group.wordings.set(wording, (group.wordings.get(wording) ?? 0) + 1);
    groups.set(tidy, group);
  }
  return [...groups.values()]
    .map((g) => ({ question: [...g.wordings].sort((a, b) => b[1] - a[1])[0]![0], chats: g.chats.size }))
    .sort((a, b) => b.chats - a.chats)
    .slice(0, limit);
}
