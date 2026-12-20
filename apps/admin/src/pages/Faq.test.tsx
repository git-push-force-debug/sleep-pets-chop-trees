// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adminApi } from '../data.ts';
import { Faq } from './Faq.tsx';
import { Knowledge } from './Knowledge.tsx';

vi.mock('../data.ts', () => ({ adminApi: vi.fn() }));
const api = adminApi as unknown as ReturnType<typeof vi.fn>;

const entry = (id: string, over = {}) => ({
  id, question: `Question ${id}?`, answer: `Answer ${id}.`, question_zh: null, answer_zh: null, status: 'draft', asked_count: 3, source_url: null, ...over,
});
/** Answers the page's requests. `sent` holds every change the page asks for. */
function setup(entries: object[], fail?: string) {
  const sent: [string, string, unknown][] = [];
  api.mockImplementation(async (path: string, init?: { method: string; body?: unknown }) => {
    if (path === '/admin/gaps') return { gaps: [{ id: 'g1', question: 'Is there a pet shop?', top_score: 0.2, created_at: new Date().toISOString() }] };
    if (!init) return { entries };
    sent.push([init.method, path, init.body]);
    if (fail) throw new Error(fail);
    return { added: 2, updated: 0 };
  });
  return sent;
}
const show = (path = '/faq') => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/faq" element={<Faq />} /><Route path="/knowledge" element={<Knowledge />} /></Routes>
  </MemoryRouter>,
);
const card = async (question: string) => within((await screen.findByText(question)).closest('li')!);

beforeEach(() => void vi.spyOn(window, 'confirm').mockReturnValue(true));
afterEach(() => {
  cleanup();
  api.mockReset();
});

it('publishes a draft, and deletes one after asking', async () => {
  const sent = setup([entry('a', { question_zh: '问题？', answer_zh: '答案。' }), entry('b')]);
  show();
  fireEvent.click((await card('Question a?')).getByRole('button', { name: 'Publish' }));
  await waitFor(() => expect(sent).toEqual([['PATCH', '/admin/faq/a', { question: 'Question a?', answer: 'Answer a.', questionZh: '问题？', answerZh: '答案。', publish: true }]]));
  await waitFor(async () => expect((await card('Question b?')).getByRole<HTMLButtonElement>('button', { name: 'Delete' }).disabled).toBe(false));
  fireEvent.click((await card('Question b?')).getByRole('button', { name: 'Delete' }));
  expect(window.confirm).toHaveBeenCalled();
  await waitFor(() => expect(sent.at(-1)).toEqual(['DELETE', '/admin/faq/b', undefined]));
});

it('saves an edit without publishing, and a blank draft has no Publish button', async () => {
  const sent = setup([entry('a', { answer: '' })]);
  show();
  const draft = await card('Question a?');
  expect(draft.getByText('Needs your answer')).toBeTruthy();
  expect(draft.queryByRole('button', { name: 'Publish' })).toBeNull();
  fireEvent.click(draft.getByRole('button', { name: 'Write the answer' }));
  fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Yes.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(sent).toEqual([['PATCH', '/admin/faq/a', { question: 'Question a?', answer: 'Yes.', questionZh: '', answerZh: '', publish: false }]]));
});

it('finds common questions, and says so when the AI is busy', async () => {
  const sent = setup([], 'The AI is busy right now.');
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Find common questions' }));
  expect((await screen.findByRole('alert')).textContent).toContain('busy');
  expect(sent).toEqual([['POST', '/admin/faq/find', undefined]]);
});

it('"Turn into FAQ" opens the FAQ page with the question filled in', async () => {
  const sent = setup([]);
  show('/knowledge');
  fireEvent.click(await screen.findByRole('button', { name: 'Turn into FAQ' }));
  expect((await screen.findByLabelText<HTMLInputElement>('Question')).value).toBe('Is there a pet shop?');
  fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Not yet.' } });
  fireEvent.submit(screen.getByLabelText('Answer').closest('form')!);
  await waitFor(() => expect(sent).toEqual([['POST', '/admin/faq', { question: 'Is there a pet shop?', answer: 'Not yet.', questionZh: '', answerZh: '' }]]));
});
