import { importFiles, importLink, importPaste, NeedsRelay } from './import.js';
import { categorize } from './parse.js';
import { freeWindows, roomsFor, teachersIn, teacherBusy } from './lessons.js';

/* ---------- State ---------- */
const KEY = 'event-planner.v1';
let store = { schedules: [] };
try { store = JSON.parse(localStorage.getItem(KEY)) ?? store; } catch { /* first run, or unreadable */ }
const save = () => {
  try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
  catch { toast("Couldn't save: this phone's browser storage is full or turned off."); return false; }
};
const CATS = { workshop: 'Workshops', comp: 'Contests', social: 'Social', info: 'Info & deadlines', other: 'Other', filler: 'Private lessons & closed' };
const view = { id: null, tab: 'all', day: null, cat: '', room: '', tag: '', q: '', check: false };
// Lessons are kept apart from the schedule's own items, so a new version of the schedule never touches them.
const lessonsOf = s => (s.lessons ??= []);
const planOf = s => [...s.items.filter(i => i.pick), ...lessonsOf(s).filter(l => l.start !== null)];
const current = () => store.schedules.find(s => s.id === view.id);

/* ---------- Small helpers ---------- */
const app = document.getElementById('app');
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
const ICONS = {
  check: 'M5 12.5l4.5 4.5L19 7.5', star: 'M12 4l2.5 5.2 5.7.8-4.1 4 1 5.6L12 17l-5.1 2.6 1-5.6-4.1-4 5.7-.8z',
  photo: 'M3 7h4l2-3h6l2 3h4v13H3zM12 17a4 4 0 100-8 4 4 0 000 8z', file: 'M6 2h8l5 5v15H6zM14 2v5h5M9 13h7M9 17h7', paste: 'M8 4H5v17h14V4h-3M8 2h8v4H8zM9 12h6M9 16h6', link: 'M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1M14 10a4 4 0 00-6 0l-3 3a4 4 0 006 6l1-1',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200);
}
function sheet(build) {
  const d = h('dialog');
  const close = () => d.close();
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) close(); });
  d.append(build(close));
  document.body.append(d);
  d.showModal();
  return d;
}
const head = (title, close) => h('div', { class: 'sheet-head' }, h('h2', { tabindex: -1, autofocus: true }, title), h('button', { class: 'icon', 'aria-label': 'Close', onclick: close }, '×'));

const clock = m => { m = ((m % 1440) + 1440) % 1440; return [`${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')}`, m < 720 ? 'AM' : 'PM']; };
const time = m => clock(m).join(' ');
const range = i => (i.start === null ? 'No set time' : i.end === null ? time(i.start) : `${time(i.start)} – ${time(i.end)}`);
const dur = m => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const dayKey = i => i.date || i.day || '';
const dateOf = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
function dayName(key, long) {
  if (!key) return 'No day';
  if (!/^\d{4}-/.test(key)) return key;
  const d = dateOf(key);
  return long ? d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) : `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getDate()}`;
}
const daysOf = s => {
  const ks = [...new Set(s.items.map(dayKey))];
  return ks.every(k => /^\d{4}-/.test(k)) ? ks.sort() : ks;
};
/** Minutes since midnight of the item's day, so 1 AM counts as part of the night before. */
const minutesInto = key => (/^\d{4}-/.test(key) ? Math.floor((Date.now() - dateOf(key)) / 60000) : NaN);
const isToday = key => { const m = minutesInto(key); return m >= 300 && m < 1740; };
const inOrder = items => [...items].sort((a, b) => (a.start ?? a.sort) - (b.start ?? b.sort) || (a.order ?? 0) - (b.order ?? 0));
const clash = (a, b) => dayKey(a) === dayKey(b) && a.start !== null && b.start !== null && a.end !== null && b.end !== null && a.start < b.end && b.start < a.end;

/* ---------- Home ---------- */
function renderHome() {
  document.title = 'Event Planner';
  const list = [...store.schedules].reverse();
  app.replaceChildren(...[
    h('header', { class: 'home-head' }, h('h1', null, 'Event Planner'), h('p', null, 'Bring in an event schedule, pick what you want to go to, and see only that.')),
    list.length ? h('ul', { class: 'events' }, list.map(s => {
      const ds = daysOf(s), picks = planOf(s).length;
      return h('li', null, h('button', { onclick: () => open(s.id) }, h('strong', null, s.name),
        h('span', { class: 'soft small' }, `${ds.length > 1 ? `${dayName(ds[0])} – ${dayName(ds.at(-1))}` : dayName(ds[0])} · ${picks ? `${picks} in my plan` : 'nothing picked yet'}`)));
    })) : null,
    list.length ? h('button', { class: 'btn main wide', onclick: addSheet }, 'Add a schedule') : waysToAdd(),
  ].filter(Boolean));
}
function open(id) {
  const s = store.schedules.find(x => x.id === id), ds = daysOf(s);
  Object.assign(view, { id, tab: planOf(s).length ? 'mine' : 'all', day: ds.find(isToday) ?? ds[0], cat: '', room: '', tag: '', q: '', check: false });
  history.pushState({ id }, '', '#' + id);
  render(true);
}

