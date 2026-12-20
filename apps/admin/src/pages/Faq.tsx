// FAQ: AI suggests drafts from what players ask, and the team publishes, edits or deletes them.
// Only published answers reach the website and Pip. See apps/api/src/routes/faq.ts.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router';
import { Button } from '../Button.tsx';
import { adminApi } from '../data.ts';
import { useLang } from '../i18n.tsx';
import { useToast } from '../motion.tsx';

interface FaqEntry {
  id: string;
  question: string;
  answer: string;
  question_zh: string | null;
  answer_zh: string | null;
  status: 'draft' | 'published';
  /** Different chats that asked this in the last 90 days. */
  asked_count: number;
  source_url: string | null;
}
interface FaqText { question: string; answer: string; questionZh: string; answerZh: string }

const EMPTY: FaqText = { question: '', answer: '', questionZh: '', answerZh: '' };
const textOf = (f: FaqEntry): FaqText => ({ question: f.question, answer: f.answer, questionZh: f.question_zh ?? '', answerZh: f.answer_zh ?? '' });

function FaqForm({ start, isNew, canBeBlank, busy, onSave, onCancel }: {
  start: FaqText; isNew?: boolean; canBeBlank?: boolean; busy: boolean; onSave: (text: FaqText) => void; onCancel: () => void;
}) {
  const [text, setText] = useState(start);
  const { t } = useLang();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave(text);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="faq-languages">
        <div className="stack">
          <label>{t.question}<input value={text.question} onChange={(e) => setText({ ...text, question: e.target.value })} required minLength={3} maxLength={300} autoFocus={!text.question} /></label>
          <label>{t.answer}<textarea value={text.answer} onChange={(e) => setText({ ...text, answer: e.target.value })} rows={5} required={!canBeBlank} maxLength={3000} autoFocus={!!text.question} /></label>
        </div>
        <div className="stack">
          <label>{t.questionZh}<input lang="zh" value={text.questionZh} onChange={(e) => setText({ ...text, questionZh: e.target.value })} maxLength={300} /></label>
          <label>{t.answerZh}<textarea lang="zh" value={text.answerZh} onChange={(e) => setText({ ...text, answerZh: e.target.value })} rows={5} maxLength={3000} /></label>
        </div>
      </div>
      <p className="hint">{t.faqZhHint}</p>
      <div className="faq-actions">
        <Button type="submit" variant="primary" disabled={busy}>{isNew ? t.addAnswer : t.saveChanges}</Button>
        <Button onClick={onCancel}>{t.cancel}</Button>
      </div>
    </form>
  );
}

