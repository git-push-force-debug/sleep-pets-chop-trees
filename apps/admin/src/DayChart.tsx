// The "Chats per day" chart on the Analytics page: one bar per day, split into Pip only and handed to a person.
import { useState } from 'react';
import { useLang } from './i18n.tsx';

export interface Day { date: string; count: number; handed: number }

/** Even steps for the number lines: 0, 5, 10, 15 and never 0, 4.3, 8.6. */
export function numberLines(highest: number): number[] {
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => highest / s <= 4) ?? Math.ceil(highest / 4);
  const lines = [0];
  while (lines.at(-1)! < highest) lines.push(lines.at(-1)! + step);
  return lines.length > 1 ? lines : [0, 1];
}

export function DayChart({ days, picked, onPick }: { days: Day[]; picked: string | null; onPick: (date: string) => void }) {
  const [shown, setShown] = useState<number | null>(null); // the day under the mouse or the keyboard focus
  const { t, locale } = useLang();
  const lines = numberLines(Math.max(0, ...days.map((d) => d.count)));
  const top = lines.at(-1)!;
  const labelEvery = Math.ceil(days.length / 4); // more dates would overlap on a phone
  const format = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00`).toLocaleDateString(locale, options);
  const tip = shown === null ? undefined : days[shown];

  return (
    <div className="day-chart">
      <div className="day-numbers" aria-hidden="true">
        {lines.map((n) => <small key={n} style={{ bottom: `${(n / top) * 100}%` }}>{n}</small>)}
      </div>
      <div className="day-scroll">
        <div className="day-plot" style={{ minWidth: days.length * 8 }} onMouseLeave={() => setShown(null)}>
          <div className="day-lines" aria-hidden="true">{lines.map((n) => <i key={n} style={{ bottom: `${(n / top) * 100}%` }} />)}</div>
          {days.map((d, i) => (
            <button key={d.date} type="button" className={`day ${picked === d.date ? 'on' : ''}`} aria-pressed={picked === d.date}
              aria-label={t.dayAria(d.date, d.count, d.handed)} onClick={() => onPick(d.date)}
              onMouseEnter={() => setShown(i)} onFocus={() => setShown(i)} onBlur={() => setShown(null)}>
              {d.count > 0 && (
                <span className="day-bar" style={{ height: `${(d.count / top) * 100}%` }}>
                  {d.handed > 0 && <span className="person" style={{ flexGrow: d.handed }} />}
                  {d.count > d.handed && <span style={{ flexGrow: d.count - d.handed }} />}
                </span>
              )}
              {(days.length - 1 - i) % labelEvery === 0 && <small>{format(d.date, { month: 'short', day: 'numeric' })}</small>}
            </button>
          ))}
          {tip && shown !== null && (
            <div className={`day-tip ${shown >= days.length / 2 ? 'left' : ''}`} style={{ left: `${((shown + 0.5) / days.length) * 100}%` }} aria-hidden="true">
              <b>{format(tip.date, { weekday: 'short', month: 'short', day: 'numeric' })}</b>
              <span>{t.tiles.chats}<b>{tip.count}</b></span>
              <span><i className="dot" />{t.legendPip}<b>{tip.count - tip.handed}</b></span>
              <span><i className="dot person" />{t.legendPerson}<b>{tip.handed}</b></span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
