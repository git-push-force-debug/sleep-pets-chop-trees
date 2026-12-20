import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../Button.tsx';
import { DayChart, type Day } from '../DayChart.tsx';
import { downloadCsv } from '../csv.ts';
import { adminApi } from '../data.ts';
import { CountUp, useToast } from '../motion.tsx';
import { currentStrings, useLang } from '../i18n.tsx';
import guideZh from '../../../../content/guide.public.zh.json' with { type: 'json' };
import type { Guide } from '../../../../packages/shared/src/guide.ts';

/** The numbers in the boxes at the top. */
interface Totals {
  botOnly: number;
  handedOff: number;
  medianFirstReplyMinutes: number | null;
  medianResolutionMinutes: number | null;
  feedback: { up: number; down: number };
}
interface Stats extends Totals {
  previous: Totals; // the same numbers for the equally long period before
  chatsPerDay: Day[];
  outcomes: { bot: number; waiting: number; team: number; resolved: number };
  topQuestions: { question: string; chats: number }[];
  topSections: { title: string; url: string; count: number }[];
}

const RANGES = [7, 30, 90];
const OUTCOMES = ['', 'bot', 'handed', 'resolved'] as const;
const PAGES = ['', 'home', 'guide', 'support'] as const;
// Chinese section titles by anchor, for the most-used sections chart (stored replies keep the title they were sent with).
const ZH_TITLES = new Map((guideZh as Guide).chapters.flatMap((c) => c.sections.map((s) => [s.id, s.title])));

