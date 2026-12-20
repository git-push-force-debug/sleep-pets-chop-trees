import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { useNavigate } from 'react-router';
import remarkGfm from 'remark-gfm';
import guideJson from '../../../../content/guide.json' with { type: 'json' };
import creatorZh from '../../../../content/guide.creator.zh.json' with { type: 'json' };
import guideZhJson from '../../../../content/guide.public.zh.json' with { type: 'json' };
import type { Guide } from '../../../../packages/shared/src/guide.ts';
import { cjkEmphasis } from '../../../../packages/shared/src/ui/Markdown.tsx';
import { adminApi } from '../data.ts';
import { useLang } from '../i18n.tsx';

const guide = guideJson as Guide; // full guide, including the admin-only creator chapter
// Same chapters in Chinese: the public translation plus the admin-only creator chapter.
const guideZh: Guide = { ...(guideZhJson as Guide), chapters: [...(guideZhJson as Guide).chapters, creatorZh as Guide['chapters'][number]] };
interface Gap { id: string; question: string; top_score: number | null; created_at: string }

export function Knowledge() {
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [chapter, setChapter] = useState(guide.chapters[0]!.slug);
  const { t, lang, locale } = useLang();
  const navigate = useNavigate();
  const g = lang === 'zh' ? guideZh : guide;

  const load = useCallback(async () => setGaps((await adminApi<{ gaps: Gap[] }>('/admin/gaps')).gaps), []);
  useEffect(() => void load().catch((e) => setError(e.message)), [load]);

  const resolveGap = async (id: string) => {
    await adminApi(`/admin/gaps/${id}/resolve`, { method: 'POST' });
    await load();
  };
  const current = g.chapters.find((c) => c.slug === chapter) ?? guide.chapters.find((c) => c.slug === chapter)!;

  return (
    <div className="page stack">
      <h1>{t.knowledge}</h1>
      {error && <p className="alert" role="alert">{error}</p>}
      <section className="card stack">
        <h2>{t.gapsTitle} <span className="count">{gaps.length}</span></h2>
        <p className="hint">{t.gapsHint}</p>
        <ul className="plain">
          {gaps.map((gap) => (
            <li key={gap.id} className="gap">
              <span>“{gap.question}” <small>· {new Date(gap.created_at).toLocaleDateString(locale)}</small></span>
              <span className="gap-actions">
                <button type="button" className="link-btn" onClick={() => void navigate('/faq', { state: { question: gap.question } })}>{t.toFaq}</button>
                <button type="button" className="link-btn" onClick={() => void resolveGap(gap.id)}>{t.dismiss}</button>
              </span>
            </li>
          ))}
          {gaps.length === 0 && <li className="hint">{t.noGaps}</li>}
        </ul>
      </section>
      <section className="card stack">
        <h2>{t.guideTitle}</h2>
        <label>{t.chapter}
          <select value={chapter} onChange={(e) => setChapter(e.target.value as typeof chapter)}>
            {g.chapters.map((c) => <option key={c.slug} value={c.slug}>{c.number} · {c.title}{c.internal ? t.adminOnly : ''}</option>)}
          </select>
        </label>
        {current.sections.map((s) => (
          <details key={s.id} className="guide-sec">
            <summary>{s.title}</summary>
            <div className="prose"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{cjkEmphasis(s.markdown.replace(/\[image:[a-z0-9-]+\]/g, ''))}</ReactMarkdown></div>
          </details>
        ))}
      </section>
    </div>
  );
}
