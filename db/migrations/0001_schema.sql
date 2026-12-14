-- Pagefold shelf schema for Neon Postgres.
--
-- One owner per row. The owner is the Clerk user id, a text such as
-- user_2abcDEF. Every table below carries that id, and no row can be written
-- without one. The row level security policies are in 0002_rls.sql.
--
-- The shape follows the shelf document of crates/pagefold-shelf: books,
-- collections, positions, highlights, notes, bookmarks, ratings, reading
-- sessions, saved pages and settings. The document is built and written by the
-- functions in 0003_shelf.sql, so both the Rust app and the web service use
-- one set of queries.
--
-- Run from a clean database with `npm run migrate` in apps/worker.
-- Every statement can run again without harm.

-- The owner root. A row is made the first time a signed in user calls the
-- service. Clerk owns the password, the email and the sign in itself, so this
-- table holds no secret.
create table if not exists pagefold_users (
    id text primary key,
    email text,
    created_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now()
);

-- The shelf document version of one user. It follows pagefold-shelf
-- SCHEMA_VERSION, so a shelf written by the desktop app reads the same way.
create table if not exists pagefold_shelf_state (
    user_id text primary key references pagefold_users (id) on delete cascade,
    version integer not null default 3,
    updated_at timestamptz not null default now()
);

create table if not exists pagefold_books (
    user_id text not null references pagefold_users (id) on delete cascade,
    id text not null,
    title text not null,
    author text,
    format text not null default '',
    location text not null default '',
    source text not null default 'local_file',
    added_at bigint not null default 0,
    last_read bigint,
    cover_path text,
    collections text[] not null default '{}',
    from_store jsonb,
    updated_at timestamptz not null default now(),
    primary key (user_id, id)
);

create table if not exists pagefold_collections (
    user_id text not null references pagefold_users (id) on delete cascade,
    id text not null,
    name text not null,
    sort_order integer not null default 0,
    updated_at timestamptz not null default now(),
    primary key (user_id, id)
);

-- The book id is a foreign key to the book of the same owner, so a mark can
-- never point at another person's book, even by accident.
create table if not exists pagefold_positions (
    user_id text not null,
    book_id text not null,
    chapter integer not null default 0,
    block integer not null default 0,
    percent real not null default 0,
    updated_at bigint not null default 0,
    primary key (user_id, book_id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

create table if not exists pagefold_highlights (
    user_id text not null,
    id text not null,
    book_id text not null,
    chapter integer not null default 0,
    block integer not null default 0,
    text text not null default '',
    colour text not null default 'yellow',
    created_at bigint not null default 0,
    primary key (user_id, id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

create table if not exists pagefold_notes (
    user_id text not null,
    id text not null,
    book_id text not null,
    chapter integer not null default 0,
    block integer not null default 0,
    text text not null default '',
    highlight_id text,
    created_at bigint not null default 0,
    primary key (user_id, id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

create table if not exists pagefold_bookmarks (
    user_id text not null,
    id text not null,
    book_id text not null,
    chapter integer not null default 0,
    block integer not null default 0,
    label text not null default '',
    primary key (user_id, id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

create table if not exists pagefold_ratings (
    user_id text not null,
    book_id text not null,
    stars real not null default 0,
    note text not null default '',
    updated_at bigint not null default 0,
    primary key (user_id, book_id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

create table if not exists pagefold_reading_sessions (
    user_id text not null,
    id text not null,
    book_id text not null,
    started_at bigint not null default 0,
    ended_at bigint not null default 0,
    pages integer not null default 0,
    words integer not null default 0,
    primary key (user_id, id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

create table if not exists pagefold_saved_pages (
    user_id text not null references pagefold_users (id) on delete cascade,
    id text not null,
    url text not null default '',
    title text not null default '',
    blocks jsonb not null default '[]'::jsonb,
    chapters jsonb not null default '[]'::jsonb,
    saved_at bigint not null default 0,
    next_url text,
    primary key (user_id, id)
);

create table if not exists pagefold_settings (
    user_id text primary key references pagefold_users (id) on delete cascade,
    theme text not null default 'paper',
    font text not null default 'serif',
    size real not null default 18,
    line_height real not null default 1.5,
    margin real not null default 1,
    layout text not null default 'single',
    extra jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_highlights_book on pagefold_highlights (user_id, book_id);
create index if not exists pagefold_notes_book on pagefold_notes (user_id, book_id);
create index if not exists pagefold_bookmarks_book on pagefold_bookmarks (user_id, book_id);
create index if not exists pagefold_sessions_book on pagefold_reading_sessions (user_id, book_id);
create index if not exists pagefold_books_title on pagefold_books (user_id, title);
