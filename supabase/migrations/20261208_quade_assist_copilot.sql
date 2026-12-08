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
