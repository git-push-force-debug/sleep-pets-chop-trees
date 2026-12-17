import { quickAnswer } from '../../../../../packages/shared/src/quickAnswers.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../../../../packages/shared/src/api.ts';
import type { Chat } from '../useChat.ts';
import { listen, meter, recognition, shortAnswer, speak } from './speech.ts';

function summary(message: ChatMessage, zh: boolean) {
  const intro = message.reply?.blocks.find(block => block.type === 'text');
  return shortAnswer(message.reply?.spoken || intro?.markdown || message.content, zh);
}

export function useVoice(chat: Chat, zh: boolean, active: boolean, end: () => void) {
  const lang = zh ? 'zh-CN' : 'en-US';
  const { sending, error, messages } = chat.state;
  const latest = [...messages].reverse().find(m => m.role === 'bot');
  const supported = !!(recognition() && window.speechSynthesis && window.SpeechSynthesisUtterance);
  const [preview, setPreview] = useState('');
  const before = useRef(messages.length);
  const [problem, setProblem] = useState('');
  const [words, setWords] = useState('');
  const [reading, setReading] = useState('');
  const [last, setLast] = useState('');
  const [restart, setRestart] = useState(0);
  const wave = useRef<HTMLDivElement>(null);
  const turn = useRef<AbortController | null>(null);
  const quiet = useRef(0);
  const wait = useRef(0);

  // Prime the browser voice list while the player speaks.
  useEffect(() => {
    if (active && supported) window.speechSynthesis.getVoices?.();
    wait.current = 0;
    quiet.current = 0;
    setProblem('');
    setReading('');
    setWords('');
    setPreview('');
    setLast('');
    return () => { turn.current = null; };
  }, [active, lang, supported, chat.state.session?.id]);

  const interrupt = useCallback(() => {
    turn.current?.abort();
    turn.current = null;
    setPreview('');
    wait.current = 80;
    setReading('');
    setWords('');
    setProblem('');
    setRestart(n => n + 1);
  }, []);

  useEffect(() => {
    if (!active) return;
    const hide = () => { if (document.hidden) end(); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [active, end]);

  function say(text: string) {
    setProblem('');
    setLast(text);
    setReading(text);
  }

  async function ask(text: string) {
    if (sending) return;
    setReading('');
    setProblem('');
    setWords(text);
    setPreview('');
    before.current = messages.length;
    const request = new AbortController();
    turn.current = request;
    let early = '';
    const start = performance.now();
    function show(line: string) {
      if (turn.current !== request || early) return;
      early = shortAnswer(line, zh);
      performance.measure('Pip: time to first answer', { start });
      setPreview(early);
      say(early);
    }

    // Play a reviewed answer now. Its normal chat request saves the full card.
    const quick = chat.settings?.botEnabled && quickAnswer(text, zh ? 'zh' : 'en', location.origin);
    if (quick && quick.spoken) show(quick.spoken);
    await chat.send(text, {
      signal: request.signal,
      speak: show,
      finish(message) {
        if (turn.current !== request) return;
        setWords('');
        setPreview('');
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
    if (/^(mute|mute microphone|静音)$/.test(command)) return end();
    if (/^(repeat|repeat that|say that again|replay|再说一遍)$/.test(command)) return say(last || (latest && summary(latest, zh)) || (zh ? '还没有回答。' : 'Ask me something first.'));
    if (/^(read more|read it all|读全文)$/.test(command) && latest) return setReading(latest.content);
    if (text.length > 1000) return setProblem('long');
    void ask(text);
  }

  useEffect(() => {
    if (error) {
      turn.current = null;
      setWords('');
      setPreview('');
      setReading('');
    }
  }, [error]);

  const paused = !active || !supported || sending || !!reading || !!problem;
  const handle = useRef(respond);
  handle.current = respond;

  useEffect(() => {
    if (paused) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = listen(lang, text => {
        setWords(text);
        // Prepare matching cards while recognition is still revising the words.
        if (!zh && chat.settings?.botEnabled) quickAnswer(text, 'en', location.origin);
      }, text => handle.current(text), reason => {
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
    if (!active || !reading) return;
    wait.current = 300;
    return speak(reading, lang, () => setReading(''), () => {
      setReading('');
      setProblem('playback');
    });
  }, [reading, lang, active]);

  useEffect(() => {
    if (!active || !wave.current || !supported || problem) return;
    if (!paused) return meter(wave.current);
    if (reading || sending) return meter(wave.current, interrupt);
  }, [active, paused, supported, !!reading, sending, interrupt, problem, error]);

  const busy = !!reading || sending;
  useEffect(() => {
    if (!active || !busy) return;
    function keyDown(event: KeyboardEvent) {
      if (event.code !== 'Space' || event.repeat || (event.target as HTMLElement)?.closest?.('input, textarea, button, select, [contenteditable]')) return;
      event.preventDefault();
      interrupt();
    }
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [active, busy, interrupt]);

  // Replace temporary bubbles as soon as Supabase or the HTTP reply supplies them.
  const arrived = active && (words || preview) ? messages.slice(before.current) : [];
  const notice = !supported ? (zh ? '请使用文字聊天。' : 'Voice unavailable. Try Chrome or keep typing.')
    : problem === 'network' ? (zh ? '请检查网络。' : 'Check your network and restart voice.')
    : problem === 'playback' ? (zh ? '无法播放。' : 'Audio unavailable. Restart voice to retry.')
    : problem === 'no-speech' ? (zh ? '请重新开启语音。' : 'No speech heard. Restart voice to try again.')
    : problem === 'long' ? (zh ? '请缩短问题。' : 'Please ask a shorter question.')
    : problem ? (zh ? '请允许麦克风访问。' : 'Allow microphone access, then restart voice.') : '';
  return {
    wave, notice, ask,
    words: sending && arrived.some(m => m.role === 'user') ? '' : words,
    preview: arrived.some(m => m.role === 'bot') ? '' : preview,
    mode: notice ? 'off' : reading ? 'speaking' : sending ? 'waiting' : 'listening',
  };
}
