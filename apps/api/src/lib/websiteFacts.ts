// Collects what Ask AI may know about the website, as plain text. Our code counts every number here; the AI only explains them.
import { ticketLabel } from '../../../../packages/shared/src/api.ts';
import type { Deps } from '../app.ts';
import { smartOptions, topQuestions } from './questions.ts';
import { computeStats, previousRange, type StatsRange } from './stats.ts';
import type { MessageRow, SessionRow } from './store.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = 90; // shortcut: facts cover the last 90 days, load more when people ask about older chats
const NEWEST = 100; // how many questions and leads are listed one by one
const STATUS = { bot: 'Pip only', waiting_human: 'waiting for a person', human: 'with the team', resolved: 'resolved' };

/** The short code the admin shows for a chat, such as #3F9A. */
const chatCode = (id: string) => `#${id.slice(0, 4).toUpperCase()}`;
const short = (text: string, length = 200) => text.replace(/\s+/g, ' ').slice(0, length);
const list = (lines: string[]) => lines.join('\n') || '(none)';

/**
 * Player emails never go to the AI: each one becomes a code such as [email-3].
 * `show` puts the real emails back before the answer reaches the admin.
 */
export function createEmailMask() {
  const codes = new Map<string, string>();
  return {
    hide: (text: string) =>
      text.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, (email) => {
        const key = email.toLowerCase();
        if (!codes.has(key)) codes.set(key, `[email-${codes.size + 1}]`);
        return codes.get(key)!;
      }),
    show: (text: string) => {
      const emails = new Map([...codes].map(([email, code]) => [code, email]));
      return text.replace(/\[?(email-\d+)\]?/g, (found, code) => emails.get(`[${code}]`) ?? found);
    },
  };
}

function numbers(name: string, sessions: SessionRow[], messages: MessageRow[], range: StatsRange): string {
  const inRange = sessions.filter((s) => s.created_at >= range.from && s.created_at < range.to);
  const ids = new Set(inRange.map((s) => s.id));
  const stats = computeStats(inRange, messages.filter((m) => ids.has(m.session_id)), range);
  return `${name}: ${inRange.length} chats, ${stats.botOnly} answered by Pip only, ${stats.handedOff} handed to a person `
    + `(${stats.outcomes.waiting} still waiting, ${stats.outcomes.team} with the team), ${stats.outcomes.resolved} resolved, `
    + `median first reply ${stats.medianFirstReplyMinutes ?? 'unknown'} minutes, median time to resolve ${stats.medianResolutionMinutes ?? 'unknown'} minutes, `
    + `${stats.feedback.up} helpful votes, ${stats.feedback.down} not helpful votes`;
}

/**
 * Returns the facts, and the full id behind each chat code so the answer can link to it.
 * `question` can name a chat (#3F9A) or a ticket (#10009): those chats are added in full.
 */
