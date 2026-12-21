-- 022 — Daily editorial look: published/draft looks, anonymous counters, storage.
--
-- Creates 2 tables, 1 function and 2 storage buckets. Nothing existing is
-- modified or dropped. Idempotent: safe to re-run.
--
-- Writes to daily_looks go through the service role only (the daily-look-admin
-- Edge Function); the app can only read published looks.

-- ---------------------------------------------------------------- daily_looks
create table if not exists public.daily_looks (
  id           uuid primary key default gen_random_uuid(),
  look_date    date not null,
  status       text not null check (status in ('draft', 'published')),
  title        jsonb not null,
  image_path   text not null,
  model_ref    uuid,
  items        jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);

-- At most one published look per calendar day; drafts are unconstrained.
create unique index if not exists daily_looks_one_published_per_date
  on public.daily_looks (look_date)
  where status = 'published';

alter table public.daily_looks enable row level security;

-- Read-only for the app, published looks only. No write policy: service role only.
drop policy if exists daily_looks_select_published on public.daily_looks;
create policy daily_looks_select_published
  on public.daily_looks
  for select
  to anon, authenticated
  using (status = 'published');

-- ---------------------------------------------------------- daily_look_stats
create table if not exists public.daily_look_stats (
  look_date          date primary key,
  views              bigint not null default 0,
  try_taps           bigint not null default 0,
  notification_opens bigint not null default 0
);

-- No policy: only log_daily_look_event (security definer) and the service role touch it.
alter table public.daily_look_stats enable row level security;

-- ------------------------------------------------------ log_daily_look_event
create or replace function public.log_daily_look_event(
  p_look_date date,
  p_kind      text
)
returns void
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_kind is null or p_kind not in ('view', 'try_tap', 'notification_open') then
    raise exception 'INVALID_KIND';
  end if;

  -- Silently ignore dates outside yesterday..tomorrow (clock skew tolerated,
  -- but nobody can inflate counters for arbitrary dates).
  if p_look_date is null
     or p_look_date < current_date - 1
     or p_look_date > current_date + 1 then
    return;
  end if;

  insert into public.daily_look_stats as s (look_date, views, try_taps, notification_opens)
  values (
    p_look_date,
    case when p_kind = 'view' then 1 else 0 end,
    case when p_kind = 'try_tap' then 1 else 0 end,
    case when p_kind = 'notification_open' then 1 else 0 end
  )
  on conflict (look_date) do update
    set views              = s.views + excluded.views,
        try_taps           = s.try_taps + excluded.try_taps,
        notification_opens = s.notification_opens + excluded.notification_opens;
end;
$function$;

revoke all on function public.log_daily_look_event(date, text) from public;
grant execute on function public.log_daily_look_event(date, text) to anon, authenticated;

comment on function public.log_daily_look_event(date, text) is
  'Anonymous counter for the daily look. p_kind in view|try_tap|notification_open, else INVALID_KIND. Dates outside current_date -1..+1 are ignored.';

-- ------------------------------------------------------------------- buckets
-- Published images are public; drafts stay private until the owner publishes.
insert into storage.buckets (id, name, public)
values ('daily-looks', 'daily-looks', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('daily-looks-drafts', 'daily-looks-drafts', false)
on conflict (id) do nothing;
