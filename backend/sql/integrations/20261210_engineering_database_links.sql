-- Run this migration on the ZIP project's PostgreSQL database (not Supabase).
-- It creates explicit, auditable links between the two databases' independent IDs.
-- Populate links only after reviewing/mapping real records. No user/project data is copied.

CREATE TABLE IF NOT EXISTS public.quade_supabase_project_links (
    supabase_project_id uuid PRIMARY KEY,
    engineering_project_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.quade_supabase_user_links (
    supabase_user_id uuid PRIMARY KEY,
    engineering_user_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- The deployed PostgreSQL schema uses UUID IDs (the ZIP ORM models declared
-- String(36), so keep the link columns aligned with the actual database types).
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'quade_supabase_project_links'
          AND column_name = 'engineering_project_id' AND data_type <> 'uuid'
    ) THEN
        ALTER TABLE public.quade_supabase_project_links
            DROP CONSTRAINT IF EXISTS quade_supabase_project_links_engineering_project_id_fkey;
        ALTER TABLE public.quade_supabase_project_links
            ALTER COLUMN engineering_project_id TYPE uuid USING engineering_project_id::uuid;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.quade_supabase_project_links'::regclass
          AND conname = 'quade_supabase_project_links_engineering_project_id_fkey'
    ) THEN
        ALTER TABLE public.quade_supabase_project_links
            ADD CONSTRAINT quade_supabase_project_links_engineering_project_id_fkey
            FOREIGN KEY (engineering_project_id) REFERENCES public.projects(id) ON DELETE CASCADE;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'quade_supabase_user_links'
          AND column_name = 'engineering_user_id' AND data_type <> 'uuid'
    ) THEN
        ALTER TABLE public.quade_supabase_user_links
            DROP CONSTRAINT IF EXISTS quade_supabase_user_links_engineering_user_id_fkey;
        ALTER TABLE public.quade_supabase_user_links
            ALTER COLUMN engineering_user_id TYPE uuid USING engineering_user_id::uuid;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.quade_supabase_user_links'::regclass
          AND conname = 'quade_supabase_user_links_engineering_user_id_fkey'
    ) THEN
        ALTER TABLE public.quade_supabase_user_links
            ADD CONSTRAINT quade_supabase_user_links_engineering_user_id_fkey
            FOREIGN KEY (engineering_user_id) REFERENCES public.users(id) ON DELETE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_quade_supabase_project_links_engineering
    ON public.quade_supabase_project_links(engineering_project_id);
CREATE INDEX IF NOT EXISTS idx_quade_supabase_user_links_engineering
    ON public.quade_supabase_user_links(engineering_user_id);
