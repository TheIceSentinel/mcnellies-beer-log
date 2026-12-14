import { CONFIG } from './config.js';
import { SheetsAdapter, newEntryId } from './data/data-layer.js';
import { getIdToken, currentUser, tokenFresh, onAuthChange, renderSignInButton, promptSilently, signOut } from './auth.js';
import { menuKey, normalize, matchHistoryToMenu, distinctBeerCount, tierProgress, findRepeats } from './lib/challenge.js';

/* ---------- storage (per device; the sheet is the real record) ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('mbl.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('mbl.' + k, JSON.stringify(v)); } catch { /* storage blocked */ } }
};

const api = new SheetsAdapter({ endpoint: CONFIG.endpoint, getIdToken });
const UNDO_MS = 6000;

const state = {
  data: store.get('data', null),       // last bootstrap from the backend
  outbox: store.get('outbox', []),     // logged here, not yet confirmed by the sheet
  failed: store.get('failed', []),     // refused by the backend; kept so nothing is lost silently
  lastSync: store.get('lastSync', 0),
  view: store.get('view', 'log'),
  who: store.get('who', null),
  q: '', selectedKey: null, date: today(), manual: false,
  ntWho: 'Both', ntSection: 'All',
  histWho: 'Both', histQ: '', histLimit: 120,
  syncing: false, error: null, undo: null
};

/* ---------- helpers ---------- */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel) => document.querySelector(sel);
function fmtDate(iso, long = false) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y) return iso;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, long ? { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}
function ago(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return fmtDate(new Date(ts).toISOString().slice(0, 10));
}
function persist() {
  store.set('outbox', state.outbox);
  store.set('failed', state.failed);
  memo.key = null;
}
const drinkers = () => state.data?.drinkers ?? ['James', 'Rachel'];
const targetsOf = (who) => who === 'Both' ? drinkers() : [who];
const initial = (d) => d[0];

/* ---------- derived data, recomputed only when inputs change ---------- */
const memo = { key: null, val: null };
function derived() {
  const d = state.data;
  if (!d) return null;
  const key = `${state.lastSync}|${state.outbox.length}|${d.aliases.map(a => a.menuKey + a.verdict).join(",").length}:${d.aliases.length}:${d.aliases.filter(a => a.verdict === "same").length}|${state.outbox.map(e => e.id).join(',')}`;
  if (memo.key === key) return memo.val;

  const history = {};
  for (const dr of d.drinkers) {
    const pending = state.outbox.filter(e => targetsOf(e.who).includes(dr))
      .map(e => ({ date: e.date, brewery: e.brewery, name: e.name, pending: true, id: e.id }));
    history[dr] = d.history[dr].concat(pending);
  }
  const tried = {}, counts = {}, reviewMap = new Map();
  for (const dr of d.drinkers) {
    const m = matchHistoryToMenu(history[dr].filter(h => !h.pending), d.menu, d.aliases);
    // things logged here go straight to their menu item
    for (const p of state.outbox.filter(e => targetsOf(e.who).includes(dr) && e.menuKey)) {
      if (!m.tried.has(p.menuKey)) m.tried.set(p.menuKey, { date: p.date, brewery: p.brewery, name: p.name, pending: true });
    }
    tried[dr] = m.tried;
    counts[dr] = distinctBeerCount(history[dr], d.aliases);
    for (const r of m.review) {
      const k = `${normalize(r.hist.brewery)}|${normalize(r.hist.name)}|${r.item.key}`;
      if (!reviewMap.has(k)) reviewMap.set(k, { ...r, drinkers: [dr] });
      else reviewMap.get(k).drinkers.push(dr);
    }
  }
  const repeats = {};
  for (const dr of d.drinkers) repeats[dr] = findRepeats(history[dr], d.aliases);
  memo.key = key;
  memo.val = { history, tried, counts, repeats, review: [...reviewMap.values()].sort((a, b) => b.score - a.score) };
  return memo.val;
}

