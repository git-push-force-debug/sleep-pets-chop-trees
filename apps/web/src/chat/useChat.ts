import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ChatMessage, ChatSession, PublicSettings } from '../../../../packages/shared/src/api.ts';
import type { BotReply } from '../../../../packages/shared/src/blocks.ts';
import { api, ApiError, supabase } from './api.ts';
import { currentLang, currentStrings } from '../i18n.tsx';
import { chatReducer, initialChat, type ChatState } from './chatReducer.ts';

// Realtime is the fast path; this poll is the fallback while a person is involved (team replies come from the
// admin panel or, with no Chatwoot webhooks on the free plan, from Chatwoot via the API's sync).
const POLL_MS = 3000;

export interface HandoffForm {
  robloxUsername: string;
  email: string;
  summary: string;
}

// Each voice turn owns its playback and can be stopped independently.
interface VoiceTurn {
  signal: AbortSignal;
  speak(text: string): void;
  finish(message: ChatMessage): void;
}

export interface Chat {
  state: ChatState & { fresh: string[] };
  settings: PublicSettings | null;
  send(text: string, voice?: VoiceTurn): Promise<void>;
  handoff(form: HandoffForm): Promise<boolean>;
  /** Show messages our server saved outside of send(), such as a finished voice call. */
  receive(messages: ChatMessage[]): void;
  startNew(): Promise<void>;
  feedback(messageId: string, value: 1 | -1): Promise<void>;
  /** The player's answer to the team's "Did this solve your problem?". */
  resolve(solved: boolean): Promise<void>;
  /** A reply finished its entrance animation; never replay it (e.g. when the panel reopens). */
  markPlayed(messageId: string): void;
}

type MessageRow = { id: string; session_id: string; role: ChatMessage['role']; content: string; reply: BotReply | null; agent_name: string | null; created_at: string; feedback: 1 | -1 | null };
type SessionRow = { id: string; status: ChatSession['status']; bot_paused: boolean; chatwoot_display_id: number | null; created_at: string };

const fromRow = (m: MessageRow): ChatMessage => ({
  id: m.id, role: m.role, content: m.content, reply: m.reply, agentName: m.agent_name, createdAt: m.created_at, feedback: m.feedback,
});
const sessionFromRow = (s: SessionRow): ChatSession => ({
  id: s.id, status: s.status, botPaused: s.bot_paused, ticket: s.chatwoot_display_id, createdAt: s.created_at,
});

