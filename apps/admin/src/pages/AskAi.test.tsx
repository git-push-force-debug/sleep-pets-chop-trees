// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adminApi } from '../data.ts';
import { AskAi } from './AskAi.tsx';

vi.mock('../data.ts', () => ({ adminApi: vi.fn() }));
const api = adminApi as unknown as ReturnType<typeof vi.fn>;
const answer = (markdown: string) => ({ text: markdown, reply: { blocks: [{ type: 'text', markdown }], suggestions: ['And last week?'], sources: [], images: [] } });

beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  sessionStorage.clear();
  api.mockReset();
});
afterEach(cleanup);

it('answers a starter question, follows up with the earlier lines, and keeps them after leaving the page', async () => {
  api.mockResolvedValueOnce(answer('You had 31 chats.')).mockResolvedValueOnce(answer('You had 20 chats.'));
  const { unmount } = render(<AskAi />);
  fireEvent.click(screen.getByRole('button', { name: 'How many chats did we get this week?' }));
  fireEvent.click(await screen.findByRole('button', { name: 'And last week?' }));
  await screen.findByText('You had 20 chats.');
  expect(api.mock.calls[1]![1].body).toMatchObject({
    question: 'And last week?',
    history: [{ role: 'user', text: 'How many chats did we get this week?' }, { role: 'bot', text: 'You had 31 chats.' }],
  });
  unmount();
  render(<AskAi />);
  expect(screen.getByText('You had 31 chats.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
  expect(screen.queryByText('You had 31 chats.')).toBeNull();
});

it('gives the question back when the AI is busy', async () => {
  api.mockRejectedValueOnce(new Error('The AI is busy right now.'));
  render(<AskAi />);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Which leads are waiting?' } });
  fireEvent.submit(input.closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toContain('busy');
  await waitFor(() => expect(input.value).toBe('Which leads are waiting?'));
});