/* ---------- status bar ---------- */
function statusText() {
  const waiting = state.outbox.length;
  if (state.syncing) return { cls: 'busy', text: 'Syncing…' };
  if (!navigator.onLine) return { cls: 'warn', text: waiting ? `Offline · ${waiting} waiting` : 'Offline' };
  if (!tokenFresh()) return { cls: 'warn', text: waiting ? `Sign in to sync ${waiting}` : 'Sign in to sync' };
  if (state.error) return { cls: 'warn', text: state.error };
  if (waiting) return { cls: 'busy', text: `${waiting} waiting` };
  return { cls: 'ok', text: `Synced ${ago(state.lastSync)}` };
}

/* ---------- sync ---------- */
let syncTimer = null;
function scheduleSync(ms = 0, full = true) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync({ full }), ms);
}

async function sync({ full = true } = {}) {
  if (state.syncing) return;
  if (!navigator.onLine) { render(); return; }
  if (!tokenFresh()) { promptSilently(); render(); return; }
  state.syncing = true; state.error = null; render();
  try {
    const ready = state.outbox.filter(e => !state.undo || e.id !== state.undo.id);
    for (const entry of ready) {
      try {
        await api.logEntries([entry]);   // 'saved' or 'duplicate' both mean it's in the sheet
        state.outbox = state.outbox.filter(e => e.id !== entry.id);
        persist();
      } catch (err) {
        if (err.code === 'bad_request') {
          state.outbox = state.outbox.filter(e => e.id !== entry.id);
          state.failed.push({ ...entry, reason: err.message });
          persist();
        } else throw err;
      }
    }
    if (full) {
      const d = await api.load();
      state.data = { drinkers: d.drinkers, history: d.history, menu: d.menu, aliases: d.aliases, user: d.user };
      state.lastSync = Date.now();
      store.set('data', state.data);
      store.set('lastSync', state.lastSync);
      if (!state.who) { state.who = d.user.drinker; store.set('who', state.who); }
      memo.key = null;
    }
  } catch (err) {
    state.error = err.code === 'network' ? 'Can’t reach the sheet, will retry'
      : err.code === 'unauthenticated' ? null
      : err.code === 'forbidden' ? 'This Google account isn’t allowed'
      : (err.message || 'Sync failed');
    if (err.code === 'network') scheduleSync(30000, full);
  } finally {
    state.syncing = false;
    render();
  }
}

/* ---------- actions ---------- */
function logSelected() {
  const d = state.data;
  let brewery, name, key = '';
  if (state.manual) {
    brewery = $('#m-brewery')?.value.trim();
    name = $('#m-name')?.value.trim();
    if (!brewery || !name) return toast('Add both a brewery and a beer name');
  } else {
    const item = d.menu.find(m => m.key === state.selectedKey);
    if (!item) return;
    brewery = item.brewery; name = item.name; key = item.key;
  }
  const who = state.who || 'Both';
  const entry = { id: newEntryId(), who, date: state.date || today(), brewery, name, menuKey: key, createdAt: Date.now() };
  state.outbox.push(entry);
  persist();
  state.undo = { id: entry.id, until: Date.now() + UNDO_MS };
  state.selectedKey = null; state.q = ''; state.manual = false;
  toast(`Logged ${name} for ${who === 'Both' ? 'both of you' : who}`, true);
  scheduleSync(UNDO_MS + 200);
  render();
}

function undoLast() {
  if (!state.undo) return;
  const e = state.outbox.find(x => x.id === state.undo.id);
  state.outbox = state.outbox.filter(x => x.id !== state.undo.id);
  state.undo = null;
  persist();
  hideToast();
  toast(e ? `Removed ${e.name}` : 'Already saved to the sheet');
  render();
}

