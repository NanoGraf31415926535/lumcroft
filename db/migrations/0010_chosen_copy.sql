-- A shelf keeps the language and work id of a book, and the chosen copy of
-- each work. A work can have a store edition, an uploaded file or a translated
-- view; one of them is the reader's choice and wins on every open.
--
-- The shelf document functions are replaced, so a database that already ran
-- 0006_highlight_ranges.sql gets the new fields too.

alter table pagefold_books add column if not exists language text;
alter table pagefold_books add column if not exists work_id text;

create table if not exists pagefold_chosen_copies (
    user_id text not null references pagefold_users (id) on delete cascade,
    work_id text not null,
    book_id text not null,
    language text,
    updated_at bigint not null default 0,
    primary key (user_id, work_id),
    foreign key (user_id, book_id) references pagefold_books (user_id, id) on delete cascade
);

alter table pagefold_chosen_copies enable row level security;
alter table pagefold_chosen_copies force row level security;
drop policy if exists pagefold_chosen_copies_owner on pagefold_chosen_copies;
create policy pagefold_chosen_copies_owner on pagefold_chosen_copies
    for all using (user_id = auth.user_id()) with check (user_id = auth.user_id());

-- Reader highlights keep their character range in the chapter.
--
-- A highlight or a note names the chapter and the characters that were marked,
-- so the reader can find the place again after a font size or a theme changes.
-- The older `block` column stays for the terminal reader.
--
-- The shelf document functions are replaced, not changed in place, so a
-- database that already ran the first migration gets the new fields too.

alter table pagefold_highlights add column if not exists start_char integer not null default 0;
alter table pagefold_highlights add column if not exists end_char integer not null default 0;
alter table pagefold_notes add column if not exists start_char integer not null default 0;
alter table pagefold_notes add column if not exists end_char integer not null default 0;

-- The settings a new shelf starts with. These are the defaults of
-- pagefold_shelf::Settings, with the same numbers.
create or replace function pagefold_settings_default() returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'theme', 'paper',
        'font', 'serif',
        'size', 18,
        'line_height', 1.5,
        'margin', 1,
        'layout', 'single',
        'extra', '{}'::jsonb
    )
$$;

-- One book as the shelf document holds it.
create or replace function pagefold_book_json(b pagefold_books) returns jsonb
language sql
stable
as $$
    select jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'author', b.author,
        'format', b.format,
        'location', b.location,
        'source', b.source,
        'added_at', b.added_at,
        'last_read', b.last_read,
        'cover_path', b.cover_path,
        'collections', to_jsonb(b.collections),
        'from_store', b.from_store,
        'language', b.language,
        'work_id', b.work_id
    )
$$;

-- The whole shelf of the signed in user.
--
-- Without claims, or before the first write, this is an empty shelf with the
-- default settings, never an error.
create or replace function pagefold_shelf_document() returns jsonb
language sql
stable
as $$
    select jsonb_build_object(
        'schema_version', coalesce(
            (select s.version from pagefold_shelf_state s where s.user_id = auth.user_id()),
            3
        ),
        'books', coalesce(
            (select jsonb_agg(pagefold_book_json(b) order by b.id)
             from pagefold_books b where b.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'collections', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'id', c.id,
                    'name', c.name,
                    'order', c.sort_order
                ) order by c.sort_order, c.id)
             from pagefold_collections c where c.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'positions', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'book', p.book_id,
                    'chapter', p.chapter,
                    'block', p.block,
                    'percent', p.percent,
                    'updated_at', p.updated_at
                ) order by p.book_id)
             from pagefold_positions p where p.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'highlights', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'id', h.id,
                    'book', h.book_id,
                    'chapter', h.chapter,
                    'block', h.block,
                    'start', h.start_char,
                    'end', h.end_char,
                    'text', h.text,
                    'colour', h.colour,
                    'created_at', h.created_at
                ) order by h.book_id, h.chapter, h.block, h.id)
             from pagefold_highlights h where h.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'notes', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'id', n.id,
                    'book', n.book_id,
                    'chapter', n.chapter,
                    'block', n.block,
                    'start', n.start_char,
                    'end', n.end_char,
                    'text', n.text,
                    'highlight', n.highlight_id,
                    'created_at', n.created_at
                ) order by n.book_id, n.chapter, n.block, n.id)
             from pagefold_notes n where n.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'bookmarks', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'id', m.id,
                    'book', m.book_id,
                    'chapter', m.chapter,
                    'block', m.block,
                    'label', m.label
                ) order by m.book_id, m.chapter, m.block, m.id)
             from pagefold_bookmarks m where m.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'ratings', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'book', r.book_id,
                    'stars', r.stars,
                    'note', r.note,
                    'updated_at', r.updated_at
                ) order by r.book_id)
             from pagefold_ratings r where r.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'settings', coalesce(
            (select jsonb_build_object(
                    'theme', t.theme,
                    'font', t.font,
                    'size', t.size,
                    'line_height', t.line_height,
                    'margin', t.margin,
                    'layout', t.layout,
                    'extra', t.extra
                )
             from pagefold_settings t where t.user_id = auth.user_id()),
            pagefold_settings_default()
        ),
        'saved_pages', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'id', g.id,
                    'url', g.url,
                    'title', g.title,
                    'blocks', g.blocks,
                    'chapters', g.chapters,
                    'saved_at', g.saved_at,
                    'next', g.next_url
                ) order by g.saved_at, g.id)
             from pagefold_saved_pages g where g.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'chosen_copies', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'work', c.work_id,
                    'book', c.book_id,
                    'language', c.language,
                    'updated_at', c.updated_at
                ) order by c.work_id)
             from pagefold_chosen_copies c where c.user_id = auth.user_id()),
            '[]'::jsonb
        ),
        'sessions', coalesce(
            (select jsonb_agg(jsonb_build_object(
                    'id', s.id,
                    'book', s.book_id,
                    'start', s.started_at,
                    'end', s.ended_at,
                    'pages', s.pages,
                    'words', s.words
                ) order by s.started_at, s.id)
             from pagefold_reading_sessions s where s.user_id = auth.user_id()),
            '[]'::jsonb
        )
    )
