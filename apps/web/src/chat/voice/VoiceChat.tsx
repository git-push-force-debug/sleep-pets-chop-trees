import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLang } from '../../i18n.tsx';
import type { Chat } from '../useChat.ts';
import { useVoice } from './useVoice.ts';
import './voice.css';

type Props = { chat: Chat; end: () => void; children: (send: Chat['send']) => ReactNode };

export function VoiceChat({ chat, end, children }: Props) {
  const zh = useLang().lang === 'zh';
  const v = useVoice(chat, zh, end);
  const [details, setDetails] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const { error, sending } = chat.state;
  const handoff = v.latest?.reply?.blocks.some(b => b.type === 'handoff');

  // Returning to the transcript should reveal the most recent answer.
  useEffect(() => {
    const list = panel.current?.querySelector('.chat-list');
    if (list && details) list.scrollTop = list.scrollHeight;
  }, [details, v.settings]);

  function caption() {
    if (error) return error;
    if (v.problem === 'network') return zh ? '请检查网络连接。' : 'Speech connection failed. Check your network.';
    if (v.problem === 'playback') return zh ? '无法播放，请点击重播。' : 'Couldn’t play audio. Tap Replay.';
    if (v.problem === 'long') return zh ? '请缩短问题。' : 'Please ask a shorter question.';
    if (v.problem === 'no-speech') return zh ? '没听清，请再试一次。' : 'I didn’t catch that. Try again.';
    if (v.problem) return zh ? '请检查麦克风并允许访问。' : 'Check your microphone and allow access in site settings.';
    if (v.reading) return v.reading;
    if (v.muted) return zh ? '麦克风已静音' : 'Microphone muted';
    if (v.words || sending) return v.words;
    return zh ? '我在听…' : 'Listening…';
  }

  if (!v.supported) return <>
    {children(chat.send)}
    <div className="voice"><p role="status">{zh ? '请使用 Chrome 或文字聊天。' : 'Voice is unavailable here. Try Chrome or keep typing.'}</p>
      <button onClick={end}>{zh ? '结束语音' : 'End voice'}</button>
    </div>
  </>;

  const stop = zh ? '打断' : 'Interrupt';
  const mute = v.muted ? (zh ? '取消静音' : 'Unmute') : (zh ? '静音' : 'Mute');
  const sample = zh ? '试听' : 'Preview';
  return <div className="voice-room" ref={panel}>
    <div className="voice voice-top">
      <button onClick={() => setDetails(!details)} disabled={v.settings} aria-pressed={details}>
        {details ? (zh ? '返回语音' : 'Back to Pip') : handoff ? (zh ? '查看客服选项' : 'Support options') : (zh ? '聊天记录' : 'View chat')}
      </button>
      <button onClick={v.toggleSettings} disabled={sending} aria-expanded={v.settings}>
        {v.settings ? (zh ? '完成' : 'Done') : (zh ? '语音设置' : 'Voice settings')}
      </button>
    </div>

    {v.settings ? (
      <div className="voice voice-options">
        <label>{zh ? '声音' : 'Pip’s voice'}
          <select value={v.voices.some(a => a.name === v.choice.name) ? v.choice.name : ''} onChange={e => v.save({ name: e.target.value })}>
            <option value="">{zh ? '设备默认' : 'Device default'}</option>
            {v.voices.map(a => <option key={a.voiceURI} value={a.name}>{a.name} · {a.lang}</option>)}
          </select>
        </label>
        {(['rate', 'pitch'] as const).map(field => (
          <label key={field}>
            {field === 'rate' ? (zh ? '语速' : 'Speed') : (zh ? '音调' : 'Pitch')} · {v.choice[field].toFixed(2)}
            <input type="range" min={field === 'rate' ? 0.8 : 0.85} max={field === 'rate' ? 1.2 : 1.15}
              step="0.05" value={v.choice[field]} onChange={e => v.save({ [field]: Number(e.target.value) })} />
          </label>
        ))}
        <button onClick={v.reading ? v.interrupt : v.preview}>{v.reading ? stop : sample}</button>
        <label><input type="checkbox" checked={v.handsFree} onChange={e => v.setHandsFree(e.target.checked)} />
          {zh ? ' 说话打断（实验性）' : ' Interrupt by speaking · Beta'}
        </label>
        <small>{zh ? '播放时保持麦克风开启。建议使用耳机。' : 'Keeps the mic on while Pip speaks. Use headphones to reduce false stops.'}</small>
      </div>
    ) : details ? children(async text => { if (!sending) { v.interrupt(); v.ask(text); } }) : (
      <div className="voice voice-stage">
        <button className="voice-pip" ref={v.wave} aria-label={v.busy ? (zh ? '点按打断' : 'Tap Pip to interrupt') : (zh ? '切换麦克风' : 'Toggle microphone')}
          onClick={v.busy ? v.interrupt : v.toggleMute} data-mode={v.reading ? 'speak' : sending ? 'pause' : v.muted || v.problem || error ? 'off' : 'listen'}>
          <img alt="" src="/art/v2/pip-headset.webp" />
          <span aria-hidden="true">{[12, 21, 34, 20, 43, 29, 16, 33, 14].map((height, i) =>
            <i key={i} style={{ height, animationDelay: -i * 0.17 + 's' }} />)}</span>
        </button>
        <p role="status">{caption()}</p>
        {v.latest && !sending && <div className="voice-links">
          <button onClick={() => setDetails(true)}>{zh ? '查看回答' : 'View answer'}</button>
          {!v.reading && <button onClick={v.more}>{zh ? '读全文' : 'Read more'}</button>}
        </div>}
      </div>
    )}

    <div className="voice voice-actions">
      {v.problem && !v.reading ? <button onClick={v.retry}>{zh ? '重试' : 'Try again'}</button>
        : <button aria-pressed={v.muted} onClick={v.toggleMute}>{mute}</button>}
      {v.busy ? <button onClick={v.interrupt}>{stop}</button>
        : <button disabled={!v.last || v.settings} onClick={v.replay}>{zh ? '重播' : 'Replay'}</button>}
      <button onClick={end}>{zh ? '结束语音' : 'End voice'}</button>
    </div>
  </div>;
}