/** Saves a same/different answer and replaces any earlier answer for the same pair. */
async function saveAliasDecision(alias) {
  try {
    await api.saveAlias(alias);
    const same = (a) => normalize(a.historyBrewery) === normalize(alias.historyBrewery)
      && normalize(a.historyName) === normalize(alias.historyName) && a.menuKey === alias.menuKey;
    state.data.aliases = state.data.aliases.filter(a => !same(a)).concat(alias);
    store.set('data', state.data);
    memo.key = null;
    render();
    return true;
  } catch (err) {
    toast(err.code === 'network' ? 'Needs a connection, try again' : (err.message || 'Couldn’t save'));
    return false;
  }
}

function decideAlias(idx, verdict) {
  const r = derived().review[idx];
  if (!r) return;
  saveAliasDecision({ historyBrewery: r.hist.brewery, historyName: r.hist.name, menuKey: r.item.key, verdict });
}

/** "Not the same beer" on the Repeats screen: flips a wrong "same" answer to "different". */
async function unmerge(dr, gi, ei) {
  const e = derived().repeats[dr]?.[gi]?.entries[ei];
  if (!e?.alias) return;
  const ok = await saveAliasDecision({ ...e.alias, verdict: 'different' });
  if (ok) toast(`${e.brewery} ${e.name} now counts as its own beer`);
}

/* ---------- toast ---------- */
let toastTimer = null;
function toast(text, withUndo = false) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(text)}</span>${withUndo ? '<button type="button" data-action="undo">Undo</button>' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { hideToast(); if (withUndo) { state.undo = null; } }, withUndo ? UNDO_MS : 3000);
}
function hideToast() { const el = $('#toast'); if (el) el.hidden = true; }

/* ---------- views ---------- */
function tierStrip(dv) {
  return `<section class="tiers" aria-label="Centennial Club progress">${drinkers().map(dr => {
    const p = tierProgress(dv.counts[dr]);
    const goal = p.next ? p.next.count : p.reached.count;
    const pct = Math.min(100, Math.round((p.count / goal) * 100));
    return `<div class="tier">
      <div class="tier-top"><span class="tier-name">${esc(dr)}</span><span><strong>${p.count}</strong> / ${goal}</span></div>
      <div class="bar"><div style="width:${pct}%"></div></div>
      <div class="tier-sub">${p.next ? `${p.toGo} to ${esc(p.next.reward.toLowerCase())}` : 'Centennial Club complete'}</div>
    </div>`;
  }).join('')}</section>`;
}

function whoToggle(name, value, opts) {
  return `<div class="seg" role="group" aria-label="${esc(name)}">${opts.map(o =>
    `<button type="button" data-action="set" data-key="${name}" data-val="${esc(o)}" aria-pressed="${o === value}">${esc(o)}</button>`).join('')}</div>`;
}

function newnessBadge(item, dv, who) {
  const t = targetsOf(who);
  const untried = t.filter(dr => !dv.tried[dr].has(item.key));
  if (untried.length === t.length) return `<span class="badge good">${t.length > 1 ? 'New to both of you' : 'New to you'}</span>`;
  if (untried.length) return `<span class="badge good">New to ${esc(untried.join(' & '))}</span>`;
  return `<span class="badge muted">Had it</span>`;
}

function itemMeta(item) {
  return [item.brewery, item.section === 'Bottles & Cans' ? 'Bottle' : item.section, item.category, item.abv ? `${item.abv}%` : ''].filter(Boolean).map(esc).join(' · ');
}

