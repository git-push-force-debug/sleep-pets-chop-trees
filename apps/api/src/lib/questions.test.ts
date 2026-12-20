import { describe, expect, it } from 'vitest';
import { tidyQuestion, topQuestions } from './questions.ts';
import type { MessageRow } from './store.ts';

const ask = (session_id: string, content: string, role: MessageRow['role'] = 'user') => ({ session_id, content, role, reply: null }) as MessageRow;

describe('topQuestions', () => {
  it('treats small wording differences as the same question', () => {
    expect(tidyQuestion('Hey Pip, how can I rebirth??')).toBe(tidyQuestion('How do I rebirth'));
    expect(tidyQuestion('hello pip how do i rebirth in this game')).toBe(tidyQuestion('How do I rebirth'));
    expect(tidyQuestion('怎么转生？')).toBe(tidyQuestion('怎么转生'));
  });

  it('counts different chats, so one player repeating a question counts once', () => {
    const messages = [
      ask('a', 'How do I get Wood fast?'), ask('a', 'How do I get Wood fast?'), ask('a', 'how do i get wood fast'),
      ask('b', 'How do I rebirth?'), ask('c', 'How do I rebirth?'), ask('d', 'how can I rebirth'),
    ];
    expect(topQuestions(messages)).toEqual([{ question: 'How do I rebirth?', chats: 3 }, { question: 'How do I get Wood fast?', chats: 1 }]);
    expect(topQuestions(messages, 1)).toHaveLength(1);
  });

  it('does not count a tapped answer as a question', () => {
    const asked = { ...ask('a', '', 'bot'), reply: { blocks: [{ type: 'choices', question: 'Which biome?', options: ['Grassland gate area', 'Savanna'] }], suggestions: [], sources: [], images: [] } } as MessageRow;
    expect(topQuestions([ask('a', 'Do I need a flying pet?'), asked, ask('a', 'Grassland gate area')])).toEqual([{ question: 'Do I need a flying pet?', chats: 1 }]);
    expect(topQuestions([asked, ask('a', 'Which dart gun is best for me?')])).toEqual([{ question: 'Which dart gun is best for me?', chats: 1 }]);
  });

  it('skips greetings, one-word replies and everything Pip or the team wrote', () => {
    const messages = [ask('a', 'Hello Pip!'), ask('b', 'Savanna'), ask('c', '你好'), ask('d', 'How do I rebirth?', 'bot'), ask('e', 'We will look into it', 'agent')];
    expect(topQuestions(messages)).toEqual([]);
  });
});