/* ---------- Import ---------- */
function waysToAdd(close = () => {}) {
  const pick = (title, sub, ic, accept) => h('label', { class: 'way' }, h('span', null, h('b', null, title), h('span', { class: 'soft small' }, sub)), icon(ic),
    h('input', { type: 'file', multiple: true, accept, onchange: e => { const f = [...e.target.files]; if (f.length) { close(); run(p => importFiles(f, p)); } } }));
  const link = h('input', { type: 'text', inputmode: 'url', autocapitalize: 'off', autocomplete: 'off', placeholder: 'Link to the schedule', 'aria-label': 'Schedule link' });
  return h('div', { class: 'ways' },
    pick('Photo or screenshot', 'Choose several if it spans more than one', 'photo', 'image/*'),
    pick('PDF or spreadsheet', 'PDF, Excel (.xlsx) or CSV', 'file', '.pdf,.xlsx,.xlsm,.csv,.tsv,.txt,.html,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    h('form', { class: 'row', onsubmit: e => { e.preventDefault(); const u = link.value.trim(); if (u) { close(); fromLink(u); } } }, link, h('button', { class: 'btn main', style: 'flex:none' }, 'Get link')),
    h('button', { class: 'way', onclick: () => { close(); pasteSheet(); } }, h('span', null, h('b', null, 'Paste it'), h('span', { class: 'soft small' }, 'Copy the schedule from a page or sheet, paste it here')), icon('paste')));
}
const addSheet = () => sheet(close => h('div', { class: 'sheet' }, head('Add a schedule', close), waysToAdd(close)));

async function run(job, retry) {
  const msg = h('p', { role: 'status' }, 'Reading…');
  let cancelled = false;
  const d = sheet(() => h('div', { class: 'empty' }, h('div', { class: 'spin' }), msg));
  d.addEventListener('close', () => { cancelled = true; });
  try {
    const out = await job(t => { msg.textContent = t; });
    if (cancelled) return;
    d.close();
    if (out.links?.length) linksSheet(out);
    else if (!out.items.length) problem("No schedule was found in that. It needs to show times next to events. If it's a photo, try a straight-on, close-up shot or a screenshot.");
    else reviewSheet(out);
  } catch (e) {
    if (cancelled) return;
    d.close();
    if (e instanceof NeedsRelay && retry) relaySheet(e.message, retry);
    else { console.error(e); problem(e?.name === 'PasswordException' ? 'That PDF is password protected.' : e?.message || 'Something went wrong reading that.'); }
  }
}
const problem = text => sheet(close => h('div', { class: 'sheet' }, head("That didn't work", close), h('p', null, text), waysToAdd(close)));
const fromLink = (url, relay = false) => run(progress => importLink(url, { relay, progress }), () => fromLink(url, true));

const relaySheet = (url, retry) => sheet(close => h('div', { class: 'sheet' }, head('This site blocks direct access', close),
  h('p', null, `Event Planner can ask a public relay service (allorigins.win) to fetch the page instead. The relay will see this address, so only use it for pages anyone can open.`),
  h('button', { class: 'btn main wide', onclick: () => { close(); retry(); } }, 'Fetch through the relay'),
  h('a', { class: 'btn wide', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Open the page myself'),
  h('p', { class: 'soft small' }, 'If you open it yourself, take a screenshot or copy the schedule, then come back and add that.')));

const linksSheet = out => sheet(close => h('div', { class: 'sheet' }, head('Which one is the schedule?', close),
  h('p', null, "The page doesn't contain the schedule itself, but it links to these:"),
  h('div', { class: 'ways' }, out.links.map(l => h('button', { class: 'way', onclick: () => { close(); fromLink(l.url); } }, h('span', null, h('b', null, l.label), h('span', { class: 'soft small' }, new URL(l.url).hostname)), icon('link')))),
  out.items.length ? h('button', { class: 'btn', onclick: () => { close(); reviewSheet(out); } }, `Use the ${out.items.length} items found on the page`) : null));

function pasteSheet() {
  sheet(close => {
    let html = '';
    const box = h('textarea', { rows: 8, placeholder: 'Paste here', 'aria-label': 'Pasted schedule', onpaste: e => { html = e.clipboardData.getData('text/html'); } });
    return h('div', { class: 'sheet' }, head('Paste the schedule', close), box,
      h('button', { class: 'btn main wide', onclick: () => { if (box.value.trim()) { close(); run(() => importPaste(html, box.value)); } } }, 'Read it'));
  });
}

function reviewSheet(out) {
  const unsure = out.items.filter(i => i.unsure).length, days = daysOf(out);
  const real = out.items.filter(i => i.cat !== 'filler').length;
  sheet(close => {
    const name = h('input', { value: out.name || 'My event', maxlength: 80 });
    const into = store.schedules.length ? h('select', null, h('option', { value: '' }, 'Save as a new schedule'), [...store.schedules].reverse().map(s => h('option', { value: s.id }, `Update “${s.name}”, keep my picks`))) : null;
    return h('div', { class: 'sheet' }, head(`Found ${real} things across ${days.length} day${days.length > 1 ? 's' : ''}`, close),
      h('p', { class: 'soft' }, days.map(d => dayName(d)).join(', ')),
      unsure ? h('p', null, `${unsure} had a time that was hard to read. They're marked so you can check them.`) : null,
      h('label', { class: 'f' }, 'Name', name),
      into && h('label', { class: 'f' }, 'Where to put it', into),
      h('button', { class: 'btn main wide', onclick: () => { close(); keep(out.items, name.value.trim() || 'My event', into?.value); } }, 'Save schedule'));
  });
}
const slim = s => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function keep(items, name, replaceId) {
  items = items.map((i, n) => ({ ...i, id: uid(), order: n, pick: null, note: '' }));
  const old = store.schedules.find(s => s.id === replaceId);
  let lost = [];
  if (old) {
    const taken = new Set();
    for (const p of old.items) {
      if (!p.pick && !p.note && !p.mine) continue;
      const same = items.filter(i => !taken.has(i.id) && slim(i.title) === slim(p.title));
      const m = same.find(i => dayKey(i) === dayKey(p) && i.start === p.start) ?? same.find(i => dayKey(i) === dayKey(p)) ?? (same.length === 1 ? same[0] : null);
      if (m) { m.pick = p.pick; m.note = p.note; taken.add(m.id); }
      else if (p.mine) items.push(p);
      else lost.push(p);
    }
    Object.assign(old, { name, items });
  }
  const s = old ?? { id: uid(), name, items };
  if (!old) store.schedules.push(s);
  save();
  navigator.storage?.persist?.();
  open(s.id);
  if (lost.length) sheet(close => h('div', { class: 'sheet' }, head('Some picks are gone from the new schedule', close), h('p', null, 'They may have been cancelled or renamed:'),
    h('ul', null, lost.map(p => h('li', null, `${p.title} (${dayName(dayKey(p))}, ${range(p)})`))), h('button', { class: 'btn main', onclick: close }, 'Got it')));
}
const uid = () => (crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- Schedule ---------- */
function setPick(item, value) {
  item.pick = item.pick === value ? null : value;
  save(); render();
  const hit = item.pick && planOf(current()).find(o => o !== item && clash(o, item));
  if (hit) toast(`Overlaps with ${hit.title}`);
}

function itemCard(s, item) {
  const now = minutesInto(dayKey(item));
  const live = item.start !== null && now >= item.start && now < (item.end ?? item.start + 15);
  const over = isToday(dayKey(item)) && item.start !== null && now >= (item.end ?? item.start + 60);
  const clashes = view.tab !== 'all' && planOf(s).filter(o => o !== item && clash(o, item));
  const until = item.start === null ? '' : item.end === null ? '' : `until ${time(item.end)}`.replaceAll(' ', '\u00a0');
  const btn = (kind, cls, ic, label) => h('button', { class: `pick ${cls}`, 'aria-pressed': String(item.pick === kind), 'aria-label': `${label}: ${item.title}`, title: label, onclick: () => setPick(item, kind) }, icon(ic));
  return h('article', { class: `item ${item.pick ?? ''} ${over ? 'over' : ''}`, style: `--c:var(--${item.cat})`, 'data-id': item.id },
    h('button', { class: 'open', onclick: () => (item.cat === 'lesson' ? lessonSheet(item) : itemSheet(item)) },
      live && h('span', { class: 'now' }, 'Happening now'),
      h('span', { class: 't' }, item.title),
      h('span', { class: 'd' }, [item.room, until].filter(Boolean).join(' · ')),
      item.details.length ? h('span', { class: 'd' }, item.details.join(' · ')) : null,
      item.note ? h('span', { class: 'n' }, item.note) : null,
      item.unsure && h('span', { class: 'w' }, 'Check this time'),
      clashes && clashes.length ? h('span', { class: 'w' }, `Overlaps with ${clashes.map(c => c.title).join(', ')}`) : null),
    item.cat === 'lesson' ? h('span', { class: `badge ${item.pick}` }, item.pick === 'going' ? 'Confirmed' : 'Not confirmed') : h('div', { class: 'picks' }, btn('maybe', 'mb', 'star', 'Maybe'), btn('going', 'go', 'check', 'Going')));
}

function timeline(s, items, gaps) {
  const out = [];
  let slot = null, slotStart, busyUntil = null;
  for (const i of inOrder(items)) {
    if (gaps && i.start !== null && busyUntil !== null && i.start - busyUntil >= 15) out.push(h('p', { class: 'gap' }, `${dur(i.start - busyUntil)} free`));
    if (!slot || i.start !== slotStart) {
      const [t, ap] = i.start === null ? ['Any', 'time'] : clock(i.start);
      slot = h('div', { class: 'stack' }); slotStart = i.start;
      out.push(h('section', { class: 'slot' }, h('h3', null, t, h('span', null, ap)), slot));
    }
    slot.append(itemCard(s, i));
    if (i.start !== null) busyUntil = i.end === null ? null : Math.max(busyUntil ?? 0, i.end);
  }
  return out;
}

function render(top) {
  const s = current();
  if (!s) return renderHome();
  document.title = s.name;
  const days = daysOf(s), y = scrollY;
  if (!days.includes(view.day)) view.day = days[0];
  const all = view.tab === 'all', picked = planOf(s), booked = lessonsOf(s).length;
  const tab = (id, label) => h('button', { 'aria-current': view.tab === id ? 'page' : null, onclick: () => { view.tab = id; render(true); } }, label);

  app.replaceChildren(
    h('header', { class: 'top' },
      h('div', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'All schedules', onclick: () => history.back() }, '‹'), h('h1', null, s.name), h('button', { class: 'icon', 'aria-label': 'More options', onclick: menuSheet }, '⋯')),
      !all || days.length < 2 ? null : h('nav', { class: 'days', 'aria-label': 'Days' }, days.map(d => h('button', { 'aria-pressed': String(d === view.day), onclick: () => { view.day = d; render(true); } }, dayName(d))))),
    h('main', null, view.tab === 'mine' ? minePage(s, days, picked) : view.tab === 'lessons' ? lessonsPage(s, days) : [filters(s), h('div', { id: 'results' }, results(s))]),
    h('nav', { class: 'tabs', 'aria-label': 'Views' }, tab('all', 'Schedule'), tab('mine', picked.length ? `My plan (${picked.length})` : 'My plan'), tab('lessons', booked ? `Lessons (${booked})` : 'Lessons')));
  app.querySelector('.days [aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  scrollTo(0, top ? 0 : y);
}

function filters(s) {
  const today = s.items.filter(i => dayKey(i) === view.day);
  const cats = Object.keys(CATS).filter(c => today.some(i => i.cat === c));
  const uniq = f => [...new Set(s.items.filter(i => i.cat !== 'filler').flatMap(f))].filter(Boolean).sort();
  const rooms = uniq(i => i.room.split(' + ')), tags = uniq(i => i.tags);
  const refresh = () => document.getElementById('results').replaceChildren(...[results(s)].flat());
  const chip = (id, label) => h('button', { class: 'chip', 'aria-pressed': String(view.cat === id), onclick: () => { const x = app.querySelector('.chips').scrollLeft; view.cat = id; render(); app.querySelector('.chips').scrollLeft = x; } }, label);
  const sel = (key, all, opts) => (opts.length > 1 ? h('select', { 'aria-label': all, onchange: e => { view[key] = e.target.value; refresh(); } }, h('option', { value: '' }, all), opts.map(o => h('option', { value: o, selected: view[key] === o }, o))) : null);
  const unsure = s.items.filter(i => i.unsure).length;
  return h('div', { class: 'filters' },
    unsure ? h('div', { class: 'notice' }, h('span', null, `${unsure} time${unsure > 1 ? 's' : ''} to check`), h('button', { class: 'chip', 'aria-pressed': String(view.check), onclick: () => { view.check = !view.check; render(); } }, view.check ? 'Show all' : 'Show them')) : null,
    h('input', { type: 'search', placeholder: 'Search every day: class, teacher…', 'aria-label': 'Search', value: view.q, oninput: e => { view.q = e.target.value; refresh(); } }),
    cats.length > 1 ? h('div', { class: 'chips' }, chip('', 'All'), cats.map(c => chip(c, CATS[c]))) : null,
    rooms.length > 1 || tags.length > 1 ? h('div', { class: 'pair' }, sel('room', 'Any room', rooms), sel('tag', 'Any level', tags)) : null);
}

function results(s) {
  const q = view.q.trim().toLowerCase();
  const match = i => (view.check ? i.unsure : view.cat ? i.cat === view.cat : i.cat !== 'filler' || i.pick)
    && (!view.room || i.room.split(' + ').includes(view.room)) && (!view.tag || i.tags.includes(view.tag))
    && (!q || [i.title, i.room, ...i.details, i.note].join(' ').toLowerCase().includes(q));
  const all = s.items.filter(match);
  if (q || view.check) {
    const parts = daysOf(s).flatMap(d => { const list = all.filter(i => dayKey(i) === d); return list.length ? [h('h2', { class: 'dayhead' }, dayName(d, true)), ...timeline(s, list)] : []; });
    if (parts.length) return parts;
  }
  const list = all.filter(i => dayKey(i) === view.day);
  if (list.length) return timeline(s, list);
  const reset = () => { Object.assign(view, { cat: '', room: '', tag: '', q: '', check: false }); render(); };
  return [h('div', { class: 'empty' }, h('b', null, 'Nothing matches'), h('button', { class: 'btn', onclick: reset }, 'Clear filters'))];
}

function minePage(s, days, picked) {
  if (!picked.length) return h('div', { class: 'empty' }, h('b', null, 'Your plan is empty'), h('span', null, 'In the schedule, tap the check for things you’re going to and the star for maybes.'), h('button', { class: 'btn main', onclick: () => { view.tab = 'all'; render(true); } }, 'Browse the schedule'));
  days = [...new Set([...days, ...picked.map(dayKey)])];
  // Days that are over drop to the bottom during the event.
  const past = d => minutesInto(d) >= 1740;
  const order = days.some(d => !past(d)) ? [...days.filter(d => !past(d)), ...days.filter(past)] : days;
  return order.flatMap(d => {
    const list = picked.filter(i => dayKey(i) === d);
    return list.length ? [h('h2', { class: 'dayhead' }, dayName(d, true)), ...timeline(s, list, true)] : [];
  });
}

/* ---------- Private lessons ---------- */
const money = n => '$' + (Number.isInteger(n) ? n : n.toFixed(2));

function lessonsPage(s, days) {
  const lessons = lessonsOf(s), timed = lessons.filter(l => l.start !== null), loose = lessons.filter(l => l.start === null);
  const total = lessons.reduce((n, l) => n + (l.price ?? 0), 0), owed = lessons.reduce((n, l) => n + (l.paid ? 0 : l.price ?? 0), 0);
  // Maybes don't block a slot; anything you're going to, and every lesson, does.
  const busy = planOf(s).filter(i => i.pick === 'going' || i.cat === 'lesson');
  const open = days.filter(d => !(minutesInto(d) >= 1740) || days.every(x => minutesInto(x) >= 1740))
    .map(d => ({ d, list: freeWindows(s.items, d, busy) })).filter(x => x.list.length);
  const lessonDays = [...new Set([...days, ...timed.map(dayKey)])];
  return [
    h('div', { class: 'lead' }, h('button', { class: 'btn main wide', onclick: () => lessonSheet() }, 'Add a private lesson'),
      total ? h('p', { class: 'soft small' }, `${money(total)} in lessons, ${owed ? `${money(owed)} still to pay` : 'all paid'}`) : null),
    loose.length ? [h('h2', { class: 'dayhead' }, 'Still to schedule'), h('div', { class: 'stack loose' }, loose.map(l => itemCard(s, l)))] : [],
    lessonDays.flatMap(d => { const list = timed.filter(l => dayKey(l) === d); return list.length ? [h('h2', { class: 'dayhead' }, dayName(d, true)), ...timeline(s, list)] : []; }),
    h('h2', { class: 'dayhead' }, 'When you could fit one in'),
    open.length ? [h('p', { class: 'soft small' }, 'Rooms are open for private lessons and nothing you’re going to is in the way. Tap a time to use it.'),
      open.map(({ d, list }) => h('section', { class: 'windows' }, h('h3', null, dayName(d, true)), list.map(w =>
        h('button', { class: 'way', onclick: () => lessonSheet(null, { day: d, start: w.start }) }, h('span', null, h('b', null, `${time(w.start)} – ${time(w.end)}`), h('span', { class: 'soft small' }, w.rooms.join(', '))), h('span', { class: 'soft small' }, dur(w.end - w.start))))))]
      : h('p', { class: 'soft' }, s.items.some(i => i.cat === 'filler' && /private/i.test(i.title)) ? 'No open times are left around your plan.' : 'This schedule doesn’t say when rooms are open for private lessons. You can still add lessons at any time you’ve agreed.'),
  ].flat(3);
}

function lessonSheet(lesson, preset = {}) {
  const s = current(), isNew = !lesson;
  const l = lesson ?? { teacher: '', date: null, day: '', start: preset.start ?? null, end: preset.start !== undefined ? preset.start + 45 : null, room: '', price: null, paid: false, pick: 'maybe', note: '' };
  sheet(close => {
    const days = [...new Set([...daysOf(s), ...(isNew || l.start === null ? [] : [dayKey(l)])])];
    const len = l.start !== null && l.end !== null ? l.end - l.start : l.length ?? 45;
    const listOf = (id, opts) => h('datalist', { id }, opts.map(o => h('option', { value: o })));
    const chosen = preset.day ?? (isNew ? view.day : dayKey(l));
    const f = {
      teacher: h('input', { value: l.teacher, required: true, list: 'teachers', autocomplete: 'off', maxlength: 80 }),
      day: h('select', null, days.map(d => h('option', { value: d, selected: d === chosen }, dayName(d, true)))),
      start: h('input', { type: 'time', value: toInput(l.start) }),
      len: h('select', null, [...new Set([30, 45, 60, 90, len])].sort((a, b) => a - b).map(n => h('option', { value: n, selected: n === len }, dur(n)))),
      room: h('input', { value: l.room, list: 'rooms', autocomplete: 'off' }),
      price: h('input', { type: 'number', inputmode: 'decimal', min: 0, step: 'any', value: l.price ?? '' }),
      paid: h('input', { type: 'checkbox', checked: l.paid }), sure: h('input', { type: 'checkbox', checked: l.pick === 'going' }),
      note: h('textarea', { rows: 2, value: l.note ?? '', placeholder: 'What to work on, how to reach them…' }),
    };
    const when = () => {
      let start = fromInput(f.start.value);
      if (start === null) return { start: null, end: null };
      if (start < 300) start += 1440;
      return { start, end: start + +f.len.value };
    };
    const hints = h('div', { class: 'hints', 'aria-live': 'polite' });
    const check = () => {
      const { start, end } = when(), day = f.day.value, out = [];
      if (start === null) out.push(h('p', { class: 'soft small' }, 'No time agreed yet? Leave it empty and it stays under “Still to schedule”.'));
      else {
        const me = { date: s.items.find(i => dayKey(i) === day)?.date ?? (dayKey(l) === day ? l.date : null), day, start, end };
        for (const o of planOf(s)) if (o !== lesson && clash(o, me)) out.push(h('p', { class: 'err small' }, `Overlaps with ${o.title} in your plan`));
        for (const o of teacherBusy(s.items, f.teacher.value, day, start, end)) out.push(h('p', { class: 'err small' }, `${f.teacher.value.trim()} is on the schedule then: ${o.title}`));
        const rooms = roomsFor(s.items, day, start, end);
        if (rooms.length) out.push(h('p', { class: 'soft small' }, `Open for lessons then: ${rooms.join(', ')}`));
      }
      hints.replaceChildren(...out);
    };
    for (const k of ['teacher', 'day', 'start', 'len']) f[k].addEventListener('input', check);
    check();
    const submit = e => {
      e.preventDefault();
      const peer = s.items.find(i => dayKey(i) === f.day.value), teacher = f.teacher.value.trim();
      if (!teacher) return f.teacher.focus();
      const { start, end } = when();
      if (peer) Object.assign(l, { date: peer.date, day: peer.day });
      const price = parseFloat(f.price.value);
      Object.assign(l, { teacher, title: `Private lesson: ${teacher}`, start, end, length: +f.len.value, sort: start ?? 0, room: f.room.value.trim(), price: price >= 0 ? price : null, paid: f.paid.checked, pick: f.sure.checked ? 'going' : 'maybe', note: f.note.value.trim(), cat: 'lesson', tags: [] });
      l.details = l.price === null ? [] : [`${money(l.price)}${l.paid ? ', paid' : ''}`];
      if (isNew) lessonsOf(s).push(Object.assign(l, { id: uid() }));
      save(); render(); close();
    };
    return h('form', { class: 'sheet', onsubmit: submit }, head(isNew ? 'Add a private lesson' : 'Private lesson', close),
      listOf('teachers', teachersIn(s.items)), listOf('rooms', [...new Set(s.items.flatMap(i => i.room.split(' + ')))].filter(Boolean)),
      h('label', { class: 'f' }, 'Teacher', f.teacher), h('label', { class: 'f' }, 'Day', f.day),
      h('div', { class: 'row' }, h('label', { class: 'f' }, 'Starts', f.start), h('label', { class: 'f' }, 'Length', f.len)), hints,
      h('label', { class: 'f' }, 'Where', f.room), h('label', { class: 'f' }, 'Price ($)', f.price),
      h('label', { class: 'tick' }, f.sure, 'Confirmed with the teacher'), h('label', { class: 'tick' }, f.paid, 'Paid'),
      h('label', { class: 'f' }, 'My note', f.note),
      h('button', { class: 'btn main' }, isNew ? 'Add lesson' : 'Save changes'),
      isNew ? null : h('button', { type: 'button', class: 'btn danger', onclick: () => { if (confirm(`Remove your lesson with ${l.teacher}?`)) { s.lessons = s.lessons.filter(x => x !== l); save(); render(); close(); } } }, 'Remove lesson'));
  });
}

/* ---------- Item details and editing ---------- */
function itemSheet(item) {
  sheet(close => {
    const choice = (kind, cls, label) => h('button', { class: `btn choice ${cls}`, 'aria-pressed': String(item.pick === kind), onclick: () => { setPick(item, kind); close(); } }, label);
    const note = h('textarea', { rows: 2, value: item.note ?? '', placeholder: 'Bring water, meet Sam at the door…', onchange: e => { item.note = e.target.value.trim(); save(); render(); } });
    return h('div', { class: 'sheet' }, head(item.title, close),
      h('p', null, h('b', null, `${dayName(dayKey(item), true)}, ${range(item)}`), item.room ? h('span', { class: 'soft' }, h('br'), item.room) : null),
      item.details.length ? h('p', null, item.details.flatMap((d, n) => (n ? [h('br'), d] : [d]))) : null,
      item.unsure ? h('div', { class: 'notice' }, h('span', null, 'This time was hard to read. Is it right?'), h('button', { class: 'chip', onclick: () => { delete item.unsure; save(); render(); close(); } }, 'It’s right')) : null,
      h('div', { class: 'row' }, choice('maybe', 'mb', 'Maybe'), choice('going', 'go', 'Going')),
      h('label', { class: 'f' }, 'My note', note),
      h('button', { class: 'btn', onclick: () => { close(); editSheet(item); } }, 'Fix details'));
  });
}

const toInput = m => (m === null ? '' : `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const fromInput = v => (v ? +v.slice(0, 2) * 60 + +v.slice(3, 5) : null);
function editSheet(item) {
  const s = current(), isNew = !item;
  item ??= { title: '', details: [], room: '', start: null, end: null, tags: [], cat: 'other', date: null, day: '' };
  sheet(close => {
    const days = daysOf(s);
    const f = {
      title: h('input', { value: item.title, required: true }),
      day: h('select', null, days.map(d => h('option', { value: d, selected: d === (isNew ? view.day : dayKey(item)) }, dayName(d, true)))),
      start: h('input', { type: 'time', value: toInput(item.start) }), end: h('input', { type: 'time', value: toInput(item.end) }),
      room: h('input', { value: item.room }), details: h('textarea', { rows: 3, value: item.details.join('\n') }),
      cat: h('select', null, Object.entries(CATS).map(([k, v]) => h('option', { value: k, selected: k === item.cat }, v))),
    };
    const submit = e => {
      e.preventDefault();
      let start = fromInput(f.start.value), end = fromInput(f.end.value);
      if (start !== null && start < 300) start += 1440;
      if (start === null) end = null;
      if (end !== null) while (end <= start) end += 1440;
      const peer = s.items.find(i => dayKey(i) === f.day.value);
      Object.assign(item, { title: f.title.value.trim(), start, end, sort: start ?? item.sort ?? 0, room: f.room.value.trim(), details: f.details.value.split('\n').map(x => x.trim()).filter(Boolean), cat: f.cat.value, date: peer?.date ?? null, day: peer?.day ?? '' });
      delete item.unsure;
      if (isNew) { if (item.cat === 'other') item.cat = categorize(item.title, item.details); s.items.push({ ...item, id: uid(), order: s.items.length, pick: 'going', note: '', mine: true }); }
      save(); render(); close();
    };
    return h('form', { class: 'sheet', onsubmit: submit }, head(isNew ? 'Add something' : 'Fix details', close),
      h('label', { class: 'f' }, 'What', f.title), h('label', { class: 'f' }, 'Day', f.day),
      h('div', { class: 'row' }, h('label', { class: 'f' }, 'Starts', f.start), h('label', { class: 'f' }, 'Ends', f.end)),
      h('label', { class: 'f' }, 'Room', f.room), h('label', { class: 'f' }, 'Details', f.details), h('label', { class: 'f' }, 'Type', f.cat),
      h('button', { class: 'btn main' }, isNew ? 'Add to my plan' : 'Save changes'),
      isNew ? null : h('button', { type: 'button', class: 'btn danger', onclick: () => { if (confirm(`Remove “${item.title}” from this schedule?`)) { s.items = s.items.filter(i => i !== item); save(); render(); close(); } } }, 'Remove from schedule'));
  });
}

function menuSheet() {
  const s = current();
  sheet(close => {
    const name = h('input', { value: s.name, maxlength: 80, onchange: e => { s.name = e.target.value.trim() || s.name; save(); render(); } });
    return h('div', { class: 'sheet' }, head('Options', close), h('label', { class: 'f' }, 'Schedule name', name),
      h('button', { class: 'btn', onclick: () => { close(); editSheet(); } }, 'Add something of my own'),
      h('button', { class: 'btn', onclick: () => { close(); exportCalendar(s); } }, 'Send my plan to my calendar'),
      h('button', { class: 'btn', onclick: () => { close(); addSheet(); } }, 'Bring in an updated version'),
      h('button', { class: 'btn danger', onclick: () => {
        if (!confirm(`Delete “${s.name}” and everything you picked or booked in it?`)) return;
        store.schedules = store.schedules.filter(x => x !== s); save(); close(); history.back();
      } }, 'Delete this schedule'));
  });
}

/* ---------- Calendar file ---------- */
export function toICS(s, items) {
  const p = n => String(n).padStart(2, '0');
  // No time zone: events show at the local time wherever the phone is, like the printed schedule.
  const at = (date, m) => { const d = dateOf(date); d.setDate(d.getDate() + Math.floor(m / 1440)); m %= 1440; return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(Math.floor(m / 60))}${p(m % 60)}00`; };
  const esc = t => t.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  const fold = l => { const out = []; let cur = '', n = 0; for (const ch of l) { const b = new TextEncoder().encode(ch).length; if (n + b > 73) { out.push(cur); cur = ' '; n = 1; } cur += ch; n += b; } return [...out, cur].join('\r\n'); };
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Event Planner//EN', ...items.flatMap(i => [
    'BEGIN:VEVENT', `UID:${i.id}@event-planner`, `DTSTAMP:${stamp}`, `DTSTART:${at(i.date, i.start)}`, `DTEND:${at(i.date, i.end ?? i.start + 30)}`,
    `SUMMARY:${esc((i.pick !== 'maybe' ? '' : i.cat === 'lesson' ? 'Not confirmed: ' : 'Maybe: ') + i.title)}`, `LOCATION:${esc(i.room)}`, `DESCRIPTION:${esc([...i.details, i.note, s.name].filter(Boolean).join('\n'))}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT10M', `DESCRIPTION:${esc(i.title)}`, 'END:VALARM', 'END:VEVENT']), 'END:VCALENDAR'];
  return lines.map(fold).join('\r\n') + '\r\n';
}
function exportCalendar(s) {
  const items = planOf(s).filter(i => i.date && i.start !== null);
  if (!items.length) return toast(planOf(s).length ? "Your picks don't have dates, so they can't go in a calendar." : 'Pick something first.');
  const url = URL.createObjectURL(new Blob([toICS(s, items)], { type: 'text/calendar' }));
  h('a', { href: url, download: s.name.replace(/[^\w -]/g, '') + '.ics' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---------- Start ---------- */
function route() {
  const id = location.hash.slice(1);
  if (id === view.id) return;
  if (store.schedules.some(s => s.id === id)) {
    const s = store.schedules.find(x => x.id === id), ds = daysOf(s);
    Object.assign(view, { id, tab: planOf(s).length ? 'mine' : 'all', day: ds.find(isToday) ?? ds[0] });
  } else view.id = null;
  render(true);
}
addEventListener('popstate', route);
if (location.hash) { const id = location.hash; history.replaceState(null, '', location.pathname); history.pushState(null, '', id); }
view.id = undefined;
route();
if (view.id === undefined) { view.id = null; render(); }
// Keep "Happening now" fresh without disturbing anything being typed.
setInterval(() => { if (!document.querySelector('dialog') && document.activeElement?.tagName !== 'INPUT') render(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !document.querySelector('dialog')) render(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
