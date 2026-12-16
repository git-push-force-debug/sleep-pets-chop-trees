import { useEffect, useRef, useState } from 'react';
import { useLang } from '../../i18n.tsx';
import type { Chat } from '../useChat.ts';
import { listen, recognition, speak } from './speech.ts';
import './voice.css';

export function VoiceChat({ chat, end }: { chat: Chat; end: () => void }) {
  const { lang } = useLang();
  const zh = lang === 'zh';
  const locale = zh ? 'zh-CN' : 'en-US';
  const { messages, sending, error } = chat.state;
  const reply = [...messages].reverse().find(m => m.role === 'bot' && m.content.trim());
  const seen = useRef(reply?.id);
  const [words, setWords] = useState('');
  const [muted, setMuted] = useState(false);
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState('');
  const supported = recognition() && window.speechSynthesis && window.SpeechSynthesisUtterance;

  useEffect(() => {
    function hide() {
      if (document.hidden) end();
    }
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [end]);

  useEffect(() => {
    if (sending) {
      setReading('');
      setWords('');
    } else if (reply && seen.current !== reply.id) {
      seen.current = reply.id;
      setReading(reply.content);
    }
  }, [sending, reply]);

  useEffect(() => {
    if (!reading || sending) return;
    return speak(reading, locale, () => setReading(''), () => {
      setReading('');
      setProblem('playback');
    });
  }, [reading, locale, sending]);

  const paused = !supported || muted || sending || reading || problem || error;
  const send = chat.send;
  useEffect(() => {
    if (paused) return;
    // Leave a little silence after playback before opening the microphone.
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = listen(locale, setWords, text => {
        setWords('');
        if (text.length > 1000) return setProblem('long');
        void send(text);
      }, setProblem);
    }, 350);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [paused, locale, send]);

  function status() {
    if (!supported) return zh ? '此浏览器不支持语音，请使用 Chrome 或文字聊天。' : 'Voice is unavailable here. Try Chrome or keep typing.';
    if (sending) return zh ? 'Pip 正在思考…' : 'Pip is thinking…';
    if (reading) return zh ? 'Pip 正在说话' : 'Pip is speaking';
    if (error) return zh ? '请用文字重试。' : 'Send a text message to retry.';
    if (problem === 'network') return zh ? '请检查网络连接。' : 'Speech connection failed. Check your network.';
    if (problem === 'playback') return zh ? '无法播放，请点击重播。' : 'Couldn’t play audio. Tap Replay.';
    if (problem === 'long') return zh ? '请缩短问题。' : 'Please ask a shorter question.';
    if (problem === 'no-speech') return zh ? '没听清，请再试一次。' : 'I didn’t catch that. Try again.';
    if (problem) return zh ? '请检查麦克风并允许访问。' : 'Check your microphone and allow access in site settings.';
    if (muted) return zh ? '麦克风已静音' : 'Microphone muted';
    return words || (zh ? '正在聆听… 停顿后自动发送' : 'Listening… Pause to send.');
  }

  return <div className="voice">
    <div role="status"><span className={!paused ? 'pulse' : ''} /> {status()}</div>
    <div className="voice-actions">
      {supported && <>
        {problem && !reading && !error
          ? <button type="button" onClick={() => { setWords(''); setProblem(''); setMuted(false); }}>{zh ? '重试' : 'Try again'}</button>
          : <button type="button" aria-pressed={muted} onClick={() => { setWords(''); setMuted(!muted); }}>
            {muted ? (zh ? '取消静音' : 'Unmute') : (zh ? '静音' : 'Mute')}
          </button>}
        {reading
          ? <button type="button" onClick={() => setReading('')}>{zh ? '打断' : 'Interrupt'}</button>
          : <button type="button" disabled={!reply || sending} onClick={() => { if (problem === 'playback') setProblem(''); setReading(reply!.content); }}>{zh ? '重播' : 'Replay'}</button>}
      </>}
      <button type="button" onClick={end}>{zh ? '结束语音' : 'End voice'}</button>
    </div>
  </div>;
}
