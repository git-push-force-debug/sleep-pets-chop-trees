import { usePaidVoice } from './voice/paid/usePaidVoice.ts';
import { useVoice } from './voice/useVoice.ts';
import './voice/voice.css';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ticketLabel, type ChatMessage } from '../../../../packages/shared/src/api.ts';
import { BotReply } from '../../../../packages/shared/src/ui/BotReply.tsx';
import { CheckIcon, CloseIcon, PersonIcon, SendIcon, ThumbIcon } from '../../../../packages/shared/src/ui/icons.tsx';
import { Typewriter } from '../../../../packages/shared/src/ui/Typewriter.tsx';
import { usePrefersReducedMotion } from '../../../../packages/shared/src/ui/motion.ts';
import { RaisedPill } from '../../../../packages/shared/src/ui/RaisedPill.tsx';
import { LangSwitch, useLang } from '../i18n.tsx';
import type { Chat, HandoffForm } from './useChat.ts';
import { ZH_DEFAULTS } from '../../../../packages/shared/src/api.ts';

const Pip = ({ size = 44, pose = 'mascot' }: { size?: number; pose?: 'mascot' | 'think' | 'headset' }) => (
  <span className="pip-avatar pose" style={{ width: size, height: size }} aria-hidden="true">
    <img src={pose === 'mascot' ? '/art/v3/pip-head.webp' : `/art/v2/pip-${pose}.webp`} alt="" onError={(e) => ((e.target as HTMLImageElement).src = '/art/mascot.png')} />
  </span>
);


/** Pip's thinking state: bobbing avatar, staged steps (M10) and shimmering placeholder cards (M8). */
function Thinking({ toPerson }: { toPerson: boolean }) {
  const [step, setStep] = useState(0);
  const reduced = usePrefersReducedMotion();
  const { t } = useLang();
  const THINKING_STEPS = t.thinking;
  useEffect(() => {
    if (toPerson) return;
    const t = setInterval(() => setStep((s) => Math.min(s + 1, THINKING_STEPS.length - 1)), 1300);
    return () => clearInterval(t);
  }, [toPerson, THINKING_STEPS.length]);
  if (toPerson) return <div className="thinking" role="status"><Pip size={28} /> {t.sending}</div>;
  return (
    <div className="thinking-card" role="status" aria-label={t.thinkingLabel}>
      <div className="thinking-head">
        <Pip size={40} pose="think" />
        <ol className="thinking-steps">
          {THINKING_STEPS.map((label, i) => (
            <li key={label} className={i < step ? 'done' : i === step ? 'now' : ''}>
              <span className="dot" aria-hidden="true" />
              {label}
            </li>
          ))}
        </ol>
      </div>
      {!reduced && (
        <div className="skeletons" aria-hidden="true">
          <span style={{ width: '92%' }} />
          <span style={{ width: '74%' }} />
          <span className="block" />
        </div>
      )}
    </div>
  );
}

/** In-chat ticket with a live "joining" pulse; it goes away once a person replies (the header keeps the ticket number). */
function TicketCard({ chat }: { chat: Chat }) {
  const s = chat.state.session!;
  const { t } = useLang();
  return (
    <motion.div className="ticket-card" initial={{ opacity: 0, y: 10, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}>
      <Pip size={40} pose="headset" />
      <div>
        <b>{t.ticket} {ticketLabel(s.ticket)}</b>
        <span>{t.connected}</span>
        <span className="joining"><span className="pulse" aria-hidden="true" />{t.joining}</span>
      </div>
    </motion.div>
  );
}

function Handoff({ chat, onDone }: { chat: Chat; onDone: () => void }) {
  const lastQuestion = [...chat.state.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const [form, setForm] = useState<HandoffForm>({ robloxUsername: '', email: '', summary: lastQuestion });
  const { t } = useLang();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await chat.handoff(form)) onDone();
  };
  const set = (key: keyof HandoffForm) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  return (
    <motion.form className="handoff-form" onSubmit={submit} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
      <p className="handoff-title"><PersonIcon /> {t.personTitle}</p>
      <label>
        {t.robloxUsername}
        <input value={form.robloxUsername} onChange={set('robloxUsername')} maxLength={50} autoComplete="username" />
      </label>
      <label>
        {t.email} <span className="hint">{t.optional}</span>
        <input type="email" value={form.email} onChange={set('email')} maxLength={200} autoComplete="email" />
      </label>
      <label>
        {t.helpWith}
        <textarea value={form.summary} onChange={set('summary')} rows={2} maxLength={1000} required />
      </label>
      <div className="handoff-actions">
        <RaisedPill type="submit" disabled={chat.state.sending || !form.summary.trim()}>{t.sendToTeam}</RaisedPill>
        <button type="button" className="link-btn" onClick={onDone}>{t.cancel}</button>
      </div>
      <p className="hint">{t.handoffHint}</p>
    </motion.form>
  );
}

