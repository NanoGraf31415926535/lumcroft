-- Reading stats: one daily row per account.
--
-- The row keeps the local day of the reader, the whole seconds the reader
-- window was open and focused, the pages turned and the books finished. The
-- service adds to the row with an upsert, so no history is lost when two
-- sessions happen on the same day.

create table if not exists pagefold_reading_stats (
    user_id text not null references pagefold_users (id) on delete cascade,
    day date not null,
    seconds integer not null default 0 check (seconds >= 0),
    pages integer not null default 0 check (pages >= 0),
    books_finished integer not null default 0 check (books_finished >= 0),
    updated_at timestamptz not null default now(),
    primary key (user_id, day)
);

alter table pagefold_reading_stats enable row level security;
alter table pagefold_reading_stats force row level security;

drop policy if exists pagefold_reading_stats_owner on pagefold_reading_stats;
create policy pagefold_reading_stats_owner on pagefold_reading_stats
    for all using (user_id = auth.user_id()) with check (user_id = auth.user_id());
