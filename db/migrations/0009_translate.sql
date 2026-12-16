-- The translation cache and the edition-count cache of the Worker.
--
-- Book translation calls the free Google endpoint from the Worker only. Every
-- translated paragraph is kept once, under a SHA-256 hash of its source text,
-- its source language and its target language. The edition cache keeps the
-- Open Library language count for one work, so a second look costs nothing.
--
-- Neither table belongs to an account: both are public caches that the Worker
-- reads and writes with no claims. The per-visitor limit reuses `ai_use` from
-- 0004_ai.sql with a `translate:` or `editions:` bucket prefix.

create table if not exists translations (
    hash text primary key,
    source text not null,
    source_lang text not null,
    target_lang text not null,
    translated text not null,
    detected text not null default '',
    made_at timestamptz not null default now()
);

create index if not exists translations_made on translations (made_at);

create table if not exists edition_counts (
    hash text primary key,
    title text not null,
    author text not null,
    languages integer not null default 0,
    editions integer not null default 0,
    work_key text,
    made_at timestamptz not null default now()
);
