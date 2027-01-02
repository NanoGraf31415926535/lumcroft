-- Funbase directory: one public read of every fanbase with the author, the
-- member count, the post count and the time of the latest post.
--
-- Public reads go through a security definer function, like the rest of the
-- Funbase reads. The function returns only public fanbase fields: no owner
-- user id, no email and nothing from the review queue or the reports. The
-- optional search looks at the fanbase name, the description and the author
-- name. Results are sorted by latest activity first, then by name.

create or replace function pagefold_funbase_list(
    p_query text,
    p_limit integer,
    p_offset integer
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    q text := lower(trim(coalesce(p_query, '')));
    lim integer := least(greatest(coalesce(p_limit, 24), 1), 50);
    off integer := greatest(coalesce(p_offset, 0), 0);
    total integer;
    items jsonb;
begin
    with rows as (
        select
            f.id,
            f.slug,
            f.name,
            f.description,
            coalesce(a.slug, '') as author_slug,
            coalesce(nullif(trim(a.display_name), ''), 'Author') as author_name,
            (select count(*)::int from pagefold_fanbase_members m where m.fanbase_id = f.id) as members,
            (select count(*)::int from pagefold_fanbase_posts p where p.fanbase_id = f.id) as posts_count,
            (select max(p.created_at) from pagefold_fanbase_posts p where p.fanbase_id = f.id) as latest_post_at,
            coalesce(
                (select max(p.created_at) from pagefold_fanbase_posts p where p.fanbase_id = f.id),
                f.updated_at,
                f.created_at
            ) as activity_at
        from pagefold_fanbases f
        left join pagefold_author_profiles a
            on a.user_id = f.owner_user_id and a.status = 'active'
    ), filtered as (
        select * from rows
        where q = ''
           or position(q in lower(rows.name)) > 0
           or position(q in lower(rows.description)) > 0
           or position(q in lower(rows.author_name)) > 0
    )
    select count(*)::int into total from filtered;

    with rows as (
        select
            f.id,
            f.slug,
            f.name,
            f.description,
            coalesce(a.slug, '') as author_slug,
            coalesce(nullif(trim(a.display_name), ''), 'Author') as author_name,
            (select count(*)::int from pagefold_fanbase_members m where m.fanbase_id = f.id) as members,
            (select count(*)::int from pagefold_fanbase_posts p where p.fanbase_id = f.id) as posts_count,
            (select max(p.created_at) from pagefold_fanbase_posts p where p.fanbase_id = f.id) as latest_post_at,
            coalesce(
                (select max(p.created_at) from pagefold_fanbase_posts p where p.fanbase_id = f.id),
                f.updated_at,
                f.created_at
            ) as activity_at
        from pagefold_fanbases f
        left join pagefold_author_profiles a
            on a.user_id = f.owner_user_id and a.status = 'active'
    ), filtered as (
        select * from rows
        where q = ''
           or position(q in lower(rows.name)) > 0
           or position(q in lower(rows.description)) > 0
           or position(q in lower(rows.author_name)) > 0
    ), page_rows as (
        select * from filtered
        order by activity_at desc, lower(name) asc, slug asc
        limit lim offset off
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', id,
        'slug', slug,
        'name', name,
        'description', description,
        'author_slug', author_slug,
        'author_name', author_name,
        'members', members,
        'posts_count', posts_count,
        'latest_post_at', latest_post_at,
        'activity_at', activity_at,
        'url', '/f/' || slug
    ) order by activity_at desc, lower(name) asc, slug asc), '[]'::jsonb) into items
    from page_rows;

    return jsonb_build_object(
        'fanbases', items,
        'total', total,
        'limit', lim,
        'offset', off,
        'query', q
    );
end
$$;
