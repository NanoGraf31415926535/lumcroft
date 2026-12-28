-- P4 Reading AI with citations.
--
-- One cached answer for one edition, one question and one exact set of
-- selected passages. The cache holds no account data and no full book text:
-- the answer and its validated short quotations only. Like `ai_cache`, the
-- table is not owned by an account, so the Worker reads and writes it with no
-- claims. No new SQL function is defined here.

create table if not exists ai_ask_cache (
    key text primary key,
    answer jsonb not null,
    made_at timestamptz not null default now()
);

create index if not exists ai_ask_cache_made
    on ai_ask_cache (made_at);
