// Plan: a week at a time, with meals (recipes or anything else) and chores for each day.
// The same plan shows up in the iPhone Calendar app through a subscribed calendar.
import { $, $$, esc, toast, sheet, busy, foodEmoji } from '../lib/dom.js';
import { store, addMeal, deleteMeal, dayString, workDay, calendarLinks, newCalendarLinks,
  loadCalendarSources, loadCalendarEvents, addCalendarSource, deleteCalendarSource, addSharedEvent } from '../db.js';
import { dueDays } from '../lib/chores.js';
import { parseIcs, eventsBetween, onDay } from '../lib/ics.js';
import { choreSheet, tick } from './chores.js';

// Parsed calendars are kept between redraws; re-parsed only when the downloaded text changes.
const parsed = new Map(); // source id → { text, events }
function sourceEvents(src) {
  const text = store.calEvents[src.id];
  if (!text) return [];
  const hit = parsed.get(src.id);
  if (hit && hit.text === text) return hit.events;
  const events = parseIcs(text);
  parsed.set(src.id, { text, events });
  return events;
}
let lastCalLoad = 0;
function refreshCalendarsIfOld() {
  if (Date.now() - lastCalLoad < 10 * 60000) return;
  lastCalLoad = Date.now();
  loadCalendarSources().then(loadCalendarEvents).catch(() => {});
}

const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];

function eventRow(ev) {
  // TeamSnap marks some all-day things as midnight-to-midnight timed events
  const allDay = ev.allDay || (ev.start.getHours() === 0 && ev.start.getMinutes() === 0 && ev.end - ev.start >= 20 * 3600000);
  const time = allDay ? 'All day' : ev.start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `
    <li class="ev">
      <span class="mi"><span class="evdot" style="background:${esc(ev.color)}"></span></span>
      <span class="mt"><span class="ml">${time} · ${esc(ev.source)}</span><span class="cn">${esc(ev.title)}</span>${ev.location ? `<span class="mn">${esc(ev.location)}</span>` : ''}</span>
    </li>`;
}

// New event in the shared "Kade & Andrea" iCloud calendar (sent through Home Assistant).
export function eventSheet({ day } = {}) {
  const s = sheet(`
    <h2>📅 New event</h2>
    <p class="small muted" style="margin-top:-6px">Goes into the shared <b>Kade &amp; Andrea</b> calendar on both iPhones.</p>
    <label for="etitle" style="margin-top:0">What</label>
    <input id="etitle" placeholder="e.g. Dentist, Dinner at Mom's" autocomplete="off">
    <label for="eday">Day</label>
    <input type="date" id="eday" value="${day || dayString(new Date())}">
    <label class="check" style="margin-top:12px"><input type="checkbox" id="eallday"> All day</label>
    <div class="row" id="etimes">
      <div><label for="estart">Starts</label><input type="time" id="estart" value="18:00"></div>
      <div><label for="eend">Ends</label><input type="time" id="eend" value="19:00"></div>
    </div>
    <label for="enotes">Note <span class="hint">(optional)</span></label>
    <input id="enotes" autocomplete="off">
    <div class="row" style="margin-top:18px"><button id="cancel">Cancel</button><button class="primary" id="go">Add event</button></div>`);
  const allDay = $('#eallday', s.el);
  allDay.onchange = () => { $('#etimes', s.el).style.display = allDay.checked ? 'none' : ''; };
  $('#estart', s.el).onchange = (e) => {
    // keep a one-hour event when the start moves
    const [h, m] = e.target.value.split(':').map(Number);
    if (!isNaN(h)) $('#eend', s.el).value = `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };
  $('#cancel', s.el).onclick = s.close;
  $('#go', s.el).onclick = async (e) => {
    const title = $('#etitle', s.el).value.trim();
    const d = $('#eday', s.el).value;
    if (!title) return toast('Give the event a name');
    if (!d) return toast('Pick a day first');
    let start, end;
    if (allDay.checked) {
      const next = new Date(d + 'T12:00');
      next.setDate(next.getDate() + 1);
      start = d; end = dayString(next);
    } else {
      const a = $('#estart', s.el).value, b = $('#eend', s.el).value;
      if (!a || !b) return toast('Pick the times');
      start = `${d}T${a}:00`;
      // an end time earlier than the start means it runs past midnight
      const endDay = new Date(d + 'T12:00');
      if (b <= a) endDay.setDate(endDay.getDate() + 1);
      end = `${dayString(endDay)}T${b}:00`;
    }
    busy(e.target, true);
    try {
      await addSharedEvent({ title, allDay: allDay.checked, start, end, notes: $('#enotes', s.el).value.trim() });
      s.close();
      toast('Added. It shows here in a minute or two.');
    } catch (err) { busy(e.target, false); toast(err.message); }
  };
  setTimeout(() => $('#etitle', s.el).focus(), 50);
}

// Top "+ Add": pick what to add first, then the usual sheet (starting on today; the day can be changed there).
function addChooser() {
  const s = sheet(`
    <h2>What do you want to add?</h2>
    <button class="block" data-kind="meal" style="margin-top:4px">🍽️ A meal</button>
    <button class="block" data-kind="event" style="margin-top:8px">📅 A calendar event</button>
    <button class="block" data-kind="chore" style="margin-top:8px">🧹 A chore</button>
    <div class="row" style="margin-top:14px"><button id="cancel">Cancel</button></div>`);
  $('#cancel', s.el).onclick = s.close;
  s.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    s.close();
    const day = dayString(new Date());
    if (b.dataset.kind === 'meal') pickMeal({ day });
    else if (b.dataset.kind === 'event') eventSheet({ day });
    else choreSheet({ day });
  });
}

// Calendars shown on the Plan tab: list, remove, add.
function calendarsBlock() {
  if (!store.calReady) {
    return `<div class="calbox"><h3>🗓️ Other calendars</h3><p class="small muted">Showing other calendars here needs a
      one-time database update: run <b>supabase-shared-calendar.sql</b> in Supabase's SQL Editor.</p></div>`;
  }
  return `
    <div class="calbox">
      <h3>🗓️ Other calendars on this tab</h3>
      <ul class="calsrc">${store.calSources.map((c) => `
        <li><span class="evdot" style="background:${esc(c.color)}"></span><span>${esc(c.name)}</span>
          <button class="x" data-delsrc="${c.id}" aria-label="Remove ${esc(c.name)}">×</button></li>`).join('')
        || '<li class="muted small">None yet.</li>'}</ul>
      <form id="srcform">
        <input id="srcname" placeholder="Name, e.g. Kade & Andrea" autocomplete="off">
        <input id="srcurl" placeholder="Calendar link (webcal:// or https://)" autocomplete="off" inputmode="url">
        <button class="block" type="submit" style="margin-top:8px">+ Show this calendar</button>
      </form>
      <p class="small muted">iCloud calendar: in the iPhone Calendar app tap <b>Calendars</b>, the <b>ⓘ</b> next to it,
      turn on <b>Public Calendar</b>, tap <b>Share Link…</b> → <b>Copy</b>, and paste it here.</p>
    </div>`;
}

