// The "Popular questions" part at the top of the FAQ page. The team publishes these answers in the admin (FAQ page).
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { PublicFaq } from '../../../../packages/shared/src/api.ts';
import { Markdown } from '../../../../packages/shared/src/ui/Markdown.tsx';
import { useLang } from '../i18n.tsx';

/** The published answers, most asked first. Stays empty if they can't load, and then the page looks as it did without them. */
export function usePopularQuestions(wanted: boolean) {
  const [questions, setQuestions] = useState<PublicFaq[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let onPage = true;
    fetch(`${import.meta.env.VITE_API_URL}/faq`)
      .then((r) => (r.ok ? r.json() : { entries: [] }))
      .then((data: { entries: PublicFaq[] }) => onPage && setQuestions(data.entries))
      .catch(() => {});
    return () => {
      onPage = false;
      setQuestions([]);
    };
  }, [wanted]);
  return questions;
}

export function PopularQuestions({ questions }: { questions: PublicFaq[] }) {
  const { t, lang } = useLang();
  return (
    <section id="popular" className="guide-section" aria-labelledby="popular-h">
      <h2 id="popular-h">{t.popularQuestions}</h2>
      <div className="prose">
        {questions.map((q) => (
          <div key={q.id}>
            <h3>{(lang === 'zh' && q.questionZh) || q.question}</h3>
            <Markdown text={(lang === 'zh' && q.answerZh) || q.answer} />
            {q.sourceUrl && <p><Link to={q.sourceUrl}>{t.readInGuide}</Link></p>}
          </div>
        ))}
      </div>
    </section>
  );
}