const SPEAKING_PACE = 18; // Letters per second, about as fast as Pip talks
const BURST = [0, 60, 120, 180, 240, 300];

function Feedback({ chat, m }: { chat: Chat; m: ChatMessage }) {
  const [value, setValue] = useState(m.feedback);
  const [burst, setBurst] = useState(0);
  const reduced = usePrefersReducedMotion();
  const { t } = useLang();
  const rate = (v: 1 | -1) => {
    setValue(v);
    setBurst((b) => b + 1);
    void chat.feedback(m.id, v);
  };
  const thumb = (v: 1 | -1, label: string) => (
    <motion.button
      type="button"
      className={`thumb ${value === v ? 'on' : ''}`}
      aria-label={label}
      aria-pressed={value === v}
      onClick={() => rate(v)}
      whileTap={reduced ? undefined : { scale: 0.8 }}
      animate={value === v && !reduced ? { scale: [1, 1.3, 1], rotate: v === 1 ? [0, -14, 0] : [0, 14, 0] } : { scale: 1 }}
      transition={{ duration: 0.4 }}
    >
      <ThumbIcon down={v === -1} />
      <AnimatePresence>
        {value === v && !reduced && burst > 0 && (
          <span key={burst} className="burst" aria-hidden="true">
            {BURST.map((deg) => (
              <motion.i key={deg} initial={{ opacity: 1, x: 0, y: 0 }} animate={{ opacity: 0, x: Math.cos((deg * Math.PI) / 180) * 18, y: Math.sin((deg * Math.PI) / 180) * 18 }} transition={{ duration: 0.5 }} />
            ))}
          </span>
        )}
      </AnimatePresence>
    </motion.button>
  );
  return (
    <div className="feedback" role="group" aria-label={t.wasHelpful}>
      {thumb(1, t.helpful)}
      {thumb(-1, t.notHelpful)}
    </div>
  );
}

/** A line from a live call. Pip's words type out while Pip says them. */
function SpokenLine({ m }: { m: ChatMessage }) {
  const reduced = usePrefersReducedMotion();
  const mine = m.role === 'user';
  return (
    <motion.div className={`bubble ${mine ? 'me' : 'bot spoken'}`} initial={reduced ? false : { opacity: 0, y: 10, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}>
      {mine || reduced ? m.content : <>
        {/* Invisible full text, so the bubble opens at its final size and nothing jumps. */}
        <span className="spoken-size" aria-hidden="true">{m.content}</span>
        <Typewriter markdown={m.content} animate pace={SPEAKING_PACE} />
      </>}
    </motion.div>
  );
}

function Message({ m, chat, animate, latest, onHandoff }: { m: ChatMessage; chat: Chat; animate: boolean; latest: boolean; onHandoff: () => void }) {
  const { t } = useLang();
  if (m.role === 'user') return <div className="bubble me">{m.content}</div>;
  if (m.role === 'system') return <div className="system-note">{t.systemNotes[m.content] ?? m.content}</div>;
  if (m.role === 'agent') {
    return (
      <motion.div className="agent-msg" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }}>
        <span className="name-tag">{m.agentName ?? t.supportName} · {t.team}</span>
        <div className="bubble agent">{m.content}</div>
      </motion.div>
    );
  }
  const paused = chat.state.session?.botPaused || chat.state.session?.status === 'resolved';
  return m.reply ? (
    <BotReply
      reply={m.reply}
      animate={animate}
      onDone={animate ? () => chat.markPlayed(m.id) : undefined}
      onSuggestion={(q) => void chat.send(q)}
      onHandoff={onHandoff}
      handoffDisabled={paused}
      showSuggestions={latest && !paused}
      onResolve={(solved) => void chat.resolve(solved)}
      askActive={latest && chat.state.session?.status !== 'resolved' && !chat.state.sending}
      footer={m.reply.ask || m.reply.blocks.some((b) => b.type === 'choices') ? undefined : <Feedback chat={chat} m={m} />}
    />
  ) : (
    <div className="bubble bot">{m.content}</div>
  );
}

