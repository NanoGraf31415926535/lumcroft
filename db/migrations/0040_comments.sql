-- P5 community, part 2: comments on reviews, reports from any reader, blocks
-- and the admin moderation queue with a recorded reason and an audit row.
--
-- Nothing is hidden or removed silently: every moderation action writes a
-- pagefold_admin_audit row with the report, the previous status, the new
-- status and the reason, and the author of the post is notified.

create table if not exists pagefold_review_comments (
    id text primary key,
    review_id text not null references pagefold_reviews (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    body text not null default '',
    status text not null default 'visible' check (status in ('visible', 'hidden', 'removed')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_review_comments_review on pagefold_review_comments (review_id, status, created_at);

alter table pagefold_review_comments enable row level security;
alter table pagefold_review_comments force row level security;
drop policy if exists pagefold_review_comments_owner on pagefold_review_comments;
create policy pagefold_review_comments_owner on pagefold_review_comments
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

-- Reports. `review`, `comment` and `author_update` point at a post. `copyright`
-- and `abuse` are the public forms that need a contact address and no account.
create table if not exists pagefold_community_reports (
    id text primary key,
    reporter_id text references pagefold_users (id) on delete set null,
    target_type text not null check (target_type in ('review', 'comment', 'author_update', 'copyright', 'abuse')),
    target_id text not null default '',
    reason text not null default '',
    detail text not null default '',
    contact text not null default '',
    status text not null default 'open' check (status in ('open', 'actioned', 'dismissed')),
    resolution text not null default '',
    resolved_by text,
    resolved_at timestamptz,
    created_at timestamptz not null default now()
);

create index if not exists pagefold_community_reports_status on pagefold_community_reports (status, created_at desc);
create index if not exists pagefold_community_reports_target on pagefold_community_reports (target_type, target_id);
create index if not exists pagefold_community_reports_reporter on pagefold_community_reports (reporter_id, created_at desc);

alter table pagefold_community_reports enable row level security;
alter table pagefold_community_reports force row level security;
drop policy if exists pagefold_community_reports_reader on pagefold_community_reports;
create policy pagefold_community_reports_reader on pagefold_community_reports
    for all using (
        pagefold_is_admin() or (reporter_id is not null and reporter_id = auth.user_id())
    )
    with check (
        pagefold_is_admin() or (reporter_id is not null and reporter_id = auth.user_id())
    );

create table if not exists pagefold_community_blocks (
    blocker_id text not null references pagefold_users (id) on delete cascade,
    blocked_id text not null references pagefold_users (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (blocker_id, blocked_id)
);

alter table pagefold_community_blocks enable row level security;
alter table pagefold_community_blocks force row level security;
drop policy if exists pagefold_community_blocks_owner on pagefold_community_blocks;
create policy pagefold_community_blocks_owner on pagefold_community_blocks
    for all using (blocker_id = auth.user_id() or pagefold_is_admin())
    with check (blocker_id = auth.user_id() or pagefold_is_admin());

-- ---------------------------------------------------------------------------
-- Comments
-- ---------------------------------------------------------------------------

create or replace function pagefold_comment_add(p_review text, p_body text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean text := trim(coalesce(p_body, ''));
    review pagefold_reviews%rowtype;
    new_id text;
    commenter_name text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    perform pagefold_community_require_consent(caller);
    if length(clean) < 1 then
        raise exception 'Write a comment first.' using errcode = '22023';
    end if;
    if length(clean) > 1000 then
        raise exception 'A comment can be at most 1000 characters.' using errcode = '22023';
    end if;
    select * into review from pagefold_reviews where id = p_review;
    if review.id is null or review.status <> 'visible' then
        raise exception 'No such review.' using errcode = 'P0002';
    end if;
    perform pagefold_community_rate_hit(
        'comment:' || caller, 10, 600,
        'You are commenting too fast. Wait a few minutes and try again.'
    );
    new_id := 'cm_' || left(md5(caller || p_review || clock_timestamp()::text || random()::text), 20);
    insert into pagefold_review_comments (id, review_id, user_id, body)
    values (new_id, review.id, caller, clean);
    if review.reviewer_id <> caller then
        select coalesce(
            (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp where rp.user_id = caller and rp.is_public),
            'A reader'
        ) into commenter_name;
        perform pagefold_notification_add(
            review.reviewer_id, 'review_comment', 'positive', 'New comment on your review',
            commenter_name || ' commented on your review.', '/community.html'
        );
    end if;
    return (
        select jsonb_build_object(
            'id', c.id, 'review_id', c.review_id, 'body', c.body, 'status', c.status,
            'commenter_is_me', true, 'created_at', c.created_at
        )
        from pagefold_review_comments c where c.id = new_id
    );
end
$$;

create or replace function pagefold_comment_list(p_review text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', c.id, 'review_id', c.review_id, 'body', c.body,
            'commenter_name', coalesce(
                (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp where rp.user_id = c.user_id and rp.is_public),
                'A Lumcroft reader'
            ),
            'commenter_is_me', caller = c.user_id,
            'created_at', c.created_at
        ) order by c.created_at asc)
        from pagefold_review_comments c
        where c.review_id = p_review and c.status = 'visible' and (
            caller is null or not exists (
                select 1 from pagefold_community_blocks b
                where (b.blocker_id = caller and b.blocked_id = c.user_id)
                   or (b.blocker_id = c.user_id and b.blocked_id = caller)
            )
        )
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Blocks
-- ---------------------------------------------------------------------------

create or replace function pagefold_block_set(p_user text, p_blocked boolean) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    now_blocked boolean;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if coalesce(trim(p_user), '') = '' then
        raise exception 'Choose a reader to block.' using errcode = '22023';
    end if;
    if p_user = caller then
        raise exception 'You cannot block yourself.' using errcode = '22023';
    end if;
    if not exists (select 1 from pagefold_users where id = p_user) then
        raise exception 'No such reader.' using errcode = 'P0002';
    end if;
    if coalesce(p_blocked, true) then
        insert into pagefold_community_blocks (blocker_id, blocked_id)
        values (caller, p_user)
        on conflict (blocker_id, blocked_id) do nothing;
        now_blocked := true;
    else
        delete from pagefold_community_blocks where blocker_id = caller and blocked_id = p_user;
        now_blocked := false;
    end if;
    return jsonb_build_object('blocked', now_blocked, 'user_id', p_user);
end
$$;

create or replace function pagefold_block_list() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'user_id', b.blocked_id,
            'display_name', coalesce(
                (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp where rp.user_id = b.blocked_id and rp.is_public),
                'A Lumcroft reader'
            ),
            'blocked_at', b.created_at
        ) order by b.created_at desc)
        from pagefold_community_blocks b where b.blocker_id = caller
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Reports
-- ---------------------------------------------------------------------------

create or replace function pagefold_report_add(
    p_target_type text,
    p_target_id text,
    p_reason text,
    p_detail text,
    p_contact text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    kind text := lower(trim(coalesce(p_target_type, '')));
    target text := left(trim(coalesce(p_target_id, '')), 200);
    why text := left(trim(coalesce(p_reason, '')), 80);
    detail text := left(trim(coalesce(p_detail, '')), 1000);
    contact text := left(trim(coalesce(p_contact, '')), 254);
    existing_id text;
    new_id text;
    admin_id text;
begin
    if kind in ('review', 'comment', 'author_update') then
        if caller is null then
            raise exception 'Sign in first.' using errcode = '28000';
        end if;
        if kind = 'review' and not exists (select 1 from pagefold_reviews where id = target) then
            raise exception 'That review was not found.' using errcode = 'P0002';
        end if;
        if kind = 'comment' and not exists (select 1 from pagefold_review_comments where id = target) then
            raise exception 'That comment was not found.' using errcode = 'P0002';
        end if;
        if kind = 'author_update' and not exists (select 1 from pagefold_author_posts where id = target) then
            raise exception 'That update was not found.' using errcode = 'P0002';
        end if;
        if why = '' then
            why := 'other';
        end if;
        perform pagefold_community_rate_hit(
            'report:' || caller, 10, 3600,
            'You are sending reports too fast. Wait a while and try again.'
        );
        select id into existing_id from pagefold_community_reports
        where reporter_id = caller and target_type = kind and target_id = target and status = 'open'
        limit 1;
        if existing_id is not null then
            return jsonb_build_object(
                'report', (
                    select jsonb_build_object(
                        'id', rp.id, 'target_type', rp.target_type, 'target_id', rp.target_id,
                        'reason', rp.reason, 'status', rp.status, 'created_at', rp.created_at
                    ) from pagefold_community_reports rp where rp.id = existing_id
                ),
                'already_open', true
            );
        end if;
    elsif kind in ('copyright', 'abuse') then
        if contact = '' or position('@' in contact) < 2 then
            raise exception 'Give a contact email address so the team can reply.' using errcode = '22023';
        end if;
        if length(detail) < 10 then
            raise exception 'Describe the problem in at least 10 characters.' using errcode = '22023';
        end if;
        if why = '' then
            why := kind;
        end if;
        if caller is not null then
            perform pagefold_community_rate_hit(
                'report:' || caller, 10, 3600,
                'You are sending reports too fast. Wait a while and try again.'
            );
        end if;
    else
        raise exception 'Choose what you are reporting.' using errcode = '22023';
    end if;

    new_id := 'rp_' || left(md5(coalesce(caller, contact) || kind || target || clock_timestamp()::text || random()::text), 20);
    insert into pagefold_community_reports (id, reporter_id, target_type, target_id, reason, detail, contact)
    values (new_id, caller, kind, target, why, detail, contact);

    for admin_id in select id from pagefold_users where is_admin loop
        perform pagefold_notification_add(
            admin_id, 'moderation_report', 'negative', 'New community report',
            'A ' || kind || ' report is waiting in the moderation queue.', '/community.html#moderation'
        );
    end loop;

    return jsonb_build_object(
        'report', (
            select jsonb_build_object(
                'id', rp.id, 'target_type', rp.target_type, 'target_id', rp.target_id,
                'reason', rp.reason, 'status', rp.status, 'created_at', rp.created_at
            ) from pagefold_community_reports rp where rp.id = new_id
        ),
        'already_open', false
    );
end
$$;

create or replace function pagefold_report_mine() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', rp.id, 'target_type', rp.target_type, 'target_id', rp.target_id,
            'reason', rp.reason, 'status', rp.status, 'resolution', rp.resolution,
            'created_at', rp.created_at, 'resolved_at', rp.resolved_at
        ) order by rp.created_at desc)
        from pagefold_community_reports rp where rp.reporter_id = caller
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Admin moderation queue
-- ---------------------------------------------------------------------------

create or replace function pagefold_moderation_queue(p_status text default 'open') returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    wanted text := lower(trim(coalesce(p_status, 'open')));
    items jsonb;
begin
    if not pagefold_is_admin() then
        raise exception 'Admin only.' using errcode = '42501';
    end if;
    if wanted not in ('open', 'actioned', 'dismissed', 'all') then
        raise exception 'Choose open, actioned, dismissed or all.' using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', rp.id, 'reporter_id', rp.reporter_id,
        'target_type', rp.target_type, 'target_id', rp.target_id,
        'reason', rp.reason, 'detail', rp.detail, 'contact', rp.contact,
        'status', rp.status, 'resolution', rp.resolution,
        'resolved_by', rp.resolved_by, 'resolved_at', rp.resolved_at,
        'created_at', rp.created_at,
        'target', case rp.target_type
            when 'review' then (
                select jsonb_build_object(
                    'id', rv.id, 'status', rv.status, 'body', rv.body,
                    'rating', rv.rating, 'author_id', rv.reviewer_id,
                    'book_id', rv.book_id,
                    'book_title', (select b.title from pagefold_publisher_books b where b.id = rv.book_id)
                )
                from pagefold_reviews rv where rv.id = rp.target_id
            )
            when 'comment' then (
                select jsonb_build_object(
                    'id', cm.id, 'status', cm.status, 'body', cm.body,
                    'author_id', cm.user_id, 'review_id', cm.review_id
                )
                from pagefold_review_comments cm where cm.id = rp.target_id
            )
            when 'author_update' then (
                select jsonb_build_object(
                    'id', ap.id, 'status', ap.status, 'body', ap.body,
                    'author_id', ap.user_id, 'author_slug', a.slug
                )
                from pagefold_author_posts ap
                left join pagefold_author_profiles a on a.id = ap.author_id
                where ap.id = rp.target_id
            )
            else null
        end
    ) order by rp.created_at desc, rp.id desc))
    into items
    from (
        select * from pagefold_community_reports
        where (wanted = 'all' or status = wanted)
        order by created_at desc, id desc
        limit 200
    ) rp;
    return jsonb_build_object('status', wanted, 'reports', coalesce(items, '[]'::jsonb));