export function useChat(enabled: boolean): Chat {
  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const started = useRef(false);
  const sessionId = state.session?.id;
  const status = state.session?.status;

  const fail = (error: unknown) => dispatch({ type: 'failed', error: error instanceof ApiError ? error.message : currentStrings().errGeneric });

  // The API returns the newest open session, or creates one (so after a resolved chat this starts a new one).
  const load = useCallback(async (fresh = false) => {
    try {
      const created = await api<{ session: ChatSession }>('/chat/sessions', { method: 'POST', body: { pageUrl: location.pathname, fresh, lang: currentLang() } });
      const full = await api<{ session: ChatSession; messages: ChatMessage[] }>(`/chat/sessions/${created.session.id}`);
      dispatch({ type: 'loaded', session: full.session, messages: full.messages });
    } catch (error) {
      fail(error);
    }
  }, []);

  // Start lazily: the first time the chat opens.
  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    void load();
  }, [enabled, load]);

  // Read the settings when the chat opens, and again when the player comes back to this window.
  // That way a Free / Paid change in the admin page reaches a chat that is already open.
  useEffect(() => {
    if (!enabled) return;
    const read = () => fetch(`${import.meta.env.VITE_API_URL}/chat/settings`).then((r) => r.json()).then(setSettings).catch(() => {});
    void read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [enabled]);

  // Realtime: new messages (agent replies, our own inserts) and status changes for this session only (RLS-scoped).
  useEffect(() => {
    if (!sessionId) return;
    const channel = supabase
      .channel(`chat-${sessionId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `session_id=eq.${sessionId}` }, (p) =>
        dispatch({ type: 'received', message: fromRow(p.new as MessageRow) }),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_sessions', filter: `id=eq.${sessionId}` }, (p) =>
        dispatch({ type: 'status', session: sessionFromRow(p.new as SessionRow) }),
      )
      .subscribe();
    return () => void supabase.removeChannel(channel);
  }, [sessionId]);

  // While a person is involved, re-read the chat (the GET also syncs Chatwoot) so replies show even if realtime misses.
  useEffect(() => {
    if (!sessionId || (status !== 'waiting_human' && status !== 'human')) return;
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const full = await api<{ session: ChatSession; messages: ChatMessage[] }>(`/chat/sessions/${sessionId}`);
        dispatch({ type: 'status', session: full.session });
        full.messages.forEach((message) => dispatch({ type: 'received', message }));
      } catch {
        // transient: the next tick retries
      }
    };
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [sessionId, status]);

  const pending = useRef<AbortSignal | null>(null);
  const send = useCallback(async (text: string, voice?: VoiceTurn) => {
    if (!sessionId || (pending.current && !pending.current.aborted)) return;
    const signal = voice?.signal ?? new AbortController().signal;
    pending.current = signal;
    dispatch({ type: 'sending' });
    try {
      const res = await api<{ messages: ChatMessage[] }>(`/chat/sessions/${sessionId}/messages`, {
        method: 'POST', body: { text, lang: currentLang(), voice: !!voice },
        signal, onVoice: voice?.speak,
      });
      if (signal.aborted) return;
      dispatch({ type: 'sent', messages: res.messages });
      const answer = res.messages.find(m => m.role === 'bot');
      if (answer) voice?.finish(answer);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 409) {
        const full = await api<{ session: ChatSession; messages: ChatMessage[] }>(`/chat/sessions/${sessionId}`).catch(() => null);
        if (full) dispatch({ type: 'loaded', session: full.session, messages: full.messages });
      }
      fail(error);
    } finally {
      // An interrupted request must never clear the next question's busy state.
      if (pending.current === signal) {
        pending.current = null;
        if (signal.aborted) dispatch({ type: 'sent', messages: [] });
      }
    }
  }, [sessionId]);

  const handoff = useCallback(async (form: HandoffForm) => {
    if (!sessionId) return false;
    dispatch({ type: 'sending' });
    try {
      const res = await api<{ session: ChatSession }>(`/chat/sessions/${sessionId}/handoff`, { method: 'POST', body: form });
      dispatch({ type: 'status', session: res.session });
      const full = await api<{ session: ChatSession; messages: ChatMessage[] }>(`/chat/sessions/${sessionId}`);
      dispatch({ type: 'sent', messages: full.messages });
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  }, [sessionId]);

  const receive = useCallback((messages: ChatMessage[]) => messages.forEach((message) => dispatch({ type: 'received', message })), []);
  const startNew = useCallback(() => load(true), [load]);

  const resolve = useCallback(async (solved: boolean) => {
    if (!sessionId) return;
    dispatch({ type: 'sending' });
    try {
      const res = await api<{ session: ChatSession; messages: ChatMessage[] }>(`/chat/sessions/${sessionId}/resolve`, { method: 'POST', body: { solved, lang: currentLang() } });
      dispatch({ type: 'status', session: res.session });
      dispatch({ type: 'sent', messages: res.messages });
      if (solved) await load(true); // solved: straight back to Pip in a fresh chat
    } catch (error) {
      fail(error);
    }
  }, [sessionId, load]);

  const feedback = useCallback(async (messageId: string, value: 1 | -1) => {
    try {
      await api(`/chat/messages/${messageId}/feedback`, { method: 'POST', body: { value } });
    } catch {
      // feedback is best-effort
    }
  }, []);

  const markPlayed = useCallback((id: string) => dispatch({ type: 'played', id }), []);

  return { state, settings, send, receive, handoff, startNew, feedback, resolve, markPlayed };
}
