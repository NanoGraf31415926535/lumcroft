-- Pagefold accounts and sessions.
--
-- Own sign in: an email, a password hashed with PBKDF2, and a session token
-- whose hash alone is kept. These tables are reached by the Worker only, with
-- the database connection. They carry no row level security on purpose: a
-- visitor who is not signed in yet must be able to create an account and to
-- sign in, and the Worker never hands these rows to a browser.

-- The secret of one account. The user row itself is in pagefold_users.
create table if not exists auth_credentials (
    user_id text primary key references pagefold_users (id) on delete cascade,
    email text not null unique,
    password_hash text not null,
    salt text not null,
    iterations integer not null default 210000,
    created_at timestamptz not null default now()
);

-- One sign in. The token is never kept: only its SHA-256 hash.
create table if not exists auth_sessions (
    token_hash text primary key,
    user_id text not null references pagefold_users (id) on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null
);

create index if not exists auth_sessions_user on auth_sessions (user_id);

-- The emailed login code: six digits, ten minutes, one use, stored hashed.
create table if not exists auth_codes (
    email text not null,
    code_hash text not null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz
);

create index if not exists auth_codes_email on auth_codes (email, expires_at);

-- The counters of the sign in limits, one row per bucket and window.
create table if not exists auth_tries (
    bucket text not null,
    window_start bigint not null,
    used integer not null default 0,
    primary key (bucket, window_start)
);