function searchResults(dv) {
  const d = state.data;
  const who = state.who || 'Both';
  const words = normalize(state.q).split(' ').filter(Boolean);
  let items;
  if (words.length) {
    items = d.menu.filter(m => {
      const hay = normalize(`${m.brewery} ${m.name} ${m.listing} ${m.category}`);
      return words.every(w => hay.includes(w));
    }).slice(0, 25);
  } else {
    items = d.menu.filter(m => m.isNew && targetsOf(who).some(dr => !dv.tried[dr].has(m.key))).slice(0, 8);
  }
  if (!items.length) return `<p class="empty">${words.length ? 'Nothing on the December menu matches. <button type="button" class="linkish" data-action="manual">Enter it by hand</button>' : 'Type to search the menu.'}</p>`;
  const head = words.length ? '' : '<h3 class="sub">New this month, not tried yet</h3>';
  return head + items.map(m => {
    const sel = m.key === state.selectedKey;
    const had = targetsOf(who).map(dr => dv.tried[dr].get(m.key) ? `${dr} had it ${fmtDate(dv.tried[dr].get(m.key).date)}` : '').filter(Boolean);
    return `<button type="button" class="pick${sel ? ' selected' : ''}" data-action="pick" data-key="${esc(m.key)}" aria-pressed="${sel}">
      <span class="pick-top"><span class="beer">${esc(m.name)}</span><span class="price">${esc(m.price)}</span></span>
      <span class="meta">${itemMeta(m)}</span>
      <span class="badges">${m.isNew ? '<span class="badge new">NEW</span>' : ''}${newnessBadge(m, dv, who)}</span>
      ${sel && had.length ? `<span class="note">${esc(had.join(' · '))}</span>` : ''}
    </button>`;
  }).join('');
}

function viewLog(dv) {
  const who = state.who || 'Both';
  const sel = state.data.menu.find(m => m.key === state.selectedKey);
  const label = state.manual ? 'Log it' : sel ? `Log ${sel.name}` : 'Pick a beer';
  return `${tierStrip(dv)}
  <div class="pad stack">
    <section class="stack-sm"><span class="label">Who’s drinking</span>${whoToggle('who', who, [...drinkers(), 'Both'])}</section>
    ${state.manual ? `
      <section class="stack-sm">
        <span class="label">Not on the menu</span>
        <label class="field"><span>Brewery</span><input id="m-brewery" autocomplete="off"></label>
        <label class="field"><span>Beer</span><input id="m-name" autocomplete="off"></label>
        <button type="button" class="linkish" data-action="menu">Back to the menu</button>
      </section>` : `
      <section class="stack-sm">
        <label class="label" for="q">From the December menu</label>
        <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="q" type="search" placeholder="Beer, brewery or style" value="${esc(state.q)}" autocomplete="off" enterkeyhint="search"></div>
      </section>
      <section id="results" class="stack-sm" aria-label="Menu matches">${searchResults(dv)}</section>`}
    <label class="date-row"><span>Date</span><input id="date" type="date" value="${esc(state.date)}" max="${today()}"></label>
  </div>
  <div class="cta"><button type="button" class="primary" data-action="log" ${state.manual || sel ? '' : 'disabled'}>${esc(label)}${who === 'Both' ? ' for both' : ` for ${esc(who)}`}</button></div>`;
}

function notTriedRows(dv) {
  const d = state.data;
  const w = state.ntWho;
  const has = (dr, m) => dv.tried[dr].has(m.key);
  const [a, b] = drinkers();
  const keep = (m) => w === 'Both' ? !has(a, m) && !has(b, m)
    : w === 'Either' ? !has(a, m) || !has(b, m)
    : !has(w, m);
  let items = d.menu.filter(keep);
  if (state.ntSection === 'New this month') items = items.filter(m => m.isNew);
  else if (state.ntSection !== 'All') items = items.filter(m => m.section === state.ntSection);
  if (!items.length) return '<p class="empty">Nothing left here. Nice work.</p>';
  const groups = new Map();
  for (const m of items) {
    const g = m.section === 'Draught' || m.section === 'Bottles & Cans' ? `${m.section}: ${m.category}` : m.section;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(m);
  }
  const cell = (dr, m) => {
    const t = dv.tried[dr].get(m.key);
    return `<span class="who-cell ${t ? 'had' : ''}">${t ? `${initial(dr)} ✓ ${esc(fmtDate(t.date))}` : `${initial(dr)} –`}</span>`;
  };
  return `<p class="count">${items.length} beers</p>` + [...groups].map(([g, list]) => `
    <h3 class="group">${esc(g)}</h3>
    <ul class="rows">${list.map(m => `
      <li class="row">
        <div class="row-main">
          <span class="beer">${esc(m.name)}${m.isNew ? ' <span class="badge new">NEW</span>' : ''}</span>
          <span class="meta">${esc(m.brewery)}${m.abv ? ` · ${esc(m.abv)}%` : ''}${m.price ? ` · ${esc(m.price)}` : ''}</span>
        </div>
        <div class="row-who">${cell(a, m)}${cell(b, m)}</div>
        <button type="button" class="round" data-action="quicklog" data-key="${esc(m.key)}" aria-label="Log ${esc(m.name)}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
      </li>`).join('')}</ul>`).join('');
}

