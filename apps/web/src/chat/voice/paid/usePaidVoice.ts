// The paid voice: a live call with Pip through ElevenLabs.
// The free voice is separate. It lives in ../useVoice.ts and ../speech.ts.
import type { Conversation } from '@elevenlabs/client';
import { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../../../../../packages/shared/src/api.ts';
import { api } from '../../api.ts';
import type { Chat } from '../../useChat.ts';
import { listen } from '../speech.ts';

const SAVE_TRIES = 10;
const SAVE_WAIT_MS = 3000;
const LISTEN_AGAIN_MS = 100;

interface Actions {
  /** Turn the voice button off. */
  end(): void;
  /** Switch to the free voice because the paid one could not start. */
  useFree(): void;
  /** Open the form that reaches a person from the team. */
  talkToPerson(): void;
}

export function usePaidVoice(chat: Chat, zh: boolean, active: boolean, actions: Actions) {
  const [mode, setMode] = useState<'waiting' | 'listening' | 'speaking'>('waiting');
  // What was said in this call. Shown until the saved copy arrives from our server.
  const [lines, setLines] = useState<ChatMessage[]>([]);
  // The words the player is saying right now, before the sentence is finished.
  const [words, setWords] = useState('');
  const [sentences, setSentences] = useState(0); // finished sentences from the player
  const wave = useRef<HTMLDivElement>(null);
  const call = useRef<Conversation | null>(null);
  const addTyped = useRef<(text: string) => void>(() => {});
  // Always use the newest chat and actions, without restarting the call when they change.
  const now = useRef({ chat, actions });
  now.current = { chat, actions };
  const sessionId = chat.state.session?.id;

  useEffect(() => setLines([]), [sessionId]);

  useEffect(() => {
    if (!active || !sessionId) return;
    const path = `/chat/sessions/${sessionId}/paid-voice`;
    const lang = zh ? 'zh' : 'en';
    const shown = new Set<string>(); // ids of the lines this call put on screen
    let stopped = false;
    let callId = '';

    function add(line: ChatMessage) {
      shown.add(line.id);
      setLines((all) => [...all, line]);
    }
    function addWords(role: 'user' | 'bot', content: string) {
      add({ id: `call-${crypto.randomUUID()}`, role, content, reply: null, agentName: null, createdAt: new Date().toISOString(), feedback: null });
    }
    addTyped.current = (text) => addWords('user', text);

    // ElevenLabs needs a few seconds to finish its record of the call, so try a few times.
    async function save() {
      for (let i = 0; i < SAVE_TRIES; i++) {
        await new Promise((done) => setTimeout(done, SAVE_WAIT_MS));
        try {
          const { messages } = await api<{ messages: ChatMessage[] }>(`${path}/save`, { method: 'POST', body: { conversationId: callId } });
          now.current.chat.receive(messages);
          setLines((all) => all.filter((line) => !shown.has(line.id)));
          return;
        } catch {
          // Not ready yet. The words stay on screen while we try again.
        }
      }
    }

    async function start() {
      try {
        // Load the ElevenLabs code only when someone starts a paid call.
        const [{ Conversation }, { token }] = await Promise.all([
          import('@elevenlabs/client'),
          api<{ token: string }>(path, { method: 'POST' }),
        ]);
        if (stopped) return;
        const conversation = await Conversation.startSession({
          conversationToken: token,
          connectionType: 'webrtc',
          stripAudioTags: true,
          ...(zh && { overrides: { agent: { language: 'zh' as const } } }),
          onConnect: ({ conversationId }) => { callId = conversationId; },
          onMessage: ({ role, message }) => {
            if (role === 'user') {
              setWords(''); // The finished sentence replaces the live words.
              setSentences((n) => n + 1);
            }
            if (message.trim() === '...') return; // ElevenLabs sends this when the player stays quiet.
            addWords(role === 'user' ? 'user' : 'bot', message);
          },
          onModeChange: ({ mode }) => setMode(mode),
          // The player interrupted, so show only the part Pip really said.
          onAgentResponseCorrection: ({ corrected_agent_response: said }) =>
            setLines((all) => {
              const last = [...all].reverse().find((line) => line.role === 'bot' && !line.reply);
              return all.map((line) => (line === last ? { ...line, content: said } : line));
            }),
          onDisconnect: () => {
            call.current = null;
            if (callId) void save();
            if (callId && !stopped) now.current.actions.end();
          },
          clientTools: {
            look_up_guide: async ({ question }: { question: string }) => {
              const { facts, card } = await api<{ facts: string; card?: ChatMessage }>(`${path}/guide`, { method: 'POST', body: { question, lang } });
              if (card) add(card);
              return facts;
            },
            offer_a_person: async ({ reason, question }: { reason: string; question?: string }) => {
              const { card } = await api<{ card: ChatMessage }>(`${path}/person`, { method: 'POST', body: { reason, question, lang } });
              add(card);
              return 'The chat now shows a button to reach a person.';
            },
            talk_to_a_person: () => now.current.actions.talkToPerson(),
          },
        });
        if (stopped) return void conversation.endSession();
        call.current = conversation;
        // Tell Pip what was said earlier, so the player doesn't have to repeat it.
        const earlier = now.current.chat.state.messages.slice(-6)
          .map((m) => `${m.role === 'user' ? 'Player' : 'Pip'}: ${m.content.slice(0, 300)}`).join('\n');
        if (earlier) conversation.sendContextualUpdate(`Earlier in this chat:\n${earlier}`);
      } catch {
        if (!stopped) now.current.actions.useFree();
      }
    }

    // Leaving the page ends the call, so nobody pays for a forgotten one.
    const hide = () => { if (document.hidden) now.current.actions.end(); };
    document.addEventListener('visibilitychange', hide);

    // Move the waveform with whoever is talking.
    let frame = requestAnimationFrame(function draw() {
      const volume = Math.max(call.current?.getInputVolume() ?? 0, call.current?.getOutputVolume() ?? 0);
      wave.current?.style.setProperty('--level', String(Math.min(1, volume * 2)));
      frame = requestAnimationFrame(draw);
    });

    setMode('waiting');
    setWords('');
    void start();
    return () => {
      stopped = true;
      setWords('');
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', hide);
      void call.current?.endSession();
      call.current = null;
    };
  }, [active, sessionId, zh]);

  // Show the player's words while they talk. ElevenLabs only sends finished sentences, so the
  // browser writes these live words. They are only for show: Pip answers what ElevenLabs heard.
  useEffect(() => {
    // Not while Pip talks, or Pip's own voice would appear as the player's words.
    // Not on phones, where the browser may take the microphone away from the call.
    if (!active || mode !== 'listening' || !matchMedia('(pointer: fine)').matches) return;
    let said = ''; // the parts of this sentence the browser has finished
    let stop: (() => void) | undefined;
    let timer = 0;
    function hear() {
      stop = listen(zh ? 'zh-CN' : 'en-US', (text) => setWords(`${said} ${text}`.trim()), (text) => {
        said = `${said} ${text}`.trim();
        setWords(said);
        timer = window.setTimeout(hear, LISTEN_AGAIN_MS);
      }, (problem) => {
        // A quiet moment is fine. After any other problem, the call goes on without live words.
        if (problem === 'no-speech') timer = window.setTimeout(hear, LISTEN_AGAIN_MS);
      });
    }
    hear();
    return () => {
      clearTimeout(timer);
      stop?.();
      setWords('');
    };
  }, [active, mode, zh, sentences]);

  /** Typing also works during a call. */
  async function ask(text: string) {
    if (!call.current) return chat.send(text);
    addTyped.current(text);
    call.current.sendUserMessage(text);
  }

  return { wave, mode, lines, words, ask, notice: '', preview: '' };
}