export const tab = 'plan';
export const MEALS = [
  { id: 'breakfast', label: 'Breakfast', icon: '🍳' },
  { id: 'lunch', label: 'Lunch', icon: '🥪' },
  { id: 'dinner', label: 'Dinner', icon: '🍽️' },
];
// Andrea working / off, next to the date
function workChip(key) {
  const st = store.workReady && workDay(key)?.status;
  if (st === 'off' && [0, 6].includes(new Date(key + 'T12:00').getDay())) return ''; // weekends off are normal (Andrea)
  return st ? ` <span class="workchip ${st}">${st === 'work' ? 'Andrea works' : 'Andrea off'}</span>` : '';
}
const mealInfo = (id) => MEALS.find((m) => m.id === id) || MEALS[2];
const state = { offset: 0 }; // weeks away from this week, remembered while the app is open

function weekStart(offset) {
  const d = new Date();
  d.setHours(12, 0, 0, 0); // midday, so daylight-saving changes never skip a day
  d.setDate(d.getDate() - d.getDay() + offset * 7); // weeks start on Sunday, like the iPhone calendar
  return d;
}

const fmt = (d, opts) => d.toLocaleDateString(undefined, opts);

function weekTitle(start) {
  if (state.offset === 0) return 'This week';
  if (state.offset === 1) return 'Next week';
  if (state.offset === -1) return 'Last week';
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return `${fmt(start, { month: 'short', day: 'numeric' })} – ${fmt(end, { month: 'short', day: 'numeric' })}`;
}

function mealRow(m) {
  const info = mealInfo(m.meal);
  const recipe = m.recipe_id && store.recipes.find((r) => r.id === m.recipe_id);
  const name = recipe
    ? `<a href="#/recipe/${recipe.id}">${esc(m.title)}</a>`
    : `<span>${esc(m.title)}</span>`;
  return `
    <li data-id="${m.id}">
      <span class="mi" title="${info.label}">${info.icon}</span>
      <span class="mt"><span class="ml">${info.label}</span>${name}${m.note ? `<span class="mn">${esc(m.note)}</span>` : ''}</span>
      <button class="x" data-act="del" aria-label="Remove">×</button>
    </li>`;
}

