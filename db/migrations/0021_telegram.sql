-- The Telegram mini app: linked Telegram accounts and one-time link codes.
--
-- One Telegram user is linked to one Lumcroft account, and one Lumcroft account
-- holds at most one Telegram link. A link code is shown once on the website
-- settings page, kept here as a SHA-256 hash, expires after ten minutes and
-- works once. The Worker reaches these tables with its own database
-- connection; a browser never does. Each table has row level security on and
-- one permissive service policy, the same guard shape as the other shared
-- service tables.

create table if not exists pagefold_telegram_links (
    telegram_user_id text primary key,
    user_id text not null unique references pagefold_users (id) on delete cascade,
    telegram_username text,
    telegram_name text,
    linked_at timestamptz not null default now(),
    last_used_at timestamptz
);

create table if not exists pagefold_telegram_link_codes (
    code_hash text primary key,
    user_id text not null references pagefold_users (id) on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz
);

create index if not exists pagefold_telegram_link_codes_user
    on pagefold_telegram_link_codes (user_id, created_at);

alter table pagefold_telegram_links enable row level security;
drop policy if exists pagefold_telegram_links_service on pagefold_telegram_links;
create policy pagefold_telegram_links_service on pagefold_telegram_links
    for all using (true) with check (true);

alter table pagefold_telegram_link_codes enable row level security;
drop policy if exists pagefold_telegram_link_codes_service on pagefold_telegram_link_codes;
create policy pagefold_telegram_link_codes_service on pagefold_telegram_link_codes
    for all using (true) with check (true);