const mins = (v: number | null) => {
  const t = currentStrings();
  return v === null ? '—' : v < 60 ? t.minutes(v) : t.hours((v / 60).toFixed(1));
};
const pct = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)}%` : '—');

/** Midnight of a day, in the viewer's own time zone. `addDays(new Date(), 0)` is the start of today. */
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
/** "+12%" against the period before, or nothing when there was nothing to compare with. */
const change = (now: number, before: number) => {
  if (!before) return '';
  const percent = Math.round(((now - before) / before) * 100);
  return `${percent > 0 ? '+' : ''}${percent}%`;
};

/** Horizontal bar chart: one labelled bar per item, scaled to the largest value. */
type Bar = { label: string; value: number; color?: string; href?: string; onClick?: () => void; active?: boolean };
function HBars({ items, label }: { items: Bar[]; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const { t } = useLang();
  if (!items.length) return <p className="hint">{t.nothingRange}</p>;
  return (
    <ul className="hbars" role="img" aria-label={`${label}: ${items.map((i) => `${i.label} ${i.value}`).join(', ')}`}>
      {items.map((i) => (
        <li key={i.label} className={i.active ? 'on' : ''}>
          {i.onClick ? (
            <button type="button" className="hbar-label hbar-btn" onClick={i.onClick} aria-pressed={!!i.active}>{i.label}</button>
          ) : (
            <span className="hbar-label" title={i.label}>{i.href ? <a href={i.href} target="_blank" rel="noopener noreferrer">{i.label}</a> : i.label}</span>
          )}
          <span className="hbar-track"><span className="hbar" style={{ width: `${(i.value / max) * 100}%`, background: i.color }} /></span>
          <b><CountUp value={String(i.value)} /></b>
        </li>
      ))}
    </ul>
  );
}

export function Analytics() {
  const [range, setRange] = useState(30);
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState('');
  const [day, setDay] = useState<string | null>(null); // a clicked day bar narrows every chart to that day
  const navigate = useNavigate();
  const toast = useToast();
  const { t, lang } = useLang();
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // The same three filters drive every tile, every chart and the export.
  const query = useMemo(() => {
    const start = day ? new Date(`${day}T00:00:00`) : addDays(new Date(), 1 - range);
    const q = new URLSearchParams({ from: start.toISOString(), offset: String(start.getTimezoneOffset()) });
    if (day) q.set('to', addDays(start, 1).toISOString());
    if (outcome) q.set('outcome', outcome);
    if (page) q.set('page', page);
    return q.toString();
  }, [range, outcome, page, day]);

  useEffect(() => {
    let current = true; // a slow, older answer must not replace a newer one
    setError(null);
    setLoading(true);
    adminApi<Stats>(`/admin/stats?${query}`)
      .then((s) => current && setStats(s))
      .catch((e) => current && setError(e.message))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [query]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { rows } = await adminApi<{ rows: Record<string, unknown>[] }>(`/admin/export/conversations?${query}`);
      if (rows.length) {
        downloadCsv(`conversations-${new Date().toISOString().slice(0, 10)}.csv`, rows);
        toast(t.exportedMessages(rows.length));
      } else toast(t.noExport, 'error');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const total = stats ? stats.botOnly + stats.handedOff : 0;
  const before = stats?.previous;
  const totalBefore = before ? before.botOnly + before.handedOff : 0;
  const votes = stats ? stats.feedback.up + stats.feedback.down : 0;

  return (
    <div className="page stack">
      <div className="row-between">
        <h1>{t.analytics}</h1>
        <Button disabled={exporting || !stats} onClick={() => void exportCsv()}>
          {exporting ? t.exporting : t.exportConversations}
        </Button>
      </div>

      <div className="filters" role="group" aria-label={t.filters}>
        <label>{t.dateRange}
          <select value={range} onChange={(e) => { setRange(Number(e.target.value)); setDay(null); }}>
            {RANGES.map((d) => <option key={d} value={d}>{t.lastDays(d)}</option>)}
          </select>
        </label>
        <label>{t.outcome}
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            {OUTCOMES.map((v) => <option key={v} value={v}>{t.outcomes[v]}</option>)}
          </select>
        </label>
        <label>{t.askedFrom}
          <select value={page} onChange={(e) => setPage(e.target.value)}>
            {PAGES.map((v) => <option key={v} value={v}>{t.pages[v]}</option>)}
          </select>
        </label>
        {(day || outcome || page) && (
          <button type="button" className="link-btn" onClick={() => { setDay(null); setOutcome(''); setPage(''); }}>
            {day ? t.dayChip(day.slice(5)) : ''}{t.clearFilters}
          </button>
        )}
      </div>

      {error && <p className="alert" role="alert">{error}</p>}
      {!stats ? (
        <p className="hint">{t.loading}</p>
      ) : (
        <div className={`stack results ${loading ? 'updating' : ''}`} aria-busy={loading}>
          <div className="tiles">
            {([
              [t.tiles.chats, String(total), '', String(totalBefore), change(total, totalBefore)],
              [t.tiles.pipOnly, pct(stats.botOnly, total), 'bot', pct(before!.botOnly, totalBefore), ''],
              [t.tiles.handed, String(stats.handedOff), 'handed', String(before!.handedOff), change(stats.handedOff, before!.handedOff)],
              [t.tiles.firstReply, mins(stats.medianFirstReplyMinutes), null, mins(before!.medianFirstReplyMinutes), ''],
              [t.tiles.resolve, mins(stats.medianResolutionMinutes), 'resolved', mins(before!.medianResolutionMinutes), ''],
              [t.tiles.helpful, `${stats.feedback.up} / ${stats.feedback.down}`, null, `${before!.feedback.up} / ${before!.feedback.down}`, ''],
            ] as const).map(([label, value, filter, valueBefore, changed]) => {
              const content = <><span>{label}</span><b><CountUp value={value} /></b><small>{changed && <strong>{changed}</strong>} {t.before(valueBefore)}</small></>;
              if (filter === null) return <div key={label} className="tile">{content}</div>;
              const on = filter !== '' && outcome === filter;
              return (
                <button key={label} type="button" className={`tile tile-btn ${on ? 'on' : ''}`} aria-pressed={on}
                  title={filter ? t.showOnly(label) : t.showAll} onClick={() => setOutcome(on ? '' : filter)}>
                  {content}
                </button>
              );
            })}
          </div>
          <p className="hint">{t.compared(day ? 1 : range)}</p>

          <div className="charts">
            <section className="card stack chart-wide">
              <h2>{t.chatsPerDay}</h2>
              <p className="legend"><i className="dot" /> {t.legendPip} <i className="dot person" /> {t.legendPerson}</p>
              <DayChart days={stats.chatsPerDay} picked={day} onPick={(date) => setDay(day === date ? null : date)} />
            </section>

            <section className="card stack">
              <h2>{t.outcomesTitle}</h2>
              <HBars label={t.outcomesTitle} items={[
                { label: t.barPip, value: stats.outcomes.bot, color: 'var(--accent)', active: outcome === 'bot', onClick: () => setOutcome(outcome === 'bot' ? '' : 'bot') },
                { label: t.barWaiting, value: stats.outcomes.waiting, color: 'var(--danger)', onClick: () => navigate('/leads?status=waiting_human') },
                { label: t.barTeam, value: stats.outcomes.team, color: 'var(--ink)', onClick: () => navigate('/leads?status=human') },
                { label: t.barResolved, value: stats.outcomes.resolved, color: 'var(--meadow)', active: outcome === 'resolved', onClick: () => setOutcome(outcome === 'resolved' ? '' : 'resolved') },
              ]} />
            </section>

            <section className="card stack">
              <h2>{t.helpfulTitle}</h2>
              <HBars label={t.feedback} items={[
                { label: t.helpful(pct(stats.feedback.up, votes)), value: stats.feedback.up, color: 'var(--meadow)' },
                { label: t.notHelpful(pct(stats.feedback.down, votes)), value: stats.feedback.down, color: 'var(--danger)' },
              ]} />
            </section>

            <section className="card stack chart-wide">
              <h2>{t.topQuestions}</h2>
              <p className="hint">{t.topQuestionsHint}</p>
              <HBars label={t.topQuestions} items={stats.topQuestions.map((q) => ({ label: q.question, value: q.chats }))} />
            </section>

            <section className="card stack chart-wide">
              <h2>{t.topSections}</h2>
              <HBars label={t.guideSections} items={stats.topSections.map((s) => ({ label: (lang === 'zh' && ZH_TITLES.get(s.url.split('#')[1] ?? '')) || s.title, value: s.count, href: s.url }))} />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