function viewNotTried(dv) {
  const sections = ['All', 'New this month', ...new Set(state.data.menu.map(m => m.section))];
  const reviewN = dv.review.length;
  return `<div class="pad stack">
    <div class="title-row"><h2>Not tried yet</h2><span class="kicker">December menu</span></div>
    ${reviewN ? `<button type="button" class="notice" data-action="go" data-val="review">${reviewN} name${reviewN > 1 ? 's' : ''} from your history need a quick check →</button>` : ''}
    <section class="stack-sm"><span class="label">New to</span>${whoToggle('ntWho', state.ntWho, ['Both', 'Either', ...drinkers()])}</section>
    <div class="chips" role="group" aria-label="Section">${sections.map(s =>
      `<button type="button" class="chip" data-action="set" data-key="ntSection" data-val="${esc(s)}" aria-pressed="${s === state.ntSection}">${esc(s)}</button>`).join('')}</div>
    <div id="nt-list">${notTriedRows(dv)}</div>
  </div>`;
}

function historyRows(dv) {
  const q = normalize(state.histQ);
  const want = state.histWho === 'Both' ? drinkers() : [state.histWho];
  const byKey = new Map();
  for (const dr of want) {
    for (const h of dv.history[dr]) {
      const k = `${h.date}|${normalize(h.brewery)}|${normalize(h.name)}`;
      if (!byKey.has(k)) byKey.set(k, { ...h, who: [dr], order: h.row ?? 1e9 });
      else byKey.get(k).who.push(dr);
    }
  }
  let rows = [...byKey.values()];
  if (q) rows = rows.filter(r => normalize(`${r.brewery} ${r.name}`).includes(q));
  rows.sort((x, y) => y.date.localeCompare(x.date) || y.order - x.order);
  const total = rows.length;
  rows = rows.slice(0, state.histLimit);
  if (!rows.length) return '<p class="empty">No matches.</p>';
  let last = '';
  let html = `<p class="count">${total} entr${total === 1 ? 'y' : 'ies'}</p><ul class="rows">`;
  for (const r of rows) {
    if (r.date !== last) { html += `</ul><h3 class="group">${esc(fmtDate(r.date, true))}</h3><ul class="rows">`; last = r.date; }
    const both = r.who.length > 1;
    html += `<li class="row">
      <span class="avatar ${both ? 'both' : r.who[0] === drinkers()[0] ? 'a' : 'b'}" aria-label="${esc(r.who.join(' and '))}">${both ? 'J+R' : initial(r.who[0])}</span>
      <div class="row-main"><span class="beer">${esc(r.name)}</span><span class="meta">${esc(r.brewery)}</span></div>
      ${r.pending ? '<span class="badge warn">Waiting to sync</span>' : ''}
    </li>`;
  }
  html += '</ul>';
  if (total > rows.length) html += `<button type="button" class="secondary" data-action="more">Show more</button>`;
  return html;
}

