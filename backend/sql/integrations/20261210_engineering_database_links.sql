-- Run this migration on the ZIP project's PostgreSQL database (not Supabase).
-- It creates explicit, auditable links between the two databases' independent IDs.
-- Populate links only after reviewing/mapping real records. No user/project data is copied.

CREATE TABLE IF NOT EXISTS public.quade_supabase_project_links (
    supabase_project_id uuid PRIMARY KEY,
    engineering_project_id varchar(36) NOT NULL UNIQUE
        REFERENCES public.projects(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.quade_supabase_user_links (
    supabase_user_id uuid PRIMARY KEY,
    engineering_user_id varchar(36) NOT NULL UNIQUE
        REFERENCES public.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quade_supabase_project_links_engineering
    ON public.quade_supabase_project_links(engineering_project_id);
CREATE INDEX IF NOT EXISTS idx_quade_supabase_user_links_engineering
    ON public.quade_supabase_user_links(engineering_user_id);
