-- The two small tables of the AI helper.
--
-- `ai_use` counts the questions of one visitor, so the service can answer
-- "you have asked a lot in a short time" instead of paying for the same
-- enthusiasm. `ai_cache` keeps one answer for one chapter of one book, so a
-- second visit to the chapter costs nothing.
--
-- Neither table belongs to an account, so neither one is in the row level
-- security loop of 0002_rls.sql: the Worker writes them with no claims, which
-- that loop would refuse.

create table if not exists ai_use (
  bucket text not null,
  window_start bigint not null,
  used integer not null default 0,
  primary key (bucket, window_start)
);

create index if not exists ai_use_window on ai_use (window_start);

create table if not exists ai_cache (
  key text primary key,
  answer text not null,
  made_at timestamptz not null default now()
);

create index if not exists ai_cache_made on ai_cache (made_at);
