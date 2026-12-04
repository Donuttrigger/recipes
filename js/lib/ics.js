// Reads .ics calendar files (iCloud, TeamSnap) and lists the events on each day of a date range.
// Handles all-day and timed events, UTC and local times, simple repeats (RRULE daily/weekly/monthly/yearly
// with INTERVAL, COUNT, UNTIL, BYDAY), EXDATE, moved repeats (RECURRENCE-ID) and cancelled events.
// Times with a TZID are taken as the phone's local time (both phones and the calendars are in Toronto).

const unfold = (text) => text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');

function prop(line) {
  const i = line.indexOf(':');
  if (i < 0) return null;
  const [name, ...params] = line.slice(0, i).split(';');
  const p = {};
  params.forEach((x) => { const [k, v] = x.split('='); if (k) p[k.toUpperCase()] = v; });
  return { name: name.toUpperCase(), params: p, value: line.slice(i + 1) };
}

const unescape = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

// "20261205" (date) or "20261205T141500" / "...Z" (time) → { date: Date, allDay }
function parseDate(value, params = {}) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h || params.VALUE === 'DATE') return { date: new Date(+y, mo - 1, +d, 0, 0, 0), allDay: true };
  if (z) return { date: new Date(Date.UTC(+y, mo - 1, +d, +h, +mi, +(s || 0))), allDay: false };
  return { date: new Date(+y, mo - 1, +d, +h, +mi, +(s || 0)), allDay: false };
}

export function parseIcs(text) {
  const events = [];
  let cur = null;
  for (const line of unfold(text || '').split('\n')) {
    if (line === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') { if (cur && cur.start) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const p = prop(line);
    if (!p) continue;
    if (p.name === 'SUMMARY') cur.title = unescape(p.value);
    else if (p.name === 'LOCATION') cur.location = unescape(p.value);
    else if (p.name === 'UID') cur.uid = p.value;
    else if (p.name === 'STATUS') cur.cancelled = p.value.toUpperCase() === 'CANCELLED';
    else if (p.name === 'DTSTART') { const d = parseDate(p.value, p.params); if (d) { cur.start = d.date; cur.allDay = d.allDay; } }
    else if (p.name === 'DTEND') { const d = parseDate(p.value, p.params); if (d) cur.end = d.date; }
    else if (p.name === 'DURATION') cur.duration = p.value;
    else if (p.name === 'RRULE') cur.rrule = Object.fromEntries(p.value.split(';').map((x) => x.split('=')));
    else if (p.name === 'EXDATE') p.value.split(',').forEach((v) => { const d = parseDate(v, p.params); if (d) cur.exdates.push(d.date.getTime()); });
    else if (p.name === 'RECURRENCE-ID') { const d = parseDate(p.value, p.params); if (d) cur.recurrenceId = d.date.getTime(); }
  }
  // Fill in a missing end: all-day events last one day, timed ones use DURATION or one hour
  for (const e of events) {
    if (e.end) continue;
    const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(e.duration || '');
    const ms = e.duration && m
      ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60) * 1000
      : (e.allDay ? 86400000 : 3600000);
    e.end = new Date(e.start.getTime() + ms);
  }
  return events;
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// Start times of one event's repeats that fall before `to` (stops after a safe number of steps).
function occurrences(e, to) {
  const r = e.rrule;
  if (!r) return [e.start];
  const freq = r.FREQ;
  const interval = Math.max(1, +r.INTERVAL || 1);
  const until = r.UNTIL ? parseDate(r.UNTIL)?.date : null;
  const count = r.COUNT ? +r.COUNT : Infinity;
  const byday = r.BYDAY ? r.BYDAY.split(',').map((x) => DAYS.indexOf(x.slice(-2))).filter((x) => x >= 0) : null;
  const out = [];
  let n = 0;
  const push = (d) => { if (until && d > until) return false; if (n >= count) return false; n++; out.push(d); return true; };
  const at = (base, days) => { const d = new Date(base); d.setDate(d.getDate() + days); return d; };

  if (freq === 'WEEKLY' && byday && byday.length) {
    const weekStart = at(e.start, -e.start.getDay());
    for (let w = 0; w < 1000; w++) {
      const ws = at(weekStart, w * 7 * interval);
      if (ws > to) break;
      for (const wd of [...byday].sort()) {
        const d = at(ws, wd);
        if (d < e.start) continue;
        if (!push(d)) return out;
      }
    }
    return out;
  }
  for (let i = 0; i < 5000; i++) {
    const d = new Date(e.start);
    if (freq === 'DAILY') d.setDate(d.getDate() + i * interval);
    else if (freq === 'WEEKLY') d.setDate(d.getDate() + i * 7 * interval);
    else if (freq === 'MONTHLY') d.setMonth(d.getMonth() + i * interval);
    else if (freq === 'YEARLY') d.setFullYear(d.getFullYear() + i * interval);
    else { if (i === 0) push(d); break; }
    if (d > to) break;
    if (!push(d)) break;
  }
  return out;
}

// Events overlapping [from, to), one entry per occurrence, sorted (all-day first, then by time).
export function eventsBetween(events, from, to) {
  const moved = new Set(events.filter((e) => e.recurrenceId).map((e) => `${e.uid}|${e.recurrenceId}`));
  const out = [];
  for (const e of events) {
    if (e.cancelled) continue;
    const len = e.end - e.start;
    for (const s of occurrences(e, to)) {
      if (!e.recurrenceId && (e.exdates.includes(s.getTime()) || moved.has(`${e.uid}|${s.getTime()}`))) continue;
      const end = new Date(s.getTime() + len);
      if (end <= from || s >= to) continue;
      out.push({ title: e.title || '(no title)', location: e.location || '', allDay: e.allDay, start: s, end });
    }
  }
  return out.sort((a, b) => (b.allDay - a.allDay) || (a.start - b.start));
}

// Does an occurrence touch this calendar day? (all-day end dates are exclusive)
export function onDay(ev, dayStart) {
  const next = new Date(dayStart);
  next.setDate(next.getDate() + 1);
  return ev.start < next && ev.end > dayStart;
}
