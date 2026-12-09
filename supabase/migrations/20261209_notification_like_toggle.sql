-- Allow each authenticated recipient to add or remove their own notification like.
-- Validate both the allow-listed source table and notification recipient.
create or replace function public.notification_ack_toggle(
  p_source text,
  p_notification_id uuid
) returns table (liked boolean, acknowledged_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_visible boolean := false;
  v_acknowledged_at timestamptz;
begin
  if v_user is null then raise exception 'Sign in to like notifications.'; end if;
  if p_source not in ('leave_notifications', 'spotlight_notifications', 'work_notifications', 'chat_notifications', 'qc_notifications') then
    raise exception 'This notification type cannot be liked.';
  end if;
  if to_regclass(format('public.%I', p_source)) is null then
    raise exception 'The notification source is unavailable.';
  end if;

  execute format(
    'select exists (select 1 from public.%I where id = $1 and recipient_id = $2)',
    p_source
  ) into v_visible using p_notification_id, v_user;
  if not v_visible then raise exception 'You cannot like this notification.'; end if;

  delete from public.notification_acknowledgements a
    where a.source_table = p_source
      and a.notification_id = p_notification_id
      and a.user_id = v_user;
  if found then
    return query select false, null::timestamptz;
    return;
  end if;

  insert into public.notification_acknowledgements(source_table, notification_id, user_id)
    values (p_source, p_notification_id, v_user)
    on conflict (source_table, notification_id, user_id) do nothing
    returning notification_acknowledgements.acknowledged_at into v_acknowledged_at;

  if v_acknowledged_at is null then
    select a.acknowledged_at into v_acknowledged_at
      from public.notification_acknowledgements a
      where a.source_table = p_source
        and a.notification_id = p_notification_id
        and a.user_id = v_user;
  end if;
  return query select true, v_acknowledged_at;
end;
$$;

revoke all on function public.notification_ack_toggle(text, uuid) from public, anon, authenticated;
grant execute on function public.notification_ack_toggle(text, uuid) to authenticated;
