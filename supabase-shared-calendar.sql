-- Shared calendar in the Plan tab (added 2026-12-04).
-- Shows outside calendars (the iCloud "Kade & Andrea" calendar, the hockey schedule) under each day, and lets the
-- app add events to the shared iCloud calendar through Home Assistant (no Apple password in this database).
-- Run once in the Supabase SQL Editor. Safe to run again.
-- The Home Assistant address is NOT in this file (the repo is public): Claude gives Kade a one-line setup
-- statement separately: select public.set_calendar_webhook('https://...');

-- Calendars shown in the app (iCloud public links, team schedules). Both phones can add and remove them.
create table if not exists public.calendar_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  url text not null,
  color text not null default '#3b82f6',
  created_at timestamptz not null default now()
);
alter table public.calendar_sources enable row level security;
drop policy if exists "household calendar sources" on public.calendar_sources;
create policy "household calendar sources" on public.calendar_sources
  for all to authenticated using (true) with check (true);

-- Private settings only the functions below can read (no policies = no client access).
create table if not exists public.calendar_settings (
  key text primary key,
  value text not null
);
alter table public.calendar_settings enable row level security;
revoke all on public.calendar_settings from public, anon, authenticated;

-- Fetch one calendar's .ics file for the app (browsers can't read iCloud links directly).
create or replace function public.fetch_calendar_source(source uuid)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  src text;
  resp extensions.http_response;
begin
  if auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  select url into src from public.calendar_sources where id = source;
  if src is null then
    raise exception 'Unknown calendar';
  end if;
  src := regexp_replace(src, '^webcals?://', 'https://', 'i');
  if src !~* '^https://' then
    raise exception 'That does not look like a calendar link';
  end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '20');
  select * into resp from extensions.http((
    'GET', src,
    array[extensions.http_header('Accept', 'text/calendar, */*')],
    null, null
  )::extensions.http_request);
  if resp.status >= 400 then
    raise exception 'The calendar link answered with error %', resp.status;
  end if;
  return resp.content;
end;
$$;
revoke execute on function public.fetch_calendar_source(uuid) from public, anon;
grant execute on function public.fetch_calendar_source(uuid) to authenticated;

-- Add an event to the shared calendar. start/end are local times ("2026-12-05T14:00:00") or dates for all-day events.
create or replace function public.add_shared_event(title text, all_day boolean, starts text, ends text, notes text default '')
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  hook text;
  resp extensions.http_response;
begin
  if auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  if coalesce(trim(title), '') = '' then
    raise exception 'Give the event a name';
  end if;
  select value into hook from public.calendar_settings where key = 'webhook';
  if hook is null then
    raise exception 'Adding events is not set up yet';
  end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '20');
  select * into resp from extensions.http((
    'POST', hook,
    array[]::extensions.http_header[],
    'application/json',
    json_build_object('title', left(title, 200), 'all_day', all_day, 'start', starts, 'end', ends,
                      'notes', left(coalesce(notes, ''), 1000))::text
  )::extensions.http_request);
  if resp.status >= 400 then
    raise exception 'The calendar did not accept it (error %)', resp.status;
  end if;
end;
$$;
revoke execute on function public.add_shared_event(text, boolean, text, text, text) from public, anon;
grant execute on function public.add_shared_event(text, boolean, text, text, text) to authenticated;

-- One-time setup of the Home Assistant webhook address (run by Kade, from the separate setup line).
create or replace function public.set_calendar_webhook(url text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.calendar_settings(key, value) values ('webhook', url)
  on conflict (key) do update set value = excluded.value;
$$;
revoke execute on function public.set_calendar_webhook(text) from public, anon, authenticated;

-- Live sync of the calendar list between the two phones
do $$ begin
  alter publication supabase_realtime add table public.calendar_sources;
exception when duplicate_object then null; end $$;
