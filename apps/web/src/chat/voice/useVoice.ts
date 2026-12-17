import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../../../../packages/shared/src/api.ts';
import type { Chat } from '../useChat.ts';
import { listen, meter, recognition, shortAnswer, speak, type Choice } from './speech.ts';

function loadChoice(key: string): Choice {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved && typeof saved.name === 'string' && saved.rate >= 0.8 && saved.rate <= 1.2 &&
        saved.pitch >= 0.85 && saved.pitch <= 1.15) return saved;
  } catch { /* Private browsing may block storage. */ }
  return { name: '', rate: 1, pitch: 1 };
}

function summary(message: ChatMessage, zh: boolean) {
  const intro = message.reply?.blocks.find(block => block.type === 'text');
  return shortAnswer(message.reply?.spoken || intro?.markdown || message.content, zh);
}

export function useVoice(chat: Chat, zh: boolean, end: () => void) {
  const lang = zh ? 'zh-CN' : 'en-US';
  const key = 'pip-voice-' + lang;
  const { sending, error, messages } = chat.state;
  const latest = [...messages].reverse().find(m => m.role === 'bot');
  const supported = !!(recognition() && window.speechSynthesis && window.SpeechSynthesisUtterance);
  const [choice, setChoice] = useState(() => loadChoice(key));
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [settings, setSettings] = useState(false);
  const [muted, setMuted] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [problem, setProblem] = useState('');
  const [words, setWords] = useState('');
  const [reading, setReading] = useState('');
  const [last, setLast] = useState(() => latest ? summary(latest, zh) : '');
  const [restart, setRestart] = useState(0);
  const wave = useRef<HTMLButtonElement>(null);
  const turn = useRef<AbortController | null>(null);
  const quiet = useRef(0);
  const wait = useRef(0);

  // Chrome can populate its voice list after the panel is already open.
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!supported) return;
    function refresh() {
      setVoices((synth.getVoices?.() ?? []).filter(v => v.lang.toLowerCase().startsWith(lang.slice(0, 2))));
    }
    refresh();
    synth.addEventListener?.('voiceschanged', refresh);
    return () => synth.removeEventListener?.('voiceschanged', refresh);
  }, [lang, supported]);

  function save(change: Partial<Choice>) {
    const next = { ...choice, ...change };
    setChoice(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Use this session only. */ }
  }

  const interrupt = useCallback(() => {
    turn.current?.abort();
    turn.current = null;
    wait.current = 80;
    setReading('');
    setWords('');
    setProblem('');
    setRestart(n => n + 1);
  }, []);

  useEffect(() => {
    const hide = () => { if (document.hidden) end(); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [end]);

  // Closing voice still lets a submitted question finish in text chat.
  useEffect(() => () => { turn.current = null; }, []);

  function say(text: string) {
    setWords('');
    setProblem('');
    setLast(text);
    setReading(text);
  }

  function ask(text: string) {
    const request = new AbortController();
    turn.current = request;
    let early = '';
    const start = performance.now();
    void chat.send(text, {
      signal: request.signal,
      speak(line) {
        if (turn.current !== request || early) return;
        early = shortAnswer(line, zh);
        performance.measure('Pip: time to first answer', { start });
        say(early);
      },
      finish(message) {
        if (turn.current !== request) return;
        turn.current = null;
        const line = summary(message, zh);
        if (!early) performance.measure('Pip: time to first answer', { start });
        if (line !== early) say(line);
      },
    });
  }

  // Match whole phrases only. A greeting followed by a game question goes to Pip.
  function respond(text: string) {
    quiet.current = 0;
    setWords('');
    const command = text.toLowerCase().replace(/[.!?,。！？，]/g, '').trim();
    if (/^(hi|hello|hey)( pip)?$|^你好$/.test(command)) return say(zh ? '你好！想问什么？' : 'Hey! What’s up?');
    if (/^(are you there|在吗)$/.test(command)) return say(zh ? '我在！' : 'Yep, I’m here.');
    if (/^(thanks|thank you)( pip)?$|^谢谢$/.test(command)) return say(zh ? '不客气！' : 'Anytime!');
    if (/^(stop|wait|skip that|never mind|nevermind|停|等一下)$/.test(command)) return interrupt();
    if (/^(goodbye|end voice|bye pip|再见)$/.test(command)) return end();
    if (/^(mute|mute microphone|静音)$/.test(command)) return setMuted(true);
    if (/^(repeat|repeat that|say that again|replay|再说一遍)$/.test(command)) return say(last || (zh ? '还没有回答。' : 'Ask me something first.'));
    if (/^(read more|read it all|读全文)$/.test(command) && latest) return setReading(latest.content);
    if (text.length > 1000) return setProblem('long');
    setWords(text);
    ask(text);
  }

  const paused = !supported || settings || muted || sending || !!reading || !!problem || !!error;
  const handle = useRef(respond);
  handle.current = respond;

  useEffect(() => {
    if (paused) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = listen(lang, setWords, text => handle.current(text), reason => {
        // Allow a couple of quiet pauses without endlessly reopening the mic.
        if (reason === 'no-speech' && ++quiet.current <= 2) {
          wait.current = 350;
          setRestart(n => n + 1);
        } else setProblem(reason);
      });
    }, wait.current);
    return () => { clearTimeout(timer); stop?.(); };
  }, [paused, lang, restart]);

  useEffect(() => {
    if (!reading) return;
    wait.current = 300;
    return speak(reading, lang, choice, () => setReading(''), () => {
      setReading('');
      setProblem('playback');
    });
  }, [reading, lang, choice]);

  useEffect(() => {
    if (!wave.current || muted || settings || !supported || problem || error) return;
    if (!paused) return meter(wave.current);
    if (handsFree && (reading || sending)) return meter(wave.current, interrupt);
  }, [paused, muted, settings, supported, handsFree, !!reading, sending, interrupt, problem, error]);

  const busy = !!reading || sending;
  useEffect(() => {
    if (!busy || settings) return;
    function keyDown(event: KeyboardEvent) {
      if (event.code !== 'Space' || event.repeat || (event.target as HTMLElement)?.closest?.('input, textarea, button, select, [contenteditable]')) return;
      event.preventDefault();
      interrupt();
    }
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [busy, settings, interrupt]);

  return {
    wave, words, reading, last, latest, busy, muted, problem, supported, handsFree, setHandsFree,
    voices, choice, save, settings, interrupt, ask,
    toggleMute() { setWords(''); setMuted(!muted); },
    retry() { quiet.current = 0; setProblem(''); setMuted(false); setWords(''); },
    replay() { say(last); },
    more() { if (latest) setReading(latest.content); },
    toggleSettings() { setReading(''); setWords(''); setSettings(!settings); },
    preview() { setReading(zh ? '你好，我是皮普。有什么想问的吗？' : 'Hey, I’m Pip. What can I help you with today?'); },
  };
}
