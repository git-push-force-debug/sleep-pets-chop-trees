// Ask AI: the team types a question about the website and gets an answer. Reads only; see apps/api/src/routes/askAi.ts.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BotReply as Reply } from '../../../../packages/shared/src/blocks.ts';
import { BotReply } from '../../../../packages/shared/src/ui/BotReply.tsx';
import { Button } from '../Button.tsx';
import { adminApi } from '../data.ts';
import { useLang } from '../i18n.tsx';

/** `text` is the plain version of an answer; it is sent back with the next question so the AI can follow along. */
interface Line { role: 'user' | 'bot'; text: string; reply?: Reply }

// Kept in this browser tab only, and cleared when the tab closes or the person signs out.
const SAVED = 'ask-ai';
const readSaved = (): Line[] => {
  try {
    return JSON.parse(sessionStorage.getItem(SAVED) ?? '[]') as Line[];
  } catch {
    return [];
  }
};

export function AskAi() {
  const [lines, setLines] = useState<Line[]>(readSaved);
  const [question, setQuestion] = useState('');
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const { t, lang } = useLang();

  useEffect(() => {
    sessionStorage.setItem(SAVED, JSON.stringify(lines));
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [lines, thinking]);

  const ask = async (text: string) => {
    const asked = text.trim();
    if (!asked || thinking) return;
    const history = lines.slice(-6).map(({ role, text }) => ({ role, text: text.slice(0, 6000) }));
    setLines([...lines, { role: 'user', text: asked }]);
    setQuestion('');
    setError(null);
    setThinking(true);
    try {
      const body = { question: asked, history, lang, offset: new Date().getTimezoneOffset() };
      const answer = await adminApi<{ reply: Reply; text: string }>('/admin/ask-ai', { method: 'POST', body });
      setLines((now) => [...now, { role: 'bot', ...answer }]);
    } catch (e) {
      setLines(lines); // take the question back, so it can be sent again
      setQuestion(asked);
      setError((e as Error).message);
    } finally {
      setThinking(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <div className="page stack ask-ai">
      <div className="row-between">
        <h1>{t.askAi}</h1>
        {lines.length > 0 && <Button disabled={thinking} onClick={() => { setLines([]); setError(null); }}>{t.askAiNew}</Button>}
      </div>
      <p className="hint">{t.askAiHint}</p>

      {lines.length === 0 && (
        <div className="ask-ai-starters">
          {t.askAiStarters.map((q) => <Button key={q} onClick={() => void ask(q)}>{q}</Button>)}
        </div>
      )}
      <div className="ask-ai-lines" role="log" aria-live="polite">
        {lines.map((line, i) =>
          line.reply ? (
            <BotReply key={i} reply={line.reply} onSuggestion={(q) => void ask(q)} onHandoff={() => {}} handoffDisabled showSuggestions={i === lines.length - 1} />
          ) : (
            <p key={i} className="ask-ai-question">{line.text}</p>
          ),
        )}
        {thinking && <p className="hint">{t.askAiThinking}</p>}
      </div>
      {error && <p className="alert" role="alert">{error}</p>}

      <form className="ask-ai-form" onSubmit={submit}>
        <input aria-label={t.askAiPlaceholder} placeholder={t.askAiPlaceholder} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} autoFocus />
        <Button type="submit" variant="primary" disabled={thinking || !question.trim()}>{t.askAiSend}</Button>
      </form>
      <div ref={end} />
    </div>
  );
}