export async function websiteFacts(deps: Deps, question: string, offset: number, now = new Date()): Promise<{ facts: string; chatIds: Map<string, string> }> {
  const local = (iso: string) => new Date(new Date(iso).getTime() - offset * 60_000).toISOString().slice(0, 16).replace('T', ' ');
  const today = local(now.toISOString()).slice(0, 10);
  const startOfToday = new Date(`${today}T00:00:00Z`).getTime() + offset * 60_000;
  const lastDays = (days: number): StatsRange => ({ from: new Date(startOfToday - (days - 1) * DAY_MS).toISOString(), to: now.toISOString(), offset });

  const all = lastDays(DAYS);
  const [{ sessions, messages }, leads, gaps, faq, team, settings] = await Promise.all([
    deps.store.statsData(all.from, all.to),
    deps.store.listLeads(NEWEST),
    deps.store.listGaps(),
    deps.store.listFaq(),
    deps.store.listAgents(),
    deps.store.getSettings(),
  ]);
  const stats = computeStats(sessions, messages, all);
  const questions = messages.filter((m) => m.role === 'user');
  const yesterday: StatsRange = { from: new Date(startOfToday - DAY_MS).toISOString(), to: new Date(startOfToday).toISOString(), offset };
  const asked30 = messages.filter((m) => m.created_at >= lastDays(30).from);

  const named = new Set((question.match(/#?\b[0-9a-f]{4,5}\b/gi) ?? []).map((code) => `#${code.replace('#', '').toUpperCase()}`));
  const namedChats = sessions.filter((s) => named.has(chatCode(s.id)) || named.has(ticketLabel(s.chatwoot_display_id))).slice(0, 3);
  const WHO = { user: 'Player', bot: 'Pip', agent: 'Team', system: 'Note' };

  const facts = `TODAY: ${today} (${now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}), time now ${local(now.toISOString()).slice(11)}. All times below are in the admin's own time zone.

NUMBERS (already counted, the same as the Analytics page)
${[
    numbers('Today', sessions, messages, lastDays(1)),
    numbers('Yesterday', sessions, messages, yesterday),
    numbers('Last 7 days, today included', sessions, messages, lastDays(7)),
    numbers('The 7 days before that', sessions, messages, previousRange(lastDays(7))),
    numbers('Last 30 days, today included', sessions, messages, lastDays(30)),
    numbers('The 30 days before that', sessions, messages, previousRange(lastDays(30))),
    numbers(`Last ${DAYS} days, today included (the oldest data you have)`, sessions, messages, all),
  ].join('\n')}

CHATS PER DAY (days that are not listed had 0 chats)
${list(stats.chatsPerDay.filter((d) => d.count).map((d) => `${d.date}: ${d.count} chats, ${d.handed} handed to a person`))}

MOST ASKED QUESTIONS, LAST 30 DAYS (number of different chats)
${list(topQuestions(asked30, 15).map((q) => `${q.chats} × ${short(q.question)}`))}

MOST ASKED QUESTIONS, LAST ${DAYS} DAYS (number of different chats)
${list(topQuestions(messages, 15).map((q) => `${q.chats} × ${short(q.question)}`))}

MOST USED GUIDE SECTIONS, LAST ${DAYS} DAYS
${list(stats.topSections.map((s) => `${s.count} × ${s.title}`))}

NEWEST ${NEWEST} PLAYER MESSAGES, newest first (there were ${questions.length} in the last ${DAYS} days)
time | chat | message
${list(questions.slice(-NEWEST).reverse().map((m) => `${local(m.created_at)} | ${chatCode(m.session_id)} | ${short(m.content)}`))}

LEADS, newest first (a lead is a player who asked for a person; up to ${NEWEST} are listed)
date | Roblox name | email | ticket | chat | status | asked from
${list(leads.map((s) => `${local(s.handoff_at!)} | ${s.roblox_username || 'not given'} | ${s.email || 'not given'} | ${ticketLabel(s.chatwoot_display_id) || 'none'} | ${chatCode(s.id)} | ${STATUS[s.status]} | ${s.page_url ?? '/'}`))}

UNANSWERED QUESTIONS (Pip could not find these in the guide; shown on the Knowledge page), ${gaps.length} open
${list(gaps.slice(0, 50).map((g) => `${local(g.created_at)} | ${short(g.question)}`))}

FAQ (published answers are on the website and used by Pip; drafts wait for the team on the FAQ page)
${list(faq.filter((f) => f.status !== 'dismissed').map((f) => `${f.status} | asked in ${f.asked_count} chats | Q: ${short(f.question)} A: ${short(f.answer, 400) || 'needs an answer'}`))}

TEAM
${list(team.map((a) => `${a.display_name} (${a.role}), ${a.email ?? 'no email'}`))}

SETTINGS
Pip answers players: ${settings.botEnabled ? 'on' : 'off'}. Voice: ${settings.voiceMode ?? 'free'}. Support hours: ${settings.supportHours}. Greeting: ${settings.greeting}. Starter questions: ${settings.starterQuestions.join(' / ')}. Offline message: ${settings.offlineMessage}. Evidence threshold: ${settings.evidenceThreshold}.
${namedChats.map((s) => `
FULL CHAT ${chatCode(s.id)}${s.chatwoot_display_id ? ` (ticket ${ticketLabel(s.chatwoot_display_id)})` : ''}, started ${local(s.created_at)}, ${STATUS[s.status]}, Roblox name ${s.roblox_username || 'not given'}, email ${s.email || 'not given'}
${messages.filter((m) => m.session_id === s.id).map((m) => `${local(m.created_at)} ${WHO[m.role]}${m.agent_name ? ` (${m.agent_name})` : ''}: ${short(m.content, 600)}${smartOptions(m.reply) ? ' [asked back]' : ''}`).join('\n')}`).join('\n')}`;
  return { facts, chatIds: new Map([...leads, ...sessions].map((s) => [chatCode(s.id), s.id])) };
}