function viewHistory(dv) {
  const failed = state.failed.length ? `<div class="notice bad">
      <strong>${state.failed.length} entr${state.failed.length > 1 ? 'ies' : 'y'} the sheet refused</strong>
      ${state.failed.map((f, i) => `<div class="failed-row">${esc(f.date)} · ${esc(f.brewery)} ${esc(f.name)} (${esc(f.who)}): ${esc(f.reason)}
        <button type="button" class="linkish" data-action="dismiss-failed" data-val="${i}">Dismiss</button></div>`).join('')}
    </div>` : '';
  return `<div class="pad stack">
    <div class="title-row"><h2>History</h2><span class="kicker">Since May 2021</span></div>
    ${failed}
    <button type="button" class="linkcard" data-action="go" data-val="repeats">
      <span class="lc-text"><span class="lc-title">Repeats: ${drinkers().map(dr => `${esc(dr)} ${dv.repeats[dr].length}`).join(' · ')}</span>
        <span class="lc-sub">Beers that count once toward the club. Check or split them.</span></span>
      <span class="lc-go">View<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></span>
    </button>
    <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <label class="sr" for="hq">Search history</label><input id="hq" type="search" placeholder="Search beer or brewery" value="${esc(state.histQ)}" autocomplete="off"></div>
    ${whoToggle('histWho', state.histWho, ['Both', ...drinkers()])}
    <div id="hist-list">${historyRows(dv)}</div>
  </div>`;
}

function viewRepeats(dv) {
  return `<div class="pad stack">
    <div class="title-row"><h2>Repeats</h2><button type="button" class="linkish" data-action="go" data-val="history">Done</button></div>
    <p class="lede">Each group counts as one beer toward the Centennial Club. Rows joined by a “same beer” answer can be split again; rows with matching names are true repeats. Nothing in James or Rachel’s tab changes.</p>
    ${drinkers().map(dr => {
      const groups = dv.repeats[dr];
      return `<h3 class="group">${esc(dr)} · ${groups.length} repeat${groups.length === 1 ? '' : 's'}</h3>
      ${groups.length ? groups.map((g, gi) => `
        <div class="card">
          ${g.entries.map((e, ei) => `
            <div class="pair">
              <span class="beer">${esc(e.brewery)} ${esc(e.name)}</span>
              <span class="meta">${esc(fmtDate(e.date))}${e.pending ? ' · waiting to sync' : ''} · ${e.alias ? 'joined by a “same beer” answer' : 'same name'}</span>
              ${e.alias ? `<button type="button" class="linkish" data-action="unmerge" data-key="${esc(dr)}" data-val="${gi}" data-entry="${ei}">Not the same beer</button>` : ''}
            </div>`).join('')}
        </div>`).join('') : '<p class="empty">None.</p>'}`;
    }).join('')}
  </div>`;
}

function viewReview(dv) {
  const list = dv.review;
  return `<div class="pad stack">
    <div class="title-row"><h2>Quick check</h2><button type="button" class="linkish" data-action="go" data-val="nottried">Done</button></div>
    <p class="lede">These names from your history look close to something on the menu. Your answers are saved to the Aliases tab, so each pair is asked only once.</p>
    ${list.length ? list.map((r, i) => `
      <div class="card">
        <div class="pair"><span class="label">${esc(r.drinkers.join(' & '))} logged</span><span class="beer">${esc(r.hist.brewery)} ${esc(r.hist.name)}</span><span class="meta">${esc(fmtDate(r.hist.date))}</span></div>
        <div class="pair"><span class="label">Menu has</span><span class="beer">${esc(r.item.brewery)} ${esc(r.item.name)}</span><span class="meta">${esc(itemMeta(r.item))}</span></div>
        <div class="two"><button type="button" class="primary" data-action="alias" data-val="${i}" data-verdict="same">Same beer</button>
          <button type="button" class="secondary" data-action="alias" data-val="${i}" data-verdict="different">Different</button></div>
      </div>`).join('') : '<p class="empty">All checked.</p>'}
  </div>`;
}

function viewSignIn() {
  return `<div class="pad stack center">
    <svg class="clover big" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="7.5" r="5"/><circle cx="7.5" cy="13.5" r="5"/><circle cx="18.5" cy="13.5" r="5"/><path d="M13 14 L15 24"/></svg>
    <h2>Sign in to load your beers</h2>
    <p class="lede">Only James and Rachel’s Google accounts can open the log.</p>
    <div id="gsi-btn"></div>
    ${state.error ? `<p class="notice bad">${esc(state.error)}</p>` : ''}
  </div>`;
}