// A chore on a day. Only its next due date can be ticked; later repeats are shown faded.
function choreRow(c, key, today) {
  const late = c.next_due < today;
  const current = key === c.next_due || (key === today && late);
  return `
    <li data-chore="${c.id}" class="${current ? '' : 'later'}">
      <span class="mi">🧹</span>
      <span class="mt" data-act="chore-edit"><span class="ml ${late && key === today ? 'late' : ''}">${late && key === today ? 'Overdue chore' : 'Chore'}</span><span class="cn">${esc(c.title)}</span></span>
      ${current ? `<button class="tick" data-act="tick" aria-label="Mark “${esc(c.title)}” done"></button>` : ''}
    </li>`;
}

// Bottom sheet for choosing what to eat. Used here and from a recipe's page.
export function pickMeal({ day, recipe } = {}) {
  let meal = 'dinner';
  const s = sheet(`
    <h2>${recipe ? `Plan “${esc(recipe.title)}”` : 'Add to the plan'}</h2>
    <label for="pday" style="margin-top:0">Day</label>
    <input type="date" id="pday" value="${day || dayString(new Date())}">
    <div class="seg" id="pmeal">${MEALS.map((m) => `<button type="button" data-meal="${m.id}" class="${m.id === meal ? 'on' : ''}">${m.icon} ${m.label}</button>`).join('')}</div>
    ${recipe ? `
      <label for="pnote">Note <span class="hint">(optional)</span></label>
      <input id="pnote" placeholder="e.g. double batch">
      <div class="row" style="margin-top:18px"><button id="cancel">Cancel</button><button class="primary" id="go">Add to plan</button></div>`
    : `
      <input type="search" id="pq" placeholder="Search your recipes" style="margin-top:14px">
      <ul class="pickrecipes" id="plist"></ul>
      <label for="pother">Or something else</label>
      <form class="shop-add" id="pform">
        <input id="pother" placeholder="e.g. Leftovers, Pizza night" autocomplete="off" enterkeyhint="done">
        <button class="primary" type="submit">Add</button>
      </form>
      <button class="block" id="pchore" style="margin-top:6px">🧹 Add a chore instead</button>
      <button class="block" id="pevent" style="margin-top:6px">📅 Add a calendar event instead</button>`}`);

  $('#pmeal', s.el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-meal]');
    if (!b) return;
    meal = b.dataset.meal;
    $$('[data-meal]', s.el).forEach((x) => x.classList.toggle('on', x === b));
  });

  const save = async (row) => {
    const day = $('#pday', s.el).value;
    if (!day) return toast('Pick a day first');
    s.close();
    try {
      await addMeal({ day, meal, ...row });
      toast(`Added to ${fmt(new Date(day + 'T12:00'), { weekday: 'long', month: 'short', day: 'numeric' })}`);
    } catch (e) { toast(e.message); }
  };

  if (recipe) {
    $('#cancel', s.el).onclick = s.close;
    $('#go', s.el).onclick = () => save({ recipe_id: recipe.id, title: recipe.title, note: $('#pnote', s.el).value.trim() });
    return;
  }

  const drawList = () => {
    const q = $('#pq', s.el).value.trim().toLowerCase();
    const list = store.recipes
      .filter((r) => !q || q.split(/\s+/).every((w) => [r.title, ...(r.tags || [])].join(' ').toLowerCase().includes(w)))
      .sort((a, b) => (b.favorite - a.favorite) || a.title.localeCompare(b.title));
    $('#plist', s.el).innerHTML = list.length
      ? list.map((r) => `<li><button type="button" data-rid="${r.id}"><span class="pe">${foodEmoji(r.title)}</span>${r.favorite ? '★ ' : ''}${esc(r.title)}</button></li>`).join('')
      : `<li class="muted small" style="padding:10px 0">${store.recipes.length ? 'No recipe matches.' : 'No recipes yet.'}</li>`;
  };
  $('#pchore', s.el).onclick = () => { const d = $('#pday', s.el).value; s.close(); choreSheet({ day: d }); };
  $('#pevent', s.el).onclick = () => { const d = $('#pday', s.el).value; s.close(); eventSheet({ day: d }); };
  $('#pq', s.el).addEventListener('input', drawList);
  $('#plist', s.el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-rid]');
    const r = b && store.recipes.find((x) => x.id === b.dataset.rid);
    if (r) save({ recipe_id: r.id, title: r.title });
  });
  $('#pform', s.el).addEventListener('submit', (e) => {
    e.preventDefault();
    const title = $('#pother', s.el).value.trim();
    if (title) save({ title });
  });
  drawList();
}

