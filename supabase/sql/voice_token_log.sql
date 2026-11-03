-- One row per Deepgram key handed out by the deepgram-token function, so the
-- function can limit how many keys a person can fetch per hour. Only the
-- service role (the edge function) reads or writes it: RLS on, no policies.
create table if not exists voice_token_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists voice_token_log_user_time_idx on voice_token_log(user_id, created_at);
alter table voice_token_log enable row level security;
