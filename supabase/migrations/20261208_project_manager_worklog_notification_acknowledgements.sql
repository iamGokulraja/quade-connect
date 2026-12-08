-- Adds durable per-user notification acknowledgement receipts and a private,
-- project-manager-only actual worklog. Existing notification/worklog records
-- and the employee/team-lead planning flow are left intact.

create table if not exists public.notification_acknowledgements (
  id uuid primary key default gen_random_uuid(),
  source_table text not null check (source_table in (
    'leave_notifications', 'spotlight_notifications', 'work_notifications',
    'chat_notifications', 'qc_notifications'
  )),
  notification_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  acknowledged_at timestamptz not null default now(),
  unique (source_table, notification_id, user_id)
);

create index if not exists notification_ack_user_idx
  on public.notification_acknowledgements(user_id, acknowledged_at desc);

alter table public.notification_acknowledgements enable row level security;
revoke all on public.notification_acknowledgements from anon, authenticated;
grant select on public.notification_acknowledgements to authenticated;

drop policy if exists notification_ack_select_own on public.notification_acknowledgements;
create policy notification_ack_select_own
  on public.notification_acknowledgements for select to authenticated
  using (user_id = auth.uid());

-- Authenticated users can only create a receipt for a notification addressed to
-- themselves. The source name is allow-listed before it is interpolated into SQL.
create or replace function public.notification_acknowledge(
  p_source text,
  p_notification_id uuid
) returns table (created boolean, acknowledged_by uuid, acknowledged_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_visible boolean := false;
  v_created boolean := false;
  v_acknowledged_at timestamptz;
begin
  if v_user is null then raise exception 'Sign in to acknowledge notifications.'; end if;
  if p_source not in ('leave_notifications', 'spotlight_notifications', 'work_notifications', 'chat_notifications', 'qc_notifications') then
    raise exception 'This notification type cannot be acknowledged.';
  end if;
  if to_regclass(format('public.%I', p_source)) is null then
    raise exception 'The notification source is unavailable.';
  end if;

  execute format(
    'select exists (select 1 from public.%I where id = $1 and recipient_id = $2)',
    p_source
  ) into v_visible using p_notification_id, v_user;
  if not v_visible then raise exception 'You cannot acknowledge this notification.'; end if;

  insert into public.notification_acknowledgements(source_table, notification_id, user_id)
    values (p_source, p_notification_id, v_user)
    on conflict (source_table, notification_id, user_id) do nothing
    returning true, notification_acknowledgements.acknowledged_at
      into v_created, v_acknowledged_at;
  if not v_created then
    select a.acknowledged_at into v_acknowledged_at
      from public.notification_acknowledgements a
      where a.source_table = p_source and a.notification_id = p_notification_id and a.user_id = v_user;
  end if;
  return query select v_created, v_user, v_acknowledged_at;
end;
$$;

revoke all on function public.notification_acknowledge(text, uuid) from public, anon, authenticated;
grant execute on function public.notification_acknowledge(text, uuid) to authenticated;

create table if not exists public.project_manager_worklogs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id),
  project_id uuid not null references public.projects(id),
  work_date date not null,
  activity text not null check (length(trim(activity)) between 1 and 200),
  description text not null check (length(trim(description)) between 1 and 2000),
  estimated_hours numeric(5,2) not null check (estimated_hours > 0 and estimated_hours <= 24),
  actual_hours numeric(5,2) not null default 0 check (actual_hours >= 0 and actual_hours <= 24),
  status text not null default 'planned' check (status in ('planned', 'in_progress', 'completed', 'blocked')),
  blockers text check (blockers is null or length(blockers) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists project_manager_worklogs_owner_date_idx
  on public.project_manager_worklogs(user_id, work_date desc, created_at desc);
create index if not exists project_manager_worklogs_project_idx
  on public.project_manager_worklogs(project_id, work_date desc);

alter table public.project_manager_worklogs enable row level security;
revoke all on public.project_manager_worklogs from anon, authenticated;
grant select, insert, update, delete on public.project_manager_worklogs to authenticated;

drop policy if exists pm_worklogs_select_own on public.project_manager_worklogs;
create policy pm_worklogs_select_own
  on public.project_manager_worklogs for select to authenticated
  using (
    user_id = auth.uid()
    and public.qc_role() = 'project_manager'
    and public.qc_can_access_project(project_id)
  );

drop policy if exists pm_worklogs_insert_own on public.project_manager_worklogs;
create policy pm_worklogs_insert_own
  on public.project_manager_worklogs for insert to authenticated
  with check (
    user_id = auth.uid()
    and public.qc_role() = 'project_manager'
    and public.qc_can_access_project(project_id)
  );

drop policy if exists pm_worklogs_update_own on public.project_manager_worklogs;
create policy pm_worklogs_update_own
  on public.project_manager_worklogs for update to authenticated
  using (
    user_id = auth.uid()
    and public.qc_role() = 'project_manager'
    and public.qc_can_access_project(project_id)
  )
  with check (
    user_id = auth.uid()
    and public.qc_role() = 'project_manager'
    and public.qc_can_access_project(project_id)
  );

drop policy if exists pm_worklogs_delete_own on public.project_manager_worklogs;
create policy pm_worklogs_delete_own
  on public.project_manager_worklogs for delete to authenticated
  using (
    user_id = auth.uid()
    and public.qc_role() = 'project_manager'
    and public.qc_can_access_project(project_id)
  );
