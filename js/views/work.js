// Andrea's work schedule: a month at a time, tap days to mark them working or off (copied from her work app).
// It shows on the Plan tab, the kitchen screen and both iPhones ("Andrea working" / "Andrea off" calendars).
import { $, $$, esc, toast, sheet, busy } from '../lib/dom.js';
import { readScreenshot } from '../lib/workshot.js';
import { store, dayString, workDay, setWorkDays } from '../db.js';
import { calendarSheet } from './plan.js';

export const tab = 'plan';

const MODES = [
  { id: 'work', label: '💼 Working' },
  { id: 'off', label: '🌴 Off' },
  { id: 'clear', label: '✕ Clear' },
];
// Reads a screenshot of her work app's month view, shows what it found, saves on "Save".
async function fromScreenshot(file, month, onSaved) {
  let found;
  try {
    const img = await createImageBitmap(file);
    found = readScreenshot(img, month);
  } catch { found = []; }
  if (!found.length) {
    toast('Couldn\'t read that one. Use a real screenshot of the month view (side + volume up), not a photo.', 6000);
    return;
  }
  const work = found.filter((f) => f.status === 'work').map((f) => f.day);
  const off = found.filter((f) => f.status === 'off').map((f) => f.day);
  const label = (d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const monthName = new Date(month + '-15T12:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const s = sheet(`
    <h2>📷 ${esc(monthName)}</h2>
    <p class="small muted" style="margin-top:-6px">Found <b>${work.length} working</b> and <b>${off.length} off</b> days,
    ${esc(label(found[0].day))} to ${esc(label(found.at(-1).day))}. Days with no coloured square (or a flag) are left as they are.</p>
    <p class="small"><span class="workchip work">Working</span> ${work.map(label).map(esc).join(', ') || 'none'}</p>
    <p class="small"><span class="workchip off">Off</span> ${off.map(label).map(esc).join(', ') || 'none'}</p>
    <p class="small muted">Wrong month? Cancel, go to the right month with ‹ ›, and pick the screenshot again.</p>
    <div class="row" style="margin-top:14px"><button id="cancel">Cancel</button><button class="primary" id="save">Save</button></div>`);
  $('#cancel', s.el).onclick = s.close;
  $('#save', s.el).onclick = async (e) => {
    busy(e.target, true);
    try {
      await setWorkDays(work, 'work');
      await setWorkDays(off, 'off');
      s.close();
      toast(`${monthName} saved`);
      onSaved();
    } catch (err) { busy(e.target, false); toast(err.message); }
  };
}

const state = { offset: 0, mode: 'work' }; // months away from this month, remembered while the app is open

function monthStart(offset) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  return d;
}

function monthDays(first) {
  const days = [];
  const d = new Date(first);
  while (d.getMonth() === first.getMonth()) { days.push(dayString(d)); d.setDate(d.getDate() + 1); }
  return days;
}

export function render(view) {
  const draw = () => {
    if (!store.workReady) {
      view.innerHTML = `
        <div class="topbar"><h1>Andrea's work</h1><button class="ghost small" id="back">‹ Plan</button></div>
        <div class="empty"><div class="big">🛠️</div>
        <p>The work schedule needs a one-time database update before it works.
        Run <b>supabase-work-schedule.sql</b> in Supabase's SQL Editor, then reopen the app.</p></div>`;
      return;
    }
    const first = monthStart(state.offset);
    const days = monthDays(first);
    const today = dayString(new Date());
    const n = { work: 0, off: 0, none: 0 };
    let cells = '<span class="wpad"></span>'.repeat(first.getDay());
    for (const key of days) {
      const st = workDay(key)?.status || '';
      n[st || 'none']++;
      cells += `<button class="wday ${st} ${key === today ? 'today' : ''} ${key < today ? 'past' : ''}" data-day="${key}"
        aria-label="${esc(new Date(key + 'T12:00').toDateString())}: ${st === 'work' ? 'working' : st === 'off' ? 'off' : 'not set'}">
        <span>${+key.slice(8)}</span></button>`;
    }
    view.innerHTML = `
      <div class="topbar"><h1>Andrea's work</h1><button class="ghost small" id="back">‹ Plan</button></div>
      <p class="small muted" style="margin-top:-6px">Easiest: go to the month, tap <b>📷 Read a screenshot</b> and pick a screenshot
      of that month from the work app. Or pick <b>Working</b> or <b>Off</b> and tap the days (tap again to clear).
      Shows on the kitchen screen and both iPhones.</p>
      <div class="seg" id="wmode">${MODES.map((m) => `<button type="button" data-mode="${m.id}" class="${m.id} ${m.id === state.mode ? 'on' : ''}">${m.label}</button>`).join('')}</div>
      <div class="weeknav">
        <button id="prev" aria-label="Previous month">‹</button>
        <button class="wt" id="now">${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</button>
        <button id="next" aria-label="Next month">›</button>
      </div>
      <div class="wgrid">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<span class="wh">${d}</span>`).join('')}${cells}</div>
      <label class="btn primary" style="display:flex;width:100%;box-sizing:border-box;margin:12px 0 0">📷 Read a screenshot of ${esc(first.toLocaleDateString(undefined, { month: 'long' }))}
        <input type="file" id="shot" accept="image/*" hidden></label>
      <p class="small muted center" style="padding:10px 0 0">${n.work} working · ${n.off} off${n.none ? ` · ${n.none} not set` : ''}</p>
      ${n.none ? `<button class="block" id="restoff" style="margin-top:8px">🌴 Mark the ${n.none} empty day${n.none === 1 ? '' : 's'} as off</button>` : ''}
      <button class="block" id="cal" style="margin-top:8px">📅 Show it in the iPhone Calendar</button>`;
  };

  const onClick = async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.mode) {
      state.mode = t.dataset.mode;
      $$('[data-mode]', view).forEach((b) => b.classList.toggle('on', b === t));
      return;
    }
    if (t.dataset.day) {
      const cur = workDay(t.dataset.day)?.status || null;
      const next = state.mode === 'clear' || cur === state.mode ? null : state.mode;
      if (next === cur) return;
      try { await setWorkDays([t.dataset.day], next); } catch (err) { toast(err.message); }
      return;
    }
    if (t.id === 'back') { location.hash = '#/plan'; return; }
    if (t.id === 'prev') { state.offset--; draw(); }
    else if (t.id === 'next') { state.offset++; draw(); }
    else if (t.id === 'now') { state.offset = 0; draw(); }
    else if (t.id === 'cal') calendarSheet();
    else if (t.id === 'restoff') {
      const empty = monthDays(monthStart(state.offset)).filter((d) => !workDay(d));
      if (!confirm(`Mark ${empty.length} empty day${empty.length === 1 ? '' : 's'} this month as off?`)) return;
      try { await setWorkDays(empty, 'off'); toast('Done'); } catch (err) { toast(err.message); }
    }
  };
  view.addEventListener('click', onClick);
  const onFile = (e) => {
    if (e.target.id !== 'shot' || !e.target.files[0]) return;
    const d = monthStart(state.offset);
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    fromScreenshot(e.target.files[0], month, () => { state.offset++; draw(); });
    e.target.value = '';
  };
  view.addEventListener('change', onFile);

  draw();
  return {
    update: (what) => what === 'work' && draw(),
    cleanup: () => { view.removeEventListener('click', onClick); view.removeEventListener('change', onFile); },
  };
}
