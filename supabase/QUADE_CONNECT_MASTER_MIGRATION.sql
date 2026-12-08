-- =============================================================================
-- QUADE CONNECT - MASTER MIGRATION (ONE FILE, run once in the Supabase SQL Editor)
-- =============================================================================
-- Safe to run again at any time (idempotent). Keeps all existing data.
--
--   Part 1  Reporting hierarchy tree + People directory support          (20261124)
--   Part 2  QC Management & KPI Monitoring ("QC Kpi System")             (20261125)
--   Part 3  Project group chat (auto-synced) (20261126)
--   Part 4  E-mail invitations, self onboarding form, HR role editing,
--           private employee details, birthday greetings                  (20261127)
--   Part 5  Unified Project Workspace automations: QC routing, task sync, progress %,
--           discussion milestones, leave->attendance, rework escalation,
--           monthly snapshot, copy-from-project                           (20261128)
--   Part 6  Daily Worklog + 1-click 10-second Pulse (Employee -> Team Lead -> PM only;
--           Admin/HR/QC/Client blocked by RLS)                            (20261129)
--   Part 7  Client dashboard overview                                     (20261130)
--   Part 8  HR Excel/CSV bulk onboarding                     (20261201)
--
-- AFTER RUNNING: deploy the Edge Function once:  supabase functions deploy bulk-create-users --no-verify-jwt
-- =============================================================================

-- ############################ PART 1: HIERARCHY & PEOPLE ############################
-- QUADE Connect · Reporting Hierarchy tree (drag & drop) + People page
-- Run once in Supabase -> SQL Editor. Safe to run again. Nothing existing is dropped or changed:
-- it only ADDS a history table, triggers, extra read policies and three HR/Admin move functions.
--
-- What it guarantees
--  * Moving an employee to another team, or replacing a team's Team Lead, never removes the work they already had:
--    the projects of the old team stay visible in their project section ("Previous team"), together with the
--    project owner (Project Manager), their own boards and tasks. New projects follow the NEW team automatically.
--  * Moving a Team Lead under another Project Manager changes only the reporting line. Projects keep their owner.

-- ============ 1. HISTORY: which projects a person keeps seeing after a team change ============
create table if not exists public.staff_project_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  team_id uuid,                                   -- the team they worked in (plain id, so deleting a team never blocks)
  role_at_time text,                              -- 'employee' | 'team_lead'
  reason text,
  created_at timestamptz not null default now(),
  unique (user_id, project_id)
);
create index if not exists staff_project_access_user_idx on public.staff_project_access(user_id);

alter table public.staff_project_access enable row level security;
drop policy if exists staff_project_access_select on public.staff_project_access;
create policy staff_project_access_select on public.staff_project_access for select to authenticated
  using (user_id = auth.uid() or public.qc_is_hr_or_admin());
grant select on public.staff_project_access to authenticated;     -- rows are written only by the triggers below

-- helpers (security definer, so policies never recurse)
create or replace function public.qc_has_project_history(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from public.staff_project_access where user_id = auth.uid() and project_id = p)
$$;
create or replace function public.qc_has_team_history(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from public.staff_project_access where user_id = auth.uid() and team_id = t)
$$;
-- the project owner and the old Team Lead of a project I keep seeing
create or replace function public.qc_history_sees_profile(target uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.staff_project_access a
    join public.projects p on p.id = a.project_id
    where a.user_id = auth.uid()
      and (p.project_manager_id = target
           or exists (select 1 from public.teams t where t.id = a.team_id and t.team_lead_id = target)))
$$;

-- extra READ access (policies are permissive, so they are added to the existing ones)
drop policy if exists qc_history_projects_select on public.projects;
create policy qc_history_projects_select on public.projects for select to authenticated using (public.qc_has_project_history(id));
drop policy if exists qc_history_assignments_select on public.project_team_assignments;
create policy qc_history_assignments_select on public.project_team_assignments for select to authenticated
  using (public.qc_has_project_history(project_id));
drop policy if exists qc_history_teams_select on public.teams;
create policy qc_history_teams_select on public.teams for select to authenticated using (public.qc_has_team_history(id));
drop policy if exists qc_history_profiles_select on public.profiles;
create policy qc_history_profiles_select on public.profiles for select to authenticated using (public.qc_history_sees_profile(id));

-- HR and Admin can always read the organisation structure (the hierarchy tree and People page need it)
drop policy if exists qc_hr_admin_read_projects on public.projects;
create policy qc_hr_admin_read_projects on public.projects for select to authenticated using (public.qc_is_hr_or_admin());
drop policy if exists qc_hr_admin_read_assignments on public.project_team_assignments;
create policy qc_hr_admin_read_assignments on public.project_team_assignments for select to authenticated using (public.qc_is_hr_or_admin());
drop policy if exists qc_hr_admin_read_teams on public.teams;
create policy qc_hr_admin_read_teams on public.teams for select to authenticated using (public.qc_is_hr_or_admin());
drop policy if exists qc_hr_admin_read_members on public.team_members;
create policy qc_hr_admin_read_members on public.team_members for select to authenticated using (public.qc_is_hr_or_admin());

-- ============ 2. TRIGGERS: remember the old team's projects whenever someone leaves a team or loses a team ============
-- Works for every way a change can happen (this tree, the Teams page, SQL). A failure here never blocks the change itself.
create or replace function public.qc_snapshot_member_leave() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into public.staff_project_access(user_id, project_id, team_id, role_at_time, reason)
    select old.employee_id, a.project_id, old.team_id, 'employee', 'left team'
      from public.project_team_assignments a where a.team_id = old.team_id
    on conflict (user_id, project_id) do nothing;
  exception when others then null;
  end;
  return old;
end $$;
drop trigger if exists qc_snapshot_member_leave_trg on public.team_members;
create trigger qc_snapshot_member_leave_trg after delete on public.team_members
  for each row execute function public.qc_snapshot_member_leave();

create or replace function public.qc_snapshot_lead_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.team_lead_id is not null and old.team_lead_id is distinct from new.team_lead_id then
    begin
      insert into public.staff_project_access(user_id, project_id, team_id, role_at_time, reason)
      select old.team_lead_id, a.project_id, old.id, 'team_lead', 'replaced as team lead'
        from public.project_team_assignments a where a.team_id = old.id
      on conflict (user_id, project_id) do nothing;
    exception when others then null;
    end;
  end if;
  return new;
end $$;
drop trigger if exists qc_snapshot_lead_change_trg on public.teams;
create trigger qc_snapshot_lead_change_trg after update of team_lead_id on public.teams
  for each row execute function public.qc_snapshot_lead_change();

-- ============ 3. MOVE FUNCTIONS (HR / Admin only) ============
-- Employee: team -> team (p_from / p_to may be null: "no team yet")
create or replace function public.hr_move_employee(p_employee uuid, p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.qc_is_hr_or_admin() then raise exception 'Only HR or Admin can move people between teams.'; end if;
  if not exists (select 1 from public.profiles where id = p_employee and role = 'employee') then
    raise exception 'Only employees can be moved between teams.'; end if;
  if p_to is not null and not exists (select 1 from public.teams where id = p_to) then raise exception 'That team does not exist.'; end if;
  if p_from is not distinct from p_to then return; end if;
  if p_from is not null then
    delete from public.team_members where team_id = p_from and employee_id = p_employee;   -- trigger keeps their old projects visible
  end if;
  if p_to is not null and not exists (select 1 from public.team_members where team_id = p_to and employee_id = p_employee) then
    insert into public.team_members(team_id, employee_id) values (p_to, p_employee);
  end if;
end $$;

-- Team Lead: which Project Manager they report to (p_pm null = not assigned to any Project Manager)
create or replace function public.hr_move_team_lead(p_lead uuid, p_pm uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.qc_is_hr_or_admin() then raise exception 'Only HR or Admin can change the reporting line.'; end if;
  if not exists (select 1 from public.profiles where id = p_lead and role = 'team_lead') then raise exception 'That person is not a Team Lead.'; end if;
  if p_pm is not null and not exists (select 1 from public.profiles where id = p_pm and role = 'project_manager') then
    raise exception 'That person is not a Project Manager.'; end if;
  delete from public.project_manager_team_leads where team_lead_id = p_lead;
  if p_pm is not null then
    insert into public.project_manager_team_leads(project_manager_id, team_lead_id) values (p_pm, p_lead);
  end if;
end $$;

-- Team: replace the Team Lead (p_lead null = leave the team without a lead)
create or replace function public.hr_set_team_lead(p_team uuid, p_lead uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.qc_is_hr_or_admin() then raise exception 'Only HR or Admin can change a Team Lead.'; end if;
  if not exists (select 1 from public.teams where id = p_team) then raise exception 'That team does not exist.'; end if;
  if p_lead is not null and not exists (select 1 from public.profiles where id = p_lead and role = 'team_lead') then
    raise exception 'That person is not a Team Lead.'; end if;
  update public.teams set team_lead_id = p_lead where id = p_team;                          -- trigger keeps the old lead's projects visible
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('hr_move_employee','hr_move_team_lead','hr_set_team_lead') loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;


-- ############################ PART 2: QC & KPI SYSTEM ############################
-- =============================================================================
-- QUADE Connect v2 — QC Management & KPI Monitoring System Migration
-- File: supabase/migrations/20261125000000_qc_kpi_system.sql
-- Safe to run once or re-run (idempotent). Preserves all existing tables & data.
-- Execution order: Run AFTER all prior migrations (20261114..20261123).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ROLE & PERMISSION HELPERS (reuses existing qc_role, qc_is_admin, etc.)
-- -----------------------------------------------------------------------------
create or replace function public.qc_is_admin_or_hr() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('admin', 'hr')
      and coalesce(is_active, true) = true
  );
$$;

create or replace function public.qc_is_qc_or_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('qc', 'admin')
      and coalesce(is_active, true) = true
  );
$$;

create or replace function public.qc_is_staff_internal() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('admin', 'hr', 'project_manager', 'team_lead', 'employee', 'qc')
      and coalesce(is_active, true) = true
  );
$$;

create or replace function public.qc_can_access_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select
    exists (
      select 1 from public.profiles
      where id = auth.uid()
        and role in ('admin', 'hr', 'qc')
        and coalesce(is_active, true) = true
    )
    or exists (
      select 1 from public.projects p
      where p.id = p_project_id
        and p.project_manager_id = auth.uid()
    )
    or exists (
      select 1 from public.project_team_assignments pta
      join public.teams t on t.id = pta.team_id
      where pta.project_id = p_project_id
        and t.team_lead_id = auth.uid()
    )
    or exists (
      select 1 from public.project_team_assignments pta
      join public.team_members tm on tm.team_id = pta.team_id
      where pta.project_id = p_project_id
        and tm.employee_id = auth.uid()
    )
    or exists (
      select 1 from public.staff_project_access spa
      where spa.project_id = p_project_id
        and spa.user_id = auth.uid()
    );
$$;

-- -----------------------------------------------------------------------------
-- 2. QC FORMULA VERSIONS (Versioned, Non-overlapping Thresholds)
-- -----------------------------------------------------------------------------
create table if not exists public.qc_formula_versions (
  id uuid primary key default gen_random_uuid(),
  version_number integer not null unique,
  name text not null,
  is_active boolean not null default false,
  basic_categories text[] not null default array['rfi_conflict_errors', 'drawing_mismatch_errors'],
  critical_categories text[] not null default array[
    'repeated_errors', 'arch_drawing_mismatch_errors', 'construction_errors',
    'spec_mismatch_errors', 'typical_errors'
  ],
  basic_weight numeric(10,4) not null default 1 check (basic_weight >= 0),
  critical_weight numeric(10,4) not null default 3 check (critical_weight >= 0),
  density_method text not null default 'standard' check (density_method in ('standard', 'normalized_0_1')),
  density_scale_max numeric(10,4) not null default 4.0 check (density_scale_max > 0),
  decimal_precision integer not null default 2 check (decimal_precision between 0 and 6),
  -- Non-overlapping half-open upper bounds:
  -- A+: density <= a_plus_max (0.5)
  -- A : a_plus_max < density <= a_max (1.0)
  -- B : a_max < density <= b_max (2.0)
  -- C : b_max < density <= c_max (4.0)
  -- D : density > c_max (4.0)
  grade_thresholds jsonb not null default '{
    "a_plus_max": 0.5,
    "a_max": 1.0,
    "b_max": 2.0,
    "c_max": 4.0,
    "rules_description": "A+: <= 0.50 | A: > 0.50 and <= 1.00 | B: > 1.00 and <= 2.00 | C: > 2.00 and <= 4.00 | D: > 4.00"
  }'::jsonb,
  grade_score_map jsonb not null default '{"A+": 100, "A": 90, "B": 75, "C": 55, "D": 35}'::jsonb,
  project_agg_method text not null default 'equal_average' check (project_agg_method in ('equal_average', 'page_weighted')),
  revision_month_rule text not null default 'latest_approved' check (revision_month_rule in ('latest_approved', 'all_reviewed')),
  change_reason text,
  previous_version_id uuid references public.qc_formula_versions(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Seed Version 1 from QUADE QC Operating Model if none exists
insert into public.qc_formula_versions (
  version_number, name, is_active, basic_weight, critical_weight,
  density_method, density_scale_max, decimal_precision, change_reason
)
select
  1, 'QUADE QC Operating Model v1.0 (Default)', true, 1, 3,
  'standard', 4.0, 2, 'Initial formula from QUADE QC Operating Model'
where not exists (select 1 from public.qc_formula_versions);

-- -----------------------------------------------------------------------------
-- 3. QC HIERARCHY TABLES: Project -> Drawings -> PDFs -> Revisions -> Reviews
-- -----------------------------------------------------------------------------
create table if not exists public.qc_project_assignments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  qc_user_id uuid not null references public.profiles(id) on delete cascade,
  qc_role text not null default 'qc_engineer' check (qc_role in ('qc_engineer', 'qc_lead', 'qc_manager')),
  assigned_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (project_id, qc_user_id)
);
create index if not exists qc_proj_assign_user_idx on public.qc_project_assignments(qc_user_id);
create index if not exists qc_proj_assign_proj_idx on public.qc_project_assignments(project_id);

create table if not exists public.qc_drawings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  drawing_code text,
  description text,
  assigned_engineer_id uuid references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists qc_drawings_project_idx on public.qc_drawings(project_id);

create table if not exists public.qc_pdfs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  drawing_id uuid not null references public.qc_drawings(id) on delete cascade,
  file_name text not null,
  description text,
  assigned_engineer_id uuid references public.profiles(id) on delete set null,
  assigned_qc_id uuid references public.profiles(id) on delete set null,
  latest_revision_id uuid,
  latest_revision_code text,
  latest_status text not null default 'pending',
  latest_density numeric(10,4),
  latest_grade text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists qc_pdfs_project_idx on public.qc_pdfs(project_id);
create index if not exists qc_pdfs_drawing_idx on public.qc_pdfs(drawing_id);
create index if not exists qc_pdfs_engineer_idx on public.qc_pdfs(assigned_engineer_id);
create index if not exists qc_pdfs_qc_idx on public.qc_pdfs(assigned_qc_id);