export function calendarSheet() {
  const s = sheet(`
    <h2>📅 Calendars</h2>
    <p class="small muted" style="margin-top:-6px">Meals and chores each get their own calendar, so you can give them
    different colours or hide one. They update by themselves (the iPhone checks about once an hour).
    Do this once on each iPhone.</p>
    <div id="csrc">${calendarsBlock()}</div>
    <div id="cbody"><p class="center muted"><span class="spinner"></span></p></div>`);

  const redrawSources = () => { $('#csrc', s.el).innerHTML = calendarsBlock(); };
  $('#csrc', s.el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#srcname', s.el).value.trim();
    const url = $('#srcurl', s.el).value.trim();
    if (!name || !/^(webcals?|https?):\/\//i.test(url)) return toast('Give it a name and paste the calendar link');
    const btn = e.target.querySelector('button');
    busy(btn, true);
    try {
      await addCalendarSource({ name, url, color: COLORS[store.calSources.length % COLORS.length] });
      toast(`${name} added`);
    } catch (err) { toast(err.message); }
    redrawSources();
  });
  $('#csrc', s.el).addEventListener('click', async (e) => {
    const b = e.target.closest('[data-delsrc]');
    if (!b) return;
    const src = store.calSources.find((c) => c.id === b.dataset.delsrc);
    if (!src || !confirm(`Stop showing “${src.name}” here? (The calendar itself isn't touched.)`)) return;
    try { await deleteCalendarSource(src.id); } catch (err) { toast(err.message); }
    redrawSources();
  });

  const block = (key, title, extra) => `
    <div class="calbox">
      <h3>${title}</h3>
      <a class="btn primary block" href="#" data-sub="${key}" style="display:flex">Subscribe on this iPhone</a>
      ${extra}
      <button class="block" data-copy="${key}" style="margin-top:8px">Copy the link instead</button>
    </div>`;

  const draw = (urls) => {
    $('#cbody', s.el).innerHTML = `
      ${block('meals', '🍽️ Meals', '')}
      ${block('chores', '🧹 Chores', '<p class="small muted">To get an 8 AM alert on chore days, turn <b>Remove Alerts</b> off on the subscribe screen.</p>')}
      ${urls.workReady ? `${block('work', 'Andrea working', '')}${block('off', 'Andrea off', '<p class="small muted">Two calendars, so either one can be hidden in the Calendar app.</p>')}`
        : '<p class="small muted">Andrea\'s work calendars appear here once supabase-work-schedule.sql has been run.</p>'}
      <p class="small muted">Tap <b>Subscribe on this iPhone</b>, then <b>Subscribe</b> and <b>Add</b>. If nothing opens, copy the link, then:
      <b>Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add Subscribed Calendar</b>,
      paste it, tap <b>Next</b>, then <b>Save</b>.</p>
      <p class="small muted">Had the older combined “Meal plan” calendar? Delete it in that same Calendar Accounts list
      (under Subscribed Calendars), or everything shows twice.</p>
      <p class="small muted">Keep the links private: anyone who has one can see it (but can't change anything).</p>
      <button class="ghost small" id="reset">Stop the old links and make new ones</button>
      <div class="row" style="margin-top:12px"><button id="done">Done</button></div>`;
    $$('[data-sub]', s.el).forEach((a) => { a.href = urls[a.dataset.sub].replace(/^https:/, 'webcal:'); });
    $('#done', s.el).onclick = s.close;
    $$('[data-copy]', s.el).forEach((b) => {
      b.onclick = async () => {
        const url = urls[b.dataset.copy];
        try { await navigator.clipboard.writeText(url); toast('Link copied'); }
        catch { prompt('Copy this link:', url); }
        b.blur();
      };
    });
    $('#reset', s.el).onclick = async (e) => {
      if (!confirm('Make new links? Any iPhone using the old ones stops updating and has to subscribe again.')) return;
      busy(e.target, true);
      try { draw({ ...(await newCalendarLinks()), workReady: urls.workReady }); toast('New links made'); }
      catch (err) { busy(e.target, false); toast(err.message); }
    };
  };

  calendarLinks()
    .then(async (urls) => {
      // Make sure the database has the two-calendar version before handing out the links
      const res = await fetch(urls.chores).catch(() => null);
      if (res && !res.ok) throw new Error('The calendars need a database update first: run supabase-chores.sql again in Supabase.');
      const work = await fetch(urls.work).catch(() => null);
      draw({ ...urls, workReady: !!work?.ok });
    })
    .catch((e) => { $('#cbody', s.el).innerHTML = `<p class="err">${esc(e.message)}</p>`; });
}