export function ChatPanel({ chat, onClose, variant = 'sheet', handoffSignal = 0 }: { chat: Chat; onClose?: () => void; variant?: 'sheet' | 'page'; handoffSignal?: number }) {
  const { session, sending, error, ready, fresh } = chat.state;
  const [voice, setVoice] = useState(false);
  const [paidFailed, setPaidFailed] = useState(false);
  const [text, setText] = useState('');
  const [askingPerson, setAskingPerson] = useState(false);
  const [toast, setToast] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  const { lang, t } = useLang();
  const s = chat.settings;
  const greeting = lang === 'zh' ? s?.greetingZh || ZH_DEFAULTS.greeting : s?.greeting ?? t.greeting;
  const starters = lang === 'zh' ? (s?.starterQuestionsZh?.length ? s.starterQuestionsZh : ZH_DEFAULTS.starterQuestions) : s?.starterQuestions ?? t.starters;
  const resolved = session?.status === 'resolved';
  const withPerson = session?.status === 'waiting_human' || session?.status === 'human';
  const canTalk = ready && session?.status === 'bot' && !session.botPaused && !askingPerson;
  useEffect(() => {
    if (!canTalk) setVoice(false);
  }, [canTalk]);
  useEffect(() => {
    if (!voice) setPaidFailed(false); // Try Paid again the next time voice is turned on.
  }, [voice]);

  // The admin's Free / Paid switch picks one of these. Only the chosen one is ever active.
  const paid = chat.settings?.voiceMode === 'paid' && !paidFailed;
  const freeVoice = useVoice(chat, lang === 'zh', voice && canTalk && !paid, () => setVoice(false));
  const paidVoice = usePaidVoice(chat, lang === 'zh', voice && canTalk && paid, {
    end: () => setVoice(false),
    useFree: () => setPaidFailed(true),
    talkToPerson: () => setAskingPerson(true),
  });
  const mic = paid ? paidVoice : freeVoice;
  // Show the live call under the saved chat, without showing a saved line twice.
  const live = paidVoice.lines;
  const messages = [...chat.state.messages.filter((m) => !live.some((line) => line.id === m.id)), ...live];
  const send = voice && canTalk && !mic.notice ? mic.ask : chat.send;
  const agentCount = messages.filter((m) => m.role === 'agent').length;
  const seenAgents = useRef(agentCount);
  const agentName = [...messages].reverse().find((m) => m.role === 'agent')?.agentName;

  useEffect(() => {
    if (handoffSignal && !withPerson && !resolved) setAskingPerson(true);
  }, [handoffSignal, withPerson, resolved]);

  useEffect(() => {
    list.current?.scrollTo?.({ top: list.current.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  }, [messages.length, sending, askingPerson, reduced, session?.status, voice, mic.words, mic.preview]);

  // M4 toast on the first agent reply that arrives while the chat is open.
  useEffect(() => {
    if (agentCount > seenAgents.current && seenAgents.current === 0) {
      setToast(true);
      const t = setTimeout(() => setToast(false), 3500);
      seenAgents.current = agentCount;
      return () => clearTimeout(t);
    }
    seenAgents.current = agentCount;
  }, [agentCount]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || sending || resolved) return;
    setText('');
    void send(value);
  };

  return (
    <section className={`chat-panel ${variant}`} aria-label={t.chatWith}>
      <header className="chat-head">
        <span className={`head-avatar ${ready && !error ? 'online' : ''}`}><Pip pose={withPerson ? 'headset' : 'mascot'} /></span>
        <div className="chat-title">
          <h2 className="chat-name">{withPerson && agentName ? agentName : 'Pip'}</h2>
          {!withPerson && !resolved && <span className="chat-sub">{error ? t.offline : ready ? t.online : t.waking}</span>}
          {withPerson && <span className="chat-chip">{t.ticket} {ticketLabel(session?.ticket)}</span>}
          {resolved && <span className="chat-chip done">{t.resolved} · {ticketLabel(session?.ticket)}</span>}
        </div>
        {withPerson && agentName && (
          <button type="button" className="mini-pill resolve-pill" disabled={sending} onClick={() => void chat.resolve(true)}>
            <CheckIcon size={16} /> {t.resolved}
          </button>
        )}
        <LangSwitch className="chat-lang" />
        {onClose && (
          <button type="button" className="spct-icon-btn" aria-label={t.closeChat} onClick={onClose}><CloseIcon /></button>
        )}
      </header>

      <AnimatePresence>
        {toast && (
          <motion.div className="chat-toast" role="status" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}>
            <CheckIcon /> {t.joined(agentName ?? t.aPerson)}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="chat-list" ref={list} aria-live="polite">
        {messages.length === 0 && !resolved && !(voice && mic.words) && (
          <div className="chat-empty">
            <motion.img
              src="/art/v2/pip-wave.webp"
              onError={(e) => ((e.target as HTMLImageElement).src = '/art/empty-chat.png')}
              alt=""
              width="200"
              height="200"
              animate={reduced ? undefined : { y: [0, -6, 0] }}
              transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
            />
            <p>{greeting}</p>
            <div className="spct-chips">
              {starters.map((q, i) => (
                <motion.button key={q} type="button" className="spct-chip" disabled={!ready} onClick={() => void send(q)}
                  initial={reduced ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 + i * 0.07, type: 'spring', stiffness: 320, damping: 26 }}>
                  {q}
                </motion.button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => live.includes(m) && !m.reply ? <SpokenLine key={m.id} m={m} /> : (
          <Message key={m.id} m={m} chat={{ ...chat, send }} animate={live.includes(m) || (!voice && fresh.includes(m.id))} latest={i === messages.length - 1} onHandoff={() => setAskingPerson(true)} />
        ))}
        {voice && mic.words && <div className="bubble me">{mic.words}</div>}
        {voice && mic.preview && <div className="bubble bot">{mic.preview}</div>}
        {withPerson && !agentName && <TicketCard chat={chat} />}
        {!voice && sending && !askingPerson && <Thinking toPerson={withPerson} />}
        {askingPerson && !withPerson && !resolved && <Handoff chat={chat} onDone={() => setAskingPerson(false)} />}
        {resolved && (
          <div className="resolved-card">
            <p className="handoff-title"><CheckIcon /> {t.glad}</p>
            <p>{session?.ticket ? t.ticketClosed(ticketLabel(session.ticket)) : ''}{t.hereForElse}</p>
            <RaisedPill onClick={() => void chat.startNew()}>{t.askElse}</RaisedPill>
          </div>
        )}
      </div>

      {error && <p className="chat-error" role="alert">{error}</p>}

      {/* The waveform lives in the chat, just above the input. */}
      {voice && canTalk && (
        <div className="voice-wave" ref={mic.wave} data-mode={mic.mode} role="status">
          {mic.notice || <>
            <span className="spct-sr-only">{lang === 'zh' ? '语音已开启' : 'Voice on'}</span>
            {[7, 12, 18, 10, 23, 32, 19, 26, 12, 21, 30, 17, 23, 10, 15, 9, 6].map((height, i) =>
              <i key={i} aria-hidden="true" style={{ height, animationDelay: -i * 0.13 + 's' }} />)}
          </>}
        </div>
      )}
      <form className="composer" onSubmit={submit}>
        <label htmlFor={`msg-${variant}`} className="spct-sr-only">{t.messagePip}</label>
        <input
          id={`msg-${variant}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={resolved ? t.chatClosed : withPerson ? t.messageTeam : t.askGame}
          maxLength={1000}
          disabled={resolved || !ready}
          autoComplete="off"
        />
        {canTalk && (
          <button className="mini-pill voice-start" type="button" aria-label={lang === 'zh' ? '语音' : 'Voice'} title={lang === 'zh' ? '语音' : 'Voice'} aria-pressed={voice} disabled={sending && !voice} onClick={() => setVoice(!voice)}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
              <path d="M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4" />
            </svg>
          </button>
        )}
        <motion.button type="submit" className="send-btn" aria-label={t.send} disabled={resolved || !text.trim() || sending} whileTap={reduced ? undefined : { scale: 0.9 }}>
          <SendIcon />
        </motion.button>
      </form>
    </section>
  );
}
