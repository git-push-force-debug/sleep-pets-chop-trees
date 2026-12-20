// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../../../packages/shared/src/api.ts';
import { api } from '../../api.ts';
import { ChatPanel } from '../../ChatPanel.tsx';
import { initialChat } from '../../chatReducer.ts';
import type { Chat } from '../../useChat.ts';

// A pretend ElevenLabs call that the tests can control.
const el = vi.hoisted(() => ({ options: null as any, endSession: vi.fn(), sendUserMessage: vi.fn(), sendContextualUpdate: vi.fn() }));
vi.mock('@elevenlabs/client', () => ({
  Conversation: {
    startSession: vi.fn(async (options) => {
      el.options = options;
      options.onConnect({ conversationId: 'conv_1' });
      return { ...el, getInputVolume: () => 0, getOutputVolume: () => 0 };
    }),
  },
}));
vi.mock('../../api.ts', async (real) => ({ ...(await real<typeof import('../../api.ts')>()), api: vi.fn() }));

const message = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', role: 'bot', content: '', reply: null, agentName: null, createdAt: '', feedback: null, ...over });
const freeMic = vi.fn();
let mic: any; // the browser listener that started last
const hear = (text: string, isFinal = false) => act(() => mic.onresult({ results: [Object.assign([{ transcript: text }], { isFinal })] }));

function openChat(voiceMode?: 'free' | 'paid') {
  const chat: Chat = {
    state: { ...initialChat, ready: true, session: { id: 's1', status: 'bot', botPaused: false, ticket: null, createdAt: '' } },
    settings: { greeting: 'Hi', starterQuestions: [], offlineMessage: '', botEnabled: true, voiceMode },
    send: vi.fn(), receive: vi.fn(), handoff: vi.fn(), startNew: vi.fn(), feedback: vi.fn(), resolve: vi.fn(), markPlayed: vi.fn(),
  };
  render(<ChatPanel chat={chat} />);
  return chat;
}
const pressVoice = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Voice' })); });
  await act(() => vi.advanceTimersByTimeAsync(100));
};

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as any;
  Element.prototype.scrollTo = vi.fn() as any;
  vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn() });
  vi.stubGlobal('SpeechSynthesisUtterance', class {});
  vi.stubGlobal('webkitSpeechRecognition', class { constructor() { mic = this; } start = freeMic; abort() {} });
  vi.mocked(api).mockImplementation(async (path) => {
    if (path.endsWith('/guide')) return { facts: 'It costs $5,000.', card: message({ id: 'card', content: 'Dart Pistol' }) };
    if (path.endsWith('/save')) return { messages: [message({ id: 'saved' })] };
    return { token: 'pass' };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  el.options = null;
});

it.each([undefined, 'free'] as const)('never contacts ElevenLabs when the switch is %s', async (mode) => {
  openChat(mode);
  await pressVoice();
  expect(freeMic).toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
  expect(el.options).toBeNull();
});

it('shows both sides of a paid call, looks up the guide, then saves the call', async () => {
  const chat = openChat('paid');
  await pressVoice();
  expect(freeMic).not.toHaveBeenCalled();

  act(() => el.options.onMessage({ role: 'user', message: 'How much is the dart pistol?' }));
  act(() => el.options.onMessage({ role: 'user', message: '...' }));
  expect(screen.queryByText('...')).toBeNull(); // a quiet moment is not a message
  let facts = '';
  await act(async () => { facts = await el.options.clientTools.look_up_guide({ question: 'Dart Pistol price' }); });
  expect(facts).toBe('It costs $5,000.');
  act(() => el.options.onMessage({ role: 'agent', message: 'Five thousand cash, and then you can' }));
  act(() => el.options.onAgentResponseCorrection({ corrected_agent_response: 'Five thousand cash' }));
  expect(screen.getByText('How much is the dart pistol?')).toBeTruthy();
  expect(screen.getByText('Dart Pistol')).toBeTruthy();
  expect(screen.getByText('Five thousand cash')).toBeTruthy();

  await act(async () => el.options.onDisconnect());
  expect(screen.getByRole('button', { name: 'Voice' }).getAttribute('aria-pressed')).toBe('false');
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(api).toHaveBeenLastCalledWith('/chat/sessions/s1/paid-voice/save', { method: 'POST', body: { conversationId: 'conv_1' } });
  expect(chat.receive).toHaveBeenCalledWith([expect.objectContaining({ id: 'saved' })]);
  expect(screen.queryByText('Five thousand cash')).toBeNull(); // replaced by the saved copy
});

it('ends the call when voice is turned off', async () => {
  openChat('paid');
  await pressVoice();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Voice' })); });
  expect(el.endSession).toHaveBeenCalledTimes(1);
});

it('uses the free voice when a paid call cannot start', async () => {
  vi.mocked(api).mockRejectedValue(new Error('Paid voice is off.'));
  openChat('paid');
  await pressVoice();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(freeMic).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Voice' }).getAttribute('aria-pressed')).toBe('true');
});

it('shows the words while the player is still talking', async () => {
  openChat('paid');
  await pressVoice();
  act(() => el.options.onModeChange({ mode: 'listening' }));
  hear('How much');
  expect(screen.getByText('How much')).toBeTruthy();
  hear('How much is', true); // a short pause in the middle of the sentence
  await act(() => vi.advanceTimersByTimeAsync(400));
  hear('the dart');
  expect(screen.getByText('How much is the dart')).toBeTruthy();

  // The finished sentence from ElevenLabs replaces the live words.
  const old = mic;
  act(() => el.options.onMessage({ role: 'user', message: 'How much is the Dart Pistol?' }));
  expect(screen.queryByText('How much is the dart')).toBeNull();
  expect(mic).not.toBe(old); // a late result from the old listener is ignored
  act(() => old.onresult({ results: [Object.assign([{ transcript: 'late words' }], { isFinal: false })] }));
  expect(screen.queryByText('late words')).toBeNull();

  // Pip's own voice must not appear as the player's words.
  const starts = freeMic.mock.calls.length;
  act(() => el.options.onModeChange({ mode: 'speaking' }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(freeMic).toHaveBeenCalledTimes(starts);
});

it('types out what Pip says', async () => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as any;
  openChat('paid');
  await pressVoice();
  const typed = () => document.querySelector('.spoken .spct-typing p')?.textContent;
  act(() => el.options.onMessage({ role: 'agent', message: 'Catch your first pet in the Grassland!' }));
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(typed()).toMatch(/^Catch/);
  expect(typed()).not.toContain('Grassland');
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(typed()).toBeUndefined(); // finished
});

it('shows the button to reach a person when Pip cannot help', async () => {
  vi.mocked(api).mockImplementation(async (path) => path.endsWith('/person')
    ? { card: message({ id: 'p', content: 'Not in the guide.', reply: { blocks: [{ type: 'handoff', reason: 'Not in the guide.' }], suggestions: [], sources: [], images: [] } }) }
    : { token: 'pass' });
  openChat('paid');
  await pressVoice();
  await act(async () => { await el.options.clientTools.offer_a_person({ reason: 'not_in_guide', question: 'How big is the moon?' }); });
  fireEvent.click(screen.getByRole('button', { name: 'Yes, talk to a person' }));
  expect(screen.getByLabelText('Roblox username')).toBeTruthy();
});

it('opens the form when Pip passes the player to a person', async () => {
  openChat('paid');
  await pressVoice();
  await act(async () => el.options.clientTools.talk_to_a_person());
  expect(screen.getByLabelText('Roblox username')).toBeTruthy();
  expect(el.endSession).toHaveBeenCalled();
});
