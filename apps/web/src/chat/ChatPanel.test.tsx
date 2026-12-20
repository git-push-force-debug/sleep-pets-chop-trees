// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatSession } from '../../../../packages/shared/src/api.ts';
import { meter, plainText, shortAnswer } from './voice/speech.ts';
import { initialChat } from './chatReducer.ts';
import { ChatPanel } from './ChatPanel.tsx';
import type { Chat } from './useChat.ts';

beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
});
afterEach(cleanup);

const session = (over: Partial<ChatSession> = {}): ChatSession => ({ id: 's1', status: 'bot', botPaused: false, ticket: null, createdAt: '', ...over });
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', role: 'user', content: '', reply: null, agentName: null, createdAt: '2026-11-25T10:00:00Z', feedback: null, ...over });

function fakeChat(over: Partial<Chat['state']> = {}, settings: Chat['settings'] = null): Chat {
  return {
    state: { ...initialChat, ready: true, session: session(), ...over },
    settings,
    send: vi.fn(async () => {}),
    handoff: vi.fn(async () => true),
    receive: vi.fn(),
    startNew: vi.fn(async () => {}),
    feedback: vi.fn(async () => {}),
    resolve: vi.fn(async () => {}),
    markPlayed: vi.fn(),
  };
}

describe('ChatPanel', () => {
  it('shows the greeting and starter questions on an empty chat', () => {
    const chat = fakeChat({}, { greeting: 'Hi, I’m Pip!', starterQuestions: ['How do I rebirth?'], offlineMessage: 'Soon', botEnabled: true });
    render(<ChatPanel chat={chat} />);
    expect(screen.getByText('Hi, I’m Pip!')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'How do I rebirth?' }));
    expect(chat.send).toHaveBeenCalledWith('How do I rebirth?');
  });

  it('sends the typed message', () => {
    const chat = fakeChat();
    render(<ChatPanel chat={chat} />);
    fireEvent.change(screen.getByLabelText('Message Pip'), { target: { value: 'how do I chop trees?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(chat.send).toHaveBeenCalledWith('how do I chop trees?');
  });

  it('shows just "Pip" in the header', () => {
    render(<ChatPanel chat={fakeChat()} />);
    expect(screen.getByRole('heading', { name: 'Pip' })).toBeTruthy();
    expect(screen.queryByText(/answers from the game guide/)).toBeNull();
  });

  it('shows an in-chat ticket card while a person joins, with no offline box', () => {
    const settings = { greeting: 'Hi', starterQuestions: [], offlineMessage: 'usually within a day', botEnabled: true };
    render(<ChatPanel chat={fakeChat({ session: session({ status: 'waiting_human', ticket: 128, botPaused: true }) }, settings)} />);
    expect(screen.getAllByText('Ticket #10128')).toHaveLength(2); // header chip + card
    expect(screen.getByText('A person is joining…')).toBeTruthy();
    expect(screen.queryByText('usually within a day')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Talk to a person' })).toBeNull();
  });

  it('marks a new reply as played once it has finished animating', async () => {
    const reply = { blocks: [{ type: 'text' as const, markdown: 'Hi' }], suggestions: [], sources: [], images: [] };
    const chat = fakeChat({ messages: [msg({ id: 'b1', role: 'bot', content: 'Hi', reply })], fresh: ['b1'] });
    render(<ChatPanel chat={chat} />);
    await waitFor(() => expect(chat.markPlayed).toHaveBeenCalledWith('b1'));
  });

  it('shows a returning player the agent reply and a closed chat', () => {
    const chat = fakeChat({
      session: session({ status: 'resolved', ticket: 128 }),
      messages: [msg({ id: 'a1', role: 'agent', content: 'Fixed it — enjoy!', agentName: 'Maya' })],
    });
    render(<ChatPanel chat={chat} />);
    expect(screen.getByText('Fixed it — enjoy!')).toBeTruthy();
    expect(screen.getByText('Maya · team')).toBeTruthy();
    expect((screen.getByLabelText('Message Pip') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Ask Pip something else' }));
    expect(chat.startNew).toHaveBeenCalled();
  });

  it('shows errors such as rate limits', () => {
    render(<ChatPanel chat={fakeChat({ error: "You're sending messages fast — try again in 60 s." })} />);
    expect(screen.getByRole('alert').textContent).toContain('try again in 60 s');
  });

  it('offers a person only when Pip can’t answer, then collects hand-off details', async () => {
    const reply = { blocks: [{ type: 'text' as const, markdown: 'Not in the guide.' }, { type: 'handoff' as const, reason: 'The team can check purchases.' }], suggestions: [], sources: [], images: [] };
    const chat = fakeChat({ messages: [msg({ id: 'u1', content: 'my gamepass is missing' }), msg({ id: 'b1', role: 'bot', reply, createdAt: '2026-11-25T10:00:01Z' })] });
    render(<ChatPanel chat={chat} />);
    expect(screen.queryByRole('button', { name: /Talk to a person/ })).toBeNull(); // no always-on header button
    fireEvent.click(screen.getByRole('button', { name: 'Yes, talk to a person' }));
    fireEvent.change(screen.getByLabelText('Roblox username'), { target: { value: 'sleepyrancher22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to the team' }));
    expect(chat.handoff).toHaveBeenCalledWith({ robloxUsername: 'sleepyrancher22', email: '', summary: 'my gamepass is missing' });
  });

  it('drops the ticket card once a person replies and keeps the ticket number in the header', () => {
    const chat = fakeChat({
      session: session({ status: 'human', ticket: 4, botPaused: true }),
      messages: [msg({ id: 'a1', role: 'agent', content: 'Hi, Lance here', agentName: 'Lance' })],
    });
    render(<ChatPanel chat={chat} />);
    expect(screen.getByText('Ticket #10004')).toBeTruthy();
    expect(screen.queryByText('A person is joining…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resolved' }));
    expect(chat.resolve).toHaveBeenCalledWith(true);
  });

  it('shows no Resolved button before a person has replied', () => {
    render(<ChatPanel chat={fakeChat({ session: session({ status: 'waiting_human', ticket: 4, botPaused: true }) })} />);
    expect(screen.queryByRole('button', { name: 'Resolved' })).toBeNull();
  });

  it('shows reply chips only on the latest answer', () => {
    const reply = (q: string) => ({ blocks: [{ type: 'text' as const, markdown: 'Answer' }], suggestions: [q], sources: [], images: [] });
    render(<ChatPanel chat={fakeChat({ messages: [
      msg({ id: 'b1', role: 'bot', reply: reply('Old chip'), createdAt: '2026-11-25T10:00:01Z' }),
      msg({ id: 'u2', content: 'next', createdAt: '2026-11-25T10:00:02Z' }),
      msg({ id: 'b2', role: 'bot', reply: reply('New chip'), createdAt: '2026-11-25T10:00:03Z' }),
    ] })} />);
    expect(screen.queryByRole('button', { name: 'Old chip' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New chip' })).toBeTruthy();
  });

  it('answers the team’s "solved?" question with Yes / No', () => {
    const reply = { blocks: [{ type: 'text' as const, markdown: 'Did this solve your problem?' }], suggestions: [], sources: [], images: [], ask: 'resolve' as const };
    const chat = fakeChat({ session: session({ status: 'human', ticket: 4, botPaused: true }), messages: [msg({ id: 'b1', role: 'bot', reply })] });
    render(<ChatPanel chat={chat} />);
    fireEvent.click(screen.getByRole('button', { name: 'No, I still need help' }));
    expect(chat.resolve).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: "Yes, it's solved" }));
    expect(chat.resolve).toHaveBeenCalledWith(true);
  });
});

describe('Voice chat', () => {
  let mic: Mic;
  class Mic {
    start() { mic = this; }
    abort = vi.fn();
    onresult!: (event: unknown) => void;
    onend!: () => void;
    onerror!: (event: { error: string }) => void;
    say(transcript: string, isFinal: boolean) {
      this.onresult({ results: [{ 0: { transcript }, isFinal }] });
    }
  }
  const audio = { speak: vi.fn(), cancel: vi.fn() };
  const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('webkitSpeechRecognition', Mic);
    vi.stubGlobal('speechSynthesis', audio);
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(public text: string) {}
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('submits just the final turn once, reads new answers once, and resumes after playback', () => {
    const chat = fakeChat();
    const view = render(<ChatPanel chat={chat} />);
    tap('Voice');
    vi.advanceTimersByTime(400);
    const first = mic;
    act(() => mic.say('How do', false));
    expect(screen.getByText('How do')).toBeTruthy();
    expect(chat.send).not.toHaveBeenCalled();
    act(() => {
      mic.say('How do I chop?', true);
      mic.onend();
      mic.onend();
    });
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith('How do I chop?', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const turn = vi.mocked(chat.send).mock.calls[0]![1]!;
    const answer = msg({ role: 'bot', content: 'Use **your axe**.' });
    act(() => turn.speak('Use **your axe**.'));
    act(() => turn.finish(answer));
    chat.state.messages = [answer];
    view.rerender(<ChatPanel chat={chat} />);
    chat.state.messages = [{ ...answer }];
    view.rerender(<ChatPanel chat={chat} />);
    expect(audio.speak).toHaveBeenCalledTimes(1);
    const line = audio.speak.mock.calls[0]![0];
    expect(line.text).toBe('Use your axe.');
    vi.advanceTimersByTime(500);
    expect(mic).toBe(first);
    act(() => line.onend());
    vi.advanceTimersByTime(400);
    expect(mic).not.toBe(first);
    act(() => mic.say('Repeat that', true));
    expect(mic.abort).toHaveBeenCalled();
    fireEvent.keyDown(window, { code: 'Space' });
    expect(audio.cancel).toHaveBeenCalled();
    tap('Voice');
    expect(screen.getByText(answer.content)).toBeTruthy();
  });

  it('ignores late results on exit and lets the player recover from permission errors', () => {
    const chat = fakeChat();
    render(<ChatPanel chat={chat} />);
    tap('Voice');
    vi.advanceTimersByTime(400);
    tap('Voice');
    mic.say('late', true);
    mic.onend();
    expect(chat.send).not.toHaveBeenCalled();
    tap('Voice');
    vi.advanceTimersByTime(400);
    act(() => mic.onerror({ error: 'not-allowed' }));
    expect(screen.getByText(/Allow microphone/)).toBeTruthy();
    tap('Voice');
    tap('Voice');
    vi.advanceTimersByTime(400);
    act(() => mic.onerror({ error: 'network' }));
    expect(screen.getByText(/network/)).toBeTruthy();
  });

  it('keeps typing available without recognition', () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    render(<ChatPanel chat={fakeChat()} />);
    tap('Voice');
    expect(screen.getByText(/keep typing/)).toBeTruthy();
    expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(false);
  });

  it('keeps cards in chat and cancels a late reply', () => {
    const chat = fakeChat();
    const view = render(<ChatPanel chat={chat} />);
    tap('Voice');
    vi.advanceTimersByTime(400);
    act(() => { mic.say('What is rebirth?', true); mic.onend(); });
    const turn = vi.mocked(chat.send).mock.calls[0]![1]!;
    chat.state.sending = true;
    view.rerender(<ChatPanel chat={chat} />);
    expect(document.querySelector('.thinking-card')).toBeNull();
    expect(screen.queryByText(/thinking|searching the guide/i)).toBeNull();
    act(() => turn.speak('Check your menu.'));
    fireEvent.keyDown(window, { code: 'Space' });
    expect(turn.signal.aborted).toBe(true);
    act(() => turn.speak('Do not play this.'));
    expect(audio.speak).toHaveBeenCalledTimes(1);
    chat.state.sending = false;
    chat.state.messages = [msg({ role: 'bot', content: 'Stage 1 | $280,000' })];
    view.rerender(<ChatPanel chat={chat} />);
    expect(screen.getByText('Stage 1 | $280,000')).toBeTruthy();
    vi.advanceTimersByTime(400);
    act(() => mic.say('Read more', true));
    expect(audio.speak.mock.calls.at(-1)![0].text).toContain('280000 cash');
  });

  it('handles small talk, replay and goodbye without making requests', () => {
    const chat = fakeChat();
    render(<ChatPanel chat={chat} />);
    tap('Voice');
    for (const phrase of ['Hey Pip!', 'Repeat that', 'Goodbye']) {
      vi.advanceTimersByTime(400);
      act(() => { mic.say(phrase, true); mic.onend(); });
      if (phrase !== 'Goodbye') act(() => audio.speak.mock.calls.at(-1)![0].onend());
    }
    expect(audio.speak).toHaveBeenCalledTimes(2);
    expect(chat.send).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Voice' })).toBeTruthy();
  });

  it('speaks the game introduction in Samantha before the network reply or recognition end', () => {
    const voices = [{ name: 'Other', lang: 'en-US', default: true }, { name: 'Samantha', lang: 'en-US' }];
    vi.stubGlobal('speechSynthesis', { ...audio, getVoices: () => voices });
    const chat = fakeChat({}, { greeting: 'Hi', starterQuestions: [], offlineMessage: 'Offline', botEnabled: true });
    render(<ChatPanel chat={chat} />);
    tap('Voice');
    vi.advanceTimersByTime(400);
    act(() => mic.say('What is this game all about?', true));
    expect(audio.speak.mock.calls[0]![0]).toMatchObject({ rate: 1.05, voice: voices[1] });
    expect(screen.getByText(/You collect pets/)).toBeTruthy();
    const turn = vi.mocked(chat.send).mock.calls[0]![1]!;
    tap('Voice');
    act(() => turn.speak('Late speech'));
    expect(audio.cancel).toHaveBeenCalled();
    expect(audio.speak).toHaveBeenCalledTimes(1);
  });

  it('strips formatting and keeps long guide answers on screen', () => {
    expect(plainText('**$5,000** & 25% [extra](https://example.org) 🌲', false)).toBe('5000 cash and 25 percent extra');
    expect(plainText('25%', true)).toBe('百分之25');
    expect(shortAnswer('Look here. Take a turn. That’s all. Fourth line.', false)).toBe('Look here. Take a turn. That’s all.');
    expect(shortAnswer('Check the menu.\nStage 1 | Cash | Wood', false)).toBe('Check the menu.');
  });

  it('stops playback for sustained sound with hands-free enabled and ignores brief noise', async () => {
    let volume = 0;
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('AudioContext', class {
      createAnalyser() { return { fftSize: 0, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(volume) }; }
      createMediaStreamSource() { return { connect() {} }; }
      close() {}
    });
    const interrupt = vi.fn();
    const close = meter(document.createElement('button'), interrupt);
    await vi.advanceTimersByTimeAsync(550);
    volume = 0.2;
    await vi.advanceTimersByTimeAsync(80);
    volume = 0;
    await vi.advanceTimersByTimeAsync(200);
    expect(interrupt).not.toHaveBeenCalled();
    volume = 0.2;
    await vi.advanceTimersByTimeAsync(260);
    expect(interrupt).toHaveBeenCalledTimes(1);
    close?.();
    expect(stop).toHaveBeenCalled();
  });

  it('keeps one toggle and the same draft, transcript and input during voice', () => {
    render(<ChatPanel chat={fakeChat({ messages: [msg({ content: 'Earlier message' })] })} />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'My draft' } });
    tap('Voice');
    expect(document.querySelector('.voice-wave + .composer')).toBeTruthy();
    expect(screen.getByText('Earlier message')).toBeTruthy();
    expect(screen.getByRole('textbox')).toBe(box);
    expect(screen.queryByRole('button', { name: /Mute|Settings|End voice|Back to Pip|View chat|Interrupt/i })).toBeNull();
    tap('Voice');
    expect(document.querySelector('.voice-wave')).toBeNull();
    expect(screen.getByDisplayValue('My draft')).toBeTruthy();
  });
});
