-- Recipe app: Andrea's work schedule (add-on, run after supabase-calendar.sql).
-- Paste this whole file into Supabase > SQL Editor > New query, then press "Run".
-- It is safe to run more than once. It doesn't touch meal_calendar(), so meals and chores are not affected.

-- One row per day: 'work' or 'off'. A day without a row = not scheduled yet.
create table if not exists public.work_days (
  day        date primary key,
  status     text not null check (status in ('work', 'off')),
  note       text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on public.work_days to authenticated;
alter table public.work_days enable row level security;
drop policy if exists "household work days" on public.work_days;
create policy "household work days" on public.work_days
  for all to authenticated using (true) with check (true);

do $$
begin
  begin alter publication supabase_realtime add table public.work_days; exception when others then null; end;
end $$;

-- The calendars the iPhones and Home Assistant subscribe to, with the same private code as Meals and Chores.
-- cal = 'work' gives "Andrea working", 'off' gives "Andrea off", anything else both in one.
-- Called as .../rest/v1/rpc/work_calendar?feed=<code>&cal=work&apikey=<anon key>
create or replace function public.work_calendar(feed text, cal text default 'all')
returns public."*/*"
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  nl constant text := chr(13) || chr(10);
  app constant text := 'https://donuttrigger.github.io/recipes/';
  stamp text := to_char(now() at time zone 'utc', 'YYYYMMDD"T"HH24MISS"Z"');
  out text;
  w record;
begin
  if feed is null or not exists (select 1 from calendar_feed where id = 1 and token = feed) then
    raise exception 'Unknown calendar link' using errcode = '42501';
  end if;

  out := 'BEGIN:VCALENDAR' || nl || 'VERSION:2.0' || nl || 'PRODID:-//Our Recipes//Work schedule//EN' || nl
      || 'CALSCALE:GREGORIAN' || nl || 'METHOD:PUBLISH' || nl
      || 'X-WR-CALNAME:' || case cal when 'work' then 'Andrea working' when 'off' then 'Andrea off' else 'Andrea''s work' end || nl
      || 'X-WR-TIMEZONE:America/Toronto' || nl
      || 'REFRESH-INTERVAL;VALUE=DURATION:PT1H' || nl || 'X-PUBLISHED-TTL:PT1H' || nl;

  for w in
    select * from work_days
    where day >= home_today() - 60 and (cal not in ('work', 'off') or status = cal)
    order by day
  loop
    out := out || 'BEGIN:VEVENT' || nl
      || 'UID:work-' || to_char(w.day, 'YYYYMMDD') || '-' || w.status || '@our-recipes' || nl
      || 'DTSTAMP:' || stamp || nl
      || 'DTSTART;VALUE=DATE:' || to_char(w.day, 'YYYYMMDD') || nl
      || 'DTEND;VALUE=DATE:' || to_char(w.day + 1, 'YYYYMMDD') || nl
      || ics_fold('SUMMARY:' || ics_text(case w.status when 'work' then '💼 Andrea working' else '🌴 Andrea off' end
           || case when w.note <> '' then ' · ' || w.note else '' end)) || nl
      || ics_fold('URL:' || app || '#/work') || nl
      || 'TRANSP:TRANSPARENT' || nl
      || 'END:VEVENT' || nl;
  end loop;

  out := out || 'END:VCALENDAR' || nl;

  perform set_config('response.headers',
    '[{"Content-Type": "text/calendar; charset=utf-8"}, {"Content-Disposition": "inline; filename=\"andrea-' || coalesce(nullif(cal, 'all'), 'work') || '.ics\""}, {"Cache-Control": "no-cache"}]',
    true);
  return convert_to(out, 'UTF8');
end;
$$;

revoke execute on function public.work_calendar(text, text) from public;
grant execute on function public.work_calendar(text, text) to anon, authenticated;
