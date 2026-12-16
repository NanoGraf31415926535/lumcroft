-- The book page caches: an Open Library description and reader talk.
--
-- Both are public caches of the Worker, not account data. A book description
-- is fetched once from Open Library and kept. Reader talk is kept per book and
-- language for seven days, so a page does not ask Reddit again on every visit.
-- The per-visitor limit reuses `ai_use` with an `about:` or `talk:` prefix.

create table if not exists book_about (
    hash text primary key,
    title text not null,
    author text not null,
    work_key text,
    description text,
    made_at timestamptz not null default now()
);

create index if not exists book_about_made on book_about (made_at);

create table if not exists reader_talk (
    hash text primary key,
    title text not null,
    author text not null,
    lang text not null,
    source text not null default 'none',
    posts jsonb not null default '[]'::jsonb,
    translated boolean not null default false,
    made_at timestamptz not null default now()
);

create index if not exists reader_talk_made on reader_talk (made_at);