$$;

-- Make the owner row of the signed in user, and say who it is.
create or replace function pagefold_user_ensure() returns jsonb
language plpgsql
as $$
declare
    owner text := auth.user_id();
    found pagefold_users;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    insert into pagefold_users (id) values (owner)
        on conflict (id) do update set last_seen_at = now()
        returning * into found;
    return jsonb_build_object(
        'id', found.id,
        'created_at', found.created_at,
        'last_seen_at', found.last_seen_at
    );
end
$$;

-- Replace the whole shelf of the signed in user with `doc`.
--
-- One transaction. A book that is gone takes its marks, bookmarks, notes,
-- ratings and reading sessions with it, through the foreign keys. A row in
-- `doc` that names another user is refused by the row level security check.
create or replace function pagefold_shelf_replace(doc jsonb) returns jsonb
language plpgsql
as $$
declare
    owner text := auth.user_id();
    books integer;
    collections integer;
    positions integer;
    highlights integer;
    notes integer;
    bookmarks integer;
    ratings integer;
    sessions integer;
    pages integer;
    chosen_copies integer;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if doc is null or jsonb_typeof(doc) <> 'object' then
        raise exception 'the shelf must be a JSON object' using errcode = '22023';
    end if;

    insert into pagefold_users (id) values (owner)
        on conflict (id) do update set last_seen_at = now();

    -- Children go with the books, and settings are replaced further down.
    delete from pagefold_books where user_id = owner;
    delete from pagefold_collections where user_id = owner;
    delete from pagefold_saved_pages where user_id = owner;
    delete from pagefold_settings where user_id = owner;

    insert into pagefold_books (
        user_id, id, title, author, format, location, source, added_at,
        last_read, cover_path, collections, from_store, language, work_id
    )
    select owner, x.id, coalesce(x.title, ''), x.author, coalesce(x.format, ''),
           coalesce(x.location, ''), coalesce(x.source, 'local_file'),
           coalesce(x.added_at, 0), x.last_read, x.cover_path,
           coalesce(x.collections, '{}'::text[]), x.from_store, x.language, x.work_id
    from jsonb_to_recordset(coalesce(doc -> 'books', '[]'::jsonb)) as x(
        id text, title text, author text, format text, location text, source text,
        added_at bigint, last_read bigint, cover_path text, collections text[],
        from_store jsonb, language text, work_id text
    )
    where x.id is not null and x.id <> '';
    get diagnostics books = row_count;

    insert into pagefold_collections (user_id, id, name, sort_order)
    select owner, x.id, coalesce(x.name, ''), coalesce(x.order, 0)
    from jsonb_to_recordset(coalesce(doc -> 'collections', '[]'::jsonb)) as x(
        id text, name text, "order" integer
    )
    where x.id is not null and x.id <> '';
    get diagnostics collections = row_count;

    insert into pagefold_positions (user_id, book_id, chapter, block, percent, updated_at)
    select owner, x.book, coalesce(x.chapter, 0), coalesce(x.block, 0),
           coalesce(x.percent, 0), coalesce(x.updated_at, 0)
    from jsonb_to_recordset(coalesce(doc -> 'positions', '[]'::jsonb)) as x(
        book text, chapter integer, block integer, percent real, updated_at bigint
    )
    where x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics positions = row_count;

    insert into pagefold_highlights (
        user_id, id, book_id, chapter, block, start_char, end_char, text, colour, created_at
    )
    select owner, x.id, x.book, coalesce(x.chapter, 0), coalesce(x.block, 0),
           coalesce(x.start, 0), coalesce(x."end", 0),
           coalesce(x.text, ''), coalesce(x.colour, 'yellow'), coalesce(x.created_at, 0)
    from jsonb_to_recordset(coalesce(doc -> 'highlights', '[]'::jsonb)) as x(
        id text, book text, chapter integer, block integer, start integer, "end" integer,
        text text, colour text, created_at bigint
    )
    where x.id is not null and x.id <> ''
      and x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics highlights = row_count;

    insert into pagefold_notes (
        user_id, id, book_id, chapter, block, start_char, end_char, text, highlight_id, created_at
    )
    select owner, x.id, x.book, coalesce(x.chapter, 0), coalesce(x.block, 0),
           coalesce(x.start, 0), coalesce(x."end", 0),
           coalesce(x.text, ''), x.highlight, coalesce(x.created_at, 0)
    from jsonb_to_recordset(coalesce(doc -> 'notes', '[]'::jsonb)) as x(
        id text, book text, chapter integer, block integer, start integer, "end" integer,
        text text, highlight text, created_at bigint
    )
    where x.id is not null and x.id <> ''
      and x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics notes = row_count;

    insert into pagefold_bookmarks (user_id, id, book_id, chapter, block, label)
    select owner, x.id, x.book, coalesce(x.chapter, 0), coalesce(x.block, 0),
           coalesce(x.label, '')
    from jsonb_to_recordset(coalesce(doc -> 'bookmarks', '[]'::jsonb)) as x(
        id text, book text, chapter integer, block integer, label text
    )
    where x.id is not null and x.id <> ''
      and x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics bookmarks = row_count;

    insert into pagefold_ratings (user_id, book_id, stars, note, updated_at)
    select owner, x.book, coalesce(x.stars, 0), coalesce(x.note, ''),
           coalesce(x.updated_at, 0)
    from jsonb_to_recordset(coalesce(doc -> 'ratings', '[]'::jsonb)) as x(
        book text, stars real, note text, updated_at bigint
    )
    where x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics ratings = row_count;

    insert into pagefold_reading_sessions (user_id, id, book_id, started_at, ended_at, pages, words)
    select owner, x.id, x.book, coalesce(x.start, 0), coalesce(x."end", 0),
           coalesce(x.pages, 0), coalesce(x.words, 0)
    from jsonb_to_recordset(coalesce(doc -> 'sessions', '[]'::jsonb)) as x(
        id text, book text, start bigint, "end" bigint, pages integer, words integer
    )
    where x.id is not null and x.id <> ''
      and x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics sessions = row_count;

    insert into pagefold_saved_pages (user_id, id, url, title, blocks, chapters, saved_at, next_url)
    select owner, x.id, coalesce(x.url, ''), coalesce(x.title, ''),
           coalesce(x.blocks, '[]'::jsonb), coalesce(x.chapters, '[]'::jsonb),
           coalesce(x.saved_at, 0), x.next
    from jsonb_to_recordset(coalesce(doc -> 'saved_pages', '[]'::jsonb)) as x(
        id text, url text, title text, blocks jsonb, chapters jsonb, saved_at bigint,
        next text
    )
    where x.id is not null and x.id <> '';
    get diagnostics pages = row_count;

    insert into pagefold_settings (
        user_id, theme, font, size, line_height, margin, layout, extra
    )
    select owner,
           coalesce(x.theme, 'paper'),
           coalesce(x.font, 'serif'),
           coalesce(x.size, 18),
           coalesce(x.line_height, 1.5),
           coalesce(x.margin, 1),
           coalesce(x.layout, 'single'),
           coalesce(x.extra, '{}'::jsonb)
    from jsonb_to_recordset(jsonb_build_array(coalesce(doc -> 'settings', '{}'::jsonb))) as x(
        theme text, font text, size real, line_height real, margin real, layout text,
        extra jsonb
    );

    insert into pagefold_chosen_copies (user_id, work_id, book_id, language, updated_at)
    select owner, x.work, x.book, x.language, coalesce(x.updated_at, 0)
    from jsonb_to_recordset(coalesce(doc -> 'chosen_copies', '[]'::jsonb)) as x(
        work text, book text, language text, updated_at bigint
    )
    where x.work is not null and x.work <> ''
      and x.book in (select id from pagefold_books where user_id = owner);
    get diagnostics chosen_copies = row_count;

    insert into pagefold_shelf_state (user_id, version)
    values (owner, coalesce((doc ->> 'schema_version')::integer, 3))
    on conflict (user_id) do update set
        version = excluded.version,
        updated_at = now();

    return jsonb_build_object(
        'schema_version', coalesce((doc ->> 'schema_version')::integer, 3),
        'books', books,
        'collections', collections,
        'positions', positions,
        'highlights', highlights,
        'notes', notes,
        'bookmarks', bookmarks,
        'ratings', ratings,
        'sessions', sessions,
        'saved_pages', pages,
        'chosen_copies', chosen_copies,
        'settings', true
    );
end
$$;

-- Remove every row of the signed in user. The account itself stays.
create or replace function pagefold_shelf_erase() returns integer
language plpgsql
as $$
declare
    owner text := auth.user_id();
    removed integer;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    delete from pagefold_books where user_id = owner;
    get diagnostics removed = row_count;
    delete from pagefold_collections where user_id = owner;
    delete from pagefold_saved_pages where user_id = owner;
    delete from pagefold_settings where user_id = owner;
    delete from pagefold_shelf_state where user_id = owner;
    return removed;
end
$$;
