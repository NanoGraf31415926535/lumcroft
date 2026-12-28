-- P0.5 Upload verification gate.
--
-- A book file is checked on the server, not trusted from the browser. The
-- listing records what was checked (validation_status, note, sample info) and
-- pagefold_book_files records the stored file object. Existing rows are left
-- in place and marked pending until verified; no file data is deleted. Admin
-- approval is the lazy verification step for a pending row, and it refuses a
-- failed row. The publisher approval function is defined here, once.

alter table pagefold_publisher_books
    add column if not exists validation_status text not null default 'pending'
        check (validation_status in ('pending', 'passed', 'failed'));
alter table pagefold_publisher_books
    add column if not exists validation_note text not null default '';
alter table pagefold_publisher_books
    add column if not exists extracted_at timestamptz;
alter table pagefold_publisher_books
    add column if not exists sample_percent integer not null default 10
        check (sample_percent between 0 and 100);
alter table pagefold_publisher_books
    add column if not exists sample_mode text not null default 'none'
        check (sample_mode in ('none', 'server_extract', 'admin_review', 'legacy'));
alter table pagefold_publisher_books
    add column if not exists sample_chapter text;

create table if not exists pagefold_book_files (
    id text primary key default ('bf_' || left(md5(random()::text || clock_timestamp()::text), 20)),
    book_id text not null references pagefold_publisher_books (id) on delete cascade,
    storage text not null default 'db_inline' check (storage in ('db_inline', 'r2', 's3')),
    object_key text not null default '',
    bytes integer not null default 0 check (bytes >= 0),
    sha256 text not null default '',
    mime text not null default '',
    created_at timestamptz not null default now()
);

create unique index if not exists pagefold_book_files_book_key
    on pagefold_book_files (book_id, object_key);

alter table pagefold_book_files enable row level security;
alter table pagefold_book_files force row level security;
drop policy if exists pagefold_book_files_owner on pagefold_book_files;
create policy pagefold_book_files_owner on pagefold_book_files
    for all using (
        pagefold_is_admin() or exists (
            select 1 from pagefold_publisher_books b
            where b.id = book_id and b.publisher_id = auth.user_id()
        )
    )
    with check (
        pagefold_is_admin() or exists (
            select 1 from pagefold_publisher_books b
            where b.id = book_id and b.publisher_id = auth.user_id()
        )
    );

-- Existing file rows stay where they are; this records one metadata row for
-- each existing book file, idempotently.
insert into pagefold_book_files (book_id, storage, object_key, bytes, sha256, mime)
select b.id,
       'db_inline',
       b.id || '/' || coalesce(nullif(b.file_name, ''), 'book.' || b.format),
       greatest(coalesce(b.file_size, 0), 0),
       coalesce(b.file_sha256, ''),
       case b.format when 'epub' then 'application/epub+zip' else 'application/pdf' end
from pagefold_publisher_books b
where coalesce(b.file_data, '') <> ''
  and not exists (select 1 from pagefold_book_files f where f.book_id = b.id)
on conflict do nothing;

update pagefold_publisher_books
set sample_mode = 'legacy'
where validation_status = 'pending'
  and sample_mode = 'none'
  and document_json <> '{}'::jsonb;

-- Live definition of the review function. Earlier copies were removed from
-- 0013 and 0015. Approval requires validation_status 'passed'; a pending row
-- is verified by that approval and a failed row is refused.
create or replace function pagefold_admin_review_book(
    p_book_id text,
    p_action text,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    clean_reason text;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id for update;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    if b.status <> 'pending' then
        raise exception 'book is not waiting for review' using errcode = 'P0001';
    end if;
    if p_action = 'approve' then
        if b.validation_status = 'failed' then
            raise exception 'this book did not pass upload validation' using errcode = 'P0001';
        end if;
        update pagefold_publisher_books
        set status = 'approved',
            reject_reason = null,
            reviewed_at = now(),
            reviewed_by = caller,
            published_at = coalesce(published_at, now()),
            unpublished_at = null,
            validation_status = case when validation_status = 'pending' then 'passed' else validation_status end,
            validation_note = case
                when validation_status = 'pending' then 'verified by admin approval'
                else validation_note
            end,
            extracted_at = case
                when validation_status = 'pending' then coalesce(extracted_at, now())
                else extracted_at
            end,
            sample_mode = case
                when validation_status = 'pending' and sample_mode = 'none' then 'admin_review'
                else sample_mode
            end,
            updated_at = now()
        where id = p_book_id
        returning * into b;
        insert into pagefold_admin_audit (actor_id, action, target, detail)
        values (caller, 'approve_book', b.id, jsonb_build_object('title', b.title));
        perform pagefold_notification_add(
            b.publisher_id,
            'book_approved',
            'positive',
            'Book approved',
            format('Your book "%s" is approved and published in the store.', b.title),
            case when b.share_code is not null then '/b/' || b.share_code else '/publisher.html' end
        );
    elsif p_action = 'reject' then
        clean_reason := left(trim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g')), 500);
        if clean_reason = '' then
            raise exception 'a reason is needed' using errcode = '22023';
        end if;
        update pagefold_publisher_books
        set status = 'rejected',
            reject_reason = clean_reason,
            reviewed_at = now(),
            reviewed_by = caller,
            updated_at = now()
        where id = p_book_id
        returning * into b;
        insert into pagefold_admin_audit (actor_id, action, target, detail)
        values (caller, 'reject_book', b.id, jsonb_build_object('title', b.title, 'reason', clean_reason));
        perform pagefold_notification_add(
            b.publisher_id,
            'book_rejected',
            'negative',
            'Book not approved',
            format('Your book "%s" was not approved. Reason: %s', b.title, clean_reason),
            '/publisher.html'
        );
    else
        raise exception 'unknown review action' using errcode = '22023';
    end if;

    return jsonb_build_object(
        'id', b.id, 'status', b.status, 'reject_reason', b.reject_reason,
        'reviewed_at', b.reviewed_at, 'reviewed_by', b.reviewed_by,
        'validation_status', b.validation_status, 'validation_note', b.validation_note
    );
end
$$;
