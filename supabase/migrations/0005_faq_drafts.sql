-- FAQ drafts: AI writes them, the team publishes them.
-- This only adds columns. Nothing saved is changed or removed, and answers that already exist stay published.
alter table public.faq_entries
  -- draft = waiting for the team, published = on the website and used by Pip, dismissed = deleted and never suggested again
  add column if not exists status text not null default 'published' check (status in ('draft', 'published', 'dismissed')),
  -- how many different chats asked this in the last 90 days
  add column if not exists asked_count integer not null default 0,
  add column if not exists question_zh text,
  add column if not exists answer_zh text,
  -- the guide page the answer came from, for example /guide/player-guide#rebirth
  add column if not exists source_url text;