export function render(view) {
  const draw = () => {
    if (!store.mealsReady) {
      view.innerHTML = `
        <h1>Meal plan</h1>
        <div class="empty"><div class="big">🛠️</div>
        <p>The calendar needs a one-time database update before it works.
        Run <b>supabase-calendar.sql</b> in Supabase's SQL Editor (see SETUP.md), then reopen the app.</p></div>`;
      return;
    }
    const start = weekStart(state.offset);
    const today = dayString(new Date());
    const openChores = store.choresReady ? store.chores.filter((c) => !c.done_at) : [];
    // Other calendars' events for this week (midnight to midnight, local time)
    const from = new Date(start); from.setHours(0, 0, 0, 0);
    const to = new Date(from); to.setDate(to.getDate() + 7);
    const weekEvents = store.calReady ? store.calSources.flatMap((src) => {
      try {
        return eventsBetween(sourceEvents(src), from, to)
          .filter((ev) => !/^(\S+ )?Andrea (working|off)\b/.test(ev.title)) // work days copied into iCloud: shown as the day's chip instead
          .map((ev) => ({ ...ev, source: src.name, color: src.color }));
      } catch { return []; }
    }) : [];
    let html = '';
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const key = dayString(d);
      const meals = store.meals.filter((m) => m.day === key)
        .sort((a, b) => MEALS.indexOf(mealInfo(a.meal)) - MEALS.indexOf(mealInfo(b.meal)));
      const chores = openChores.filter((c) => dueDays(c, key, key).length || (key === today && c.next_due < today));
      const dayStart = new Date(d); dayStart.setHours(0, 0, 0, 0);
      const events = weekEvents.filter((ev) => onDay(ev, dayStart))
        .sort((a, b) => (b.allDay - a.allDay) || (a.start - b.start));
      html += `
        <section class="day ${key === today ? 'today' : ''} ${key < today ? 'past' : ''}">
          <div class="dh">
            <span class="dn">${key === today ? 'Today' : fmt(d, { weekday: 'long' })}</span>
            <span class="dd">${fmt(d, { month: 'short', day: 'numeric' })}${workChip(key)}</span>
            <button class="ghost small add" data-day="${key}" aria-label="Add a meal">+ Add</button>
          </div>
          ${meals.length || chores.length || events.length ? `<ul class="meals">${events.map(eventRow).join('')}${meals.map(mealRow).join('')}${chores.map((c) => choreRow(c, key, today)).join('')}</ul>` : ''}
        </section>`;
    }
    view.innerHTML = `
      <div class="topbar"><h1>Plan</h1>
        <div class="tbtns"><button class="ghost small" id="cal" aria-label="Calendars">📅 Calendars</button>
        <button class="primary small" id="addany" aria-label="Add something">+ Add</button></div></div>
      <div class="weeknav">
        <button id="prev" aria-label="Previous week">‹</button>
        <button class="wt" id="now">${weekTitle(start)}</button>
        <button id="next" aria-label="Next week">›</button>
      </div>
      ${html}
      <button class="block" id="work" style="margin-top:4px">Andrea's work schedule</button>`;
  };

  // The screen's element is shared with every other screen, so remove this on the way out.
  const onClick = async (e) => {
    const ce = e.target.closest('[data-act="chore-edit"]');
    if (ce) return choreSheet(store.chores.find((c) => c.id === ce.closest('li').dataset.chore));
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.act === 'tick') {
      const c = store.chores.find((x) => x.id === t.closest('li').dataset.chore);
      t.textContent = '✓'; t.classList.add('on');
      if (c) await tick(c);
      return;
    }
    if (t.id === 'prev') { state.offset--; draw(); }
    else if (t.id === 'next') { state.offset++; draw(); }
    else if (t.id === 'now') { state.offset = 0; draw(); }
    else if (t.id === 'cal') calendarSheet();
    else if (t.id === 'work') location.hash = '#/work';
    else if (t.id === 'addany') addChooser();
    else if (t.dataset.day) pickMeal({ day: t.dataset.day });
    else if (t.dataset.act === 'del') {
      const id = t.closest('li[data-id]').dataset.id;
      try { await deleteMeal(id); } catch (err) { toast(err.message); }
    }
  };
  view.addEventListener('click', onClick);

  draw();
  refreshCalendarsIfOld();
  return {
    update: (what) => ['meals', 'recipes', 'chores', 'calendars', 'work'].includes(what) && draw(),
    cleanup: () => view.removeEventListener('click', onClick),
  };
}
