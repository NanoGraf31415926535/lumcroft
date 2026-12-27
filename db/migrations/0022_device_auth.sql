-- Sign in from the Lumcroft terminal app.
--
-- The terminal asks for a short code, the reader approves it on the website
-- while signed in, and the terminal collects a session token. The device code
-- is a high entropy secret and only its SHA-256 hash is kept. The short user
-- code is stored hashed too, because it only has to be found for ten minutes
-- and never needs to be read back from the database.

create table if not exists auth_device_codes (
    device_code_hash text primary key,
    user_code_hash text not null,
    user_id text references pagefold_users (id) on delete cascade,
    client text not null default '',
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    approved_at timestamptz,
    used_at timestamptz,
    failed_attempts integer not null default 0
);

create index if not exists auth_device_codes_user
    on auth_device_codes (user_code_hash)
    where used_at is null;

create index if not exists auth_device_codes_expires
    on auth_device_codes (expires_at);