/* ---------- render ---------- */
function render() {
  const st = statusText();
  $('#status').className = `status ${st.cls}`;
  $('#status-text').textContent = st.text;
  const needSignIn = !tokenFresh();
  $('#signin-banner').hidden = !(needSignIn && state.data);
  if (needSignIn && state.data) renderSignInButton($('#banner-btn')).catch(() => {});

  const main = $('#main');
  if (!state.data) {
    $('#nav').hidden = true;
    if (needSignIn) { main.innerHTML = viewSignIn(); renderSignInButton($('#gsi-btn')).catch(e => { $('#gsi-btn').textContent = e.message; }); }
    else main.innerHTML = `<div class="pad center"><p class="lede">${state.error ? esc(state.error) : 'Loading your beers…'}</p></div>`;
    return;
  }
  $('#nav').hidden = false;
  const dv = derived();
  const view = ['log', 'nottried', 'history', 'review', 'repeats'].includes(state.view) ? state.view : 'log';
  document.querySelectorAll('#nav a').forEach(a => a.setAttribute('aria-current', a.dataset.val === (view === 'review' ? 'nottried' : view === 'repeats' ? 'history' : view) ? 'page' : 'false'));
  const active = document.activeElement?.id;
  main.innerHTML = view === 'log' ? viewLog(dv) : view === 'nottried' ? viewNotTried(dv) : view === 'history' ? viewHistory(dv) : view === 'repeats' ? viewRepeats(dv) : viewReview(dv);
  if (active === 'q' || active === 'hq') { const el = $('#' + active); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
}

/* ---------- events ---------- */
document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const { action, key, val } = btn.dataset;
  switch (action) {
    case 'set':
      state[key] = val;
      if (key === 'who') { store.set('who', val); }
      render(); break;
    case 'go':
      ev.preventDefault();
      state.view = val; store.set('view', val); window.scrollTo(0, 0); render(); break;
    case 'pick':
      state.selectedKey = state.selectedKey === key ? null : key; render(); break;
    case 'quicklog':
      state.selectedKey = key; state.q = state.data.menu.find(m => m.key === key)?.name ?? '';
      state.view = 'log'; store.set('view', 'log'); state.manual = false; window.scrollTo(0, 0); render(); break;
    case 'log': logSelected(); break;
    case 'undo': undoLast(); break;
    case 'manual': state.manual = true; state.selectedKey = null; render(); $('#m-brewery')?.focus(); break;
    case 'menu': state.manual = false; render(); break;
    case 'more': state.histLimit += 200; render(); break;
    case 'alias': decideAlias(Number(val), btn.dataset.verdict); break;
    case 'unmerge': unmerge(key, Number(val), Number(btn.dataset.entry)); break;
    case 'dismiss-failed': state.failed.splice(Number(val), 1); persist(); render(); break;
    case 'sync': scheduleSync(0); break;
    case 'signout': signOut(); render(); break;
  }
});

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.id === 'q') { state.q = t.value; state.selectedKey = null; const dv = derived(); $('#results').innerHTML = searchResults(dv); const b = $('.cta .primary'); if (b) { b.disabled = true; b.textContent = `Pick a beer${(state.who || 'Both') === 'Both' ? ' for both' : ` for ${state.who}`}`; } }
  if (t.id === 'hq') { state.histQ = t.value; $('#hist-list').innerHTML = historyRows(derived()); }
  if (t.id === 'date') { state.date = t.value || today(); }
});

window.addEventListener('online', () => scheduleSync(0));
window.addEventListener('offline', render);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(500, Date.now() - state.lastSync > 5 * 60000); });
onAuthChange((u) => { if (u) { state.error = null; scheduleSync(0); } render(); });
setInterval(() => { if (!state.syncing) { const s = statusText(); $('#status-text').textContent = s.text; } }, 30000);

/* ---------- start ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
render();
if (tokenFresh()) scheduleSync(0);
else if (state.data) promptSilently();
