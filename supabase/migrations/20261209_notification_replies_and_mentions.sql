-- Persistent replies and @mentions for notifications. Replies are visible to
-- the notification recipient, the author, and users explicitly mentioned.

create table if not exists public.notification_replies (
  id uuid primary key default gen_random_uuid(),
  source_table text not null check (source_table in (
    'leave_notifications', 'spotlight_notifications', 'work_notifications',
    'chat_notifications', 'qc_notifications'
  )),
  notification_id uuid not null,
  author_id uuid not null references public.profiles(id),
  content text not null check (length(trim(content)) between 1 and 2000),
  mentioned_user_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  check (cardinality(mentioned_user_ids) <= 10)
);

create index if not exists notification_replies_thread_idx
  on public.notification_replies(source_table, notification_id, created_at);
create index if not exists notification_replies_mentions_idx
  on public.notification_replies using gin(mentioned_user_ids);

alter table public.notification_replies enable row level security;
revoke all on public.notification_replies from anon, authenticated;
grant select on public.notification_replies to authenticated;

create or replace function public.notification_is_current_recipient(
  p_source text,
  p_notification_id uuid
) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_visible boolean := false;
begin
  if auth.uid() is null or p_source not in (
    'leave_notifications', 'spotlight_notifications', 'work_notifications',
    'chat_notifications', 'qc_notifications'
  ) or to_regclass(format('public.%I', p_source)) is null then
    return false;
  end if;
  execute format('select exists (select 1 from public.%I where id=$1 and recipient_id=$2)', p_source)
    into v_visible using p_notification_id, auth.uid();
  return v_visible;
end;
$$;
revoke all on function public.notification_is_current_recipient(text, uuid) from public, anon;
grant execute on function public.notification_is_current_recipient(text, uuid) to authenticated;

drop policy if exists notification_replies_read_authorized on public.notification_replies;
create policy notification_replies_read_authorized
  on public.notification_replies for select to authenticated
  using (
    author_id = auth.uid()
    or auth.uid() = any(mentioned_user_ids)
    or public.notification_is_current_recipient(source_table, notification_id)
  );

create or replace function public.notification_reply_create(
  p_source text,
  p_notification_id uuid,
  p_content text,
  p_mentions uuid[] default '{}'
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_mentions uuid[];
  v_reply_id uuid;
  v_person record;
  v_content text := trim(coalesce(p_content, ''));
begin
  if v_user is null then raise exception 'Sign in to reply.'; end if;
  if not public.notification_is_current_recipient(p_source, p_notification_id) then
    raise exception 'You cannot reply to this notification.';
  end if;
  if length(v_content) < 1 or length(v_content) > 2000 then
    raise exception 'A reply must contain between 1 and 2000 characters.';
  end if;
  if cardinality(coalesce(p_mentions, '{}')) > 10 then raise exception 'Mention up to 10 people in one reply.'; end if;

  select coalesce(array_agg(distinct mention_id), '{}') into v_mentions
    from unnest(coalesce(p_mentions, '{}')) as mentions(mention_id)
    where mention_id <> v_user;
  if exists (
    select 1 from unnest(v_mentions) as mentioned(id)
    left join public.profiles p on p.id = mentioned.id
    where p.id is null or not coalesce(p.is_active, false) or p.role::text = 'client'
  ) then raise exception 'One or more selected people cannot be mentioned.'; end if;

  insert into public.notification_replies(source_table, notification_id, author_id, content, mentioned_user_ids)
    values (p_source, p_notification_id, v_user, v_content, v_mentions)
    returning id into v_reply_id;

  for v_person in
    select p.id, coalesce(nullif(trim(p.full_name), ''), 'A teammate') as full_name
      from public.profiles p where p.id = any(v_mentions)
  loop
    insert into public.work_notifications(recipient_id, type, title, message, dedupe_key)
      values (
        v_person.id,
        'notification_reply_mention',
        'You were mentioned in a notification reply',
        left((select coalesce(nullif(trim(full_name), ''), 'A teammate') from public.profiles where id = v_user) || ': ' || v_content, 500),
        'notification-reply-mention:' || v_reply_id || ':' || v_person.id
      );
  end loop;
  return v_reply_id;
end;
$$;

revoke all on function public.notification_reply_create(text, uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.notification_reply_create(text, uuid, text, uuid[]) to authenticated;
