-- Emotion wheel: remember where a feeling sits on the wheel.
-- `core` and `mid` hold the stable ids from lib/emotions.ts (for example
-- core = 'fear', mid = 'overwhelmed' for the tag "Stressed"), so digests and
-- search can group by them. Both are optional: older tags simply leave them empty.
-- Row Level Security on tags is unchanged.
-- Run this BEFORE shipping an app version that sends core/mid.

alter table public.tags
  add column if not exists core text,
  add column if not exists mid text;
