-- Additive migration for merged QUADE Connect features
-- Safe to run multiple times (idempotent). Preserves all existing tables and RLS.

create table if not exists public.learning_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  course_id text not null,
  progress integer not null default 0 check (progress >= 0 and progress <= 100),
  assigned_work_order_code text,
  assigned_by uuid references public.profiles(id) on delete set null,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (user_id, course_id)
);

alter table public.learning_progress enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'learning_progress' and policyname = 'learning_progress_self_all') then
    create policy learning_progress_self_all on public.learning_progress
      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'learning_progress' and policyname = 'learning_progress_managers_select') then
    create policy learning_progress_managers_select on public.learning_progress
      for select using (
        exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.is_active = true
            and p.role in ('admin', 'hr', 'project_manager', 'team_lead', 'qc')
        )
      );
  end if;
end $$;

create table if not exists public.project_sticky_notes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  author_name text,
  content text not null,
  color text not null default 'yellow' check (color in ('yellow', 'pink', 'blue')),
  created_at timestamptz not null default now()
);

alter table public.project_sticky_notes enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_sticky_notes' and policyname = 'sticky_notes_internal_select') then
    create policy sticky_notes_internal_select on public.project_sticky_notes
      for select using (
        exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.is_active = true and p.role <> 'client'
        )
      );
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_sticky_notes' and policyname = 'sticky_notes_internal_insert') then
    create policy sticky_notes_internal_insert on public.project_sticky_notes
      for insert with check (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_sticky_notes' and policyname = 'sticky_notes_owner_delete') then
    create policy sticky_notes_owner_delete on public.project_sticky_notes
      for delete using (
        auth.uid() = user_id or exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.role in ('admin', 'project_manager')
        )
      );
  end if;
end $$;

create table if not exists public.engineering_work_order_internal_qc (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references public.engineering_work_orders(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  item_key text not null,
  item_label text not null,
  status text not null default 'Pending' check (status in ('Pending', 'Pass', 'Fail')),
  comment text not null default '',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (work_order_id, item_key)
);

alter table public.engineering_work_order_internal_qc enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'engineering_work_order_internal_qc' and policyname = 'internal_qc_internal_all') then
    create policy internal_qc_internal_all on public.engineering_work_order_internal_qc
      for all using (
        exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.is_active = true and p.role <> 'client'
        )
      )
      with check (
        exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.is_active = true and p.role <> 'client'
        )
      );
  end if;
end $$;

create table if not exists public.engineering_technical_questions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete set null,
  work_order_code text,
  asked_by uuid not null references public.profiles(id) on delete cascade,
  asked_by_name text,
  title text not null,
  description text,
  is_blocking boolean not null default false,
  status text not null default 'Open' check (status in ('Open', 'Answered', 'Resolved')),
  replies jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.engineering_technical_questions enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'engineering_technical_questions' and policyname = 'tech_questions_internal_all') then
    create policy tech_questions_internal_all on public.engineering_technical_questions
      for all using (
        exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.is_active = true and p.role <> 'client'
        )
      )
      with check (
        exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.is_active = true and p.role <> 'client'
        )
      );
  end if;
end $$;