create table if not exists public.qc_pdf_revisions (
  id uuid primary key default gen_random_uuid(),
  pdf_id uuid not null references public.qc_pdfs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  drawing_id uuid not null references public.qc_drawings(id) on delete cascade,
  revision_code text not null,
  revision_number integer not null default 1 check (revision_number >= 1),
  previous_revision_id uuid references public.qc_pdf_revisions(id) on delete set null,
  storage_path text,
  file_size bigint,
  page_count integer not null default 1 check (page_count > 0),
  assigned_engineer_id uuid references public.profiles(id) on delete set null,
  submitted_by uuid references public.profiles(id) on delete set null,
  submitted_at timestamptz not null default now(),
  rework_notes text,
  marked_up_storage_path text,
  review_status text not null default 'pending'
    check (review_status in ('pending', 'in_progress', 'reviewed', 'rework_requested', 'rework_submitted', 're_review', 'approved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pdf_id, revision_code)
);
create index if not exists qc_revs_pdf_idx on public.qc_pdf_revisions(pdf_id, revision_number desc);
create index if not exists qc_revs_project_idx on public.qc_pdf_revisions(project_id);
create index if not exists qc_revs_status_idx on public.qc_pdf_revisions(review_status);

create table if not exists public.qc_pdf_reviews (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null unique references public.qc_pdf_revisions(id) on delete cascade,
  pdf_id uuid not null references public.qc_pdfs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  drawing_id uuid not null references public.qc_drawings(id) on delete cascade,
  reviewer_id uuid references public.profiles(id) on delete set null,
  formula_version_id uuid not null references public.qc_formula_versions(id),
  page_count integer not null check (page_count > 0),
  -- Seven QC Error Categories (non-negative integers only)
  rfi_conflict_errors integer not null default 0 check (rfi_conflict_errors >= 0),
  drawing_mismatch_errors integer not null default 0 check (drawing_mismatch_errors >= 0),
  repeated_errors integer not null default 0 check (repeated_errors >= 0),
  arch_drawing_mismatch_errors integer not null default 0 check (arch_drawing_mismatch_errors >= 0),
  construction_errors integer not null default 0 check (construction_errors >= 0),
  spec_mismatch_errors integer not null default 0 check (spec_mismatch_errors >= 0),
  typical_errors integer not null default 0 check (typical_errors >= 0),
  -- Calculated metrics
  basic_errors integer not null default 0 check (basic_errors >= 0),
  critical_errors integer not null default 0 check (critical_errors >= 0),
  raw_error_density numeric(12,6) not null default 0 check (raw_error_density >= 0),
  error_density numeric(12,6) not null default 0 check (error_density >= 0),
  quality_grade text not null check (quality_grade in ('A+', 'A', 'B', 'C', 'D')),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'rework_requested', 'approved')),
  remarks text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists qc_reviews_project_idx on public.qc_pdf_reviews(project_id, reviewed_at desc);
create index if not exists qc_reviews_pdf_idx on public.qc_pdf_reviews(pdf_id);
create index if not exists qc_reviews_reviewer_idx on public.qc_pdf_reviews(reviewer_id);
create index if not exists qc_reviews_grade_idx on public.qc_pdf_reviews(quality_grade);

-- -----------------------------------------------------------------------------
-- 4. LEVEL 2 & LEVEL 3 MONTHLY QC GRADES + NOTIFICATIONS + AUDIT
-- -----------------------------------------------------------------------------
create table if not exists public.qc_monthly_project_grades (
  id uuid primary key default gen_random_uuid(),
  reporting_month date not null,
  project_id uuid not null references public.projects(id) on delete cascade,
  formula_version_id uuid references public.qc_formula_versions(id),
  total_drawings integer not null default 0,
  total_pdfs integer not null default 0,
  eligible_pdfs integer not null default 0,
  completed_reviews integer not null default 0,
  pending_reviews integer not null default 0,
  monthly_score numeric(6,2) not null,
  monthly_grade text not null check (monthly_grade in ('A+', 'A', 'B', 'C', 'D')),
  agg_method text not null default 'equal_average',
  is_locked boolean not null default false,
  locked_by uuid references public.profiles(id) on delete set null,
  locked_at timestamptz,
  calculated_at timestamptz not null default now(),
  unique (reporting_month, project_id)
);
create index if not exists qc_mpg_month_idx on public.qc_monthly_project_grades(reporting_month desc);

create table if not exists public.qc_monthly_overall_grades (
  id uuid primary key default gen_random_uuid(),
  reporting_month date not null unique,
  formula_version_id uuid references public.qc_formula_versions(id),
  eligible_projects integer not null default 0,
  total_drawings integer not null default 0,
  total_pdfs integer not null default 0,
  completed_reviews integer not null default 0,
  overall_score numeric(6,2) not null,
  overall_grade text not null check (overall_grade in ('A+', 'A', 'B', 'C', 'D')),
  grade_distribution jsonb not null default '{}'::jsonb,
  is_locked boolean not null default false,
  locked_by uuid references public.profiles(id) on delete set null,
  locked_at timestamptz,
  calculated_at timestamptz not null default now()
);

create table if not exists public.qc_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  project_id uuid references public.projects(id) on delete cascade,
  drawing_id uuid references public.qc_drawings(id) on delete cascade,
  pdf_id uuid references public.qc_pdfs(id) on delete cascade,
  revision_id uuid references public.qc_pdf_revisions(id) on delete cascade,
  type text not null,
  title text not null,
  message text not null,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists qc_notif_recipient_idx on public.qc_notifications(recipient_id, created_at desc);

create table if not exists public.qc_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  previous_data jsonb,
  new_data jsonb,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists qc_audit_created_idx on public.qc_audit_logs(created_at desc);

-- -----------------------------------------------------------------------------
-- 5. PRIVATE SUPABASE STORAGE BUCKET FOR QC PDFs
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('qc-pdfs', 'qc-pdfs', false, 52428800, array['application/pdf'])
on conflict (id) do update set
  public = false,
  file_size_limit = 52428800,
  allowed_mime_types = array['application/pdf'];

drop policy if exists qc_pdfs_storage_select on storage.objects;
create policy qc_pdfs_storage_select on storage.objects
for select to authenticated
using (
  bucket_id = 'qc-pdfs'
  and public.qc_is_staff_internal()
);

drop policy if exists qc_pdfs_storage_insert on storage.objects;
create policy qc_pdfs_storage_insert on storage.objects
for insert to authenticated
with check (
  bucket_id = 'qc-pdfs'
  and public.qc_is_staff_internal()
);

drop policy if exists qc_pdfs_storage_update on storage.objects;
create policy qc_pdfs_storage_update on storage.objects
for update to authenticated
using (bucket_id = 'qc-pdfs' and public.qc_is_qc_or_admin());

drop policy if exists qc_pdfs_storage_delete on storage.objects;
create policy qc_pdfs_storage_delete on storage.objects
for delete to authenticated
using (bucket_id = 'qc-pdfs' and public.qc_is_qc_or_admin());

-- -----------------------------------------------------------------------------
-- 6. KPI MONITORING TABLES + EXISTING TASKS ENHANCEMENTS
-- -----------------------------------------------------------------------------
alter table public.tasks
  add column if not exists external_blocker_reason text,
  add column if not exists external_blocker_approved_by uuid references public.profiles(id) on delete set null,
  add column if not exists external_blocker_approved_at timestamptz,
  add column if not exists completed_at timestamptz;

-- Backfill completed_at for already completed tasks using updated_at
update public.tasks
set completed_at = updated_at
where status = 'completed' and completed_at is null;

create or replace function public.kpi_tasks_completed_at_trg_fn() returns trigger
language plpgsql as $$
begin
  if new.status = 'completed' and (old.status is distinct from 'completed' or new.completed_at is null) then
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists kpi_tasks_completed_at_trg on public.tasks;
create trigger kpi_tasks_completed_at_trg
before update on public.tasks
for each row execute function public.kpi_tasks_completed_at_trg_fn();

create table if not exists public.kpi_holidays (
  holiday_date date primary key,
  name text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.kpi_settings (
  id uuid primary key default gen_random_uuid(),
  version_number integer not null unique,
  is_active boolean not null default false,
  -- Original 25% Attendance & On-time split into configurable 15% + 10%
  attendance_weight numeric(5,2) not null default 15 check (attendance_weight >= 0),
  ontime_weight numeric(5,2) not null default 10 check (ontime_weight >= 0),
  task_delivery_weight numeric(5,2) not null default 30 check (task_delivery_weight >= 0),
  drawing_quality_weight numeric(5,2) not null default 25 check (drawing_quality_weight >= 0),
  ownership_weight numeric(5,2) not null default 20 check (ownership_weight >= 0),
  constraint kpi_weights_sum_100 check (
    round(attendance_weight + ontime_weight + task_delivery_weight + drawing_quality_weight + ownership_weight, 2) = 100
  ),
  -- Matches existing src/lib/constants.js LATE_AFTER = '08:30' (configurable to '09:30' or any HH:MM)
  late_cutoff text not null default '08:30',
  timezone text not null default 'Asia/Kolkata',
  grade_score_map jsonb not null default '{"A+": 100, "A": 90, "B": 75, "C": 55, "D": 35}'::jsonb,
  rating_thresholds jsonb not null default '{
    "outstanding_min": 90,
    "excellent_min": 80,
    "good_min": 70,
    "needs_improvement_min": 60
  }'::jsonb,
  task_priority_weights jsonb not null default '{"low": 1, "medium": 2, "high": 3, "urgent": 4}'::jsonb,
  late_task_rules jsonb not null default '{"days_1_2": 0.75, "days_3_5": 0.50, "days_over_5": 0.25}'::jsonb,
  external_blocker_excluded boolean not null default true,
  min_expected_days integer not null default 3 check (min_expected_days >= 1),
  min_tasks_required integer not null default 1 check (min_tasks_required >= 0),
  partial_month_enabled boolean not null default true,
  missing_component_mode text not null default 'redistribute' check (missing_component_mode in ('redistribute', 'zero')),
  change_reason text,
  previous_version_id uuid references public.kpi_settings(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

insert into public.kpi_settings (
  version_number, is_active, attendance_weight, ontime_weight,
  task_delivery_weight, drawing_quality_weight, ownership_weight,
  late_cutoff, change_reason
)
select
  1, true, 15, 10, 30, 25, 20,
  '08:30', 'Initial KPI settings (Attendance 15 + On-time 10 = 25, Task 30, Quality 25, Ownership 20; 08:30 IST cutoff per constants.js)'
where not exists (select 1 from public.kpi_settings);

create table if not exists public.kpi_monthly_scores (
  id uuid primary key default gen_random_uuid(),
  reporting_month date not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role_at_calc text not null,
  team_id_at_calc uuid references public.teams(id) on delete set null,
  department_at_calc text,
  settings_version_id uuid references public.kpi_settings(id),
  attendance_score numeric(6,2),
  ontime_score numeric(6,2),
  task_delivery_score numeric(6,2),
  drawing_quality_score numeric(6,2),
  ownership_score numeric(6,2),
  effective_weights jsonb not null default '{}'::jsonb,
  missing_components text[] not null default array[]::text[],
  adjustment_total numeric(6,2) not null default 0,
  overall_kpi numeric(6,2),
  rating text,
  previous_month_kpi numeric(6,2),
  trend_delta numeric(6,2),
  insufficient_data boolean not null default false,
  is_locked boolean not null default false,
  locked_by uuid references public.profiles(id) on delete set null,
  locked_at timestamptz,
  calculated_at timestamptz not null default now(),
  unique (reporting_month, user_id)
);
create index if not exists kpi_scores_month_idx on public.kpi_monthly_scores(reporting_month desc);
create index if not exists kpi_scores_user_idx on public.kpi_monthly_scores(user_id, reporting_month desc);

create table if not exists public.kpi_score_details (
  id uuid primary key default gen_random_uuid(),
  monthly_score_id uuid not null references public.kpi_monthly_scores(id) on delete cascade,
  reporting_month date not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  component text not null check (component in ('attendance', 'ontime', 'task_delivery', 'drawing_quality', 'ownership')),
  raw_metrics jsonb not null default '{}'::jsonb,
  source_records jsonb not null default '[]'::jsonb,
  formula_explanation text,
  calculated_at timestamptz not null default now(),
  unique (reporting_month, user_id, component)
);
create index if not exists kpi_details_score_idx on public.kpi_score_details(monthly_score_id);

create table if not exists public.kpi_adjustments (
  id uuid primary key default gen_random_uuid(),
  reporting_month date not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  component text not null check (component in ('overall', 'attendance', 'ontime', 'task_delivery', 'drawing_quality', 'ownership')),
  delta numeric(6,2) not null check (delta between -50 and 50),
  reason text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists kpi_adj_month_user_idx on public.kpi_adjustments(reporting_month, user_id);

create table if not exists public.kpi_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  previous_data jsonb,
  new_data jsonb,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists kpi_audit_created_idx on public.kpi_audit(created_at desc);

-- -----------------------------------------------------------------------------
-- 7. QC DATABASE CALCULATION & WORKFLOW FUNCTIONS
-- -----------------------------------------------------------------------------
create or replace function public.qc_score_to_grade(p_score numeric) returns text
language sql immutable as $$
  select case
    when p_score >= 95 then 'A+'
    when p_score >= 82.5 then 'A'
    when p_score >= 65 then 'B'
    when p_score >= 45 then 'C'
    else 'D'
  end;
$$;

create or replace function public.qc_calc_pdf_metrics(
  p_formula_id uuid,
  p_page_count integer,
  p_rfi integer,
  p_dm integer,
  p_rep integer,
  p_arch integer,
  p_const integer,
  p_spec integer,
  p_typ integer
) returns table (
  basic_errors integer,
  critical_errors integer,
  raw_error_density numeric,
  error_density numeric,
  quality_grade text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_f public.qc_formula_versions%rowtype;
  v_counts jsonb;
  v_basic integer := 0;
  v_crit integer := 0;
  v_cat text;
  v_raw numeric;
  v_eff numeric;
  v_prec integer;
  v_ap numeric;
  v_a numeric;
  v_b numeric;
  v_c numeric;
  v_grade text;
begin
  if p_page_count is null or p_page_count <= 0 then
    raise exception 'Page count must be greater than zero.';
  end if;
  if least(p_rfi, p_dm, p_rep, p_arch, p_const, p_spec, p_typ) < 0 then
    raise exception 'Error counts cannot be negative.';
  end if;

  if p_formula_id is not null then
    select * into v_f from public.qc_formula_versions where id = p_formula_id;
  else
    select * into v_f from public.qc_formula_versions where is_active = true order by version_number desc limit 1;
  end if;
  if not found then
    raise exception 'No active QC formula version found.';
  end if;

  v_counts := jsonb_build_object(
    'rfi_conflict_errors', coalesce(p_rfi, 0),
    'drawing_mismatch_errors', coalesce(p_dm, 0),
    'repeated_errors', coalesce(p_rep, 0),
    'arch_drawing_mismatch_errors', coalesce(p_arch, 0),
    'construction_errors', coalesce(p_const, 0),
    'spec_mismatch_errors', coalesce(p_spec, 0),
    'typical_errors', coalesce(p_typ, 0)
  );

  foreach v_cat in array v_f.basic_categories loop
    v_basic := v_basic + coalesce((v_counts ->> v_cat)::integer, 0);
  end loop;
  foreach v_cat in array v_f.critical_categories loop
    v_crit := v_crit + coalesce((v_counts ->> v_cat)::integer, 0);
  end loop;

  v_prec := coalesce(v_f.decimal_precision, 2);
  v_raw := round(((v_basic * v_f.basic_weight) + (v_crit * v_f.critical_weight)) / p_page_count::numeric, v_prec);
  if v_f.density_method = 'normalized_0_1' then
    v_eff := round(least(1.0, v_raw / greatest(v_f.density_scale_max, 0.0001)), v_prec);
  else
    v_eff := v_raw;
  end if;

  v_ap := coalesce((v_f.grade_thresholds ->> 'a_plus_max')::numeric, 0.5);
  v_a  := coalesce((v_f.grade_thresholds ->> 'a_max')::numeric, 1.0);
  v_b  := coalesce((v_f.grade_thresholds ->> 'b_max')::numeric, 2.0);
  v_c  := coalesce((v_f.grade_thresholds ->> 'c_max')::numeric, 4.0);

  -- Non-overlapping boundary rules evaluated on original raw_error_density (standard) or effective density
  if v_raw <= v_ap then v_grade := 'A+';
  elsif v_raw <= v_a then v_grade := 'A';
  elsif v_raw <= v_b then v_grade := 'B';
  elsif v_raw <= v_c then v_grade := 'C';
  else v_grade := 'D';
  end if;

  return query select v_basic, v_crit, v_raw, v_eff, v_grade;
end;
$$;

create or replace function public.qc_push_notification(
  p_recipient uuid,
  p_type text,
  p_title text,
  p_message text,
  p_project uuid default null,
  p_drawing uuid default null,
  p_pdf uuid default null,
  p_revision uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_recipient is null or p_recipient = auth.uid() then
    return;
  end if;
  insert into public.qc_notifications (
    recipient_id, actor_id, project_id, drawing_id, pdf_id, revision_id, type, title, message
  ) values (
    p_recipient, auth.uid(), p_project, p_drawing, p_pdf, p_revision, p_type, p_title, p_message
  );
end;
$$;

create or replace function public.qc_save_pdf_review(
  p_revision_id uuid,
  p_page_count integer,
  p_rfi integer,
  p_dm integer,
  p_rep integer,
  p_arch integer,
  p_const integer,
  p_spec integer,
  p_typ integer,
  p_status text,
  p_remarks text default null,
  p_marked_up_path text default null
) returns public.qc_pdf_reviews
language plpgsql security definer set search_path = public as $$
declare
  v_rev public.qc_pdf_revisions%rowtype;
  v_pdf public.qc_pdfs%rowtype;
  v_formula_id uuid;
  v_calc record;
  v_old_review public.qc_pdf_reviews%rowtype;
  v_result public.qc_pdf_reviews%rowtype;
  v_rev_status text;
begin
  if not public.qc_is_qc_or_admin() then
    raise exception 'Only authorized QC or Admin users can submit QC reviews.';
  end if;
  if p_status not in ('draft', 'submitted', 'rework_requested', 'approved') then
    raise exception 'Invalid review status: %', p_status;
  end if;

  select * into v_rev from public.qc_pdf_revisions where id = p_revision_id;
  if not found then raise exception 'PDF revision not found.'; end if;
  select * into v_pdf from public.qc_pdfs where id = v_rev.pdf_id;

  -- Keep historical formula version if updating an existing review; otherwise use active formula
  select * into v_old_review from public.qc_pdf_reviews where revision_id = p_revision_id;
  if found then
    if v_old_review.status <> 'draft' then
      raise exception 'This revision has a finalized QC decision and cannot be edited. Upload a new revision after rework.';
    end if;
    v_formula_id := v_old_review.formula_version_id;
  else
    select id into v_formula_id from public.qc_formula_versions where is_active = true order by version_number desc limit 1;
  end if;

  select * into v_calc from public.qc_calc_pdf_metrics(
    v_formula_id, p_page_count, p_rfi, p_dm, p_rep, p_arch, p_const, p_spec, p_typ
  );

  insert into public.qc_pdf_reviews (
    revision_id, pdf_id, project_id, drawing_id, reviewer_id, formula_version_id,
    page_count, rfi_conflict_errors, drawing_mismatch_errors, repeated_errors,
    arch_drawing_mismatch_errors, construction_errors, spec_mismatch_errors, typical_errors,
    basic_errors, critical_errors, raw_error_density, error_density, quality_grade,
    status, remarks, reviewed_at, updated_at
  ) values (
    p_revision_id, v_rev.pdf_id, v_rev.project_id, v_rev.drawing_id, auth.uid(), v_formula_id,
    p_page_count, p_rfi, p_dm, p_rep, p_arch, p_const, p_spec, p_typ,
    v_calc.basic_errors, v_calc.critical_errors, v_calc.raw_error_density, v_calc.error_density, v_calc.quality_grade,
    p_status, p_remarks, case when p_status <> 'draft' then now() else null end, now()
  )
  on conflict (revision_id) do update set
    reviewer_id = auth.uid(),
    page_count = excluded.page_count,
    rfi_conflict_errors = excluded.rfi_conflict_errors,
    drawing_mismatch_errors = excluded.drawing_mismatch_errors,
    repeated_errors = excluded.repeated_errors,
    arch_drawing_mismatch_errors = excluded.arch_drawing_mismatch_errors,
    construction_errors = excluded.construction_errors,
    spec_mismatch_errors = excluded.spec_mismatch_errors,
    typical_errors = excluded.typical_errors,
    basic_errors = excluded.basic_errors,
    critical_errors = excluded.critical_errors,
    raw_error_density = excluded.raw_error_density,
    error_density = excluded.error_density,
    quality_grade = excluded.quality_grade,
    status = excluded.status,
    remarks = excluded.remarks,
    reviewed_at = case when excluded.status <> 'draft' then coalesce(qc_pdf_reviews.reviewed_at, now()) else qc_pdf_reviews.reviewed_at end,
    updated_at = now()
  returning * into v_result;

  v_rev_status := case p_status
    when 'draft' then 'in_progress'
    when 'submitted' then 'reviewed'
    when 'rework_requested' then 'rework_requested'
    when 'approved' then 'approved'
  end;

  update public.qc_pdf_revisions set
    page_count = p_page_count,
    review_status = v_rev_status,
    marked_up_storage_path = coalesce(p_marked_up_path, marked_up_storage_path),
    updated_at = now()
  where id = p_revision_id;

  -- Update latest summary on parent PDF if this is the latest revision
  if v_pdf.latest_revision_id is null or v_pdf.latest_revision_id = p_revision_id then
    update public.qc_pdfs set
      latest_revision_id = p_revision_id,
      latest_revision_code = v_rev.revision_code,
      latest_status = v_rev_status,
      latest_density = v_calc.error_density,
      latest_grade = v_calc.quality_grade,
      updated_at = now()
    where id = v_rev.pdf_id;
  end if;

  -- Audit log
  insert into public.qc_audit_logs (actor_id, action, entity_type, entity_id, previous_data, new_data, reason)
  values (
    auth.uid(),
    case when v_old_review.id is null then 'qc_review_created' else 'qc_review_updated' end,
    'qc_pdf_reviews', v_result.id,
    case when v_old_review.id is not null then to_jsonb(v_old_review) else null end,
    to_jsonb(v_result),
    p_remarks
  );

  -- Notifications to assigned CAD engineer
  if p_status = 'rework_requested' then
    perform public.qc_push_notification(
      coalesce(v_rev.assigned_engineer_id, v_pdf.assigned_engineer_id),
      'rework_requested',
      'Rework Requested: ' || v_pdf.file_name || ' (' || v_rev.revision_code || ')',
      coalesce(p_remarks, 'Please correct errors and upload a new revision.'),   -- engineers are not shown the PDF grade
      v_rev.project_id, v_rev.drawing_id, v_rev.pdf_id, p_revision_id
    );
  elsif p_status = 'approved' then
    perform public.qc_push_notification(
      coalesce(v_rev.assigned_engineer_id, v_pdf.assigned_engineer_id),
      'qc_approved',
      'QC Approved: ' || v_pdf.file_name || ' (' || v_rev.revision_code || ')',
      'Approved by QC.',
      v_rev.project_id, v_rev.drawing_id, v_rev.pdf_id, p_revision_id
    );
  elsif p_status = 'submitted' then
    perform public.qc_push_notification(
      coalesce(v_rev.assigned_engineer_id, v_pdf.assigned_engineer_id),
      'qc_review_completed',
      'QC Review Completed: ' || v_pdf.file_name || ' (' || v_rev.revision_code || ')',
      'Basic errors: ' || v_calc.basic_errors || ', Critical errors: ' || v_calc.critical_errors || '.',
      v_rev.project_id, v_rev.drawing_id, v_rev.pdf_id, p_revision_id
    );
  end if;

  return v_result;
end;
$$;

create or replace function public.qc_submit_revision(
  p_pdf_id uuid,
  p_revision_code text,
  p_page_count integer,
  p_storage_path text default null,
  p_file_size bigint default null,
  p_rework_notes text default null,
  p_assigned_engineer_id uuid default null
) returns public.qc_pdf_revisions
language plpgsql security definer set search_path = public as $$
declare
  v_pdf public.qc_pdfs%rowtype;
  v_prev_id uuid;
  v_next_num integer;
  v_status text;
  v_rev public.qc_pdf_revisions%rowtype;
  v_qc_rec record;
begin
  select * into v_pdf from public.qc_pdfs where id = p_pdf_id for update;
  if not found then raise exception 'PDF not found.'; end if;
  if v_pdf.latest_status = 'approved' then
    raise exception 'This PDF is already approved. Uploading another revision is not allowed.';
  end if;
  if not public.qc_can_access_project(v_pdf.project_id) then
    raise exception 'You do not have permission to upload revisions for this project.';
  end if;
  if p_page_count is null or p_page_count <= 0 then
    raise exception 'Page count must be greater than zero.';
  end if;

  select id into v_prev_id from public.qc_pdf_revisions
  where pdf_id = p_pdf_id order by revision_number desc limit 1;

  select coalesce(max(revision_number), 0) + 1 into v_next_num
  from public.qc_pdf_revisions where pdf_id = p_pdf_id;

  v_status := case when v_prev_id is null then 'pending' else 'rework_submitted' end;

  insert into public.qc_pdf_revisions (
    pdf_id, project_id, drawing_id, revision_code, revision_number,
    previous_revision_id, storage_path, file_size, page_count,
    assigned_engineer_id, submitted_by, rework_notes, review_status
  ) values (
    p_pdf_id, v_pdf.project_id, v_pdf.drawing_id, trim(p_revision_code), v_next_num,
    v_prev_id, p_storage_path, p_file_size, p_page_count,
    coalesce(p_assigned_engineer_id, v_pdf.assigned_engineer_id, auth.uid()),
    auth.uid(), p_rework_notes, v_status
  )
  returning * into v_rev;

  update public.qc_pdfs set
    latest_revision_id = v_rev.id,
    latest_revision_code = v_rev.revision_code,
    latest_status = v_status,
    updated_at = now()
  where id = p_pdf_id;

  -- Notify assigned QC user(s)
  if v_pdf.assigned_qc_id is not null then
    perform public.qc_push_notification(
      v_pdf.assigned_qc_id,
      case when v_prev_id is null then 'new_pdf_assigned' else 'rework_submitted' end,
      case when v_prev_id is null then 'New PDF Ready for QC: ' else 'Rework Submitted: ' end || v_pdf.file_name || ' (' || v_rev.revision_code || ')',
      coalesce(p_rework_notes, 'New revision uploaded (' || p_page_count || ' pages) awaiting QC review.'),
      v_pdf.project_id, v_pdf.drawing_id, p_pdf_id, v_rev.id
    );
  end if;
  for v_qc_rec in
    select distinct uid as qc_user_id from (
      select qc_user_id as uid from public.qc_project_assignments where project_id = v_pdf.project_id
      union
      select id as uid from public.profiles
      where role = 'qc' and coalesce(is_active, true) = true
        and not exists (select 1 from public.qc_project_assignments where project_id = v_pdf.project_id)
    ) q
  loop
    if v_qc_rec.qc_user_id is distinct from v_pdf.assigned_qc_id then
      perform public.qc_push_notification(
        v_qc_rec.qc_user_id,
        case when v_prev_id is null then 'new_pdf_assigned' else 'rework_submitted' end,
        case when v_prev_id is null then 'New PDF Ready for QC: ' else 'Rework Submitted: ' end || v_pdf.file_name || ' (' || v_rev.revision_code || ')',
        coalesce(p_rework_notes, 'Revision ' || v_rev.revision_code || ' uploaded (' || p_page_count || ' pages).'),
        v_pdf.project_id, v_pdf.drawing_id, p_pdf_id, v_rev.id
      );
    end if;
  end loop;

  insert into public.qc_audit_logs (actor_id, action, entity_type, entity_id, new_data, reason)
  values (auth.uid(), 'qc_revision_uploaded', 'qc_pdf_revisions', v_rev.id, to_jsonb(v_rev), p_rework_notes);

  return v_rev;
end;
$$;

-- Level 2 & Level 3 Monthly QC Grade Calculation
create or replace function public.qc_calculate_monthly_grades(p_month date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_next_month date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_f public.qc_formula_versions%rowtype;
  v_is_locked boolean;
  v_proj record;
  v_score numeric;
  v_grade text;
  v_overall_score numeric;
  v_overall_grade text;
  v_elig_projects integer := 0;
  v_tot_drawings integer := 0;
  v_tot_pdfs integer := 0;
  v_tot_completed integer := 0;
  v_dist jsonb;
begin
  if not (public.qc_is_qc_or_admin() or public.qc_is_admin_or_hr()) then
    raise exception 'Not authorized to calculate monthly QC grades.';
  end if;

  select is_locked into v_is_locked from public.qc_monthly_overall_grades where reporting_month = v_month;
  if coalesce(v_is_locked, false) then
    raise exception 'Monthly QC report for % is locked and cannot be modified.', to_char(v_month, 'YYYY-MM');
  end if;

  select * into v_f from public.qc_formula_versions where is_active = true order by version_number desc limit 1;

  for v_proj in
    with eligible_reviews as (
      select distinct on (case when v_f.revision_month_rule = 'latest_approved' then r.pdf_id else r.id end)
        r.id, r.project_id, r.pdf_id, r.page_count, r.quality_grade, r.reviewed_at,
        coalesce((v_f.grade_score_map ->> r.quality_grade)::numeric, 0) as numeric_score
      from public.qc_pdf_reviews r
      where r.status in ('submitted', 'approved', 'rework_requested')
        and r.reviewed_at is not null
        and (r.reviewed_at at time zone 'Asia/Kolkata')::date >= v_month
        and (r.reviewed_at at time zone 'Asia/Kolkata')::date < v_next_month
      order by
        case when v_f.revision_month_rule = 'latest_approved' then r.pdf_id else r.id end,
        case when r.status = 'approved' then 0 else 1 end,
        r.reviewed_at desc
    )
    select
      er.project_id,
      count(distinct er.pdf_id)::integer as eligible_pdfs,
      count(*)::integer as completed_reviews,
      case when v_f.project_agg_method = 'page_weighted' and sum(er.page_count) > 0
        then round(sum(er.numeric_score * er.page_count) / sum(er.page_count), 2)
        else round(avg(er.numeric_score), 2)
      end as avg_score,
      (select count(*)::integer from public.qc_drawings d where d.project_id = er.project_id) as total_drawings,
      (select count(*)::integer from public.qc_pdfs p where p.project_id = er.project_id) as total_pdfs,
      (select count(*)::integer from public.qc_pdf_revisions rv where rv.project_id = er.project_id and rv.review_status in ('pending','in_progress','rework_submitted','re_review')) as pending_reviews
    from eligible_reviews er
    group by er.project_id
  loop
    v_score := v_proj.avg_score;
    v_grade := public.qc_score_to_grade(v_score);

    insert into public.qc_monthly_project_grades (
      reporting_month, project_id, formula_version_id,
      total_drawings, total_pdfs, eligible_pdfs, completed_reviews, pending_reviews,
      monthly_score, monthly_grade, agg_method, calculated_at
    ) values (
      v_month, v_proj.project_id, v_f.id,
      v_proj.total_drawings, v_proj.total_pdfs, v_proj.eligible_pdfs, v_proj.completed_reviews, v_proj.pending_reviews,
      v_score, v_grade, v_f.project_agg_method, now()
    )
    on conflict (reporting_month, project_id) do update set
      formula_version_id = excluded.formula_version_id,
      total_drawings = excluded.total_drawings,
      total_pdfs = excluded.total_pdfs,
      eligible_pdfs = excluded.eligible_pdfs,
      completed_reviews = excluded.completed_reviews,
      pending_reviews = excluded.pending_reviews,
      monthly_score = excluded.monthly_score,
      monthly_grade = excluded.monthly_grade,
      agg_method = excluded.agg_method,
      calculated_at = now()
    where qc_monthly_project_grades.is_locked = false;

    v_elig_projects := v_elig_projects + 1;
    v_tot_drawings := v_tot_drawings + v_proj.total_drawings;
    v_tot_pdfs := v_tot_pdfs + v_proj.total_pdfs;
    v_tot_completed := v_tot_completed + v_proj.completed_reviews;
  end loop;

  -- Overall Monthly QC Grade (Level 3: equal weight across eligible projects)
  if v_elig_projects > 0 then
    select round(avg(coalesce((v_f.grade_score_map ->> monthly_grade)::numeric, monthly_score)), 2)
    into v_overall_score
    from public.qc_monthly_project_grades
    where reporting_month = v_month;

    v_overall_grade := public.qc_score_to_grade(v_overall_score);

    select coalesce(jsonb_object_agg(quality_grade, cnt), '{}'::jsonb)
    into v_dist
    from (
      select quality_grade, count(*)::integer as cnt
      from public.qc_pdf_reviews
      where status in ('submitted', 'approved', 'rework_requested')
        and reviewed_at is not null
        and (reviewed_at at time zone 'Asia/Kolkata')::date >= v_month
        and (reviewed_at at time zone 'Asia/Kolkata')::date < v_next_month
      group by quality_grade
    ) t;

    insert into public.qc_monthly_overall_grades (
      reporting_month, formula_version_id, eligible_projects, total_drawings,
      total_pdfs, completed_reviews, overall_score, overall_grade, grade_distribution, calculated_at
    ) values (
      v_month, v_f.id, v_elig_projects, v_tot_drawings,
      v_tot_pdfs, v_tot_completed, v_overall_score, v_overall_grade, v_dist, now()
    )
    on conflict (reporting_month) do update set
      formula_version_id = excluded.formula_version_id,
      eligible_projects = excluded.eligible_projects,
      total_drawings = excluded.total_drawings,
      total_pdfs = excluded.total_pdfs,
      completed_reviews = excluded.completed_reviews,
      overall_score = excluded.overall_score,
      overall_grade = excluded.overall_grade,
      grade_distribution = excluded.grade_distribution,
      calculated_at = now()
    where qc_monthly_overall_grades.is_locked = false;
  end if;

  insert into public.qc_audit_logs (actor_id, action, entity_type, new_data)
  values (auth.uid(), 'qc_monthly_calculated', 'qc_monthly_overall_grades',
    jsonb_build_object('month', v_month, 'eligible_projects', v_elig_projects, 'overall_score', v_overall_score, 'overall_grade', v_overall_grade));

  return jsonb_build_object(
    'reporting_month', v_month,
    'eligible_projects', v_elig_projects,
    'overall_score', v_overall_score,
    'overall_grade', v_overall_grade
  );
end;
$$;

create or replace function public.qc_lock_monthly_report(p_month date, p_lock boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
begin
  if not public.qc_is_qc_or_admin() then
    raise exception 'Only Admin or QC Lead/Manager can lock monthly QC reports.';
  end if;
  update public.qc_monthly_project_grades
  set is_locked = p_lock, locked_by = case when p_lock then auth.uid() else null end, locked_at = case when p_lock then now() else null end
  where reporting_month = v_month;
  update public.qc_monthly_overall_grades
  set is_locked = p_lock, locked_by = case when p_lock then auth.uid() else null end, locked_at = case when p_lock then now() else null end
  where reporting_month = v_month;

  insert into public.qc_audit_logs (actor_id, action, entity_type, new_data)
  values (auth.uid(), case when p_lock then 'qc_month_locked' else 'qc_month_unlocked' end,
    'qc_monthly_overall_grades', jsonb_build_object('month', v_month, 'is_locked', p_lock));
end;
$$;

-- Create new QC formula version & activate
create or replace function public.qc_create_formula_version(
  p_name text,
  p_basic_categories text[],
  p_critical_categories text[],
  p_basic_weight numeric,
  p_critical_weight numeric,
  p_density_method text,
  p_density_scale_max numeric,
  p_decimal_precision integer,
  p_grade_thresholds jsonb,
  p_grade_score_map jsonb,
  p_project_agg_method text,
  p_revision_month_rule text,
  p_change_reason text
) returns public.qc_formula_versions
language plpgsql security definer set search_path = public as $$
declare
  v_prev public.qc_formula_versions%rowtype;
  v_next_ver integer;
  v_new public.qc_formula_versions%rowtype;
  v_ap numeric := (p_grade_thresholds ->> 'a_plus_max')::numeric;
  v_a  numeric := (p_grade_thresholds ->> 'a_max')::numeric;
  v_b  numeric := (p_grade_thresholds ->> 'b_max')::numeric;
  v_c  numeric := (p_grade_thresholds ->> 'c_max')::numeric;
begin
  if not public.qc_is_qc_or_admin() then
    raise exception 'Only Admin or authorized QC users can update QC formula settings.';
  end if;
  if not (v_ap > 0 and v_a > v_ap and v_b > v_a and v_c > v_b) then
    raise exception 'Grade thresholds must be strictly increasing and non-overlapping (A+ < A < B < C).';
  end if;

  select * into v_prev from public.qc_formula_versions where is_active = true order by version_number desc limit 1;
  select coalesce(max(version_number), 0) + 1 into v_next_ver from public.qc_formula_versions;

  update public.qc_formula_versions set is_active = false where is_active = true;

  insert into public.qc_formula_versions (
    version_number, name, is_active, basic_categories, critical_categories,
    basic_weight, critical_weight, density_method, density_scale_max, decimal_precision,
    grade_thresholds, grade_score_map, project_agg_method, revision_month_rule,
    change_reason, previous_version_id, created_by
  ) values (
    v_next_ver, p_name, true, p_basic_categories, p_critical_categories,
    p_basic_weight, p_critical_weight, p_density_method, p_density_scale_max, p_decimal_precision,
    p_grade_thresholds, p_grade_score_map, p_project_agg_method, p_revision_month_rule,
    p_change_reason, v_prev.id, auth.uid()
  )
  returning * into v_new;

  insert into public.qc_audit_logs (actor_id, action, entity_type, entity_id, previous_data, new_data, reason)
  values (auth.uid(), 'qc_formula_updated', 'qc_formula_versions', v_new.id, to_jsonb(v_prev), to_jsonb(v_new), p_change_reason);

  return v_new;
end;
$$;

create or replace function public.qc_restore_formula_version(p_version_id uuid, p_reason text default 'Restored previous formula version')
returns public.qc_formula_versions
language plpgsql security definer set search_path = public as $$
declare
  v_prev public.qc_formula_versions%rowtype;
  v_target public.qc_formula_versions%rowtype;
begin
  if not public.qc_is_qc_or_admin() then
    raise exception 'Not authorized to restore QC formula versions.';
  end if;
  select * into v_target from public.qc_formula_versions where id = p_version_id;
  if not found then raise exception 'Formula version not found.'; end if;
  select * into v_prev from public.qc_formula_versions where is_active = true order by version_number desc limit 1;

  update public.qc_formula_versions set is_active = false where is_active = true;
  update public.qc_formula_versions set is_active = true where id = p_version_id returning * into v_target;

  insert into public.qc_audit_logs (actor_id, action, entity_type, entity_id, previous_data, new_data, reason)
  values (auth.uid(), 'qc_formula_restored', 'qc_formula_versions', v_target.id, to_jsonb(v_prev), to_jsonb(v_target), p_reason);

  return v_target;
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. KPI DATABASE-SIDE CALCULATION ENGINE & AUTOMATION
-- -----------------------------------------------------------------------------
create or replace function public.kpi_rating_for(p_score numeric, p_thresholds jsonb) returns text
language plpgsql immutable as $$
declare
  v_out numeric := coalesce((p_thresholds ->> 'outstanding_min')::numeric, 90);
  v_exc numeric := coalesce((p_thresholds ->> 'excellent_min')::numeric, 80);
  v_gd  numeric := coalesce((p_thresholds ->> 'good_min')::numeric, 70);
  v_ni  numeric := coalesce((p_thresholds ->> 'needs_improvement_min')::numeric, 60);
begin
  if p_score is null then return null; end if;
  if p_score >= v_out then return 'Outstanding';
  elsif p_score >= v_exc then return 'Excellent';
  elsif p_score >= v_gd then return 'Good';
  elsif p_score >= v_ni then return 'Needs Improvement';
  else return 'At Risk';
  end if;
end;
$$;

create or replace function public.kpi_calculate_month(p_month date, p_user_id uuid default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_month_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_effective_end date;
  v_prev_month date := (date_trunc('month', p_month) - interval '1 month')::date;
  v_s public.kpi_settings%rowtype;
  v_u record;
  v_locked boolean;
  v_expected_days integer;
  v_leave_days integer;
  v_holiday_days integer;
  v_weekend_days integer;
  v_present_days integer;
  v_ontime_days integer;
  v_late_days integer;
  v_att_score numeric;
  v_ontime_score numeric;
  v_task_score numeric;
  v_task_weight_sum numeric;
  v_task_earned_sum numeric;
  v_task_count integer;
  v_task_records jsonb;
  v_qual_score numeric;
  v_qual_records jsonb;
  v_own_score numeric;
  v_own_metrics jsonb;
  v_missing text[];
  v_w_att numeric;
  v_w_ont numeric;
  v_w_tsk numeric;
  v_w_qul numeric;
  v_w_own numeric;
  v_active_weight_sum numeric;
  v_eff_weights jsonb;
  v_overall numeric;
  v_adj_total numeric;
  v_prev_kpi numeric;
  v_rating text;
  v_insuff boolean;
  v_score_id uuid;
  v_team_id uuid;
  v_count integer := 0;
  v_cutoff_time time;
begin
  -- Allow pg_cron (auth.uid() is null) or Admin/HR
  if auth.uid() is not null and not public.qc_is_admin_or_hr() then
    raise exception 'Only Admin or HR can run organization-wide KPI calculations.';
  end if;

  select * into v_s from public.kpi_settings where is_active = true order by version_number desc limit 1;
  if not found then raise exception 'No active KPI settings found.'; end if;

  v_cutoff_time := coalesce(v_s.late_cutoff, '08:30')::time;
  v_effective_end := case
    when v_s.partial_month_enabled and v_month = date_trunc('month', v_today_ist)::date then least(v_month_end, v_today_ist)
    else v_month_end
  end;

  for v_u in
    select p.id, p.full_name, p.role, p.department, p.is_active
    from public.profiles p
    where p.role in ('employee', 'team_lead', 'project_manager')
      and coalesce(p.is_active, true) = true
      and (p_user_id is null or p.id = p_user_id)
  loop
    -- Skip locked monthly snapshots
    select is_locked into v_locked
    from public.kpi_monthly_scores
    where reporting_month = v_month and user_id = v_u.id;
    if coalesce(v_locked, false) then
      continue;
    end if;

    -- Resolve team at time of calculation
    select coalesce(
      (select t.id from public.teams t where t.team_lead_id = v_u.id limit 1),
      (select tm.team_id from public.team_members tm where tm.employee_id = v_u.id limit 1)
    ) into v_team_id;

    -- 1 & 2. ATTENDANCE & ON-TIME PERFORMANCE (Asia/Kolkata, excluding weekends, holidays, approved leaves)
    with cal as (
      select d::date as dt
      from generate_series(v_month, v_effective_end, interval '1 day') d
    ),
    day_flags as (
      select
        c.dt,
        (extract(dow from c.dt) in (0, 6)) as is_weekend,
        exists (select 1 from public.kpi_holidays h where h.holiday_date = c.dt) as is_holiday,
        exists (
          select 1 from public.leave_requests lr
          where lr.employee_id = v_u.id
            and lr.status = 'approved'
            and c.dt between lr.start_date and lr.end_date
        ) as is_approved_leave
      from cal c
    )
    select
      count(*) filter (where is_weekend)::integer,
      count(*) filter (where not is_weekend and is_holiday)::integer,
      count(*) filter (where not is_weekend and not is_holiday and is_approved_leave)::integer,
      count(*) filter (where not is_weekend and not is_holiday and not is_approved_leave)::integer
    into v_weekend_days, v_holiday_days, v_leave_days, v_expected_days
    from day_flags;

    -- Deduplicate multiple attendance rows per date by earliest check_in
    with att_dedup as (
      select
        a.attendance_date,
        min(a.check_in) as first_in,
        bool_or(a.status in ('present', 'late')) as was_present
      from public.attendance a
      where a.employee_id = v_u.id
        and a.attendance_date between v_month and v_effective_end
      group by a.attendance_date
    )
    select
      count(*) filter (where was_present)::integer,
      count(*) filter (where was_present and first_in is not null and (first_in at time zone coalesce(v_s.timezone, 'Asia/Kolkata'))::time <= v_cutoff_time)::integer,
      count(*) filter (where was_present and first_in is not null and (first_in at time zone coalesce(v_s.timezone, 'Asia/Kolkata'))::time > v_cutoff_time)::integer
    into v_present_days, v_ontime_days, v_late_days
    from att_dedup;

    if v_expected_days >= v_s.min_expected_days then
      v_att_score := round(least(100.0, (v_present_days::numeric / v_expected_days::numeric) * 100.0), 2);
      if v_present_days > 0 then
        v_ontime_score := round(least(100.0, (v_ontime_days::numeric / v_present_days::numeric) * 100.0), 2);
      else
        v_ontime_score := 0;
      end if;
    else
      v_att_score := null;
      v_ontime_score := null;
    end if;

    -- 3. TASK DELIVERY (deduped across task_assignees & tasks.assigned_to, excluding cancelled, no due_date, approved external blockers)
    with user_tasks as (
      select distinct t.id, t.title, t.project_id, t.priority, t.status, t.due_date,
             coalesce(t.completed_at, case when t.status = 'completed' then t.updated_at else null end) as comp_at,
             t.external_blocker_reason, t.external_blocker_approved_by
      from public.tasks t
      left join public.task_assignees ta on ta.task_id = t.id
      where (t.assigned_to = v_u.id or ta.user_id = v_u.id)
        and t.parent_task_id is null
        and t.status <> 'cancelled'
        and t.due_date is not null
        and t.due_date between v_month and v_month_end
        and not (v_s.external_blocker_excluded and t.external_blocker_reason is not null and t.external_blocker_approved_by is not null)
    ),
    scored_tasks as (
      select
        ut.*,
        coalesce((v_s.task_priority_weights ->> coalesce(ut.priority, 'medium'))::numeric, 2) as p_weight,
        case
          when ut.status = 'completed' and (ut.comp_at at time zone 'Asia/Kolkata')::date <= ut.due_date then 1.0
          when ut.status = 'completed' then
            case
              when ((ut.comp_at at time zone 'Asia/Kolkata')::date - ut.due_date) <= 2 then coalesce((v_s.late_task_rules ->> 'days_1_2')::numeric, 0.75)
              when ((ut.comp_at at time zone 'Asia/Kolkata')::date - ut.due_date) <= 5 then coalesce((v_s.late_task_rules ->> 'days_3_5')::numeric, 0.50)
              else coalesce((v_s.late_task_rules ->> 'days_over_5')::numeric, 0.25)
            end
          when ut.due_date < v_today_ist then 0.0
          else null -- still open and not yet overdue
        end as credit,
        case
          when ut.status = 'completed' then greatest(0, (ut.comp_at at time zone 'Asia/Kolkata')::date - ut.due_date)
          when ut.due_date < v_today_ist then (v_today_ist - ut.due_date)
          else 0
        end as days_late
      from user_tasks ut
    )
    select
      count(*) filter (where credit is not null)::integer,
      coalesce(sum(p_weight) filter (where credit is not null), 0),
      coalesce(sum(p_weight * credit) filter (where credit is not null), 0),
      coalesce(jsonb_agg(jsonb_build_object(
        'task_id', id, 'title', title, 'project_id', project_id, 'priority', priority,
        'due_date', due_date, 'completed_at', comp_at, 'status', status,
        'days_late', days_late, 'credit', credit, 'weight', p_weight,
        'blocked_reason', external_blocker_reason
      )) filter (where credit is not null), '[]'::jsonb)
    into v_task_count, v_task_weight_sum, v_task_earned_sum, v_task_records
    from scored_tasks;

    if v_task_count >= greatest(1, v_s.min_tasks_required) and v_task_weight_sum > 0 then
      v_task_score := round((v_task_earned_sum / v_task_weight_sum) * 100.0, 2);
    else
      v_task_score := null;
    end if;

    -- 4. DRAWING QUALITY (Attributed from approved QC PDF reviews / project monthly grades)
    with my_qc as (
      select
        r.id as review_id, r.project_id, r.drawing_id, r.pdf_id, r.quality_grade, r.reviewed_at,
        rev.revision_code,
        coalesce((v_s.grade_score_map ->> r.quality_grade)::numeric, 0) as score_val,
        'direct_pdf_engineer' as attribution
      from public.qc_pdf_reviews r
      join public.qc_pdf_revisions rev on rev.id = r.revision_id
      join public.qc_pdfs p on p.id = r.pdf_id
      where r.status in ('submitted', 'approved', 'rework_requested')
        and r.reviewed_at is not null
        and (r.reviewed_at at time zone 'Asia/Kolkata')::date between v_month and v_month_end
        and (
          coalesce(rev.assigned_engineer_id, p.assigned_engineer_id) = v_u.id
          or (v_u.role = 'team_lead' and coalesce(rev.assigned_engineer_id, p.assigned_engineer_id) in (
            select tm.employee_id from public.team_members tm
            join public.teams t on t.id = tm.team_id
            where t.team_lead_id = v_u.id
          ))
        )
    )
    select
      case when count(*) > 0 then round(avg(score_val), 2) else null end,
      coalesce(jsonb_agg(jsonb_build_object(
        'review_id', review_id, 'project_id', project_id, 'drawing_id', drawing_id,
        'pdf_id', pdf_id, 'revision_code', revision_code, 'grade', quality_grade,
        'score', score_val, 'reviewed_at', reviewed_at, 'attribution', attribution
      )), '[]'::jsonb)
    into v_qual_score, v_qual_records
    from my_qc;

    -- 5. OWNERSHIP / RESPONSIBILITY (Real activity: status updates, comments, worklogs, rework responsiveness)
    with own_data as (
      select
        (select count(*)::integer from public.task_activity ta where ta.actor_id = v_u.id and (ta.created_at at time zone 'Asia/Kolkata')::date between v_month and v_effective_end) as status_updates,
        (select count(*)::integer from public.task_comments tc where tc.author_id = v_u.id and (tc.created_at at time zone 'Asia/Kolkata')::date between v_month and v_effective_end) as comments_count,
        (select coalesce(sum(tw.hours), 0)::numeric from public.task_worklogs tw where tw.user_id = v_u.id and tw.log_date between v_month and v_effective_end) as logged_hours,
        (select count(*)::integer from public.qc_pdf_revisions rv where rv.assigned_engineer_id = v_u.id and rv.review_status = 'rework_requested' and (rv.updated_at at time zone 'Asia/Kolkata')::date between v_month and v_effective_end) as open_rework,
        (select count(*)::integer from public.qc_pdf_revisions rv where rv.assigned_engineer_id = v_u.id and rv.review_status in ('rework_submitted','approved') and rv.revision_number > 1 and (rv.submitted_at at time zone 'Asia/Kolkata')::date between v_month and v_effective_end) as resolved_rework
    )
    select
      case
        when status_updates = 0 and comments_count = 0 and logged_hours = 0 and open_rework = 0 and resolved_rework = 0 and v_present_days = 0 then null
        else round(
          least(100.0, greatest(0.0,
            50.0
            + least(20.0, status_updates * 2.0)
            + least(15.0, comments_count * 2.5)
            + least(15.0, logged_hours * 0.5)
            + least(10.0, resolved_rework * 5.0)
            - least(25.0, open_rework * 8.0)
          )), 2
        )
      end,
      jsonb_build_object(
        'status_updates', status_updates,
        'comments_count', comments_count,
        'logged_hours', logged_hours,
        'open_rework', open_rework,
        'resolved_rework', resolved_rework
      )
    into v_own_score, v_own_metrics
    from own_data;

    -- Combine with proportional weight redistribution for missing components
    v_missing := array[]::text[];
    v_w_att := case when v_att_score is not null then v_s.attendance_weight else 0 end;
    v_w_ont := case when v_ontime_score is not null then v_s.ontime_weight else 0 end;
    v_w_tsk := case when v_task_score is not null then v_s.task_delivery_weight else 0 end;
    v_w_qul := case when v_qual_score is not null then v_s.drawing_quality_weight else 0 end;
    v_w_own := case when v_own_score is not null then v_s.ownership_weight else 0 end;

    if v_att_score is null then v_missing := array_append(v_missing, 'attendance'); end if;
    if v_ontime_score is null then v_missing := array_append(v_missing, 'ontime'); end if;
    if v_task_score is null then v_missing := array_append(v_missing, 'task_delivery'); end if;
    if v_qual_score is null then v_missing := array_append(v_missing, 'drawing_quality'); end if;
    if v_own_score is null then v_missing := array_append(v_missing, 'ownership'); end if;

    v_active_weight_sum := v_w_att + v_w_ont + v_w_tsk + v_w_qul + v_w_own;

    select coalesce(sum(delta), 0) into v_adj_total
    from public.kpi_adjustments
    where reporting_month = v_month and user_id = v_u.id;

    if v_active_weight_sum <= 0 then
      v_insuff := true;
      v_overall := null;
      v_rating := null;
      v_eff_weights := '{}'::jsonb;
    else
      v_insuff := false;
      if v_s.missing_component_mode = 'redistribute' then
        v_eff_weights := jsonb_build_object(
          'attendance', round((v_w_att / v_active_weight_sum) * 100.0, 2),
          'ontime', round((v_w_ont / v_active_weight_sum) * 100.0, 2),
          'task_delivery', round((v_w_tsk / v_active_weight_sum) * 100.0, 2),
          'drawing_quality', round((v_w_qul / v_active_weight_sum) * 100.0, 2),
          'ownership', round((v_w_own / v_active_weight_sum) * 100.0, 2)
        );
        v_overall := round(
          least(100.0, greatest(0.0, (
            coalesce(v_att_score, 0) * (v_w_att / v_active_weight_sum)
            + coalesce(v_ontime_score, 0) * (v_w_ont / v_active_weight_sum)
            + coalesce(v_task_score, 0) * (v_w_tsk / v_active_weight_sum)
            + coalesce(v_qual_score, 0) * (v_w_qul / v_active_weight_sum)
            + coalesce(v_own_score, 0) * (v_w_own / v_active_weight_sum)
          ) + v_adj_total)), 2
        );
      else
        v_eff_weights := jsonb_build_object(
          'attendance', v_s.attendance_weight, 'ontime', v_s.ontime_weight,
          'task_delivery', v_s.task_delivery_weight, 'drawing_quality', v_s.drawing_quality_weight,
          'ownership', v_s.ownership_weight
        );
        v_overall := round(
          least(100.0, greatest(0.0, (
            coalesce(v_att_score, 0) * v_s.attendance_weight
            + coalesce(v_ontime_score, 0) * v_s.ontime_weight
            + coalesce(v_task_score, 0) * v_s.task_delivery_weight
            + coalesce(v_qual_score, 0) * v_s.drawing_quality_weight
            + coalesce(v_own_score, 0) * v_s.ownership_weight
          ) / 100.0 + v_adj_total)), 2
        );
      end if;
      v_rating := public.kpi_rating_for(v_overall, v_s.rating_thresholds);
    end if;

    select overall_kpi into v_prev_kpi
    from public.kpi_monthly_scores
    where reporting_month = v_prev_month and user_id = v_u.id;

    insert into public.kpi_monthly_scores (
      reporting_month, user_id, role_at_calc, team_id_at_calc, department_at_calc,
      settings_version_id, attendance_score, ontime_score, task_delivery_score,
      drawing_quality_score, ownership_score, effective_weights, missing_components,
      adjustment_total, overall_kpi, rating, previous_month_kpi,
      trend_delta, insufficient_data, calculated_at
    ) values (
      v_month, v_u.id, v_u.role, v_team_id, v_u.department,
      v_s.id, v_att_score, v_ontime_score, v_task_score,
      v_qual_score, v_own_score, v_eff_weights, v_missing,
      v_adj_total, v_overall, v_rating, v_prev_kpi,
      case when v_overall is not null and v_prev_kpi is not null then round(v_overall - v_prev_kpi, 2) else null end,
      v_insuff, now()
    )
    on conflict (reporting_month, user_id) do update set
      role_at_calc = excluded.role_at_calc,
      team_id_at_calc = excluded.team_id_at_calc,
      department_at_calc = excluded.department_at_calc,
      settings_version_id = excluded.settings_version_id,
      attendance_score = excluded.attendance_score,
      ontime_score = excluded.ontime_score,
      task_delivery_score = excluded.task_delivery_score,
      drawing_quality_score = excluded.drawing_quality_score,
      ownership_score = excluded.ownership_score,
      effective_weights = excluded.effective_weights,
      missing_components = excluded.missing_components,
      adjustment_total = excluded.adjustment_total,
      overall_kpi = excluded.overall_kpi,
      rating = excluded.rating,
      previous_month_kpi = excluded.previous_month_kpi,
      trend_delta = excluded.trend_delta,
      insufficient_data = excluded.insufficient_data,
      calculated_at = now()
    returning id into v_score_id;

    -- Store component breakdown details
    insert into public.kpi_score_details (monthly_score_id, reporting_month, user_id, component, raw_metrics, source_records, formula_explanation, calculated_at)
    values
      (v_score_id, v_month, v_u.id, 'attendance',
       jsonb_build_object('expected_days', v_expected_days, 'present_days', v_present_days, 'approved_leave', v_leave_days, 'holidays', v_holiday_days, 'weekends', v_weekend_days),
       '[]'::jsonb, 'Present days / Expected working days (excluding weekends, holidays, approved leaves) × 100', now()),
      (v_score_id, v_month, v_u.id, 'ontime',
       jsonb_build_object('ontime_days', v_ontime_days, 'late_days', v_late_days, 'present_days', v_present_days, 'late_cutoff', v_s.late_cutoff),
       '[]'::jsonb, 'On-time check-ins (<= ' || v_s.late_cutoff || ' IST) / Present days × 100', now()),
      (v_score_id, v_month, v_u.id, 'task_delivery',
       jsonb_build_object('evaluated_tasks', v_task_count, 'total_priority_weight', v_task_weight_sum, 'earned_weight', v_task_earned_sum),
       v_task_records, 'Sum(Task Priority Weight × Completion Credit) / Sum(Priority Weight) × 100', now()),
      (v_score_id, v_month, v_u.id, 'drawing_quality',
       jsonb_build_object('reviewed_pdfs', jsonb_array_length(v_qual_records), 'average_score', v_qual_score),
       v_qual_records, case when v_qual_score is null then 'No Quality Grade This Month (excluded & weight redistributed)' else 'Average of attributed QC PDF grade numeric scores' end, now()),
      (v_score_id, v_month, v_u.id, 'ownership',
       v_own_metrics, '[]'::jsonb, 'Base 50 + Task Updates + Comments + Logged Hours + Resolved Rework - Open Rework Penalties (capped 0-100)', now())
    on conflict (reporting_month, user_id, component) do update set
      monthly_score_id = excluded.monthly_score_id,
      raw_metrics = excluded.raw_metrics,
      source_records = excluded.source_records,
      formula_explanation = excluded.formula_explanation,
      calculated_at = now();

    v_count := v_count + 1;
  end loop;

  insert into public.kpi_audit (actor_id, action, entity_type, new_data)
  values (auth.uid(), 'kpi_month_calculated', 'kpi_monthly_scores',
    jsonb_build_object('month', v_month, 'users_calculated', v_count, 'settings_version', v_s.version_number));

  return v_count;
end;
$$;

create or replace function public.kpi_lock_month(p_month date, p_lock boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
begin
  if not public.qc_is_admin_or_hr() then
    raise exception 'Only Admin or HR can lock KPI months.';
  end if;
  update public.kpi_monthly_scores
  set is_locked = p_lock, locked_by = case when p_lock then auth.uid() else null end, locked_at = case when p_lock then now() else null end
  where reporting_month = v_month;

  insert into public.kpi_audit (actor_id, action, entity_type, new_data)
  values (auth.uid(), case when p_lock then 'kpi_month_locked' else 'kpi_month_unlocked' end,
    'kpi_monthly_scores', jsonb_build_object('month', v_month, 'is_locked', p_lock));
end;
$$;

create or replace function public.kpi_save_settings(
  p_attendance_weight numeric,
  p_ontime_weight numeric,
  p_task_delivery_weight numeric,
  p_drawing_quality_weight numeric,
  p_ownership_weight numeric,
  p_late_cutoff text,
  p_grade_score_map jsonb,
  p_rating_thresholds jsonb,
  p_task_priority_weights jsonb,
  p_late_task_rules jsonb,
  p_external_blocker_excluded boolean,
  p_min_expected_days integer,
  p_min_tasks_required integer,
  p_partial_month_enabled boolean,
  p_missing_component_mode text,
  p_change_reason text
) returns public.kpi_settings
language plpgsql security definer set search_path = public as $$
declare
  v_prev public.kpi_settings%rowtype;
  v_next_ver integer;
  v_new public.kpi_settings%rowtype;
begin
  if not public.qc_is_admin_or_hr() then
    raise exception 'Only Admin or HR can modify KPI settings.';
  end if;
  if round(p_attendance_weight + p_ontime_weight + p_task_delivery_weight + p_drawing_quality_weight + p_ownership_weight, 2) <> 100 then
    raise exception 'KPI component weights must total exactly 100.';
  end if;

  select * into v_prev from public.kpi_settings where is_active = true order by version_number desc limit 1;
  select coalesce(max(version_number), 0) + 1 into v_next_ver from public.kpi_settings;

  update public.kpi_settings set is_active = false where is_active = true;

  insert into public.kpi_settings (
    version_number, is_active, attendance_weight, ontime_weight,
    task_delivery_weight, drawing_quality_weight, ownership_weight,
    late_cutoff, grade_score_map, rating_thresholds, task_priority_weights,
    late_task_rules, external_blocker_excluded, min_expected_days,
    min_tasks_required, partial_month_enabled, missing_component_mode,
    change_reason, previous_version_id, created_by
  ) values (
    v_next_ver, true, p_attendance_weight, p_ontime_weight,
    p_task_delivery_weight, p_drawing_quality_weight, p_ownership_weight,
    p_late_cutoff, p_grade_score_map, p_rating_thresholds, p_task_priority_weights,
    p_late_task_rules, p_external_blocker_excluded, p_min_expected_days,
    p_min_tasks_required, p_partial_month_enabled, p_missing_component_mode,
    p_change_reason, v_prev.id, auth.uid()
  )
  returning * into v_new;

  insert into public.kpi_audit (actor_id, action, entity_type, entity_id, previous_data, new_data, reason)
  values (auth.uid(), 'kpi_settings_updated', 'kpi_settings', v_new.id, to_jsonb(v_prev), to_jsonb(v_new), p_change_reason);

  return v_new;
end;
$$;

create or replace function public.kpi_restore_settings(p_version_id uuid, p_reason text default 'Restored previous KPI settings')
returns public.kpi_settings
language plpgsql security definer set search_path = public as $$
declare
  v_prev public.kpi_settings%rowtype;
  v_target public.kpi_settings%rowtype;
begin
  if not public.qc_is_admin_or_hr() then
    raise exception 'Only Admin or HR can restore KPI settings.';
  end if;
  select * into v_target from public.kpi_settings where id = p_version_id;
  if not found then raise exception 'KPI settings version not found.'; end if;
  select * into v_prev from public.kpi_settings where is_active = true order by version_number desc limit 1;

  update public.kpi_settings set is_active = false where is_active = true;
  update public.kpi_settings set is_active = true where id = p_version_id returning * into v_target;

  insert into public.kpi_audit (actor_id, action, entity_type, entity_id, previous_data, new_data, reason)
  values (auth.uid(), 'kpi_settings_restored', 'kpi_settings', v_target.id, to_jsonb(v_prev), to_jsonb(v_target), p_reason);

  return v_target;
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. ROW-LEVEL SECURITY (RLS) POLICIES — STRICT ROLE ISOLATION
-- -----------------------------------------------------------------------------
alter table public.qc_formula_versions enable row level security;
alter table public.qc_project_assignments enable row level security;
alter table public.qc_drawings enable row level security;
alter table public.qc_pdfs enable row level security;
alter table public.qc_pdf_revisions enable row level security;
alter table public.qc_pdf_reviews enable row level security;
alter table public.qc_monthly_project_grades enable row level security;
alter table public.qc_monthly_overall_grades enable row level security;
alter table public.qc_notifications enable row level security;
alter table public.qc_audit_logs enable row level security;

alter table public.kpi_holidays enable row level security;
alter table public.kpi_settings enable row level security;
alter table public.kpi_monthly_scores enable row level security;
alter table public.kpi_score_details enable row level security;
alter table public.kpi_adjustments enable row level security;
alter table public.kpi_audit enable row level security;

-- QC Formula Versions: internal staff can read; QC/Admin manage via RPC
drop policy if exists qc_formula_select on public.qc_formula_versions;
create policy qc_formula_select on public.qc_formula_versions for select to authenticated
using (public.qc_is_staff_internal());

-- QC Project Assignments
drop policy if exists qc_assign_select on public.qc_project_assignments;
create policy qc_assign_select on public.qc_project_assignments for select to authenticated
using (public.qc_can_access_project(project_id));
drop policy if exists qc_assign_write on public.qc_project_assignments;
create policy qc_assign_write on public.qc_project_assignments for all to authenticated
using (public.qc_is_qc_or_admin()) with check (public.qc_is_qc_or_admin());

-- QC Drawings
drop policy if exists qc_drawings_select on public.qc_drawings;
create policy qc_drawings_select on public.qc_drawings for select to authenticated
using (public.qc_can_access_project(project_id));
drop policy if exists qc_drawings_write on public.qc_drawings;
create policy qc_drawings_write on public.qc_drawings for all to authenticated
using (public.qc_can_access_project(project_id) and public.qc_is_staff_internal())
with check (public.qc_can_access_project(project_id) and public.qc_is_staff_internal());

-- QC PDFs
drop policy if exists qc_pdfs_select on public.qc_pdfs;
create policy qc_pdfs_select on public.qc_pdfs for select to authenticated
using (public.qc_can_access_project(project_id));
drop policy if exists qc_pdfs_write on public.qc_pdfs;
create policy qc_pdfs_write on public.qc_pdfs for all to authenticated
using (public.qc_can_access_project(project_id) and public.qc_is_staff_internal())
with check (public.qc_can_access_project(project_id) and public.qc_is_staff_internal());

-- QC PDF Revisions (append-only for history; updates via RPC or QC/Admin)
drop policy if exists qc_revs_select on public.qc_pdf_revisions;
create policy qc_revs_select on public.qc_pdf_revisions for select to authenticated
using (public.qc_can_access_project(project_id));
drop policy if exists qc_revs_insert on public.qc_pdf_revisions;
create policy qc_revs_insert on public.qc_pdf_revisions for insert to authenticated
with check (public.qc_can_access_project(project_id) and public.qc_is_staff_internal());
drop policy if exists qc_revs_update on public.qc_pdf_revisions;
create policy qc_revs_update on public.qc_pdf_revisions for update to authenticated
using (public.qc_is_qc_or_admin());

-- QC PDF Reviews
drop policy if exists qc_reviews_pdf_select on public.qc_pdf_reviews;
create policy qc_reviews_pdf_select on public.qc_pdf_reviews for select to authenticated
using (public.qc_can_access_project(project_id));
drop policy if exists qc_reviews_pdf_write on public.qc_pdf_reviews;
create policy qc_reviews_pdf_write on public.qc_pdf_reviews for all to authenticated
using (public.qc_is_qc_or_admin()) with check (public.qc_is_qc_or_admin());

-- Monthly QC Grades (QC, Admin, HR can read; never Clients)
drop policy if exists qc_mpg_select on public.qc_monthly_project_grades;
create policy qc_mpg_select on public.qc_monthly_project_grades for select to authenticated
using (public.qc_is_qc_or_admin() or public.qc_is_admin_or_hr());
drop policy if exists qc_mog_select on public.qc_monthly_overall_grades;
create policy qc_mog_select on public.qc_monthly_overall_grades for select to authenticated
using (public.qc_is_qc_or_admin() or public.qc_is_admin_or_hr());

-- QC Notifications (own only)
drop policy if exists qc_notif_select on public.qc_notifications;
create policy qc_notif_select on public.qc_notifications for select to authenticated
using (recipient_id = auth.uid());
drop policy if exists qc_notif_update on public.qc_notifications;
create policy qc_notif_update on public.qc_notifications for update to authenticated
using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());

-- QC Audit Logs (QC / Admin / HR)
drop policy if exists qc_audit_select on public.qc_audit_logs;
create policy qc_audit_select on public.qc_audit_logs for select to authenticated
using (public.qc_is_qc_or_admin() or public.qc_is_admin_or_hr());

-- KPI Holidays (internal staff read; Admin/HR manage)
drop policy if exists kpi_holidays_select on public.kpi_holidays;
create policy kpi_holidays_select on public.kpi_holidays for select to authenticated
using (public.qc_is_staff_internal());
drop policy if exists kpi_holidays_write on public.kpi_holidays;
create policy kpi_holidays_write on public.kpi_holidays for all to authenticated
using (public.qc_is_admin_or_hr()) with check (public.qc_is_admin_or_hr());

-- KPI Settings (internal non-QC/non-client staff can read active settings for own KPI explanation; Admin/HR full)
drop policy if exists kpi_settings_select on public.kpi_settings;
create policy kpi_settings_select on public.kpi_settings for select to authenticated
using (
  public.qc_is_admin_or_hr()
  or exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('employee', 'team_lead', 'project_manager')
  )
);

-- KPI Monthly Scores: STRICT isolation
-- Admin & HR see all; Employee/TL/PM see ONLY their own row; QC & Client see NOTHING.
drop policy if exists kpi_scores_select on public.kpi_monthly_scores;
create policy kpi_scores_select on public.kpi_monthly_scores for select to authenticated
using (
  public.qc_is_admin_or_hr()
  or (
    user_id = auth.uid()
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role in ('employee', 'team_lead', 'project_manager')
    )
  )
);

drop policy if exists kpi_details_select on public.kpi_score_details;
create policy kpi_details_select on public.kpi_score_details for select to authenticated
using (
  public.qc_is_admin_or_hr()
  or (
    user_id = auth.uid()
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role in ('employee', 'team_lead', 'project_manager')
    )
  )
);

drop policy if exists kpi_adj_select on public.kpi_adjustments;
create policy kpi_adj_select on public.kpi_adjustments for select to authenticated
using (public.qc_is_admin_or_hr() or user_id = auth.uid());
drop policy if exists kpi_adj_write on public.kpi_adjustments;
create policy kpi_adj_write on public.kpi_adjustments for insert to authenticated
with check (public.qc_is_admin_or_hr());

drop policy if exists kpi_audit_select on public.kpi_audit;
create policy kpi_audit_select on public.kpi_audit for select to authenticated
using (public.qc_is_admin_or_hr());

-- -----------------------------------------------------------------------------
-- 10. OPTIONAL PG_CRON SCHEDULED AUTOMATION (graceful if pg_cron not enabled)
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- Refresh current month KPI draft every 6 hours
    perform cron.unschedule('quade_kpi_draft_refresh')
    where exists (select 1 from cron.job where jobname = 'quade_kpi_draft_refresh');
    perform cron.schedule(
      'quade_kpi_draft_refresh',
      '0 */6 * * *',
      $job$select public.kpi_calculate_month((now() at time zone 'Asia/Kolkata')::date, null);$job$
    );

    -- Calculate previous month final KPI on the 1st of each month at 01:00 UTC (06:30 IST)
    perform cron.unschedule('quade_kpi_prev_month_final')
    where exists (select 1 from cron.job where jobname = 'quade_kpi_prev_month_final');
    perform cron.schedule(
      'quade_kpi_prev_month_final',
      '0 1 1 * *',
      $job$select public.kpi_calculate_month(((now() at time zone 'Asia/Kolkata')::date - interval '1 month')::date, null);$job$
    );
  end if;
exception when others then
  -- pg_cron not available in this project tier; manual recalculation via Admin/HR UI still works
  null;
end $$;


-- ############################ PART 3: PROJECT CHAT ############################
-- =====================================================================================
-- MY WORK: PROJECT GROUP CHAT
-- Run once in the Supabase SQL Editor, AFTER 20261120000000_team_chat.sql (Team Connect) and every earlier script.
-- Safe to re-run. Nothing existing is dropped or rewritten.
--
-- 1. PROJECT GROUP CHAT
--    * Re-uses Team Connect (chat_conversations / chat_conversation_members / chat_messages, RLS, Realtime, read
--      receipts, unread counts, notifications). No second chat system and no duplicate tables.
--    * Every project gets exactly ONE project room (chat_conversations.is_project_room = true).
--    * Members are kept in sync automatically with the project's real assignments:
--        the Project Manager, the Team Lead(s) and the employees of every team assigned to the project.
--      Assign a team -> its people join. Move/remove someone from the team, unassign the team, change the
--      Project Manager or deactivate a user -> they lose access straight away (history stays for the others).
--    * Nobody else can read it (not even Admin) because Team Connect RLS is membership based.
--    * Members cannot leave, remove others or delete a project room (assignments decide), via a guard trigger.
--
-- =====================================================================================

-- ============ 1. PROJECT ROOM ============
alter table public.chat_conversations add column if not exists is_project_room boolean not null default false;
create unique index if not exists qc_chat_project_room_uq on public.chat_conversations(project_id) where is_project_room;

-- Everyone who works on project p: its Project Manager, the Team Leads and the members of every team assigned to it.
-- Only active internal users who can use chat.
create or replace function public.qcx_pc_participants(p uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select u from (
    select project_manager_id as u from public.projects where id = p
    union select t.team_lead_id from public.project_team_assignments a join public.teams t on t.id = a.team_id where a.project_id = p
    union select m.employee_id from public.project_team_assignments a join public.team_members m on m.team_id = a.team_id where a.project_id = p
  ) x where u is not null and public.qc_chat_user_ok(u)
$$;

-- Brings the room of project p in line with the project: creates it if missing, adds new people, removes people who left.
create or replace function public.qcx_pc_sync(p uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  proj record; cid uuid; existed boolean := true; u uuid; nm text;
begin
  select id, name into proj from public.projects where id = p;
  if proj.id is null then return null; end if;
  nm := left(coalesce(nullif(trim(proj.name), ''), 'Project') || ' · Project Chat', 120);

  select id into cid from public.chat_conversations where project_id = p and is_project_room;
  if cid is null then
    insert into public.chat_conversations(conversation_type, group_type, name, description, project_id, created_by, is_project_room)
    values ('group', 'project', nm, 'Group chat for everyone assigned to this project. Members follow the project assignments automatically.', p, null, true)
    returning id into cid;
    existed := false;
  else
    update public.chat_conversations set name = nm where id = cid and name is distinct from nm;
  end if;

  perform set_config('qc.pc_sync', '1', true);

  -- remove people who no longer work on the project
  delete from public.chat_conversation_members m
   where m.conversation_id = cid and not exists (select 1 from public.qcx_pc_participants(p) x where x = m.user_id);

  -- add the missing ones
  for u in select x from public.qcx_pc_participants(p) x
            where not exists (select 1 from public.chat_conversation_members m where m.conversation_id = cid and m.user_id = x) loop
    insert into public.chat_conversation_members(conversation_id, user_id) values (cid, u) on conflict do nothing;
    if existed then
      perform public.chat_notify(u, null, 'invite', nm, 'You were added to the project chat "' || nm || '".', cid);
    end if;
  end loop;

  perform set_config('qc.pc_sync', '0', true);
  return cid;
end $$;

-- Guard: a project room's members and the room itself change only through qcx_pc_sync.
create or replace function public.qcx_pc_guard_members() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('qc.pc_sync', true) = '1' then return old; end if;
  if exists (select 1 from public.chat_conversations where id = old.conversation_id and is_project_room)
     and exists (select 1 from public.qcx_pc_participants((select project_id from public.chat_conversations where id = old.conversation_id)) x where x = old.user_id) then
    raise exception 'Project chat members follow the project assignments. Change the assignment instead.';
  end if;
  return old;
end $$;
drop trigger if exists qcx_pc_guard_members_trg on public.chat_conversation_members;
create trigger qcx_pc_guard_members_trg before delete on public.chat_conversation_members
for each row execute function public.qcx_pc_guard_members();

create or replace function public.qcx_pc_guard_room() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.is_project_room and current_setting('qc.pc_sync', true) is distinct from '1' then
    raise exception 'A project chat cannot be deleted. It follows its project.';
  end if;
  return old;
end $$;
drop trigger if exists qcx_pc_guard_room_trg on public.chat_conversations;
create trigger qcx_pc_guard_room_trg before delete on public.chat_conversations
for each row execute function public.qcx_pc_guard_room();

-- ---- triggers: keep rooms in sync when assignments change ----
create or replace function public.qcx_pc_t_projects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.qcx_pc_sync(new.id);
  return new;
end $$;
drop trigger if exists qcx_pc_projects_trg on public.projects;
create trigger qcx_pc_projects_trg after insert or update of name, project_manager_id on public.projects
for each row execute function public.qcx_pc_t_projects();

create or replace function public.qcx_pc_t_assign() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('UPDATE','DELETE') then perform public.qcx_pc_sync(old.project_id); end if;
  if tg_op in ('INSERT','UPDATE') then perform public.qcx_pc_sync(new.project_id); end if;
  return coalesce(new, old);
end $$;
drop trigger if exists qcx_pc_assign_trg on public.project_team_assignments;
create trigger qcx_pc_assign_trg after insert or update or delete on public.project_team_assignments
for each row execute function public.qcx_pc_t_assign();

create or replace function public.qcx_pc_t_members() returns trigger
language plpgsql security definer set search_path = public as $$
declare pr uuid;
begin
  if tg_op in ('UPDATE','DELETE') then
    for pr in select project_id from public.project_team_assignments where team_id = old.team_id loop perform public.qcx_pc_sync(pr); end loop;
  end if;
  if tg_op in ('INSERT','UPDATE') then
    for pr in select project_id from public.project_team_assignments where team_id = new.team_id loop perform public.qcx_pc_sync(pr); end loop;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists qcx_pc_members_trg on public.team_members;
create trigger qcx_pc_members_trg after insert or update or delete on public.team_members
for each row execute function public.qcx_pc_t_members();

create or replace function public.qcx_pc_t_teams() returns trigger
language plpgsql security definer set search_path = public as $$
declare pr uuid;
begin
  if new.team_lead_id is distinct from old.team_lead_id then
    for pr in select project_id from public.project_team_assignments where team_id = new.id loop perform public.qcx_pc_sync(pr); end loop;
  end if;
  return new;
end $$;
drop trigger if exists qcx_pc_teams_trg on public.teams;
create trigger qcx_pc_teams_trg after update of team_lead_id on public.teams
for each row execute function public.qcx_pc_t_teams();

-- someone is deactivated / reactivated / changes role -> refresh every project they touch
create or replace function public.qcx_pc_t_profiles() returns trigger
language plpgsql security definer set search_path = public as $$
declare pr uuid;
begin
  if new.is_active is distinct from old.is_active or new.role is distinct from old.role then
    for pr in
      select c.project_id from public.chat_conversations c
        join public.chat_conversation_members m on m.conversation_id = c.id
       where c.is_project_room and c.project_id is not null and m.user_id = new.id
      union select id from public.projects where project_manager_id = new.id
      union select a.project_id from public.project_team_assignments a join public.teams t on t.id = a.team_id where t.team_lead_id = new.id
      union select a.project_id from public.project_team_assignments a join public.team_members tm on tm.team_id = a.team_id where tm.employee_id = new.id
    loop perform public.qcx_pc_sync(pr); end loop;
  end if;
  return new;
end $$;
drop trigger if exists qcx_pc_profiles_trg on public.profiles;
create trigger qcx_pc_profiles_trg after update of is_active, role on public.profiles
for each row execute function public.qcx_pc_t_profiles();

-- ---- RPCs used by the My Work screen ----
-- project -> conversation for every project room I belong to
create or replace function public.chat_my_project_rooms()
returns table (project_id uuid, conversation_id uuid)
language sql stable security definer set search_path = public as $$
  select c.project_id, c.id
    from public.chat_conversations c
    join public.chat_conversation_members m on m.conversation_id = c.id and m.user_id = auth.uid()
   where public.qc_chat_ok() and c.is_project_room and c.project_id is not null
$$;

-- Self-heal: opens (and if needed creates) the room of a project I work on. Others get an error.
create or replace function public.chat_ensure_project_room(p_project uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if not public.qc_chat_ok() then raise exception 'Project chat is not available for your account.'; end if;
  if not public.qc_chat_project_participant(p_project, auth.uid()) then
    raise exception 'You are not assigned to this project.'; end if;
  cid := public.qcx_pc_sync(p_project);
  if not public.qc_chat_is_member(cid) then raise exception 'You are not assigned to this project.'; end if;
  return cid;
end $$;

-- Create rooms + members for every existing project (no notifications are sent for this first fill)
do $$ declare r record; begin
  for r in select id from public.projects loop perform public.qcx_pc_sync(r.id); end loop;
end $$;

revoke all on function public.qcx_pc_participants(uuid), public.qcx_pc_sync(uuid) from public, anon, authenticated;
revoke all on function public.chat_my_project_rooms(), public.chat_ensure_project_room(uuid) from public, anon;
grant execute on function public.chat_my_project_rooms(), public.chat_ensure_project_room(uuid) to authenticated;


-- ############################ PART 4: INVITES, ONBOARDING, ROLES ############################
-- =====================================================================================
-- INVITE BY EMAIL  +  SELF ONBOARDING FORM  +  HR ROLE EDITING   (replaces 20261125010000_gmail_invite_onboarding.sql)
-- Run once in the Supabase SQL Editor AFTER 20261125000000_qc_kpi_system.sql. Safe to re-run.
--
-- HOW THE FLOW WORKS (nothing is typed by HR except the e-mail address)
--   1. HR / Admin types an e-mail address (and picks a starting role) in People > Invite.
--   2. (Replaced in Part 8: HR uploads an Excel / CSV sheet and the Edge Function `bulk-create-users` creates the accounts.)
--   3. The person clicks the link in the e-mail, lands on /onboarding already signed in, fills in their own details,
--      chooses a password and saves. From then on they sign in with e-mail + password.
--   4. HR sees every detail by clicking the person in People and can change the role (never Admin).
--
-- PRIVACY: family, blood group, address and emergency details live in `employee_details`, readable only by the person
--          and HR / Admin. They are NOT stored on `profiles` (profiles are readable by colleagues for names / chat).
-- =====================================================================================

-- ---------- 0. clean-up of the first (token + Gmail-from-function) attempt ----------
-- Those columns were never filled by anyone (the old flow could not complete). Copy anything found, then drop them.
create table if not exists public.employee_details (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  gender text, marital_status text, blood_group text, qualification text, experience text,
  father_name text, mother_name text, spouse_name text,
  emergency_name text, emergency_relation text, emergency_phone text,
  address text, state text, languages text[] not null default '{}',
  hobbies text[] not null default '{}', interests text[] not null default '{}', skills text[] not null default '{}',
  updated_at timestamptz not null default now()
);

do $$
declare c text; have boolean;
begin
  select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'blood_group') into have;
  if have then
    execute $q$
      insert into public.employee_details(user_id, gender, marital_status, blood_group, qualification, father_name, mother_name, spouse_name,
                                          emergency_name, emergency_phone, address, hobbies, interests)
      select p.id, p.gender, p.marital_status, p.blood_group, p.qualification, p.father_name, p.mother_name, p.spouse_name,
             p.emergency_contact_name, p.emergency_contact_phone, p.address, coalesce(p.hobbies, '{}'), coalesce(p.interests, '{}')
        from public.profiles p
       where coalesce(p.blood_group, p.gender, p.father_name, p.mother_name, p.address, p.emergency_contact_name) is not null
          or coalesce(array_length(p.hobbies, 1), 0) > 0
      on conflict (user_id) do nothing
    $q$;
    foreach c in array array['blood_group','gender','marital_status','qualification','father_name','mother_name','spouse_name',
                             'emergency_contact_name','emergency_contact_phone','hobbies','interests','address'] loop
      execute format('alter table public.profiles drop column if exists %I', c);
    end loop;
  end if;
end $$;

-- ---------- 1. profiles.onboarding_completed ----------
-- true  = a normal account. false = invited, has not filled the form yet (kept inactive so it never shows in lists).
alter table public.profiles add column if not exists onboarding_completed boolean not null default true;
alter table public.profiles alter column onboarding_completed set default true;

-- ---------- 2. invitations ----------
create table if not exists public.user_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  role text not null default 'employee',
  status text not null default 'pending',
  invited_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.user_invitations
  add column if not exists user_id uuid,                        -- the auth user created by the invitation
  add column if not exists last_sent_at timestamptz not null default now(),
  add column if not exists send_count int not null default 1,
  add column if not exists expires_at timestamptz not null default (now() + interval '24 hours'),
  add column if not exists accepted_at timestamptz;
alter table public.user_invitations drop column if exists token;       -- the old single-use token is not used any more

do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.user_invitations'::regclass and contype = 'c' loop
    execute format('alter table public.user_invitations drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.user_invitations add constraint user_invitations_role_chk check (role in ('employee','team_lead','project_manager','qc','client','hr'));
alter table public.user_invitations add constraint user_invitations_status_chk check (status in ('pending','accepted','revoked','expired'));

-- invitations of the first attempt can never be completed (their link page is gone)
update public.user_invitations set status = 'revoked' where status = 'pending' and user_id is null;

-- the first attempt created this column with default false, which marked every existing person as "not onboarded"
update public.profiles p set onboarding_completed = true
 where onboarding_completed = false
   and not exists (select 1 from public.user_invitations i where i.user_id = p.id and i.status = 'pending');

create index if not exists user_invitations_email_idx on public.user_invitations(lower(email));
create index if not exists user_invitations_status_idx on public.user_invitations(status, created_at desc);
create unique index if not exists user_invitations_one_pending_uq on public.user_invitations(lower(email)) where status = 'pending';

alter table public.user_invitations enable row level security;
drop policy if exists user_invitations_hr_select on public.user_invitations;
create policy user_invitations_hr_select on public.user_invitations for select to authenticated using (public.qc_is_admin_or_hr());
drop policy if exists user_invitations_hr_update on public.user_invitations;          -- writes go through the Edge Function only
revoke all on public.user_invitations from anon, authenticated;
grant select on public.user_invitations to authenticated;

-- ---------- 3. dropdown options (HR / Admin can add more any time) ----------
create table if not exists public.profile_options (
  id int generated always as identity primary key,
  kind text not null check (kind in ('blood_group','gender','marital_status','qualification','experience','relation','language','hobby','interest','skill')),
  value text not null check (char_length(value) between 1 and 60),
  sort int not null default 0,
  is_active boolean not null default true,
  unique (kind, value)
);
alter table public.profile_options enable row level security;
drop policy if exists profile_options_read on public.profile_options;
create policy profile_options_read on public.profile_options for select to authenticated using (true);   -- needed while onboarding
drop policy if exists profile_options_admin on public.profile_options;
create policy profile_options_admin on public.profile_options for all to authenticated
  using (public.qc_is_admin_or_hr()) with check (public.qc_is_admin_or_hr());
revoke all on public.profile_options from anon, authenticated;
grant select on public.profile_options to authenticated;
grant insert, update, delete on public.profile_options to authenticated;       -- limited to Admin / HR by the policy
grant usage on sequence public.profile_options_id_seq to authenticated;

insert into public.profile_options(kind, value, sort)
select k, v, o from (values
 ('blood_group','A+',1),('blood_group','A-',2),('blood_group','B+',3),('blood_group','B-',4),('blood_group','AB+',5),('blood_group','AB-',6),('blood_group','O+',7),('blood_group','O-',8),
 ('gender','Male',1),('gender','Female',2),('gender','Non-binary',3),('gender','Prefer not to say',4),
 ('marital_status','Single',1),('marital_status','Married',2),('marital_status','Divorced',3),('marital_status','Widowed',4),('marital_status','Prefer not to say',5),
 ('qualification','Diploma',1),('qualification','B.E / B.Tech',2),('qualification','B.Arch',3),('qualification','B.Sc',4),('qualification','B.Com / BBA',5),
 ('qualification','M.E / M.Tech',6),('qualification','M.Arch',7),('qualification','MBA / M.Sc',8),('qualification','Other',9),
 ('experience','Fresher (0 years)',1),('experience','Less than 1 year',2),('experience','1 - 3 years',3),('experience','3 - 5 years',4),('experience','5 - 10 years',5),('experience','10+ years',6),
 ('relation','Father',1),('relation','Mother',2),('relation','Spouse',3),('relation','Brother',4),('relation','Sister',5),('relation','Son / Daughter',6),('relation','Friend',7),('relation','Other',8),
 ('language','English',1),('language','Hindi',2),('language','Tamil',3),('language','Telugu',4),('language','Malayalam',5),('language','Kannada',6),('language','Marathi',7),('language','Bengali',8),('language','Gujarati',9),('language','Punjabi',10),('language','Urdu',11),
 ('hobby','Reading',1),('hobby','Photography',2),('hobby','Sports',3),('hobby','Music',4),('hobby','Traveling',5),('hobby','Cooking',6),('hobby','Gaming',7),
 ('hobby','Art & Sketching',8),('hobby','Fitness & Gym',9),('hobby','Movies',10),('hobby','Gardening',11),('hobby','Coding & Tech',12),('hobby','Writing',13),('hobby','Yoga & Meditation',14),
 ('interest','Architecture',1),('interest','Interior Design',2),('interest','CAD / BIM',3),('interest','Quality Control',4),('interest','Project Management',5),
 ('interest','3D Modeling',6),('interest','UI / UX Design',7),('interest','Leadership',8),('interest','Automation & AI',9),('interest','Construction Tech',10),('interest','Sustainability',11),
 ('skill','AutoCAD',1),('skill','Revit',2),('skill','SketchUp',3),('skill','3ds Max',4),('skill','Bluebeam',5),('skill','Navisworks',6),('skill','Excel',7),('skill','Drawing review / QC',8),('skill','Team handling',9),('skill','Client communication',10)
) t(k, v, o)
on conflict (kind, value) do nothing;

-- ---------- 4. who may read employee_details ----------
alter table public.employee_details enable row level security;
drop policy if exists employee_details_select on public.employee_details;
create policy employee_details_select on public.employee_details for select to authenticated
  using (user_id = auth.uid() or public.qc_is_admin_or_hr());
revoke all on public.employee_details from anon, authenticated;
grant select on public.employee_details to authenticated;                      -- no direct writes: save_my_details() only

-- ---------- 5. audit trail of people actions ----------
create table if not exists public.user_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles(id) on delete set null,
  target_id uuid references public.profiles(id) on delete set null,
  target_email text,
  action text not null,                       -- invited | resent | revoked | onboarded | role_changed
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists user_audit_log_idx on public.user_audit_log(created_at desc);
alter table public.user_audit_log enable row level security;
drop policy if exists user_audit_log_select on public.user_audit_log;
create policy user_audit_log_select on public.user_audit_log for select to authenticated using (public.qc_is_admin_or_hr());
revoke all on public.user_audit_log from anon, authenticated;
grant select on public.user_audit_log to authenticated;

-- ---------- 6. the person saves their own details (onboarding form and later edits) ----------
create or replace function public.qcx_opt_ok(p_kind text, p_val text) returns boolean
language sql stable security definer set search_path = public as $$
  select p_val is null or exists (select 1 from public.profile_options where kind = p_kind and value = p_val and is_active)
$$;

create or replace function public.qcx_opt_list(p jsonb, p_key text, p_kind text, p_max int) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare v text; out text[] := '{}';
begin
  if p is null or jsonb_typeof(p -> p_key) is distinct from 'array' then return out; end if;
  for v in select distinct btrim(x) from jsonb_array_elements_text(p -> p_key) x where btrim(x) <> '' loop
    if not public.qcx_opt_ok(p_kind, v) then raise exception 'Please choose % from the list.', replace(p_kind, '_', ' '); end if;
    out := out || v;
  end loop;
  if coalesce(array_length(out, 1), 0) > p_max then raise exception 'Choose at most % %.', p_max, replace(p_kind, '_', ' ') || ' options'; end if;
  return out;
end $$;

create or replace function public.save_my_details(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  me record; n text; ph text; dob date; eph text; first_time boolean; inviter uuid;
  g text := nullif(btrim(p ->> 'gender'), '');            ms text := nullif(btrim(p ->> 'marital_status'), '');
  bg text := nullif(btrim(p ->> 'blood_group'), '');      ql text := nullif(btrim(p ->> 'qualification'), '');
  ex text := nullif(btrim(p ->> 'experience'), '');       rel text := nullif(btrim(p ->> 'emergency_relation'), '');
begin
  if auth.uid() is null then raise exception 'Please sign in again.'; end if;
  select id, full_name, email, role, onboarding_completed, is_active into me from public.profiles where id = auth.uid();
  if me.id is null then raise exception 'No profile was found for this account.'; end if;

  n := btrim(coalesce(p ->> 'full_name', ''));
  ph := nullif(btrim(coalesce(p ->> 'phone', '')), '');
  eph := nullif(btrim(coalesce(p ->> 'emergency_phone', '')), '');
  begin dob := nullif(p ->> 'date_of_birth', '')::date; exception when others then raise exception 'Enter a valid date of birth.'; end;

  if length(n) < 2 or length(n) > 80 then raise exception 'Enter your full name (2 to 80 characters).'; end if;
  if dob is null or dob > current_date - interval '16 years' or dob < date '1940-01-01' then raise exception 'Enter a valid date of birth.'; end if;
  if ph is null or ph !~ '^[0-9+()\- ]{7,20}$' then raise exception 'Enter a valid phone number (7-20 digits, + - ( ) and spaces allowed).'; end if;
  if eph is not null and eph !~ '^[0-9+()\- ]{7,20}$' then raise exception 'Enter a valid emergency phone number.'; end if;
  if g is null then raise exception 'Please choose your gender.'; end if;
  if bg is null then raise exception 'Please choose your blood group.'; end if;
  if nullif(btrim(coalesce(p ->> 'emergency_name', '')), '') is null or eph is null then
    raise exception 'Please add an emergency contact (name and phone).'; end if;
  if not (public.qcx_opt_ok('gender', g) and public.qcx_opt_ok('marital_status', ms) and public.qcx_opt_ok('blood_group', bg)
          and public.qcx_opt_ok('qualification', ql) and public.qcx_opt_ok('experience', ex) and public.qcx_opt_ok('relation', rel)) then
    raise exception 'Please choose the dropdown values from the list.'; end if;
  if length(coalesce(p ->> 'address', '')) > 300 or length(coalesce(p ->> 'about', '')) > 300 then raise exception 'Address and About must be 300 characters or fewer.'; end if;

  first_time := not coalesce(me.onboarding_completed, true);
  if not first_time and not coalesce(me.is_active, false) then raise exception 'Your account is inactive. Please contact HR.'; end if;

  update public.profiles
     set full_name = n, phone = ph, date_of_birth = dob,
         city = nullif(btrim(coalesce(p ->> 'city', '')), ''),
         about = coalesce(nullif(btrim(coalesce(p ->> 'about', '')), ''), about),
         onboarding_completed = true,
         is_active = case when first_time then true else is_active end      -- an account HR deactivated can never re-activate itself
   where id = me.id;

  insert into public.employee_details as d (user_id, gender, marital_status, blood_group, qualification, experience,
         father_name, mother_name, spouse_name, emergency_name, emergency_relation, emergency_phone, address, state,
         languages, hobbies, interests, skills, updated_at)
  values (me.id, g, ms, bg, ql, ex,
          nullif(btrim(coalesce(p ->> 'father_name', '')), ''), nullif(btrim(coalesce(p ->> 'mother_name', '')), ''),
          case when ms = 'Married' then nullif(btrim(coalesce(p ->> 'spouse_name', '')), '') end,
          btrim(p ->> 'emergency_name'), rel, eph,
          nullif(btrim(coalesce(p ->> 'address', '')), ''), nullif(btrim(coalesce(p ->> 'state', '')), ''),
          public.qcx_opt_list(p, 'languages', 'language', 12), public.qcx_opt_list(p, 'hobbies', 'hobby', 12),
          public.qcx_opt_list(p, 'interests', 'interest', 12), public.qcx_opt_list(p, 'skills', 'skill', 12), now())
  on conflict (user_id) do update set
         gender = excluded.gender, marital_status = excluded.marital_status, blood_group = excluded.blood_group,
         qualification = excluded.qualification, experience = excluded.experience, father_name = excluded.father_name,
         mother_name = excluded.mother_name, spouse_name = excluded.spouse_name, emergency_name = excluded.emergency_name,
         emergency_relation = excluded.emergency_relation, emergency_phone = excluded.emergency_phone, address = excluded.address,
         state = excluded.state, languages = excluded.languages, hobbies = excluded.hobbies, interests = excluded.interests,
         skills = excluded.skills, updated_at = now();

  if first_time then
    update public.user_invitations set status = 'accepted', accepted_at = now() where user_id = me.id and status = 'pending'
    returning invited_by into inviter;
    insert into public.user_audit_log(actor_id, target_id, target_email, action, details)
    values (me.id, me.id, me.email, 'onboarded', jsonb_build_object('role', me.role));
    -- tell the person who invited them, and welcome the new member (bell)
    if inviter is not null then
      insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
      values (inviter, 'onboarding_completed', 'New member joined', n || ' completed onboarding and can now sign in.', false, 'onb:' || me.id)
      on conflict (dedupe_key) do nothing;
    end if;
    insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
    values (me.id, 'welcome', 'Welcome to QUADE Connect', 'Your profile is ready. Open Team Connect to say hello and check My Work for your projects.', false, 'welcome:' || me.id)
    on conflict (dedupe_key) do nothing;
  end if;
end $$;

-- ---------- 7. HR / Admin: change a role (never to or from Admin, never your own) ----------
create or replace function public.hr_update_user_role(p_user_id uuid, p_new_role text)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare t public.profiles%rowtype; res public.profiles%rowtype; n int;
begin
  if not public.qc_is_admin_or_hr() then raise exception 'Only HR or Admin can change roles.'; end if;
  if p_new_role not in ('employee','team_lead','project_manager','qc') then
    raise exception 'A role can only be changed between Employee, Team Lead, Project Manager and QC.'; end if;
  if p_user_id = auth.uid() then raise exception 'You cannot change your own role.'; end if;

  select * into t from public.profiles where id = p_user_id;
  if not found then raise exception 'User not found.'; end if;
  if t.role::text not in ('employee','team_lead','project_manager','qc') then
    raise exception '% accounts cannot be changed here.', initcap(replace(t.role::text, '_', ' '))::text; end if;
  if t.role::text = p_new_role then return t; end if;

  -- keep the structure consistent: someone who still leads a team / owns a project must be replaced first
  if t.role::text = 'team_lead' then
    select count(*) into n from public.teams where team_lead_id = t.id and coalesce(is_active, true);
    if n > 0 then raise exception 'This Team Lead still leads % team(s). Assign another Team Lead in Teams first.', n; end if;
    select count(*) into n from public.project_manager_team_leads where team_lead_id = t.id;
    if n > 0 then delete from public.project_manager_team_leads where team_lead_id = t.id; end if;
  end if;
  if t.role::text = 'project_manager' then
    select count(*) into n from public.projects where project_manager_id = t.id;
    if n > 0 then raise exception 'This Project Manager still owns % project(s). Hand them over first.', n; end if;
    select count(*) into n from public.project_manager_team_leads where project_manager_id = t.id;
    if n > 0 then raise exception 'This Project Manager still has % Team Lead(s) reporting to them. Move them first.', n; end if;
  end if;

  execute format('update public.profiles set role = %L where id = %L', p_new_role, p_user_id);
  select * into res from public.profiles where id = p_user_id;

  insert into public.user_audit_log(actor_id, target_id, target_email, action, details)
  values (auth.uid(), p_user_id, t.email, 'role_changed', jsonb_build_object('from', t.role, 'to', p_new_role));
  insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
  values (p_user_id, 'role_changed', 'Your role was updated',
          'HR changed your role to ' || initcap(replace(p_new_role, '_', ' ')) || '. Your menu has been updated.', false,
          'role:' || p_user_id || ':' || to_char(now(), 'YYYYMMDDHH24MISS'))
  on conflict (dedupe_key) do nothing;
  return res;
end $$;

-- ---------- 8. housekeeping: mark invitations whose e-mail link has expired ----------
create or replace function public.invite_expire_sweep() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.user_invitations set status = 'expired' where status = 'pending' and expires_at < now();
  get diagnostics n = row_count;
  return n;
end $$;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'quade_invite_expire';
  perform cron.schedule('quade_invite_expire', '5 * * * *', 'select public.invite_expire_sweep()');
exception when others then
  raise notice 'pg_cron is not available. Invitations still work; expired ones are simply shown as "expired" in the list.';
end $$;

-- ---------- 8b. automatic birthday greetings (uses the date of birth people entered while onboarding) ----------
-- Every morning (IST): the person gets a greeting, and HR + their Team Lead get a reminder in the notification bell.
create or replace function public.people_daily_notices() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; today date := (now() at time zone 'Asia/Kolkata')::date; tgt uuid;
begin
  for r in
    select p.id, p.full_name from public.profiles p
     where p.is_active and p.role <> 'client' and p.date_of_birth is not null
       and to_char(p.date_of_birth, 'MM-DD') = to_char(today, 'MM-DD')
  loop
    insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
    values (r.id, 'birthday', 'Happy Birthday!', 'The whole QUADE Connect team wishes you a wonderful year ahead.', false, 'bday:' || r.id || ':' || today || ':self')
    on conflict (dedupe_key) do nothing;
    for tgt in
      select h.id from public.profiles h where h.is_active and h.role = 'hr' and h.id <> r.id
      union
      select t.team_lead_id from public.team_members m join public.teams t on t.id = m.team_id where m.employee_id = r.id
    loop
      insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
      values (tgt, 'birthday', 'Birthday today', coalesce(nullif(r.full_name, ''), 'A teammate') || ' has a birthday today. A quick wish goes a long way.', false, 'bday:' || r.id || ':' || today || ':' || tgt)
      on conflict (dedupe_key) do nothing;
      n := n + 1;
    end loop;
    n := n + 1;
  end loop;
  return n;
end $$;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'quade_people_daily';
  perform cron.schedule('quade_people_daily', '30 20 * * *', 'select public.people_daily_notices()');   -- 20:30 UTC = 02:00 IST
exception when others then
  raise notice 'pg_cron is not available. Birthday greetings need pg_cron (Database > Extensions).';
end $$;

-- ---------- 9. grants ----------
revoke all on function public.qcx_opt_ok(text, text), public.qcx_opt_list(jsonb, text, text, int), public.invite_expire_sweep(), public.people_daily_notices() from public, anon, authenticated;
revoke all on function public.save_my_details(jsonb), public.hr_update_user_role(uuid, text) from public, anon;
grant execute on function public.save_my_details(jsonb), public.hr_update_user_role(uuid, text) to authenticated;


-- ############################ PART 5: PROJECT WORKSPACE AUTOMATIONS ############################
-- =====================================================================================
-- UNIFIED PROJECT WORKSPACE: background automations
-- Run once in the Supabase SQL Editor AFTER 20261127000000_invite_onboarding_people.sql. Safe to re-run.
--
--  1. Auto-post milestones to the Project Discussion room (new PDF revision, QC grade / rework, due-date change)
--  2. Auto task status from QC review (rework -> Blocked, approved -> Done, new revision -> Working on It)
--  3. Auto project progress % + "ready to close" prompt to the Project Manager
--  4. Auto QC routing: every new PDF goes to the project's QC Engineer without picking anyone
--  5. Auto leave -> attendance (on_leave rows, removed again when leave is cancelled)
--  6. 24-hour rework escalation to Team Lead + Project Manager (hourly)
--  7. Monthly QC snapshot: previous month calculated and locked on the 1st (IST)
--  8. 1-click clone of drawing folders + boards + checklist tasks from a previous project
-- =====================================================================================

-- ---- 0. let trusted automation update tasks (the task guard only knew auth.uid() IS NULL) ----
do $$
declare def text;
begin
  select pg_get_functiondef(p.oid) into def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'qc_tasks_guard';
  if def is not null and def not like '%qc.system%' then
    def := replace(def, 'if auth.uid() is null or public.qc_is_admin()',
                        'if auth.uid() is null or coalesce(current_setting(''qc.system'', true), '''') = ''1'' or public.qc_is_admin()');
    execute def;
  end if;
end $$;

-- ---- link a PDF to the task it delivers (optional, chosen in the upload box) ----
alter table public.qc_pdfs add column if not exists task_id uuid references public.tasks(id) on delete set null;
create index if not exists qc_pdfs_task_idx on public.qc_pdfs(task_id) where task_id is not null;

-- ---- helper: one-line system message into the project's discussion room ----
create or replace function public.qcx_pw_post(p_project uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if p_project is null then return; end if;
  select id into cid from public.chat_conversations where project_id = p_project and is_project_room;
  if cid is null then cid := public.qcx_pc_sync(p_project); end if;
  if cid is null then return; end if;
  insert into public.chat_messages(conversation_id, sender_id, content, message_type)
  values (cid, null, left(p_text, 1000), 'system');
exception when others then
  null;   -- an automation must never block the real action
end $$;
revoke all on function public.qcx_pw_post(uuid, text) from public, anon, authenticated;

-- ---- helper: tell someone (dedupe-safe) ----
create or replace function public.qcx_pw_notify(p_to uuid, p_type text, p_title text, p_msg text, p_project uuid, p_task uuid, p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_to is null then return; end if;
  insert into public.work_notifications(recipient_id, type, title, message, project_id, task_id, dedupe_key)
  values (p_to, p_type, left(p_title, 200), left(p_msg, 500), p_project, p_task, p_key)
  on conflict (dedupe_key) do nothing;
exception when others then null;
end $$;
revoke all on function public.qcx_pw_notify(uuid, text, text, text, uuid, uuid, text) from public, anon, authenticated;

-- ---- 3. project progress ----
-- Top-level tasks and PDFs count equally: done tasks + QC-approved PDFs, over all tasks + PDFs.
create or replace function public.project_progress(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare tt int; td int; pt int; pa int; tot int; pct int;
begin
  if auth.uid() is not null and not public.qc_can_access_project(p_project) then
    return jsonb_build_object('percent', 0, 'tasks_total', 0, 'tasks_done', 0, 'pdfs_total', 0, 'pdfs_approved', 0);
  end if;
  select count(*), count(*) filter (where status = 'completed') into tt, td
    from public.tasks where project_id = p_project and parent_task_id is null;
  select count(*), count(*) filter (where latest_status = 'approved') into pt, pa
    from public.qc_pdfs where project_id = p_project;
  tot := tt + pt;
  pct := case when tot = 0 then 0 else round(((td + pa)::numeric / tot) * 100)::int end;
  return jsonb_build_object('percent', pct, 'tasks_total', tt, 'tasks_done', td, 'pdfs_total', pt, 'pdfs_approved', pa);
end $$;
grant execute on function public.project_progress(uuid) to authenticated;

-- Once every drawing passed QC and every task is done, ask the Project Manager to close the project (once).
create or replace function public.qcx_pw_check_complete(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare j jsonb; pm uuid; nm text;
begin
  select project_manager_id, name into pm, nm from public.projects
   where id = p_project and coalesce(status, '') not in ('completed', 'cancelled');
  if pm is null then return; end if;
  j := public.project_progress(p_project);
  if (j->>'pdfs_total')::int > 0 and (j->>'pdfs_approved')::int = (j->>'pdfs_total')::int
     and (j->>'tasks_done')::int = (j->>'tasks_total')::int then
    perform public.qcx_pw_notify(pm, 'project_ready', 'Project ready to close',
      nm || ': all tasks are done and every drawing passed QC. You can mark the project completed.', p_project, null,
      'proj-ready:' || p_project);
    perform public.qcx_pw_post(p_project, '🎉 100% complete: every task is done and every drawing passed QC. The Project Manager can now close the project.');
  end if;
end $$;
revoke all on function public.qcx_pw_check_complete(uuid) from public, anon, authenticated;

create or replace function public.qcx_pw_t_task_done() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.project_id is not null and new.status = 'completed' then
    perform public.qcx_pw_check_complete(new.project_id);
  end if;
  return null;
end $$;
drop trigger if exists qcx_pw_task_done_trg on public.tasks;
create trigger qcx_pw_task_done_trg after update of status on public.tasks
  for each row when (new.status = 'completed' and old.status is distinct from new.status)
  execute function public.qcx_pw_t_task_done();

-- the PDF's own status is written after the review row, so the completion check also runs when a PDF becomes "approved"
create or replace function public.qcx_pw_t_pdf_approved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.qcx_pw_check_complete(new.project_id);
  return null;
exception when others then
  return null;
end $$;
drop trigger if exists qcx_pw_pdf_approved_trg on public.qc_pdfs;
create trigger qcx_pw_pdf_approved_trg after update of latest_status on public.qc_pdfs
  for each row when (new.latest_status = 'approved' and old.latest_status is distinct from new.latest_status)
  execute function public.qcx_pw_t_pdf_approved();

-- ---- 4. auto QC routing on every new PDF ----
create or replace function public.qcx_pw_t_pdf_route() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_qc_id is null then
    select qc_user_id into new.assigned_qc_id from public.qc_project_assignments
     where project_id = new.project_id
     order by case qc_role when 'qc_engineer' then 0 when 'qc_lead' then 1 else 2 end, created_at limit 1;
  end if;
  if new.assigned_engineer_id is null then new.assigned_engineer_id := coalesce(new.created_by, auth.uid()); end if;
  return new;
end $$;
drop trigger if exists qcx_pw_pdf_route_trg on public.qc_pdfs;
create trigger qcx_pw_pdf_route_trg before insert on public.qc_pdfs
  for each row execute function public.qcx_pw_t_pdf_route();

-- when a QC Engineer is assigned to a project, PDFs without QC pick them up
create or replace function public.qcx_pw_t_qc_assigned() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.qc_pdfs set assigned_qc_id = new.qc_user_id
   where project_id = new.project_id and assigned_qc_id is null;
  return null;
end $$;
drop trigger if exists qcx_pw_qc_assigned_trg on public.qc_project_assignments;
create trigger qcx_pw_qc_assigned_trg after insert on public.qc_project_assignments
  for each row execute function public.qcx_pw_t_qc_assigned();

-- ---- 1 + 2. new revision: post to the room; a blocked linked task goes back to "Working on It" ----
create or replace function public.qcx_pw_t_revision() returns trigger
language plpgsql security definer set search_path = public as $$
declare f text; tid uuid; who text;
begin
  select file_name, task_id into f, tid from public.qc_pdfs where id = new.pdf_id;
  select coalesce(nullif(trim(full_name), ''), 'A teammate') into who from public.profiles where id = coalesce(new.submitted_by, new.assigned_engineer_id);
  perform public.qcx_pw_post(new.project_id,
    '📄 ' || coalesce(who, 'A teammate') || ' uploaded ' || coalesce(f, 'a PDF') || ' ' || new.revision_code || ' (' || new.page_count || ' pages) for QC.');
  if tid is not null and new.revision_number > 1 then
    perform set_config('qc.system', '1', true);
    update public.tasks set status = 'in_progress' where id = tid and status = 'on_hold';
    perform set_config('qc.system', '0', true);
  end if;
  return null;
end $$;
drop trigger if exists qcx_pw_revision_trg on public.qc_pdf_revisions;
create trigger qcx_pw_revision_trg after insert on public.qc_pdf_revisions
  for each row execute function public.qcx_pw_t_revision();

-- QC decision: post, sync the linked task, check completion
create or replace function public.qcx_pw_t_review() returns trigger
language plpgsql security definer set search_path = public as $$
declare f text; tid uuid; eng uuid; rc text; open_cnt int; ttl text;
begin
  if new.status not in ('rework_requested', 'approved', 'submitted') then return null; end if;
  if tg_op = 'UPDATE' and old.status = new.status and old.quality_grade = new.quality_grade then return null; end if;

  select p.file_name, p.task_id, coalesce(p.assigned_engineer_id, r.assigned_engineer_id), r.revision_code
    into f, tid, eng, rc
    from public.qc_pdf_revisions r join public.qc_pdfs p on p.id = r.pdf_id where r.id = new.revision_id;

  perform public.qcx_pw_post(new.project_id,
    case new.status
      when 'approved' then '✅ QC approved ' || coalesce(f, 'PDF') || ' ' || coalesce(rc, '')
      when 'rework_requested' then '🔁 QC requested rework on ' || coalesce(f, 'PDF') || ' ' || coalesce(rc, '')
      else '📝 QC reviewed ' || coalesce(f, 'PDF') || ' ' || coalesce(rc, '')
    end);

  if tid is not null then
    perform set_config('qc.system', '1', true);
    if new.status = 'rework_requested' then
      update public.tasks set status = 'on_hold' where id = tid and status <> 'completed';
      select title into ttl from public.tasks where id = tid;
      perform public.qcx_pw_notify(eng, 'task_rework', 'Rework needed',
        'QC asked for changes on ' || coalesce(f, 'your PDF') || '. Task "' || coalesce(ttl, '') || '" is now Blocked until you upload the next revision.',
        new.project_id, tid, 'qc-rework:' || new.revision_id);
    elsif new.status = 'approved' then
      -- done only when every PDF linked to the task is approved
      select count(*) into open_cnt from public.qc_pdfs where task_id = tid and coalesce(latest_status, '') <> 'approved'
         and id <> new.pdf_id;
      if open_cnt = 0 then
        update public.tasks set status = 'completed' where id = tid and status <> 'completed';
      end if;
    end if;
    perform set_config('qc.system', '0', true);
  end if;

  if new.status = 'approved' then perform public.qcx_pw_check_complete(new.project_id); end if;
  return null;
exception when others then
  perform set_config('qc.system', '0', true);
  return null;
end $$;
drop trigger if exists qcx_pw_review_trg on public.qc_pdf_reviews;
create trigger qcx_pw_review_trg after insert or update of status, quality_grade on public.qc_pdf_reviews
  for each row execute function public.qcx_pw_t_review();

-- project due date changed
create or replace function public.qcx_pw_t_due() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.qcx_pw_post(new.id, '📅 Project due date changed: ' ||
    coalesce(to_char(old.due_date, 'DD Mon YYYY'), 'not set') || ' → ' || coalesce(to_char(new.due_date, 'DD Mon YYYY'), 'not set'));
  return null;
end $$;
drop trigger if exists qcx_pw_due_trg on public.projects;
create trigger qcx_pw_due_trg after update of due_date on public.projects
  for each row when (old.due_date is distinct from new.due_date) execute function public.qcx_pw_t_due();

-- ---- 5. leave approved -> attendance "on_leave" (Sundays skipped), cancelled -> removed ----
create or replace function public.qcx_pw_t_leave() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    insert into public.attendance(employee_id, attendance_date, status, notes)
    select new.employee_id, d::date, 'on_leave', 'Approved leave'
      from generate_series(new.start_date, new.end_date, interval '1 day') d
     where extract(dow from d) <> 0
    on conflict (employee_id, attendance_date) do nothing;
  elsif old.status = 'approved' and new.status is distinct from 'approved' then
    delete from public.attendance
     where employee_id = new.employee_id and attendance_date between new.start_date and new.end_date
       and status = 'on_leave' and check_in is null;
  end if;
  return null;
exception when others then
  return null;
end $$;
drop trigger if exists qcx_pw_leave_trg on public.leave_requests;
create trigger qcx_pw_leave_trg after update of status on public.leave_requests
  for each row execute function public.qcx_pw_t_leave();

-- ---- 6. rework sitting for more than 24 hours -> Team Lead + Project Manager (re-runs never duplicate) ----
create or replace function public.qcx_rework_escalations() returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; c int;
begin
  for r in
    select v.id as rev_id, v.project_id, v.revision_code, p.file_name, pr.name as pname, pr.project_manager_id
      from public.qc_pdf_revisions v
      join public.qc_pdfs p on p.id = v.pdf_id
      join public.projects pr on pr.id = v.project_id
     where v.review_status = 'rework_requested' and v.updated_at < now() - interval '24 hours'
       and coalesce(pr.status, '') not in ('completed', 'cancelled')
  loop
    insert into public.work_notifications(recipient_id, type, title, message, project_id, dedupe_key)
    select x.rid, 'rework_overdue', 'Rework waiting over 24 hours',
           r.pname || ': ' || r.file_name || ' ' || r.revision_code || ' has been waiting for rework for more than a day.',
           r.project_id, 'rework-esc:' || r.rev_id || ':' || x.rid
      from (
        select r.project_manager_id as rid
        union select t.team_lead_id from public.project_team_assignments a join public.teams t on t.id = a.team_id where a.project_id = r.project_id
      ) x
     where x.rid is not null
    on conflict (dedupe_key) do nothing;
    get diagnostics c = row_count; n := n + c;
    if c > 0 then
      perform public.qcx_pw_post(r.project_id, '⏰ ' || r.file_name || ' ' || r.revision_code || ' has been in rework for over 24 hours.');
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.qcx_rework_escalations() from public, anon, authenticated;

-- ---- 7. monthly snapshot (previous month, IST): calculate + lock QC grades ----
create or replace function public.qcx_monthly_snapshot() returns void
language plpgsql security definer set search_path = public as $$
declare m date := (date_trunc('month', (now() at time zone 'Asia/Kolkata')) - interval '1 month')::date;
begin
  begin perform public.qc_calculate_monthly_grades(m); exception when others then null; end;
  begin perform public.kpi_calculate_month(m, null); exception when others then null; end;
  update public.qc_monthly_project_grades set is_locked = true, locked_at = now() where reporting_month = m and not is_locked;
  update public.qc_monthly_overall_grades set is_locked = true, locked_at = now() where reporting_month = m and not is_locked;
end $$;
revoke all on function public.qcx_monthly_snapshot() from public, anon, authenticated;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname in ('quade_rework_escalation', 'quade_monthly_snapshot');
  perform cron.schedule('quade_rework_escalation', '15 * * * *', 'select public.qcx_rework_escalations()');
  perform cron.schedule('quade_monthly_snapshot', '45 0 1 * *', 'select public.qcx_monthly_snapshot()');   -- 00:45 UTC = 06:15 IST on the 1st
exception when others then
  raise notice 'pg_cron not enabled: enable it in Database > Extensions and re-run this file. (%)', sqlerrm;
end $$;

-- ---- 8. clone structure from a previous project ----
-- Copies drawing folders, and for every team assigned to BOTH projects: boards, groups, columns' defaults
-- and the tasks as an empty checklist (pending, unassigned, no dates). Nothing is copied back to the old project.
create or replace function public.clone_project_structure(p_source uuid, p_target uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  b record; nb uuid; g record; ng uuid; t record; map_g jsonb;
  n_draw int := 0; n_board int := 0; n_task int := 0; c int;
begin
  if p_source = p_target then raise exception 'Choose a different project to copy from.'; end if;
  if not (public.qc_is_admin() or public.qc_manages_project(p_target)) then
    raise exception 'Only the Admin or the Project Manager of the new project can copy a project.';
  end if;
  if not exists (select 1 from public.projects where id = p_source) then raise exception 'Source project not found.'; end if;

  -- drawing folders (skip names that already exist)
  insert into public.qc_drawings(project_id, name, drawing_code, description, created_by)
  select p_target, d.name, d.drawing_code, d.description, auth.uid()
    from public.qc_drawings d
   where d.project_id = p_source
     and not exists (select 1 from public.qc_drawings x where x.project_id = p_target and lower(x.name) = lower(d.name));
  get diagnostics n_draw = row_count;

  -- boards of teams that work on both projects
  for b in
    select * from public.task_boards tb
     where tb.project_id = p_source and tb.board_type = 'project'
       and exists (select 1 from public.project_team_assignments a where a.project_id = p_target and a.team_id = tb.team_id)
       and not exists (select 1 from public.task_boards y where y.project_id = p_target and y.team_id = tb.team_id and lower(y.name) = lower(tb.name))
  loop
    insert into public.task_boards(name, description, board_type, owner_id, project_id, team_id, created_by)
    values (b.name, b.description, 'project', b.owner_id, p_target, b.team_id, auth.uid())
    returning id into nb;
    n_board := n_board + 1;

    map_g := '{}'::jsonb;
    for g in select * from public.task_groups where board_id = b.id order by position loop
      insert into public.task_groups(board_id, name, position) values (nb, g.name, g.position) returning id into ng;
      map_g := map_g || jsonb_build_object(g.id::text, ng::text);
    end loop;

    for t in select * from public.tasks where board_id = b.id and parent_task_id is null order by created_at loop
      insert into public.tasks(project_id, team_id, board_id, group_id, title, description, priority, status, estimated_hours, created_by)
      values (p_target, b.team_id, nb, nullif(map_g ->> t.group_id::text, '')::uuid, t.title, t.description, t.priority, 'pending', t.estimated_hours, auth.uid());
      n_task := n_task + 1;
    end loop;
  end loop;

  return jsonb_build_object('drawing_folders', n_draw, 'boards', n_board, 'tasks', n_task);
end $$;
grant execute on function public.clone_project_structure(uuid, uuid) to authenticated;

-- ############################ PART 6: DAILY WORKLOG + 10-SECOND PULSE ############################
-- =====================================================================================
-- DAILY WORKLOG + 1-CLICK 10-SECOND PULSE
-- Run once in the Supabase SQL Editor (after the earlier parts). Safe to re-run.
--
-- Who: Employee and Team Lead write a worklog. Employee -> their Team Lead. Team Lead -> their Project Manager.
--      A Project Manager only reads their Team Leads' submissions.
-- Admin, HR, QC and Client have NO access: RLS lets only those three roles through, and nothing is
-- readable "as admin". All writes go through the functions below (no direct INSERT/UPDATE/DELETE).
-- =====================================================================================

create table if not exists public.worklog_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  plan_date date not null,
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  submitted_at timestamptz,
  pulse_sent_at timestamptz,
  energy text check (energy in ('great', 'steady', 'stretched')),
  ack_by uuid references public.profiles(id) on delete set null,
  ack_at timestamptz,
  ack_comment text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, plan_date)
);
create index if not exists worklog_plans_date_idx on public.worklog_plans(plan_date desc);

create table if not exists public.worklog_rows (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.worklog_plans(id) on delete cascade,
  position integer not null default 0,
  start_time time not null,
  end_time time not null,
  is_break boolean not null default false,
  project_id uuid references public.projects(id) on delete set null,
  task_id uuid references public.tasks(id) on delete set null,
  task_name text not null default '',
  deliverable text,
  priority text not null default 'normal' check (priority in ('urgent', 'high', 'normal', 'low')),
  notes text,
  carried_over boolean not null default false,
  done boolean,                 -- set by the 10-second pulse
  not_done_reason text,
  check (end_time > start_time)
);
create index if not exists worklog_rows_plan_idx on public.worklog_rows(plan_id, position);

-- ---------- helpers ----------
create or replace function public.wl_today() returns date language sql stable as
$$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- is `viewer` the reporting manager of `owner`?  employee -> team lead of one of their teams; team lead -> their project manager
create or replace function public.wl_is_manager_of(p_owner uuid, p_viewer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles o, public.profiles v
     where o.id = p_owner and v.id = p_viewer and v.is_active
       and ((o.role::text = 'employee' and v.role::text = 'team_lead' and exists (
               select 1 from public.team_members m join public.teams t on t.id = m.team_id
                where m.employee_id = p_owner and t.team_lead_id = p_viewer))
         or (o.role::text = 'team_lead' and v.role::text = 'project_manager' and exists (
               select 1 from public.project_manager_team_leads r
                where r.team_lead_id = p_owner and r.project_manager_id = p_viewer)))
  )
$$;

-- every manager who should be told about `owner`'s submission
create or replace function public.wl_managers_of(p_owner uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct t.team_lead_id from public.team_members m join public.teams t on t.id = m.team_id
   where m.employee_id = p_owner and exists (select 1 from public.profiles where id = p_owner and role::text = 'employee')
  union
  select r.project_manager_id from public.project_manager_team_leads r
   where r.team_lead_id = p_owner and exists (select 1 from public.profiles where id = p_owner and role::text = 'team_lead')
$$;

create or replace function public.wl_can_see_plan(p_plan uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.worklog_plans p
     where p.id = p_plan and (
       (p.user_id = auth.uid() and public.qc_role() in ('employee', 'team_lead'))
       or (p.status = 'submitted' and public.qc_role() in ('team_lead', 'project_manager') and public.wl_is_manager_of(p.user_id, auth.uid()))))
$$;

-- ---------- strict RLS: read only, only the three roles, only along the reporting chain ----------
alter table public.worklog_plans enable row level security;
alter table public.worklog_rows enable row level security;
drop policy if exists wl_plans_select on public.worklog_plans;
create policy wl_plans_select on public.worklog_plans for select to authenticated
  using ((user_id = auth.uid() and public.qc_role() in ('employee', 'team_lead'))
      or (status = 'submitted' and public.qc_role() in ('team_lead', 'project_manager') and public.wl_is_manager_of(user_id, auth.uid())));
drop policy if exists wl_rows_select on public.worklog_rows;
create policy wl_rows_select on public.worklog_rows for select to authenticated using (public.wl_can_see_plan(plan_id));
revoke all on public.worklog_plans, public.worklog_rows from anon, authenticated;
grant select on public.worklog_plans, public.worklog_rows to authenticated;

-- ---------- notify helper ----------
create or replace function public.wl_notify(p_to uuid, p_type text, p_title text, p_msg text, p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_to is null then return; end if;
  insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
  values (p_to, p_type, left(p_title, 200), left(p_msg, 500), false, p_key)
  on conflict (dedupe_key) do nothing;
exception when others then null;
end $$;
revoke all on function public.wl_notify(uuid, text, text, text, text) from public, anon, authenticated;

-- ---------- save (and optionally submit) today's plan ----------
-- p_rows: [{start:"08:30", end:"10:30", project_id, is_break, task_name, deliverable, priority, notes, task_id, carried}]
create or replace function public.worklog_save_plan(p_date date, p_rows jsonb, p_submit boolean default false) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); r jsonb; pid uuid; st time; en time; i int := 0; work_rows int := 0;
  prev_end time := null; pr text; nm text; first_submit boolean; mgr uuid; who text;
begin
  if me is null or public.qc_role() not in ('employee', 'team_lead') then
    raise exception 'The Daily Worklog is for Employees and Team Leads only.';
  end if;
  if p_date is null or p_date < public.wl_today() or p_date > public.wl_today() + 1 then
    raise exception 'You can plan today or tomorrow.';
  end if;
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) > 40 then
    raise exception 'A worklog can have up to 40 rows.';
  end if;

  select id, submitted_at is null into pid, first_submit from public.worklog_plans where user_id = me and plan_date = p_date;
  if pid is not null and exists (select 1 from public.worklog_plans where id = pid and pulse_sent_at is not null) then
    raise exception 'The 10-second pulse for this day is already sent, so the plan is locked.';
  end if;
  if pid is null then
    insert into public.worklog_plans(user_id, plan_date) values (me, p_date) returning id into pid;
    first_submit := true;
  end if;

  -- validate first so a bad row never leaves a half-saved sheet
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) order by (value->>'start') loop
    i := i + 1;
    begin st := (r->>'start')::time; en := (r->>'end')::time;
    exception when others then raise exception 'Row %: enter a valid start and end time.', i; end;
    if en <= st then raise exception 'Row %: end time must be after start time.', i; end if;
    if prev_end is not null and st < prev_end then raise exception 'Row %: this slot overlaps the previous one.', i; end if;
    prev_end := en;
    pr := coalesce(nullif(r->>'priority', ''), 'normal');
    if pr not in ('urgent', 'high', 'normal', 'low') then raise exception 'Row %: unknown priority.', i; end if;
    if not coalesce((r->>'is_break')::boolean, false) then
      work_rows := work_rows + 1;
      if length(trim(coalesce(r->>'task_name', ''))) = 0 then raise exception 'Row %: add a task name.', i; end if;
      if nullif(r->>'project_id', '') is not null and not public.qc_can_access_project((r->>'project_id')::uuid) then
        raise exception 'Row %: you are not assigned to that project.', i;
      end if;
    end if;
  end loop;
  if p_submit and work_rows = 0 then raise exception 'Add at least one work slot before submitting.'; end if;

  delete from public.worklog_rows where plan_id = pid;
  i := 0;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) order by (value->>'start') loop
    i := i + 1;
    nm := trim(coalesce(r->>'task_name', ''));
    insert into public.worklog_rows(plan_id, position, start_time, end_time, is_break, project_id, task_id, task_name, deliverable, priority, notes, carried_over)
    values (pid, i, (r->>'start')::time, (r->>'end')::time, coalesce((r->>'is_break')::boolean, false),
            case when coalesce((r->>'is_break')::boolean, false) then null else nullif(r->>'project_id', '')::uuid end,
            case when coalesce((r->>'is_break')::boolean, false) then null else nullif(r->>'task_id', '')::uuid end,
            case when coalesce((r->>'is_break')::boolean, false) and nm = '' then 'Break' else left(nm, 200) end,
            left(nullif(trim(coalesce(r->>'deliverable', '')), ''), 300), coalesce(nullif(r->>'priority', ''), 'normal'),
            left(nullif(trim(coalesce(r->>'notes', '')), ''), 500), coalesce((r->>'carried')::boolean, false));
  end loop;

  update public.worklog_plans set updated_at = now(),
         status = case when p_submit then 'submitted' else status end,
         submitted_at = case when p_submit then coalesce(submitted_at, now()) else submitted_at end
   where id = pid;

  if p_submit and first_submit then
    select coalesce(nullif(trim(full_name), ''), 'A teammate') into who from public.profiles where id = me;
    for mgr in select * from public.wl_managers_of(me) loop
      perform public.wl_notify(mgr, 'worklog_plan', 'Daily plan from ' || who,
        who || ' submitted the plan for ' || to_char(p_date, 'DD Mon') || ' (' || work_rows || ' task' || case when work_rows = 1 then '' else 's' end || ').',
        'wl-plan:' || pid);
    end loop;
  end if;
  return pid;
end $$;
revoke all on function public.worklog_save_plan(date, jsonb, boolean) from public, anon;
grant execute on function public.worklog_save_plan(date, jsonb, boolean) to authenticated;

-- ---------- the 10-second pulse: p_done = [{row_id, done, reason}] ----------
create or replace function public.worklog_send_pulse(p_date date, p_done jsonb, p_energy text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); pid uuid; r jsonb; n_done int := 0; n_open int := 0; mgr uuid; who text; d boolean; why text;
begin
  if me is null or public.qc_role() not in ('employee', 'team_lead') then
    raise exception 'The 10-second pulse is for Employees and Team Leads only.';
  end if;
  if p_energy is not null and p_energy not in ('great', 'steady', 'stretched') then raise exception 'Unknown energy value.'; end if;
  select id into pid from public.worklog_plans where user_id = me and plan_date = p_date and status = 'submitted';
  if pid is null then raise exception 'Submit your plan first, then send the pulse.'; end if;

  for r in select * from jsonb_array_elements(coalesce(p_done, '[]'::jsonb)) loop
    d := coalesce((r->>'done')::boolean, false);
    why := left(nullif(trim(coalesce(r->>'reason', '')), ''), 300);
    if not d and why is null then raise exception 'Tell your manager briefly why a task is unfinished.'; end if;
    update public.worklog_rows set done = d, not_done_reason = case when d then null else why end
     where id = (r->>'row_id')::uuid and plan_id = pid and not is_break;
  end loop;
  -- anything not mentioned counts as unfinished and needs a reason
  if exists (select 1 from public.worklog_rows where plan_id = pid and not is_break and done is null) then
    raise exception 'Tick each task as done, or give a reason if it is unfinished.';
  end if;

  select count(*) filter (where done), count(*) filter (where not done) into n_done, n_open
    from public.worklog_rows where plan_id = pid and not is_break;
  update public.worklog_plans set pulse_sent_at = now(), energy = coalesce(p_energy, energy), updated_at = now() where id = pid;

  select coalesce(nullif(trim(full_name), ''), 'A teammate') into who from public.profiles where id = me;
  for mgr in select * from public.wl_managers_of(me) loop
    perform public.wl_notify(mgr, 'worklog_pulse', '10-sec pulse from ' || who,
      who || ': ' || n_done || ' done' || case when n_open > 0 then ', ' || n_open || ' unfinished' else '' end || ' (' || to_char(p_date, 'DD Mon') || ').',
      'wl-pulse:' || pid);
  end loop;
  return jsonb_build_object('done', n_done, 'unfinished', n_open);
end $$;
revoke all on function public.worklog_send_pulse(date, jsonb, text) from public, anon;
grant execute on function public.worklog_send_pulse(date, jsonb, text) to authenticated;

-- ---------- unfinished tasks from the latest earlier pulse (pre-fills the morning sheet) ----------
create or replace function public.worklog_carry_forward() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pid uuid;
begin
  if auth.uid() is null or public.qc_role() not in ('employee', 'team_lead') then return '[]'::jsonb; end if;
  select id into pid from public.worklog_plans
   where user_id = auth.uid() and plan_date < public.wl_today() and pulse_sent_at is not null
   order by plan_date desc limit 1;
  if pid is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
            'project_id', project_id, 'task_id', task_id, 'task_name', task_name, 'deliverable', deliverable,
            'priority', priority, 'notes', notes, 'reason', not_done_reason) order by position)
          from public.worklog_rows where plan_id = pid and not is_break and done is false), '[]'::jsonb);
end $$;
grant execute on function public.worklog_carry_forward() to authenticated;

-- ---------- manager: 1-line comment / acknowledge ----------
create or replace function public.worklog_acknowledge(p_plan uuid, p_comment text default null) returns void
language plpgsql security definer set search_path = public as $$
declare owner uuid; d date; who text;
begin
  select user_id, plan_date into owner, d from public.worklog_plans where id = p_plan and status = 'submitted';
  if owner is null or not public.wl_is_manager_of(owner, auth.uid()) then
    raise exception 'You can only respond to your own team''s worklogs.';
  end if;
  update public.worklog_plans set ack_by = auth.uid(), ack_at = now(), ack_comment = left(nullif(trim(coalesce(p_comment, '')), ''), 300) where id = p_plan;
  select coalesce(nullif(trim(full_name), ''), 'Your manager') into who from public.profiles where id = auth.uid();
  perform public.wl_notify(owner, 'worklog_ack', who || ' saw your worklog',
    coalesce(left(nullif(trim(p_comment), ''), 200), 'Acknowledged') || ' (' || to_char(d, 'DD Mon') || ')',
    'wl-ack:' || p_plan || ':' || to_char(now() at time zone 'Asia/Kolkata', 'HH24MISS'));
end $$;
revoke all on function public.worklog_acknowledge(uuid, text) from public, anon;
grant execute on function public.worklog_acknowledge(uuid, text) to authenticated;

-- ---------- automatic reminders (IST): plan at 09:15, pulse at 17:15; Sundays and approved-leave days skipped ----------
create or replace function public.worklog_reminders(p_kind text) returns integer
language plpgsql security definer set search_path = public as $$
declare d date := public.wl_today(); n int := 0; u record; c int;
begin
  if extract(dow from d) = 0 then return 0; end if;
  for u in
    select p.id from public.profiles p
     where p.is_active and coalesce(p.onboarding_completed, true) and p.role::text in ('employee', 'team_lead')
       and not exists (select 1 from public.attendance a where a.employee_id = p.id and a.attendance_date = d and a.status = 'on_leave')
       and case p_kind
             when 'plan' then not exists (select 1 from public.worklog_plans w where w.user_id = p.id and w.plan_date = d and w.status = 'submitted')
             else exists (select 1 from public.worklog_plans w where w.user_id = p.id and w.plan_date = d and w.status = 'submitted' and w.pulse_sent_at is null)
           end
  loop
    insert into public.work_notifications(recipient_id, type, title, message, is_urgent, dedupe_key)
    values (u.id, 'worklog_reminder',
            case p_kind when 'plan' then 'Plan your day' else 'Send your 10-second pulse' end,
            case p_kind when 'plan' then 'Fill today''s worklog so your manager can see the plan.' else 'Tick what you finished today. It takes 10 seconds.' end,
            false, 'wl-rem:' || p_kind || ':' || u.id || ':' || d)
    on conflict (dedupe_key) do nothing;
    get diagnostics c = row_count; n := n + c;
  end loop;
  return n;
end $$;
revoke all on function public.worklog_reminders(text) from public, anon, authenticated;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname in ('quade_worklog_plan_reminder', 'quade_worklog_pulse_reminder');
  perform cron.schedule('quade_worklog_plan_reminder', '45 3 * * 1-6', 'select public.worklog_reminders(''plan'')');    -- 09:15 IST
  perform cron.schedule('quade_worklog_pulse_reminder', '45 11 * * 1-6', 'select public.worklog_reminders(''pulse'')');  -- 17:15 IST
exception when others then
  raise notice 'pg_cron not enabled: enable it in Database > Extensions and re-run this file. (%)', sqlerrm;
end $$;



-- ############################ PART 7: CLIENT DASHBOARD ############################
-- What a client may see about THEIR OWN accepted projects: progress, stage, approved deliverables.
-- Counts and file names only. No internal tasks, QC grades, people's notes or chats.
create or replace function public.client_project_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); out jsonb := '[]'::jsonb; r record; tt int; td int; pt int; pa int; pct int; recent jsonb; pmname text; stage text;
begin
  if me is null or coalesce((select role::text from public.profiles where id = me and is_active), '') <> 'client' then
    return out;
  end if;
  for r in
    select c.id as request_id, p.id as project_id, p.status as pstatus, p.project_manager_id, p.due_date as pdue, p.updated_at
      from public.client_project_requests c
      join public.projects p on p.source_request_id = c.id
     where c.created_by = me
  loop
    select count(*), count(*) filter (where status = 'completed') into tt, td from public.tasks where project_id = r.project_id and parent_task_id is null;
    select count(*), count(*) filter (where latest_status = 'approved') into pt, pa from public.qc_pdfs where project_id = r.project_id;
    pct := case when tt + pt = 0 then 0 else round(((td + pa)::numeric / (tt + pt)) * 100)::int end;
    select full_name into pmname from public.profiles where id = r.project_manager_id;
    select coalesce(jsonb_agg(jsonb_build_object('name', f.file_name, 'revision', f.latest_revision_code, 'at', f.updated_at) order by f.updated_at desc), '[]'::jsonb)
      into recent from (select file_name, latest_revision_code, updated_at from public.qc_pdfs
                         where project_id = r.project_id and latest_status = 'approved' order by updated_at desc limit 5) f;
    stage := case when r.pstatus = 'completed' then 'Completed' when pct >= 100 then 'Final review'
                  when pct > 0 then 'In progress' else 'Starting' end;
    out := out || jsonb_build_array(jsonb_build_object(
      'request_id', r.request_id, 'project_id', r.project_id, 'status', r.pstatus, 'stage', stage, 'percent', pct,
      'tasks_total', tt, 'tasks_done', td, 'drawings_total', pt, 'drawings_approved', pa,
      'manager', pmname, 'due_date', r.pdue, 'updated_at', r.updated_at, 'recent', recent));
  end loop;
  return out;
end $$;
revoke all on function public.client_project_overview() from public, anon;
grant execute on function public.client_project_overview() to authenticated;


-- ############################ PART 8: HR BULK ONBOARDING ############################
-- =====================================================================================
-- 1. HR uploads an Excel / CSV sheet; the Edge Function `bulk-create-users` creates the accounts (e-mail + temporary password).
--    New people sign in straight away and are asked to choose their own password first (must_change_password).
-- Safe to run more than once.
-- =====================================================================================

alter table public.profiles add column if not exists department text;
alter table public.profiles add column if not exists designation text;
alter table public.profiles add column if not exists must_change_password boolean not null default false;

-- every other column of the sheet is kept here too, so nothing from the form is lost
alter table public.employee_details add column if not exists favourite_sports text[] not null default '{}';
alter table public.employee_details add column if not exists extra jsonb not null default '{}'::jsonb;

-- the person has chosen their own password
create or replace function public.clear_must_change_password() returns void
language sql security definer set search_path = public as $$
  update public.profiles set must_change_password = false where id = auth.uid()
$$;
revoke all on function public.clear_must_change_password() from public, anon;
grant execute on function public.clear_must_change_password() to authenticated;

-- 2026-12-06: Project folder delivery workflow
-- Folder based project delivery and client review, embedded in the existing project workspace.
-- Safe to run more than once.

create table if not exists public.project_deliveries (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  drawing_id uuid not null references public.qc_drawings(id) on delete cascade,
  folder_name text not null default '',
  status text not null default 'submitted_to_pm'
    check (status in ('submitted_to_pm','pm_rework_requested','client_rework_requested','submitted_to_client','client_approved')),
  submitted_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (project_id, drawing_id)
);
alter table public.project_deliveries add column if not exists folder_name text not null default '';
create index if not exists project_deliveries_project_idx on public.project_deliveries(project_id, updated_at desc);

create table if not exists public.project_delivery_files (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.project_deliveries(id) on delete cascade,
  pdf_id uuid not null references public.qc_pdfs(id) on delete cascade,
  revision_id uuid not null references public.qc_pdf_revisions(id) on delete cascade,
  file_name text not null,
  revision_code text not null,
  storage_path text not null,
  page_count integer not null,
  is_current boolean not null default true,
  created_at timestamptz not null default now(),
  unique(delivery_id, revision_id)
);
alter table public.project_delivery_files add column if not exists is_current boolean not null default true;
create index if not exists project_delivery_files_delivery_idx on public.project_delivery_files(delivery_id, created_at desc);

create table if not exists public.project_delivery_events (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.project_deliveries(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists project_delivery_events_delivery_idx on public.project_delivery_events(delivery_id, created_at desc);

create or replace function public.project_delivery_can_access(p_project_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.qc_can_access_project(p_project_id)
    or exists (
      select 1 from public.projects p
      join public.client_project_requests r on r.id = p.source_request_id
      where p.id = p_project_id and r.created_by = auth.uid()
    );
$$;

alter table public.project_deliveries enable row level security;
alter table public.project_delivery_files enable row level security;
alter table public.project_delivery_events enable row level security;

drop policy if exists project_deliveries_read on public.project_deliveries;
create policy project_deliveries_read on public.project_deliveries for select to authenticated
using (public.project_delivery_can_access(project_id));
drop policy if exists project_delivery_files_read on public.project_delivery_files;
create policy project_delivery_files_read on public.project_delivery_files for select to authenticated
using (exists (
  select 1 from public.project_deliveries d
  where d.id = delivery_id and public.project_delivery_can_access(d.project_id)
));
drop policy if exists project_delivery_events_read on public.project_delivery_events;
create policy project_delivery_events_read on public.project_delivery_events for select to authenticated
using (exists (
  select 1 from public.project_deliveries d
  where d.id = delivery_id and public.project_delivery_can_access(d.project_id)
));

create or replace function public.project_delivery_transition(
  p_project_id uuid,
  p_drawing_id uuid,
  p_action text,
  p_note text default null
) returns public.project_deliveries
language plpgsql security definer set search_path = public as $$
declare
  actor public.profiles%rowtype;
  proj public.projects%rowtype;
  req public.client_project_requests%rowtype;
  delivery public.project_deliveries%rowtype;
  v_folder_name text;
  next_status text;
  event_title text;
  event_message text;
  recipient uuid;
  file_count integer;
  total_count integer;
begin
  select * into actor from public.profiles where id = auth.uid() and coalesce(is_active, true);
  if actor.id is null then raise exception 'Your account is not active.'; end if;
  select * into proj from public.projects where id = p_project_id;
  if proj.id is null then raise exception 'Project not found.'; end if;
  select * into req from public.client_project_requests where id = proj.source_request_id;
  select name into v_folder_name from public.qc_drawings where id = p_drawing_id and project_id = p_project_id;
  if v_folder_name is null then raise exception 'Folder not found in this project.'; end if;
  select * into delivery from public.project_deliveries where project_id = p_project_id and drawing_id = p_drawing_id for update;

  if p_action in ('submit_to_pm','resubmit_to_pm') then
    if actor.role::text <> 'team_lead' or not exists (
      select 1 from public.project_team_assignments a join public.teams t on t.id = a.team_id
      where a.project_id = p_project_id and t.team_lead_id = actor.id
    ) then raise exception 'Only this project’s Team Lead can submit a folder to the Project Manager.'; end if;
    if proj.project_manager_id is null then raise exception 'Assign a Project Manager before submitting this folder.'; end if;
    if p_action = 'submit_to_pm' and delivery.id is not null then raise exception 'This folder already has a delivery record. Use the resubmit action after rework.'; end if;
    if p_action = 'resubmit_to_pm' and (delivery.id is null or delivery.status not in ('pm_rework_requested','client_rework_requested')) then
      raise exception 'This folder is not waiting for Team Lead rework.';
    end if;
    select count(*) into total_count from public.qc_pdfs p
      where p.project_id = p_project_id and p.drawing_id = p_drawing_id;
    select count(*) into file_count from public.qc_pdfs p
      join public.qc_pdf_revisions r on r.id = p.latest_revision_id
      where p.project_id = p_project_id and p.drawing_id = p_drawing_id
        and p.latest_status = 'approved' and r.storage_path is not null;
    if total_count = 0 or file_count <> total_count then raise exception 'Every PDF in the folder must have QC approval and a stored PDF before delivery.'; end if;
    if delivery.id is null then
      insert into public.project_deliveries(project_id,drawing_id,folder_name,status,submitted_by)
      values(p_project_id,p_drawing_id,v_folder_name,'submitted_to_pm',actor.id) returning * into delivery;
    else
      update public.project_deliveries set folder_name=v_folder_name, status='submitted_to_pm', submitted_by=actor.id, updated_at=now()
      where id=delivery.id returning * into delivery;
    end if;
    update public.project_delivery_files set is_current=false where delivery_id=delivery.id;
    insert into public.project_delivery_files(delivery_id,pdf_id,revision_id,file_name,revision_code,storage_path,page_count,is_current)
    select delivery.id,p.id,r.id,p.file_name,r.revision_code,r.storage_path,r.page_count,true
      from public.qc_pdfs p join public.qc_pdf_revisions r on r.id=p.latest_revision_id
      where p.project_id=p_project_id and p.drawing_id=p_drawing_id and p.latest_status='approved' and r.storage_path is not null
    on conflict(delivery_id,revision_id) do update set is_current=true, created_at=now();
    insert into public.project_delivery_events(delivery_id,actor_id,action,note) values(delivery.id,actor.id,p_action,nullif(btrim(p_note),''));
    event_title := 'Folder submitted for PM review';
    event_message := v_folder_name || ' is ready for review in ' || proj.name || '.';
    insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
    values(proj.project_manager_id,'project_delivery_submitted',event_title,event_message,p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
    if req.created_by is not null then
      insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
      values(req.created_by,'project_delivery_submitted','Project folder in internal review',v_folder_name || ' has been submitted to the Project Manager for review in ' || proj.name || '.',p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
    end if;
    return delivery;
  elsif p_action = 'send_to_tl' or p_action = 'pm_rework' then
    if actor.role::text <> 'project_manager' or proj.project_manager_id <> actor.id then raise exception 'Only the assigned Project Manager can review this folder.'; end if;
    if delivery.id is null or delivery.status not in ('submitted_to_pm','client_rework_requested') then raise exception 'This folder is not waiting for PM review.'; end if;
    update public.project_deliveries set status='pm_rework_requested', updated_at=now() where id=delivery.id returning * into delivery;
    insert into public.project_delivery_events(delivery_id,actor_id,action,note) values(delivery.id,actor.id,'pm_rework',nullif(btrim(p_note),''));
    event_title := 'Folder returned for rework'; event_message := v_folder_name || ' needs updates in ' || proj.name || '.';
    for recipient in select distinct t.team_lead_id from public.project_team_assignments a join public.teams t on t.id=a.team_id where a.project_id=p_project_id and t.team_lead_id is not null loop
      insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
      values(recipient,'project_delivery_rework',event_title,event_message,p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
    end loop;
    if req.created_by is not null then
      insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
      values(req.created_by,'project_delivery_rework','Project folder needs updates',v_folder_name || ' was returned to the Team Lead for changes in ' || proj.name || '.',p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
    end if;
    return delivery;
  elsif p_action = 'submit_to_client' then
    if actor.role::text <> 'project_manager' or proj.project_manager_id <> actor.id then raise exception 'Only the assigned Project Manager can submit this folder to the client.'; end if;
    if delivery.id is null or delivery.status not in ('submitted_to_pm','client_rework_requested') then raise exception 'This folder is not ready for client submission.'; end if;
    if req.created_by is null then raise exception 'This project is not linked to a client account.'; end if;
    select count(*) into total_count from public.qc_pdfs p where p.project_id=p_project_id and p.drawing_id=p_drawing_id;
    select count(*) into file_count from public.project_delivery_files f where f.delivery_id=delivery.id and f.is_current;
    if total_count=0 or file_count<>total_count
      or exists (select 1 from public.qc_pdfs p where p.project_id=p_project_id and p.drawing_id=p_drawing_id and p.latest_status <> 'approved') then
      raise exception 'Every PDF in the folder must have current QC approval before client submission.';
    end if;
    update public.project_deliveries set status='submitted_to_client', updated_at=now() where id=delivery.id returning * into delivery;
    insert into public.project_delivery_events(delivery_id,actor_id,action,note) values(delivery.id,actor.id,'submit_to_client',nullif(btrim(p_note),''));
    insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
    values(req.created_by,'project_delivery_submitted', 'New project folder ready to review', v_folder_name || ' is ready for your review in ' || proj.name || '.',p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
    return delivery;
  elsif p_action in ('client_rework','client_approve') then
    if actor.role::text <> 'client' or req.created_by <> actor.id then raise exception 'Only the client who owns this project can review this folder.'; end if;
    if delivery.id is null or delivery.status <> 'submitted_to_client' then raise exception 'This folder is not waiting for client review.'; end if;
    next_status := case when p_action='client_approve' then 'client_approved' else 'client_rework_requested' end;
    update public.project_deliveries set status=next_status, updated_at=now() where id=delivery.id returning * into delivery;
    insert into public.project_delivery_events(delivery_id,actor_id,action,note) values(delivery.id,actor.id,p_action,nullif(btrim(p_note),''));
    if proj.project_manager_id is not null then
      event_title := case when p_action='client_approve' then 'Client approved a project folder' else 'Client requested folder changes' end;
      event_message := v_folder_name || case when p_action='client_approve' then ' was approved by the client in ' else ' needs changes after client review in ' end || proj.name || '.';
      insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
      values(proj.project_manager_id,'project_delivery_client_review',event_title,event_message,p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
    end if;
    if p_action='client_approve' then
      for recipient in select distinct t.team_lead_id from public.project_team_assignments a join public.teams t on t.id=a.team_id where a.project_id=p_project_id and t.team_lead_id is not null loop
        insert into public.work_notifications(recipient_id,type,title,message,project_id,dedupe_key)
        values(recipient,'project_delivery_client_review','Client approved a project folder',v_folder_name || ' was approved by the client in ' || proj.name || '.',p_project_id,'delivery:'||delivery.id||':'||gen_random_uuid());
      end loop;
    end if;
    return delivery;
  end if;
  raise exception 'Unsupported delivery action.';
end $$;

revoke all on function public.project_delivery_transition(uuid,uuid,text,text) from public, anon;
grant execute on function public.project_delivery_transition(uuid,uuid,text,text) to authenticated;
grant select on public.project_deliveries, public.project_delivery_files, public.project_delivery_events to authenticated;

create or replace function public.project_delivery_can_access_storage(p_storage_path text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.project_delivery_files f
    join public.project_deliveries d on d.id=f.delivery_id
    join public.projects p on p.id=d.project_id
    join public.client_project_requests c on c.id=p.source_request_id
    where f.storage_path=p_storage_path and f.is_current and c.created_by=auth.uid()
      and d.status in ('submitted_to_client','client_rework_requested','client_approved')
  );
$$;
revoke all on function public.project_delivery_can_access_storage(text) from public, anon;
grant execute on function public.project_delivery_can_access_storage(text) to authenticated;

drop policy if exists qc_pdfs_client_delivery_select on storage.objects;
create policy qc_pdfs_client_delivery_select on storage.objects for select to authenticated
using (bucket_id='qc-pdfs' and public.project_delivery_can_access_storage(name));

-- Include delivery notifications in the existing real-time notification feed.
do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='project_deliveries') then
      alter publication supabase_realtime add table public.project_deliveries;
    end if;
  end if;
end $$;


-- 2026-12-08: QUADE Assist copilot data
-- Per-user QUADE Assist chat history and extracted documents.
-- RLS permits users to access only their own conversations, messages, and uploads.

create table if not exists public.assistant_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null default 'New chat' check (char_length(title) <= 120),
  language text not null default 'en' check (language in ('en','ta')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assistant_conversations_user_updated_idx on public.assistant_conversations(user_id, updated_at desc);

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.assistant_conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null check (char_length(content) between 1 and 12000),
  created_at timestamptz not null default now()
);
create index if not exists assistant_messages_history_idx on public.assistant_messages(conversation_id, created_at);

create table if not exists public.assistant_documents (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.profiles(id) on delete cascade,
  filename text not null check (char_length(filename) between 1 and 200),
  file_type text not null check (file_type in ('pdf','docx','xlsx','xlsm','xls','csv')),
  extracted_text text not null check (char_length(extracted_text) between 1 and 60000),
  created_at timestamptz not null default now()
);
create index if not exists assistant_documents_owner_idx on public.assistant_documents(created_by, created_at desc);

alter table public.assistant_conversations enable row level security;
alter table public.assistant_messages enable row level security;
alter table public.assistant_documents enable row level security;

drop policy if exists assistant_conversations_own on public.assistant_conversations;
create policy assistant_conversations_own on public.assistant_conversations for all to authenticated
using (user_id=auth.uid()) with check (user_id=auth.uid());

drop policy if exists assistant_messages_own on public.assistant_messages;
create policy assistant_messages_own on public.assistant_messages for all to authenticated
using (user_id=auth.uid() and exists (
  select 1 from public.assistant_conversations c where c.id=conversation_id and c.user_id=auth.uid()
)) with check (user_id=auth.uid() and exists (
  select 1 from public.assistant_conversations c where c.id=conversation_id and c.user_id=auth.uid()
));

drop policy if exists assistant_documents_own on public.assistant_documents;
create policy assistant_documents_own on public.assistant_documents for all to authenticated
using (created_by=auth.uid()) with check (created_by=auth.uid());

grant select, insert, update, delete on public.assistant_conversations, public.assistant_messages, public.assistant_documents to authenticated;

create or replace function public.assistant_touch_conversation() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  update public.assistant_conversations set updated_at=now() where id=new.conversation_id;
  return new;
end $$;
drop trigger if exists assistant_message_touch_conversation on public.assistant_messages;
create trigger assistant_message_touch_conversation after insert on public.assistant_messages
for each row execute function public.assistant_touch_conversation();