export function Faq() {
  const [entries, setEntries] = useState<FaqEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const askedQuestion = (useLocation().state as { question?: string } | null)?.question; // from "Turn into FAQ" on the Knowledge page
  const [adding, setAdding] = useState(!!askedQuestion);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t } = useLang();
  const toast = useToast();

  const load = useCallback(async () => {
    setEntries((await adminApi<{ entries: FaqEntry[] }>('/admin/faq')).entries);
    setLoaded(true);
  }, []);
  useEffect(() => void load().catch((e) => setError(e.message)), [load]);

  /** Runs one change, then shows the list again. It reloads after an error too, because the change may already be saved. */
  const change = async (action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      toast(await action());
      setAdding(false);
      setEditing(null);
    } catch (e) {
      setError((e as Error).message);
    }
    await load().catch(() => {});
    setBusy(false);
  };

  const find = async () => {
    setFinding(true);
    await change(async () => t.foundDrafts((await adminApi<{ added: number }>('/admin/faq/find', { method: 'POST' })).added));
    setFinding(false);
  };
  const add = (text: FaqText) => change(async () => {
    await adminApi('/admin/faq', { method: 'POST', body: text });
    return t.faqPublished;
  });
  // Saving an edit never publishes a draft. That takes the Publish button.
  const save = (f: FaqEntry, text: FaqText) => change(async () => {
    await adminApi(`/admin/faq/${f.id}`, { method: 'PATCH', body: { ...text, publish: false } });
    return t.saved;
  });
  const publish = (f: FaqEntry) => change(async () => {
    await adminApi(`/admin/faq/${f.id}`, { method: 'PATCH', body: { ...textOf(f), publish: true } });
    return t.faqPublished;
  });
  const publishAll = (count: number) => confirm(t.confirmPublishAll(count)) && void change(async () => {
    await adminApi('/admin/faq/publish-all', { method: 'POST' });
    return t.faqPublished;
  });
  const remove = (f: FaqEntry) => confirm(f.status === 'draft' ? t.confirmDeleteDraft : t.confirmDeleteFaq) && void change(async () => {
    await adminApi(`/admin/faq/${f.id}`, { method: 'DELETE' });
    return t.faqDeleted;
  });

  const drafts = entries.filter((f) => f.status === 'draft');
  const published = entries.filter((f) => f.status === 'published');
  const ready = drafts.filter((f) => f.answer).length;

  const row = (f: FaqEntry) => (
    <li key={f.id} className="faq">
      {editing === f.id ? (
        <FaqForm start={textOf(f)} canBeBlank={f.status === 'draft'} busy={busy} onSave={(text) => void save(f, text)} onCancel={() => setEditing(null)} />
      ) : (
        <>
          <div className="faq-languages">
            <div><h3>{f.question}</h3>{f.answer ? <p>{f.answer}</p> : <p className="wait">{t.needsAnswer}</p>}</div>
            {(f.question_zh || f.answer_zh) && <div lang="zh"><h3>{f.question_zh}</h3><p>{f.answer_zh}</p></div>}
          </div>
          <div className="faq-actions">
            {f.status === 'draft' && f.answer && <Button variant="primary" disabled={busy} onClick={() => void publish(f)}>{t.publish}</Button>}
            <Button disabled={busy} onClick={() => setEditing(f.id)}>{f.answer ? t.edit : t.writeAnswer}</Button>
            <button type="button" className="link-btn danger" disabled={busy} onClick={() => remove(f)}>{t.delete}</button>
            <small>
              {f.asked_count > 0 && t.askedIn(f.asked_count)}
              {f.asked_count > 0 && f.source_url && ' · '}
              {f.source_url && <a href={f.source_url} target="_blank" rel="noreferrer">{t.seeGuide}</a>}
            </small>
          </div>
        </>
      )}
    </li>
  );

  return (
    <div className="page stack">
      <div className="row-between">
        <h1>{t.faq}</h1>
        <div className="faq-actions">
          {!adding && <Button onClick={() => setAdding(true)}>{t.addAnswer}</Button>}
          <Button variant="primary" disabled={busy} onClick={() => void find()}>{finding ? t.findingQuestions : t.findQuestions}</Button>
        </div>
      </div>
      <p className="hint">{t.faqHint}</p>
      {error && <p className="alert" role="alert">{error}</p>}
      {adding && (
        <section className="card stack">
          <h2>{t.addAnswer}</h2>
          <FaqForm isNew start={{ ...EMPTY, question: askedQuestion ?? '' }} busy={busy} onSave={(text) => void add(text)} onCancel={() => setAdding(false)} />
        </section>
      )}
      <section className="card stack">
        <div className="row-between">
          <h2>{t.drafts} <span className="count">{drafts.length}</span></h2>
          {ready > 1 && <Button disabled={busy} onClick={() => publishAll(ready)}>{t.publishAll}</Button>}
        </div>
        <ul className="plain">{drafts.map(row)}</ul>
        {loaded && !drafts.length && <p className="hint">{t.noDrafts}</p>}
      </section>
      <section className="card stack">
        <h2>{t.published} <span className="count">{published.length}</span></h2>
        <ul className="plain">{published.map(row)}</ul>
        {loaded && !published.length && <p className="hint">{t.noPublished}</p>}
      </section>
    </div>
  );
}
