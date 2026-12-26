-- r82: image generation cost telemetry + daily caps (owner applies manually
-- after backup; IMAGE_GENERATION_ENABLED stays OFF until applied + funded).
create table if not exists public.jevexa_image_generation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  request_id text not null unique,
  quality text not null check (quality in ('standard','quality')),
  aspect_ratio text not null default '1:1',
  credits_charged integer not null check (credits_charged in (12,45)),
  provider text,
  provider_cost_usd numeric(10,6),
  status text not null default 'reserved' check (status in ('reserved','succeeded','failed','refunded')),
  created_at timestamptz not null default now()
);
create index if not exists jevexa_image_events_user_day
  on public.jevexa_image_generation_events (user_id, created_at desc);
alter table public.jevexa_image_generation_events enable row level security;