end
$$;

create or replace function pagefold_moderation_act(
    p_report text,
    p_action text,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    act text := lower(trim(coalesce(p_action, '')));
    v_reason text := trim(coalesce(p_reason, ''));
    report pagefold_community_reports%rowtype;
    previous_status text;
    new_status text;
    author_user text;
    audit_id bigint;
    action_word text;
    title_text text;
    target_label text;
begin
    caller := auth.user_id();
    if not pagefold_is_admin() then
        raise exception 'Admin only.' using errcode = '42501';
    end if;
    if act not in ('hide', 'restore', 'remove', 'dismiss') then
        raise exception 'Choose hide, restore, remove or dismiss.' using errcode = '22023';
    end if;
    if act = 'dismiss' then
        if v_reason = '' then
            v_reason := 'No action needed';
        end if;
    elsif length(v_reason) < 3 then
        raise exception 'Give a short reason for this moderation action.' using errcode = '22023';
    end if;
    if length(v_reason) > 300 then
        raise exception 'A moderation reason can be at most 300 characters.' using errcode = '22023';
    end if;
    select * into report from pagefold_community_reports where id = p_report for update;
    if report.id is null then
        raise exception 'No such report.' using errcode = 'P0002';
    end if;
    if report.status <> 'open' then
        raise exception 'This report has already been handled.' using errcode = 'P0001';
    end if;

    if report.target_type in ('copyright', 'abuse') then
        if act <> 'dismiss' then
            raise exception 'This report has no post to moderate. Dismiss it when handled.' using errcode = '22023';
        end if;
        previous_status := null;
        new_status := null;
    else
        if act = 'dismiss' then
            new_status := null;
        elsif act = 'hide' then
            new_status := 'hidden';
        elsif act = 'restore' then
            new_status := 'visible';
        else
            new_status := 'removed';
        end if;

        if report.target_type = 'review' then
            select status, reviewer_id into previous_status, author_user
            from pagefold_reviews where id = report.target_id for update;
            if previous_status is null then
                raise exception 'The reported review no longer exists.' using errcode = 'P0002';
            end if;
            select b.title into title_text
            from pagefold_reviews rv join pagefold_publisher_books b on b.id = rv.book_id
            where rv.id = report.target_id;
            if new_status is not null then
                update pagefold_reviews set status = new_status, updated_at = now() where id = report.target_id;
            end if;
        elsif report.target_type = 'comment' then
            select status, user_id into previous_status, author_user
            from pagefold_review_comments where id = report.target_id for update;
            if previous_status is null then
                raise exception 'The reported comment no longer exists.' using errcode = 'P0002';
            end if;
            if new_status is not null then
                update pagefold_review_comments set status = new_status, updated_at = now() where id = report.target_id;
            end if;
        elsif report.target_type = 'author_update' then
            select ap.status, ap.user_id, a.display_name
            into previous_status, author_user, title_text
            from pagefold_author_posts ap
            join pagefold_author_profiles a on a.id = ap.author_id
            where ap.id = report.target_id for update of ap;
            if previous_status is null then
                raise exception 'The reported update no longer exists.' using errcode = 'P0002';
            end if;
            if new_status is not null then
                update pagefold_author_posts set status = new_status, updated_at = now() where id = report.target_id;
            end if;
        end if;
        if new_status is null then
            new_status := previous_status;
        end if;
    end if;

    update pagefold_community_reports
    set status = case when act = 'dismiss' then 'dismissed' else 'actioned' end,
        resolution = act || ': ' || v_reason,
        resolved_by = caller,
        resolved_at = now()
    where id = report.id;

    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (
        caller,
        'community_' || act,
        left(coalesce(nullif(report.target_id, ''), report.id), 200),
        jsonb_build_object(
            'report_id', report.id,
            'target_type', report.target_type,
            'target_id', report.target_id,
            'reason', v_reason,
            'previous_status', previous_status,
            'new_status', new_status
        )
    )
    returning id into audit_id;

    if author_user is not null and act in ('hide', 'restore', 'remove') then
        action_word := case act when 'hide' then 'hidden' when 'restore' then 'restored' else 'removed' end;
        target_label := case report.target_type
            when 'review' then 'Your review'
            when 'comment' then 'Your comment'
            else 'Your author update'
        end;
        perform pagefold_notification_add(
            author_user, 'moderation', case when act = 'restore' then 'positive' else 'negative' end,
            target_label || ' was ' || action_word,
            target_label || ' on Lumcroft was ' || action_word || '. Reason: ' || v_reason,
            '/community.html#rules'
        );
    end if;

    return jsonb_build_object(
        'report_id', report.id,
        'action', act,
        'target_type', report.target_type,
        'target_id', report.target_id,
        'previous_status', previous_status,
        'new_status', new_status,
        'reason', v_reason,
        'resolution', act || ': ' || v_reason,
        'audit_id', audit_id
    );
end
$$;

create or replace function pagefold_moderation_audit(p_limit integer default 100) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if not pagefold_is_admin() then
        raise exception 'Admin only.' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', a.id, 'actor_id', a.actor_id, 'action', a.action,
            'target', a.target, 'detail', a.detail, 'created_at', a.created_at
        ) order by a.created_at desc, a.id desc)
        from (
            select * from pagefold_admin_audit
            where action like 'community_%'
            order by created_at desc, id desc
            limit least(greatest(coalesce(p_limit, 100), 1), 200)
        ) a
    ), '[]'::jsonb);
end
$$;
