import { club } from './club.js';
import { CONFIG } from './config.js';
import { SheetsAdapter, newEntryId } from './data/data-layer.js';
import { getIdToken, currentUser, tokenFresh, onAuthChange, renderSignInButton, promptSilently, signOut } from './auth.js';
import { menuKey, normalize, matchHistoryToMenu, distinctBeerCount, tierProgress, findRepeats, possibleRepeats } from './lib/challenge.js';
import { RATINGS, ratingEmoji, ratingLabel } from './lib/ratings.js';
import { menuPour, menuAbv, rowStd, fmtOz, POUR_CHOICES } from './lib/pour.js';
import { menuFacets, historyFacets, applyFilters, facetOptions, activeCount, cleanPicked } from './lib/filters.js';
import { flavorFamily, isNonAlcoholic } from './lib/extras.js';
import { barNight, menuItemFor, parseSpecials, currentSpecials, pickForMe, heldSpecials } from './lib/extras.js';

/* ---------- storage (per device; the sheet is the real record) ---------- */
let storageError = false;
const store = {
  get(k, d) { try { const v = localStorage.getItem('mbl.' + k); return v ? JSON.parse(v) : d; } catch { storageError = true; return d; } },
  set(k, v) { try { localStorage.setItem('mbl.' + k, JSON.stringify(v)); return true; } catch { storageError = true; return false; } }
};

const api = new SheetsAdapter({ endpoint: CONFIG.endpoint, getIdToken });
const UNDO_MS = 6000;
const SESSION_CAP = 3; // McNellie's counts three beers a session toward the club; for us that's a day

const cachedData = store.get('data', null);
if (cachedData?.menu) cachedData.menu = cachedData.menu.filter(m => !isNonAlcoholic(m));
const legacy = Object.fromEntries(['outbox','extras','failed'].map(k => [k,store.get(k,[])]));
const queue = store.get('queueV18', structuredClone(legacy));
let queueVersion = JSON.stringify(queue);
if (!store.get('backupV17', null) && Object.values(legacy).some(v => v.length))
  store.set('backupV17', legacy);
const state = {
  data: cachedData,                    // last bootstrap from the backend
  outbox: queue.outbox,     // logged here, not yet confirmed by the sheet
  failed: queue.failed,     // refused by the backend; kept so nothing is lost silently
  extras: queue.extras,     // pour/ABV the sheet couldn't hold yet (backend before v4); written back later
  lastSync: store.get('lastSync', 0),
  view: store.get('view', 'home'), manualName: '', manualBrewery: '', second: '',
  who: store.get('who', null),
  q: '', selectedKey: null, date: barNight(), manual: false, pick: null, picked: [],
  edit: null, editConfirm: false, editBusy: false, rate: {}, pour: null, abv: '', day: null,
  ntWho: 'Both', ntSection: 'All', mf: store.get('mf', {}), hf: store.get('hf', {}), fOpen: null, mSort: store.get('mSort', 'menu'), hSort: store.get('hSort', 'new'),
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
  memo.key = null;
  const next = { outbox:state.outbox, extras:state.extras, failed:state.failed };
  if (JSON.stringify(store.get('queueV18',legacy)) !== queueVersion) storageError=true;
  if (storageError || !store.set('queueV18', next)) return false;
  queueVersion=JSON.stringify(next);
  return true;
}
const drinkers = () => state.data?.drinkers ?? ['James', 'Rachel'];
const targetsOf = (who) => who === 'Both' ? drinkers() : [who];
const initial = (d) => d[0];

/* ---------- derived data, recomputed only when inputs change ---------- */
const memo = { key: null, val: null };
function derived() {
  const d = state.data;
  if (!d) return null;
  const key = `${state.lastSync}|${state.outbox.length}|${d.aliases.map(a => a.menuKey + a.verdict).join(",").length}:${d.aliases.length}:${d.aliases.filter(a => a.verdict === "same").length}|x${state.extras.length}|${state.outbox.map(e => `${e.id}:${e.date}:${e.pour ?? ''}:${e.abv ?? ''}:${JSON.stringify(e.ratings || {})}`).join(',')}`;
  if (memo.key === key) return memo.val;

  const history = {};
  for (const dr of d.drinkers) {
    const pending = state.outbox.filter(e => targetsOf(e.who).includes(dr))
      .map(e => ({ date: e.date, brewery: e.brewery, name: e.name, rating: e.ratings?.[dr] ?? '', pour: e.pour ?? '', abv: e.abv ?? '', pending: true, id: e.id }));
    const held = state.extras.filter(x => targetsOf(x.who).includes(dr) && d.history[dr].filter(h=>sameBeer(h,x)).length===1);
    const synced = held.length ? d.history[dr].map(h => {
      const x = held.find(e => sameBeer(h, e));
      return x ? { ...h, pour: h.pour === '' || h.pour == null ? x.pour : h.pour, abv: h.abv === '' || h.abv == null ? x.abv : h.abv, held: true } : h;
    }) : d.history[dr];
    history[dr] = synced.concat(pending);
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
  const repeats = {}, maybeRepeats = {};
  for (const dr of d.drinkers) {
    repeats[dr] = findRepeats(history[dr], d.aliases);
    maybeRepeats[dr] = possibleRepeats(history[dr], d.aliases);
  }
  memo.key = key;
  memo.val = { history, tried, counts, repeats, maybeRepeats, review: [...reviewMap.values()].sort((a, b) => b.score - a.score) };
  return memo.val;
}

/* ---------- status bar ---------- */
function statusText() {
  const waiting = state.outbox.length;
  if (storageError) return {cls:'warn',text:'Storage unavailable'};
  if (state.syncing) return { cls: 'busy', text: 'Syncing…' };
  if (!navigator.onLine) return { cls: 'warn', text: waiting ? `Offline · ${waiting} waiting` : 'Offline' };
  if (!tokenFresh()) return { cls: 'warn', text: waiting ? `Sign in to sync ${waiting}` : 'Sign in to sync' };
  if (state.error) return { cls: 'warn', text: 'Sync incomplete' };
  if(state.failed.length)return {cls:'warn',text:state.failed.length===1?'1 needs review':state.failed.length+' need review'};
  if (waiting) return { cls: 'busy', text: `${waiting} waiting` };
  if (state.extras.length) return {cls:'warn',text:'Review details'};
  if(!state.lastSync)return {cls:'warn',text:'Refresh needed'};
  return { cls: 'ok', text: `Synced ${ago(state.lastSync)}` };
}

/* ---------- sync ---------- */
let syncTimer = null;
function scheduleSync(ms = 0, full = true) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync({ full }), ms);
}

async function sync({ full = true } = {}) {
  if (storageError) return render();
  const latest=store.get('queueV18',legacy);
  if(!state.syncing && JSON.stringify(latest)!==queueVersion){
    if(!['outbox','failed','extras'].every(k=>Array.isArray(latest[k]))){storageError=true;return render();}
    queueVersion=JSON.stringify(latest);state.outbox=latest.outbox;state.extras=latest.extras;state.failed=latest.failed;memo.key=null;
  }
  if (state.syncing) return scheduleSync(1500, true);
  if (state.undo && Date.now() >= state.undo.until) state.undo = null;
  if (!navigator.onLine) { render(); return; }
  if (!tokenFresh()) { promptSilently(); render(); return; }
  state.syncing = true; state.error = null; render();
  try {
    const ready = state.outbox.filter(e => !state.undo || !state.undo.ids.includes(e.id));
    for (const entry of ready) {
      try {
        const res = await api.logEntries([entry]);   // 'saved' or 'duplicate' both mean it's in the sheet
        if (!res?.results?.some(x => x.id === entry.id && ['saved','duplicate'].includes(x.status)))
          throw new Error('Save unconfirmed. Retry sync.');
        if (res.results.some(x=>x.rows?.some(r=>r.warning))) {
          state.failed.push({...entry,recorded:true,reason:'Beer recorded without a confirmed date. Correct it in History. Do not log it again.'});
          state.outbox=state.outbox.filter(e=>e.id!==entry.id);
          if(!persist())return;
          continue;
        }
        await club.capture(entry);
        // an older backend drops pour and ABV: keep them on this phone until it can take them
        if ((state.data?.version ?? 0) < 4 && (entry.pour !== '' && entry.pour != null || entry.abv !== '' && entry.abv != null)) {
          state.extras.push({ id: entry.id, who: entry.who, date: entry.date, brewery: entry.brewery, name: entry.name, pour: entry.pour ?? '', abv: entry.abv ?? '' });
        }
        state.outbox = state.outbox.filter(e => e.id !== entry.id);
        if (!persist()) return;
      } catch (err) {
        if (err.code === 'bad_request' || err.code==='conflict') {
          state.outbox = state.outbox.filter(e => e.id !== entry.id);
          state.failed.push({ ...entry, recorded:err.code==='conflict', reason: err.message });
          persist();
        } else throw err;
      }
    }
    if (full || ready.length) {
      const d = await api.load();
      state.data = { club:d.club, drinkers: d.drinkers, history: d.history, menu: d.menu.filter(m => !isNonAlcoholic(m)), aliases: d.aliases, user: d.user, version: d.version ?? 0 };
      state.lastSync = Date.now();
      store.set('data', state.data);
      store.set('lastSync', state.lastSync);
      if (!state.who) { state.who = d.user.drinker; store.set('who', state.who); }
      memo.key = null;
      if (!storageError && state.data.version >= 4 && state.extras.length) await backfillExtras();
    }
  } catch (err) {
    state.error = err.code === 'network' ? 'Can’t reach the sheet, will retry'
      : err.code === 'unauthenticated' ? 'Sign in again to refresh'
      : err.code === 'forbidden' ? 'This Google account isn’t allowed'
      : (err.message || 'Sync failed');
    if (err.retryable || err.code === 'network') scheduleSync(30000, true);
  } finally {
    state.syncing = false;
    if (!storageError && state.undo) scheduleSync(Math.max(200,state.undo.until-Date.now()+100));
    render();
  }
}

/* ---------- pour/ABV held on this phone ---------- */
const sameBeer = (h, x) => h.date === x.date && normalize(h.brewery) === normalize(x.brewery) && normalize(h.name) === normalize(x.name);

/** The sheet row for a held entry, per drinker, that still has no pour or ABV. */
async function backfillExtras() {
  for (const x of [...state.extras]) {
    const unresolved = [];
    for (const dr of targetsOf(x.who)) {
      const matches = state.data.history[dr].filter(h => sameBeer(h,x));
      const complete=h=>['pour','abv'].every(k=>x[k]==null||x[k]===''||(h[k]!==''&&h[k]!=null&&Number(h[k])===Number(x[k])));
      if(matches.length===1 && complete(matches[0]))continue;
      if (matches.length !== 1 || state.extras.some(y => y !== x && targetsOf(y.who).includes(dr) && sameBeer(y,x))) {
        unresolved.push(dr);
        continue;
      }
      const h = matches[0], patch = {};
      for (const k of ['pour','abv']) {
        if (x[k] == null || x[k] === '') continue;
        if (h[k] == null || h[k] === '') patch[k] = x[k];
        else if (+h[k] !== +x[k]) unresolved.push(dr);
      }
      if (unresolved.includes(dr) || !Object.keys(patch).length) continue;
      const expect = {date:h.date, brewery:h.brewery, name:h.name};
      try {
        await api.editEntries([{drinker:dr,row:h.row,expect:{...expect,pour:h.pour,abv:h.abv},set:{...expect,...patch}}]);
        const verify=await api.load();
        const current=verify.history[dr].filter(row=>sameBeer(row,x));
        if(current.length!==1 || !complete(current[0])) {unresolved.push(dr);continue;}
        Object.assign(h,current[0]);
      } catch (err) {
        if (!['conflict','bad_request'].includes(err.code)) throw err;
        unresolved.push(dr);
      }
    }
    if (!unresolved.length) state.extras = state.extras.filter(y => y !== x);
    else if (new Set(unresolved).size === 1) x.who = unresolved[0];
    if (!store.set('data',state.data) || !persist()) break;
  }
}

/* ---------- actions ---------- */
function selectedListing(){
  return state.data.menu.find(m=>m.key===state.selectedKey &&
    (!state.format || club.format(m)===state.format));
}
function logSelected() {
  const d = state.data;
  let brewery, name, key = '', item = null;
  if (state.manual) {
    brewery = $('#m-brewery')?.value.trim();
    name = $('#m-name')?.value.trim();
    if (!brewery || !name) return toast('Add both a brewery and a beer name');
  } else {
    item = selectedListing();
    if (!item) return;
    brewery = item.brewery; name = item.name; key = item.key;
  }
  // keep what was actually poured with the row, so standard drinks survive next month's menu
  const mp = menuPour(item);
  const pour = state.pour ?? (mp.source === 'menu' && mp.oz <= 40 ? mp.oz : '');
  const abv = state.abv !== '' ? Number(state.abv) : (menuAbv(item) ?? '');
  const who = state.who || 'Both';
  const day = $('#date')?.value ?? state.date;
  state.date=day;
  const dvNow = derived();
  const existing=targetsOf(who).filter(dr=>dvNow.history[dr].some(h=>h.date===day && club.identity(h)===club.identity({name,brewery})));
  if(existing.length){
    const remaining=targetsOf(who).filter(dr=>!existing.includes(dr));
    if(remaining.length){if(remaining[0]===drinkers()[1]&&state.second!=='')state.pour=Number(state.second);state.second='';state.who=remaining[0];render();return toast('Already logged for '+existing.join(' & ')+'. Review and tap Log for '+remaining[0]+' only.');}
    return toast('Already logged for '+existing.join(' & ')+' on '+fmtDate(day)+'. Check History before trying again.');
  }
  const over = targetsOf(who).filter(dr => dvNow.history[dr].filter(h => h.date === day).length >= SESSION_CAP);
  if (over.length && state.capOk !== `${day}|${who}|${state.selectedKey || name}`) {
    state.capOk = `${day}|${who}|${state.selectedKey || name}`;
    return toast(`${over.join(' & ')} already ${over.length > 1 ? 'have' : 'has'} ${SESSION_CAP} for this day. Tap Log again to log it anyway.`);
  }
  const ratings = Object.fromEntries(targetsOf(who).map(d => [d, state.rate[d] || '']));
  const entry = { id: newEntryId(), who, date: state.date || barNight(), brewery, name, menuKey: key, amount:day===barNight() ? club.price(item?.price) : null, ratings, pour, abv, createdAt: Date.now() };
  if (!state.date || day < '2021-01-01' || day > today() || brewery.length>120 || name.length>160 || (pour !== '' && !(pour >= 1 && pour <= 40)) ||
      (abv !== '' && !(abv >= 0 && abv <= 20)) || document.querySelector('#main input:invalid'))
    return toast('Check name lengths, date, pour (1–40 oz) and ABV (0–20%).');
  const entries = who === 'Both' && state.second !== ''
    ? drinkers().map((dr,i) => ({...entry,who:dr,id:newEntryId(),pour:i ? Number(state.second) : pour}))
    : [entry];
  const before = state.outbox;
  state.outbox = before.concat(entries);
  if (!persist()) { state.outbox = before; render(); return toast('Not saved. Free storage and reload.'); }
  state.manualName = state.manualBrewery = state.second = '';
  state.date=barNight();state.pickedDate=false;
  state.capOk = null;
  state.undo = { ids: entries.map(e=>e.id), until: Date.now() + UNDO_MS };
  state.selectedKey = null; state.q = ''; state.manual = false; state.pick = null; state.picked = []; state.rate = {}; state.pour = null; state.abv = '';
  toast(`Queued ${name} for ${who === 'Both' ? 'both of you' : who}`, true);
  scheduleSync(UNDO_MS + 200);
  render();
}

function undoLast() {
  if (!state.undo || Date.now() >= state.undo.until) return;
  const before = state.outbox;
  const e = state.outbox.find(x => state.undo.ids.includes(x.id));
  state.outbox = state.outbox.filter(x => !state.undo.ids.includes(x.id));
  state.undo = null;
  if (!persist()) {state.outbox=before; render(); return toast("Undo could not be saved");}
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

/** Spelling variants on the Repeats screen: the answer is saved like a menu alias. */
function decideRepeat(dr, idx, verdict) {
  const p = derived().maybeRepeats[dr]?.[idx];
  if (!p) return;
  saveAliasDecision({ historyBrewery: p.later.brewery, historyName: p.later.name,
    menuKey: `${normalize(p.earlier.brewery)}|${normalize(p.earlier.name)}`, verdict });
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
  toastTimer = setTimeout(() => { hideToast();  }, withUndo ? UNDO_MS : 3000);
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
  return [item.brewery, item.section === 'Bottles & Cans' ? 'Bottle' : item.section, flavorFamily(item), item.abv ? `${item.abv}%` : ''].filter(Boolean).map(esc).join(' · ');
}

function searchResults(dv) {
  const d = state.data;
  const who = state.who || 'Both';
  const words = normalize(state.q).split(' ').filter(Boolean);
  let items;
  if (words.length) {
    items = d.menu.filter(m => {
      const hay = normalize(`${m.brewery} ${m.name} ${m.listing} ${m.category} ${flavorFamily(m)} ${m.style}`);
      return words.every(w => hay.includes(w));
    }).slice(0, 25);
  } else {
    items = d.menu.filter(m => m.isNew && targetsOf(who).some(dr => !dv.tried[dr].has(m.key))).slice(0, 8);
  }
  if (!items.length) return `<p class="empty">${words.length ? 'Nothing on the menu matches. <button type="button" class="linkish" data-action="manual">Enter it by hand</button>' : 'Type to search the menu.'}</p>`;
  const head = words.length ? '' : '<h3 class="sub">New this month, not tried yet</h3>';
  return head + items.map(m => {
    const sel = selectedListing()===m;
    const had = targetsOf(who).map(dr => dv.tried[dr].get(m.key) ? `${dr} had it ${fmtDate(dv.tried[dr].get(m.key).date)} ${ratingEmoji(dv.tried[dr].get(m.key).rating)}` : '').filter(Boolean);
    return `<button type="button" class="pick${sel ? ' selected' : ''}" data-action="pick" data-format="${esc(club.format(m))}" data-key="${esc(m.key)}" aria-pressed="${sel}">
      <span class="pick-top"><span class="beer">${esc(m.name)}</span><span class="price">${esc(m.price)}</span></span>
      <span class="meta">${itemMeta(m)}</span>
      <span class="badges">${m.isNew ? '<span class="badge new">NEW</span>' : ''}${newnessBadge(m, dv, who)}</span>
      ${had.length ? `<span class="note">${esc(had.join(' · '))}</span>` : ''}
    </button>${sel?`<button type="button" class="linkish" data-club="beer" data-v="${esc(club.identity(m))}">Beer details ↗</button>`:''}`;
  }).join('');
}

/* ---------- ratings ---------- */
function ratingPicker(label, action, drinker, value) {
  return `<section class="stack-sm"><span class="label">${esc(label)}</span>
    <div class="seg rate-seg" role="group" aria-label="${esc(label)}">${RATINGS.map(r =>
      `<button type="button" data-action="${action}" data-key="${esc(drinker)}" data-val="${r.code}" aria-pressed="${r.code === (value || '')}" aria-label="${esc(r.label)}" title="${esc(r.label)}">${r.emoji || '<span class="none">–</span>'}</button>`).join('')}</div>
  </section>`;
}

function ratingsCell(refs) {
  const rated = refs.filter(r => r.rating);
  if (!rated.length) return '';
  if (refs.length === 1) return `<span class="rate-show" title="${esc(ratingLabel(rated[0].rating))}">${ratingEmoji(rated[0].rating)}</span>`;
  return `<span class="rate-pair">${refs.map(r => `<span title="${esc(r.drinker)}: ${esc(ratingLabel(r.rating))}"><b>${esc(initial(r.drinker))}</b>${r.rating ? ratingEmoji(r.rating) : '–'}</span>`).join('')}</span>`;
}

/* ---------- specials, tonight, pick for me ---------- */
function specialsBlock(dv) {
  const today = barNight();
  const { now, soon } = currentSpecials(parseSpecials(state.data.menu, today), today);
  const list = [...now.map(s => ({ ...s, when: s.kind === 'Pint Night' ? 'Tonight' : `Through ${fmtDate(s.end).replace(/, \d{4}$/, '')}` })),
    ...soon.map(s => ({ ...s, when: `Starts ${fmtDate(s.start).replace(/, \d{4}$/, '')}` }))];
  if (!list.length) return '';
  return `<section class="stack-sm" aria-label="Specials"><span class="label">Specials</span>${list.map(s => {
    const untried = drinkers().filter(dr => !dv.tried[dr].has(s.item.key));
    const tag = untried.length === drinkers().length ? 'New to both of you' : untried.length ? `New to ${untried.join(' & ')}` : 'You’ve both had it';
    return `<button type="button" class="special" data-action="special" data-key="${esc(s.item.key)}">
      <span class="sp-kind">${esc(s.kind)} · ${esc(s.when)}</span>
      <span class="pick-top"><span class="beer">${esc(s.item.brewery)} ${esc(s.item.name)}</span><span class="price">${esc(s.price || s.item.price || '')}</span></span>
      <span class="badges"><span class="badge ${untried.length ? 'good' : 'muted'}">${esc(tag)}</span></span>
    </button>`;
  }).join('')}</section>`;
}

function dayEntries(dv, day) {
  return drinkers().map(dr => {
    const rows = dv.history[dr].filter(h => h.date === day).map(h => {
      const item = menuItemFor(state.data.menu, h.brewery, h.name);
      return { ...h, item, ...rowStd(h, item), original:h };
    });
    const known = rows.filter(r => r.std != null);
    return { dr, rows, std: known.reduce((a, r) => a + r.std, 0), unknown: rows.length - known.length };
  });
}

function tonightCard(dv, compact=false) {
  const t=dayEntries(dv,barNight());
  const total=t.reduce((n,x)=>n+x.rows.length,0);
  const waiting=t.some(x=>x.rows.some(r=>r.pending));
  return `<button class="night-card ${compact?'compact':''}" data-action="open-day">
    <span class="night-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/></svg>Tonight <small>${esc(fmtDate(barNight()).replace(/, \d{4}$/,''))}</small><span aria-hidden="true">›</span></span>
    <span class="night-counts">${t.map(x=>`<span>${esc(x.dr)} <b>${x.rows.length}</b></span>`).join('')}</span>
    ${compact?'':`<span class="night-caption">${waiting?'Waiting to sync · ':''}${total?'Review entries & bill':'No entries yet · View visit'}</span>`}
  </button>`;
}

/** Days with anything logged, newest first. */
function loggedDays(dv) {
  return [...new Set(drinkers().flatMap(dr => dv.history[dr].map(h => h.date)).filter(Boolean))].sort().reverse();
}

function viewDay(dv) {
  const night = barNight();
  const day = state.day || night;
  const t = dayEntries(dv, day);
  const days = loggedDays(dv);
  const earlier = days.find(d => d < day), later = [...days].reverse().find(d => d > day && d <= night);
  const isTonight = day === night;
  const detail = (r) => {
    const bits = [esc(r.brewery)];
    if (r.abv != null) bits.push(`${esc(r.abv)}%`);
    if (r.oz != null) bits.push(`${r.assumed ? '~' : ''}${esc(fmtOz(r.oz))}${r.assumed ? ' assumed' : ''}`);
    if (r.missing.length) bits.push(`no ${r.missing.join(' or ')}`);
    if (r.held) bits.push('pour saved on this phone');
    return bits.join(' · ');
  };
  state.nightRefs=[];
  return `<div class="pad stack night-page">
    <div class="title-row"><h2>${isTonight?'Tonight':'Past visit'}</h2>
    ${isTonight?'<button class="linkish" data-action="go" data-val="history">History</button>':'<button class="linkish" data-action="open-day">Return to Tonight</button>'}</div>
    <div class="day-nav">
      <button class="secondary" data-action="open-day" data-val="${esc(earlier||'')}" ${earlier?'':'disabled'} aria-label="Previous visit">‹</button>
      <input aria-label="Visit date" id="day-pick" type="date" value="${esc(day)}" max="${night}">
      <button class="secondary" data-action="open-day" data-val="${esc(later||'')}" ${isTonight?'disabled':''} aria-label="Next visit or Tonight">›</button>
    </div>
    ${isTonight?'<button class="primary" data-action="night-log">＋ Log a beer</button>':''}
    ${t.map(x=>`<section class="member visit-person">
      <div class="title-row"><h3>${esc(x.dr)}</h3><span class="meta">${x.rows.length} logged</span></div>
      ${x.rows.length?x.rows.map(r=>{
        const i=state.nightRefs.push([{...r.original,drinker:x.dr}])-1;
        return `<button type="button" class="row row-btn" data-action="night-edit" data-val="${i}">
          <span class="row-main"><span class="beer">${esc(r.name)}</span><span class="meta">${detail(r)}</span>
          <span class="meta">${r.pending?'Waiting to sync · ':''}${r.rating?esc(ratingLabel(r.rating)):'Tap to rate'}</span></span>
          <span aria-hidden="true">›</span></button>`;
      }).join(''):'<span class="meta">Nothing logged yet</span>'}
    </section>`).join('')}
    <details class="night-details"><summary>Visit timing &amp; standard drink estimates</summary>
    <p>Before 4 a.m., entries count toward the previous evening.</p>
    ${t.map(x=>`<p>${esc(x.dr)} · ${x.std.toFixed(1)} estimated standard drinks${x.unknown?' · '+x.unknown+' missing details':''}</p>`).join('')}
    <p class="note">Estimates use the saved pour or menu size. A ~ marks an assumed size. One US standard drink contains 0.6 fl oz of pure alcohol.</p></details>
  </div>`;
}

function pickBeer() {
  const who = state.who || 'Both';
  const targets = targetsOf(who);
  const dv = derived();
  const menu = state.data.menu;
  // history rows already matched to a menu item use that item's flavor family
  const matched = new Map();
  for (const dr of targets) for (const [key, h] of dv.tried[dr]) matched.set(h, menu.find(m => m.key === key));
  const today = barNight();
  const specials = parseSpecials(menu, today);
  const opts = { history: dv.history, menuFor: (h) => matched.get(h) ?? menuItemFor(menu, h.brewery, h.name) ?? undefined, specials, today };
  let p = pickForMe(menu, dv.tried, targets, { ...opts, exclude: new Set(state.picked) });
  if (!p && state.picked.length) { state.picked = []; p = pickForMe(menu, dv.tried, targets, opts); }
  if (!p) return toast('Nothing left to pick. You’ve had it all!');
  state.picked.push(p.item.key);
  const saving = heldSpecials(specials, dv.tried, targets, today);
  state.pick = { ...p, forWho: who === 'Both' ? 'both of you' : who,
    saving: saving.map(s => `${s.item.name} (${s.kind === 'Pint Night' ? 'Pint Night' : 'Beer Geek'} ${fmtDate(s.start).replace(/, \d{4}$/, '')})`) };
  state.selectedKey = p.item.key;
  state.q = p.item.name;
  state.manual = false;
  render();
}

/* ---------- fix or delete ---------- */
function openEdit(i) {
  state.fromNight=false;
  const refs = state.histRefs?.[i];
  if (!refs) return;
  const f = refs[0];
  state.edit = { refs: refs.map(r => ({ ...r, on: true, newRating: r.rating || '' })), date: f.date, brewery: f.brewery, name: f.name, pour: f.pour ?? '', abv: f.abv ?? '' };
  state.editConfirm = false;
  state.view = 'edit';
  window.scrollTo(0, 0);
  render();
}

function editTargets() {
  return state.edit.refs.filter(r => r.on);
}

async function saveEdit() {
  const e = state.edit;
  e.date=$('#e-date')?.value??e.date;
  const set = { date: e.date, brewery: String(e.brewery).trim(), name: String(e.name).trim(),
    pour: e.pour === '' || e.pour == null ? '' : Number(e.pour), abv: e.abv === '' || e.abv == null ? '' : Number(e.abv) };
  if (set.pour !== '' && !(set.pour >= 1 && set.pour <= 40)) return toast('Pour should be between 1 and 40 oz');
  if (set.abv !== '' && !(set.abv >= 0 && set.abv <= 20)) return toast('ABV should be between 0 and 20%');
  if (!set.date || set.date>today() || set.date<'2021-01-01' || !set.brewery || !set.name) return toast('Date, brewery and beer are all needed');
  const targets = editTargets();
  if (!targets.length) return toast('Pick whose entry to change');
  if (storageError) return toast('Device storage unavailable');
  if (targets.some(r=>r.pending && (state.syncing || !state.outbox.some(x=>x.id===r.id))))
    return toast('Sync in progress or already saved. Reopen from History.');
  const pending = targets.filter(r => r.pending);
  const saved = targets.filter(r => !r.pending);
  if (pending.length) {
    // not in the sheet yet: change it on this phone before it syncs
    const ids = new Set(pending.map(r => r.id));
    const newRatings = Object.fromEntries(pending.map(r => [r.drinker, r.newRating]));
    const original = state.outbox;
    state.outbox = original.flatMap(x => {
      if (!ids.has(x.id)) return [x];
      const changed = { ...x,...set,amount:sameBeer(x,set)?x.amount:null,ratings:{...x.ratings,...newRatings},menuKey:menuItemFor(state.data.menu,set.brewery,set.name)?.key ?? '' };
      if (x.who !== 'Both' || pending.length===2) return [changed];
      const other = drinkers().find(d=>d!==pending[0].drinker);
      return [{...x,who:other},{...changed,id:newEntryId(),who:pending[0].drinker}];
    });
    if (!persist()) { state.outbox=original; return render(); }
    state.undo=null; scheduleSync();
  }
  if (saved.length) {
    if (!navigator.onLine) return toast('Fixing a saved entry needs a connection');
    if ((state.data?.version ?? 0) < 4 && (set.pour !== '' || set.abv !== '')) {
      // the sheet can't hold pour/ABV yet: keep them here, written back once it can
      for (const r of saved) {
        state.extras = state.extras.filter(x => !(x.who === r.drinker && sameBeer({ ...set }, x)));
        state.extras.push({ id: `fix-${r.drinker}-${r.row}-${Date.now()}`, who: r.drinker, date: set.date, brewery: set.brewery, name: set.name, pour: set.pour, abv: set.abv });
      }
      persist();
    }
    await runChange('edit', saved.map(r => ({ drinker: r.drinker, row: r.row, expect: { date: r.date, brewery: r.brewery, name: r.name }, set: { ...set, rating: r.newRating } })), 'Fixed');
  } else {
    toast('Fixed');
    state.edit = null; state.view = 'history'; render();
  }
}

async function deleteEdit() {
  const targets = editTargets();
  if (!targets.length) return toast('Pick whose entry to delete');
  if (!state.editConfirm) { state.editConfirm = true; render(); return; }
  if (storageError) return toast('Device storage unavailable');
  if (targets.some(r=>r.pending && (state.syncing || !state.outbox.some(x=>x.id===r.id))))
    return toast('Sync in progress or already saved. Reopen from History.');
  const pending = targets.filter(r => r.pending);
  const saved = targets.filter(r => !r.pending);
  if (pending.length) {
    const ids = new Set(pending.map(r => r.id));
    const original = state.outbox;
    state.outbox = state.outbox.flatMap(x => {
      if (!ids.has(x.id)) return [x];
      if (x.who === 'Both' && targets.length < drinkers().length) {
        const keep = drinkers().find(d => !targets.some(t => t.drinker === d));
        return [{ ...x, who: keep }];
      }
      return [];
    });
    if (!persist()) { state.outbox=original; return render(); }
  }
  if (saved.length) {
    if (!navigator.onLine) return toast('Deleting a saved entry needs a connection');
    await runChange('delete', saved.map(r => ({ drinker: r.drinker, row: r.row, expect: { date: r.date, brewery: r.brewery, name: r.name } })), 'Deleted. The old row is kept in the _Log tab.');
  } else {
    toast('Removed before it synced');
    state.edit = null; state.editConfirm = false; state.view = state.fromNight?'tonight':'history'; render();
  }
}

async function runChange(mode, changes, doneText) {
  state.editBusy = true; render();
  try {
    await (mode === 'edit' ? api.editEntries(changes) : api.deleteEntries(changes));
    toast(doneText);
    state.edit = null; state.editConfirm = false; state.view = state.fromNight?'tonight':'history';
  } catch (err) {
    toast(err.code === 'conflict' ? 'The sheet changed since this loaded. Refreshed, try again.'
      : err.code === 'network' ? 'Save unconfirmed. Sync and check History before retrying.'
      : err.code === 'unauthenticated' ? 'Sign in again first. Nothing changed.'
      : (err.message || 'Nothing changed'));
    if (err.code === 'conflict') { state.edit = null; state.view = 'history'; }
  } finally {
    state.editBusy = false;
    scheduleSync(0);
    render();
  }
}

function viewEdit() {
  const e = state.edit;
  const both = e.refs.length > 1;
  const on = editTargets();
  const whoText = on.map(r => r.drinker).join(' and ') || 'nobody';
  return `<div class="pad stack">
    <div class="title-row"><h2>Fix an entry</h2><button type="button" class="linkish" data-action="edit-cancel">Cancel</button></div>
    ${both ? `<section class="stack-sm"><span class="label">Change it for</span>
      <div class="seg" role="group" aria-label="Change it for">${e.refs.map(r =>
        `<button type="button" data-action="edit-toggle" data-key="${esc(r.drinker)}" aria-pressed="${r.on}">${esc(r.drinker)}</button>`).join('')}</div></section>` : `<p class="lede">${esc(e.refs[0].drinker)}’s entry${e.refs[0].pending ? ', waiting to sync' : ''}.</p>`}
    ${e.refs.filter(r => r.on).map(r => ratingPicker(`${r.drinker}’s rating`, 'erate', r.drinker, r.newRating)).join('')}
    <label class="field"><span>Date</span><input id="e-date" type="date" value="${esc(e.date)}" max="${today()}"></label>
    <label class="field"><span>Brewery</span><input id="e-brewery" value="${esc(e.brewery)}" autocomplete="off"></label>
    <label class="field"><span>Beer</span><input id="e-name" value="${esc(e.name)}" autocomplete="off"></label>
    <div class="two">
      <label class="field"><span>Pour (oz)</span><input id="e-pour" type="number" inputmode="decimal" step="0.1" min="1" max="40" value="${esc(e.pour)}" placeholder="${esc(menuPour(menuItemFor(state.data.menu, e.brewery, e.name)).oz ?? '')}"></label>
      <label class="field"><span>ABV %</span><input id="e-abv" type="number" inputmode="decimal" step="0.1" min="0" max="20" value="${esc(e.abv)}" placeholder="${esc(menuAbv(menuItemFor(state.data.menu, e.brewery, e.name)) ?? '')}"></label>
    </div>
    <button type="button" class="primary" data-action="edit-save" ${state.editBusy ? 'disabled' : ''}>${state.editBusy ? 'Saving…' : `Save for ${esc(whoText)}`}</button>
    <button type="button" class="danger${state.editConfirm ? ' armed' : ''}" data-action="edit-delete" ${state.editBusy ? 'disabled' : ''}>${state.editConfirm ? `Tap again to delete for ${esc(whoText)}` : 'Delete this entry'}</button>
    <p class="lede small">Changes go straight to the James and Rachel tabs. The old values are copied to the _Log tab first, so nothing is lost.</p>
  </div>`;
}

function pourSection(item) {
  const mp = menuPour(item);
  const cur = state.pour ?? mp.oz;
  const other = state.pour != null && !POUR_CHOICES.some(c => c.oz === state.pour);
  const note = state.pour != null ? `${fmtOz(state.pour)} poured.`
    : mp.source === 'menu' ? `From the menu: ${fmtOz(mp.oz)}.`
    : mp.source === 'assumed' ? `Assuming ${mp.why.replace(/, assumed.*$/, '')}: ${fmtOz(mp.oz)}. Tap a size if yours was different.`
    : 'The menu doesn’t give a size. Pick one so the standard drinks add up.';
  const needAbv = menuAbv(item) == null;
  return `<section class="stack-sm" aria-label="Pour">
    <span class="label">Pour</span>
    <div class="chips" role="group" aria-label="Pour size">${POUR_CHOICES.map(c =>
      `<button type="button" class="chip" data-action="pour" data-val="${c.oz}" aria-pressed="${cur === c.oz}">${esc(c.label)}</button>`).join('')}</div>
    <p class="note${mp.source === 'unknown' && state.pour == null ? ' warn' : ''}">${esc(note)}</p>
    <div class="two">
      <label class="field"><span>Other size (oz)</span><input id="pour-oz" type="number" inputmode="decimal" step="0.1" min="1" max="40" value="${other ? esc(state.pour) : ''}"></label>
      ${needAbv ? `<label class="field"><span>ABV % (not on the menu)</span><input id="abv" type="number" inputmode="decimal" step="0.1" min="0" max="20" value="${esc(state.abv)}"></label>` : `<p class="note">ABV ${esc(menuAbv(item))}% from the menu.</p>`}
    </div>
  </section>`;
}

function viewLog(dv) {
  const who = state.who || 'Both';
  const sel = selectedListing();
  const label = state.manual ? 'Log it' : sel ? `Log ${sel.name}` : 'Pick a beer';
  return `<div class="pad stack">
    ${tonightCard(dv,true)}
    <section class="stack-sm"><span class="label">Who’s drinking</span>${whoToggle('who', who, [...drinkers(), 'Both'])}</section>
    ${state.manual ? `
      <section class="stack-sm">
        <span class="label">Not on the menu</span>
        <label class="field"><span>Brewery</span><input id="m-brewery" value="${esc(state.manualBrewery)}" autocomplete="off"></label>
        <label class="field"><span>Beer</span><input id="m-name" value="${esc(state.manualName)}" autocomplete="off"></label>
        <button type="button" class="linkish" data-action="menu">Back to the menu</button>
      </section>` : `
      <section class="stack-sm">
        <div class="label-row"><label class="label" for="q">Search the menu</label>
          <button type="button" class="pill" data-action="pickme"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h4l8 10h4M4 17h4l2.5-3M14 7h6M17 4l3 3-3 3M17 14l3 3-3 3"/></svg>${state.pick ? 'Pick again' : 'Pick for me'}</button></div>
        ${state.pick ? `<p class="note">Picked for ${esc(state.pick.forWho)}: ${esc(state.pick.reason)}.${state.pick.saving?.length ? ` Saving for their day: ${esc(state.pick.saving.join(', '))}.` : ''}</p>` : ''}
        <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="q" type="search" placeholder="Beer, brewery or style" value="${esc(state.q)}" autocomplete="off" enterkeyhint="search"></div>
      </section>
      <section id="results" class="stack-sm" aria-label="Menu matches">${searchResults(dv)}</section>`}
    ${(state.manual || sel) ? targetsOf(who).map(d => ratingPicker(`${d}’s rating`, 'rate', d, state.rate[d] || '')).join('') : ''}
    ${(state.manual || sel) ? pourSection(state.manual ? null : sel) : ''}
     ${who === 'Both' && (sel || state.manual) ? `<label class="field"><span>${esc(drinkers()[1])}’s pour if different (oz)</span><input id="second" type="number" min="1" max="40" step="0.1" placeholder="Same as ${esc(drinkers()[0])}" value="${esc(state.second)}"></label>` : ''}
    <label class="date-row"><span>Date</span><input id="date" type="date" value="${esc(state.date)}" max="${today()}"></label>
  </div>
  <div class="cta"><button type="button" class="primary" data-action="log" ${state.manual || sel ? '' : 'disabled'}>${esc(label)}${who === 'Both' ? ' for both' : ` for ${esc(who)}`}</button></div>`;
}

function notTriedRows(dv) {
  const d = state.data;
  const w = state.ntWho;
  const has = (dr, m) => dv.tried[dr].has(m.key);
  const [a, b] = drinkers();
  const keep = (m) => w === 'All' ? true : w === 'Both' ? !has(a, m) && !has(b, m)
    : w === 'Either' ? !has(a, m) || !has(b, m)
    : !has(w, m);
  let items = applyFilters(d.menu.filter(keep), menuFacets(menuCtx()), state.mf);
  if (!items.length) return activeCount(state.mf) ? '<p class="empty">Nothing matches these filters.</p>' : '<p class="empty">Nothing left here. Nice work.</p>';
  const groups = new Map();
  const sorted = state.mSort !== 'menu';
  if (sorted) {
    const n = (v) => { const x = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(x) ? x : null; };
    const by = {
      'abv-desc': (a, b) => (n(b.abv) ?? -1) - (n(a.abv) ?? -1),
      'abv-asc': (a, b) => (n(a.abv) ?? 99) - (n(b.abv) ?? 99),
      'price-asc': (a, b) => (n(a.price) ?? 999) - (n(b.price) ?? 999),
      'name': (a, b) => `${a.brewery} ${a.name}`.localeCompare(`${b.brewery} ${b.name}`)
    }[state.mSort];
    groups.set(SORTS.menu.find(x => x[0] === state.mSort)?.[1] ?? '', items.slice().sort(by));
  } else for (const m of items) {
    const g = m.section === 'Draught' || m.section === 'Bottles & Cans' ? `${m.section}: ${flavorFamily(m) || 'Other'}` : m.section;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(m);
  }
  const cell = (dr, m) => {
    const t = dv.tried[dr].get(m.key);
    return `<span class="who-cell ${t ? 'had' : ''}">${t ? `${initial(dr)} ✓ ${esc(fmtDate(t.date))}` : `${initial(dr)} –`}</span>`;
  };
  return `<p class="count">${items.length} beer${items.length === 1 ? '' : 's'}</p>` + [...groups].map(([g, list]) => `
    <h3 class="group">${esc(g)}</h3>
    <ul class="rows">${list.map(m => `
      <li class="row">
        <div class="row-main">
          <button type="button" class="beer detail-name" data-club="beer" data-v="${esc(club.identity(m))}">${esc(m.name)}</button>${m.isNew ? ' <span class="badge new">NEW</span>' : ''}
          <span class="meta">${esc(m.brewery)}${m.abv ? ` · ${esc(m.abv)}%` : ''}${m.volumeOz ? ` · ${esc(parseFloat(m.volumeOz))} oz` : ''}${m.price ? ` · ${esc(m.price)}` : ''}${sorted ? ` · ${esc(flavorFamily(m) || m.section)}` : ''}</span>
        </div>
        <div class="row-who">${cell(a, m)}${cell(b, m)}</div>
        <button type="button" class="round" data-action="quicklog" data-format="${esc(club.format(m))}" data-key="${esc(m.key)}" aria-label="Log ${esc(m.name)}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
      </li>`).join('')}</ul>`).join('');
}

/* ---------- filters ---------- */
const SORTS = {
  menu: [['menu', 'Menu order'], ['abv-desc', 'Strongest first'], ['abv-asc', 'Lightest first'], ['price-asc', 'Cheapest first'], ['name', 'Brewery A–Z']],
  hist: [['new', 'Newest first'], ['old', 'Oldest first']]
};
function menuCtx() {
  const today = barNight();
  return { specials: new Set(parseSpecials(state.data.menu, today).filter(s => s.end >= today).map(s => s.item.key)) };
}
function menuNotTriedBase(dv) {
  const w = state.ntWho, [a, b] = drinkers();
  const has = (dr, m) => dv.tried[dr].has(m.key);
  return state.data.menu.filter(m => w === 'All' ? true : w === 'Both' ? !has(a, m) && !has(b, m) : w === 'Either' ? !has(a, m) || !has(b, m) : !has(w, m));
}
const itemCache = new WeakMap();
function withItems(rows) {
  return rows.map(h => {
    if (!itemCache.has(h)) itemCache.set(h, { ...h, item: menuItemFor(state.data.menu, h.brewery, h.name) });
    return itemCache.get(h);
  });
}
const fOpenSections = {}; // which filter sections you've opened or closed, kept across redraws
document.addEventListener('toggle', (ev) => { const k = ev.target?.dataset?.f; if (k) fOpenSections[k] = ev.target.open; }, true);

/** One Filters button, a sort, and chips for what's on. The panel opens only when asked. */
function filterBar(scope, items, facets, picked) {
  const n = activeCount(picked);
  const sortKey = scope === 'm' ? 'mSort' : 'hSort';
  const sorts = SORTS[scope === 'm' ? 'menu' : 'hist'];
  const on = facets.flatMap(f => (picked[f.id] || []).map(v => ({ f, v })));
  const open = state.fOpen === scope;
  const opts = open ? facetOptions(items, facets, picked) : [];
  return `<div class="fbar">
    <button type="button" class="pill${n ? ' on' : ''}" data-action="f-open" data-val="${scope}" aria-expanded="${open}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>Filters${n ? ` · ${n}` : ''}</button>
    <label class="sr" for="${scope}-sort">Sort</label>
    <select id="${scope}-sort" class="sort" data-sort="${sortKey}">${sorts.map(([v, l]) => `<option value="${v}" ${state[sortKey] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
  </div>
  ${on.length ? `<div class="chips wrap" aria-label="Filters on">${on.map(({ f, v }) =>
    `<button type="button" class="chip on" data-action="f-toggle" data-key="${scope}|${f.id}" data-val="${esc(v)}" aria-label="Remove ${esc(f.label)} ${esc(v)}">${esc(v)} ×</button>`).join('')}
    <button type="button" class="linkish" data-action="f-clear" data-val="${scope}">Clear all</button></div>` : ''}
  ${open ? `<div class="fpanel">
    ${opts.map((f, i) => `<details data-f="${scope}|${f.id}" ${(fOpenSections[`${scope}|${f.id}`] ?? (picked[f.id]?.length > 0 || i < 1)) ? 'open' : ''}>
      <summary>${esc(f.label)}${picked[f.id]?.length ? ` <span class="fcount">${picked[f.id].length}</span>` : ''}</summary>
      <div class="chips wrap${f.many ? ' tall' : ''}">${f.values.map(o => `<button type="button" class="chip" data-action="f-toggle" data-key="${scope}|${f.id}" data-val="${esc(o.value)}" aria-pressed="${!!picked[f.id]?.includes(o.value)}" ${o.count ? '' : 'disabled'}>${esc(o.value)} <span class="n">${o.count}</span></button>`).join('')}</div>
    </details>`).join('')}
    <button type="button" class="primary" data-action="f-open" data-val="${scope}">Show results</button>
  </div>` : ''}`;
}

/** Saved filters from an older version can name values that no longer exist; tidy them once per load. */
let filtersCleaned = false;
function cleanSavedFilters(dv) {
  if (filtersCleaned || !state.data) return;
  filtersCleaned = true;
  state.mf = cleanPicked(state.data.menu, menuFacets(menuCtx()), state.mf); store.set('mf', state.mf);
  const all = drinkers().flatMap(dr => withItems(dv.history[dr]));
  state.hf = cleanPicked(all, historyFacets(), state.hf); store.set('hf', state.hf);
}

function viewNotTried(dv) {
  cleanSavedFilters(dv);
  const reviewN = dv.review.length;
  return `<div class="pad stack">
    <div class="title-row"><h2>Beer menu</h2><span class="kicker">Current selection</span></div>
    ${reviewN ? `<button type="button" class="notice" data-action="go" data-val="review">${reviewN} name${reviewN > 1 ? 's' : ''} from your history need${reviewN > 1 ? '' : 's'} a quick check →</button>` : ''}
    <section class="stack-sm"><span class="label">Show all or new to</span>${whoToggle('ntWho', state.ntWho, ['All', 'Both', 'Either', ...drinkers()])}</section>
    ${filterBar('m', menuNotTriedBase(dv), menuFacets(menuCtx()), state.mf)}
    <div id="nt-list">${notTriedRows(dv)}</div>
  </div>`;
}

function historyRows(dv) {
  const q = normalize(state.histQ);
  const want = state.histWho === 'Both' ? drinkers() : [state.histWho];
  const byKey = new Map();
  const hFacets = historyFacets();
  for (const dr of want) {
    for (const h of applyFilters(withItems(dv.history[dr]), hFacets, state.hf)) {
      const base = JSON.stringify([h.date, normalize(h.brewery), normalize(h.name), h.pour ?? '',h.abv ?? '', h.pending ? h.id : 'saved']);
      let k=base, occurrence=0;
      while (byKey.get(k)?.who.includes(dr)) k=base+'#'+(++occurrence);
      const ref = { drinker: dr, row: h.row, date: h.date, brewery: h.brewery, name: h.name, rating: h.rating || '', pour: h.pour ?? '', abv: h.abv ?? '', pending: !!h.pending, id: h.id };
      if (!byKey.has(k)) byKey.set(k, { ...h, who: [dr], refs: [ref], order: h.row ?? 1e9 });
      else { byKey.get(k).who.push(dr); byKey.get(k).refs.push(ref); }
    }
  }
  let rows = [...byKey.values()];
  if (q) rows = rows.filter(r => normalize(`${r.brewery} ${r.name}`).includes(q));
  rows.sort((x, y) => y.date.localeCompare(x.date) || y.order - x.order);
  if (state.hSort === 'old') rows.reverse();
  const total = rows.length;
  rows = rows.slice(0, state.histLimit);
  if (!rows.length) return '<p class="empty">No matches.</p>';
  let last = null;
  state.histRefs = rows.map(r => r.refs);
  let html = `<p class="count">${total} entr${total === 1 ? 'y' : 'ies'}</p><ul class="rows">`;
  for (const [ri, r] of rows.entries()) {
    if (!r.date && last!=='') {html+='</ul><h3 class="group">Date missing · tap to correct</h3><ul class="rows">';last='';}
    if (r.date !== last) { html += `</ul><h3 class="group"><button type="button" class="linkish day-link" data-action="open-day" data-val="${esc(r.date)}">${esc(fmtDate(r.date, true))} ›</button></h3><ul class="rows">`; last = r.date; }
    const both = r.who.length > 1;
    html += `<li><button type="button" class="row row-btn" data-action="edit-open" data-val="${ri}" aria-label="Fix or delete ${esc(r.brewery)} ${esc(r.name)}">
      <span class="avatar ${both ? 'both' : r.who[0] === drinkers()[0] ? 'a' : 'b'}" aria-label="${esc(r.who.join(' and '))}">${both ? 'J+R' : initial(r.who[0])}</span>
      <div class="row-main"><span class="beer">${esc(r.name)}</span><span class="meta">${esc(r.brewery)}${r.pour ? ' · '+esc(r.pour)+' oz' : ''}${r.abv !== '' && r.abv != null ? ' · '+esc(r.abv)+'%' : ''}${r.held ? ' · Details pending' : ''}</span></div>
      ${ratingsCell(r.refs)}
      ${r.pending ? '<span class="badge warn">Waiting to sync</span>' : '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>'}
    </button><button class="linkish details-link" data-club="beer" data-v="${esc(club.identity(r))}">Beer details ↗</button></li>`;
  }
  html += '</ul>';
  if (total > rows.length) html += `<button type="button" class="secondary" data-action="more">Show more</button>`;
  return html;
}

function viewHistory(dv) {
  cleanSavedFilters(dv);
  const failed = state.failed.length ? `<div class="notice bad">
      <strong>${state.failed.length} entr${state.failed.length > 1 ? 'ies' : 'y'} to review</strong>
      ${state.failed.map((f, i) => `<div class="failed-row">${esc(f.date)} · ${esc(f.brewery)} ${esc(f.name)} (${esc(f.who)}): ${esc(f.reason)}
        ${f.recorded?'':`<button type="button" class="linkish" data-action="fix-failed" data-val="${i}">Edit</button> <button class="linkish" data-action="retry-failed" data-val="${i}">Retry</button>`} <button class="linkish" data-action="dismiss-failed"  data-val="${i}">${f.recorded?'Dismiss notice':'Discard'}</button></div>`).join('')}
    </div>` : '';
  return `<div class="pad stack">
    <div class="title-row"><h2>History</h2><span class="kicker">Since May 2021</span></div>
    ${failed}
    <button type="button" class="linkcard" data-action="go" data-val="repeats">
      <span class="lc-text"><span class="lc-title">Repeats: ${drinkers().map(dr => `${esc(dr)} ${dv.repeats[dr].length}`).join(' · ')}</span>
        <span class="lc-sub">${(() => { const n = drinkers().reduce((t, dr) => t + dv.maybeRepeats[dr].length, 0);
          return n ? `${n} possible repeat${n > 1 ? 's' : ''} spelled differently need a quick check.` : 'Beers that count once toward the club. Check or split them.'; })()}</span></span>
      <span class="lc-go">View<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></span>
    </button>
    <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      <label class="sr" for="hq">Search history</label><input id="hq" type="search" placeholder="Search beer or brewery" value="${esc(state.histQ)}" autocomplete="off"></div>
    ${whoToggle('histWho', state.histWho, ['Both', ...drinkers()])}
    ${filterBar('h', (state.histWho === 'Both' ? drinkers() : [state.histWho]).flatMap(dr => withItems(dv.history[dr])), historyFacets(), state.hf)}
    <div id="hist-list">${historyRows(dv)}</div>
  </div>`;
}

function viewRepeats(dv) {
  return `<div class="pad stack">
    <div class="title-row"><h2>Repeats</h2><button type="button" class="linkish" data-action="go" data-val="history">Done</button></div>
    <p class="lede">Each group counts as one beer toward the Centennial Club. Rows joined by a “same beer” answer can be split again; rows with matching names are true repeats. Nothing in James or Rachel’s tab changes.</p>
    ${drinkers().map(dr => {
      const groups = dv.repeats[dr];
      const maybe = dv.maybeRepeats[dr];
      return `<h3 class="group">${esc(dr)} · ${groups.length} repeat${groups.length === 1 ? '' : 's'}</h3>
      ${maybe.length ? `<p class="lede">Maybe the same beer, spelled differently. Each one counts separately until you say they're the same.</p>
        ${maybe.map((p, i) => `<div class="card">
          <div class="pair"><span class="beer">${esc(p.earlier.brewery)} ${esc(p.earlier.name)}</span><span class="meta">${esc(fmtDate(p.earlier.date))}</span></div>
          <div class="pair"><span class="beer">${esc(p.later.brewery)} ${esc(p.later.name)}</span><span class="meta">${esc(fmtDate(p.later.date))}</span></div>
          <div class="two"><button type="button" class="primary" data-action="rep-same" data-key="${esc(dr)}" data-val="${i}">Same beer</button>
            <button type="button" class="secondary" data-action="rep-diff" data-key="${esc(dr)}" data-val="${i}">Different</button></div>
        </div>`).join('')}` : ''}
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
    <img class="mark big" src="icons/mark.svg" alt="" width="80" height="80">
    <h2>Sign in to load your beers</h2>
    <p class="lede">Only James and Rachel’s Google accounts can open the log.</p>
    <div id="gsi-btn"></div>
    ${state.error ? `<p class="notice bad">${esc(state.error)}</p>` : ''}
  </div>`;
}

/* ---------- render ---------- */
function home(dv) {
  const cards = drinkers().map(dr => {
    const fresh = new Set(state.data.menu.filter(m=>!dv.tried[dr].has(m.key)).map(club.identity)).size;
    const likes = new Map();
    for (const h of withItems(dv.history[dr])) {
      if (!h.item || !['love','like'].includes(h.rating)) continue;
      const style = flavorFamily(h.item);
      if (style) likes.set(style,(likes.get(style)||0)+1);
    }
    const favorite = [...likes].sort((a,b)=>b[1]-a[1])[0]?.[0];
    return `<article class="member"><h3>${esc(dr)}</h3><strong>${dv.counts[dr]}</strong> unique beers
      <p>${fresh} new to you</p><span class="meta">Most liked style</span><p>${esc(favorite || 'No rated matches yet')}</p>
      <button class="linkish" data-action="fresh" data-val="${esc(dr)}">Browse beers →</button></article>`;
  }).join('');
  return `<div class="pad stack home-board">
    ${tonightCard(dv)}
    <button class="primary" data-action="go" data-val="log">＋ Log a beer</button>
    <h2>Your progress</h2>${tierStrip(dv)}<div class="members">${cards}</div>
    ${state.failed.length || state.extras.length || state.outbox.length ? '<button class="notice" data-action="go" data-val="more">Review pending saves →</button>' : ''}
    ${specialsBlock(dv)}</div>`;
}
function moreView(dv) {
  const {outbox,extras,failed}=state;
  const pending=outbox.length+extras.length+failed.length;
  const details=extras.map(x=>{
    const names=targetsOf(x.who).map(dr=>{
      const matches=state.data.history[dr].filter(h=>sameBeer(h,x));
      return dr+' · '+(!matches.length?'No matching beer on this date':matches.length>1?'Multiple servings. Check History.':'Check saved pour and ABV');
    });
    return `<li>${esc(x.name)} · ${esc(x.date)} · ${esc(x.pour||'—')} oz · ${esc(x.abv??'—')}%<br>${esc(names.join(' / '))}</li>`;
  }).join('');
  return `<div class="pad stack"><section class="member stack-sm sync-card">
    <div class="title-row"><h2>Sync</h2><button class="secondary" data-action="sync" ${state.syncing?'disabled':''}>${state.syncing?'Refreshing…':'Sync now'}</button></div>
    <span role="status"><span id="sync-summary">${esc(statusText().text)}</span> · ${esc(state.data.user?.drinker)} · Backend v${Number(state.data.version)||'?'}</span>
    ${state.error?`<p class="note warn">${esc(state.error)}</p>`:''}
    ${pending?`<div class="notice">${outbox.length} waiting · ${failed.length} need review · ${extras.length} pending details
      <ul>${outbox.map(x=>`<li>${esc(x.who)} · ${esc(x.date)} · ${esc(x.name)}</li>`).join('')}${details}</ul>
      ${extras.length?'<p>Only one matching serving can receive missing details automatically. Your device keeps anything unresolved.</p>':''}
      <button class="linkish" data-action="go" data-val="history">Review History</button></div>`:noteReady()}
    <details><summary>Device & recovery</summary>
    <p class="note">Last workbook refresh · ${state.lastSync?esc(new Date(state.lastSync).toLocaleString()):'Never'}</p>
    <button class="linkish" data-action="export">Download device backup</button>
    <button class="linkish" data-action="signout">Sign out</button></details>
    </section><div id="more-links"></div></div>`;
}
function noteReady(){return '<span class="note">No entries waiting on this device</span>';}

club.connect({openEdit,state,derived,render,api,toast,scheduleSync,barNight,esc,fmtDate});
function render() {
  if(!state.pickedDate)state.date=barNight();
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
  const view = ['home','more','log', 'nottried', 'history', 'review', 'repeats', 'tonight', 'edit'].includes(state.view) ? state.view : 'log';
  if (view === 'edit' && !state.edit) { state.view = 'history'; return render(); }
  document.querySelectorAll('#nav a').forEach(a => a.setAttribute('aria-current', a.dataset.val === (view === 'review' ? 'nottried' : view === 'repeats' || view === 'edit' ? 'history' : view === 'tonight' ? (state.day?'history':'home') : view) ? 'page' : 'false'));
  const active = document.activeElement?.id;
  main.innerHTML = view === 'home' ? home(dv) : view === 'more' ? moreView(dv) : view === 'log' ? viewLog(dv) : view === 'nottried' ? viewNotTried(dv) : view === 'history' ? viewHistory(dv) : view === 'repeats' ? viewRepeats(dv) : view === 'tonight' ? viewDay(dv) : view === 'edit' ? viewEdit() : viewReview(dv);
  club.decorate(main,view,dv);
  if (storageError) main.insertAdjacentHTML('afterbegin','<div class="notice bad" role="alert">Storage unavailable or changed in another tab. New logs are blocked. Keep this tab open and export your queue from More.</div>');
  if (active === 'q' || active === 'hq') { const el = $('#' + active); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
}

/* ---------- events ---------- */
document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const { action, key, val } = btn.dataset;
  switch (action) {
    case 'export': {
      const link=document.createElement('a');
      const snapshot={outbox:state.outbox,extras:state.extras,failed:state.failed,original:store.get('backupV17',null)};
      link.href=URL.createObjectURL(new Blob([JSON.stringify(snapshot)],{type:'application/json'}));
      link.download='centennial-device-'+today()+'.json'; link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000); break;
    }
    case 'fresh': state.ntWho=val; state.mf={}; state.view='nottried'; window.scrollTo(0,0); render(); break;
    case 'set':
      state[key] = val;
      if (key === 'who') { store.set('who', val); }
      render(); break;
    case 'go':
      club.close();
      ev.preventDefault();
      state.view = val; store.set('view', val); window.scrollTo(0, 0); render(); break;
    case 'f-open': state.fOpen = state.fOpen === val ? null : val; render(); break;
    case 'f-clear': { const k = val === 'm' ? 'mf' : 'hf'; state[k] = {}; store.set(k, {}); render(); break; }
    case 'f-toggle': {
      const [scope, fid] = key.split('|'); const k = scope === 'm' ? 'mf' : 'hf';
      const cur = new Set(state[k][fid] || []); cur.has(val) ? cur.delete(val) : cur.add(val);
      state[k] = { ...state[k], [fid]: [...cur] }; store.set(k, state[k]); state.histLimit = 120; render(); break; }
    case 'pour': { const oz = Number(val); state.pour = state.pour === oz ? null : oz; render(); break; }
    case 'night-log':
      state.date=barNight();state.pickedDate=false;state.view='log';store.set('view','log');window.scrollTo(0,0);render();break;
    case 'night-edit':
      state.histRefs=state.nightRefs;openEdit(Number(val));state.fromNight=true;break;
    case 'open-day': club.close(); state.day = val || null; state.view = 'tonight'; store.set('view', 'tonight'); window.scrollTo(0, 0); render(); break;
    case 'pick':
      state.rate={}; state.second='';
      state.selectedKey = state.selectedKey === key && state.format===btn.dataset.format ? null : key; state.format=btn.dataset.format; state.pour = null; state.abv = ''; render(); break;
    case 'quicklog': club.prepareLog(); club.close();
      state.rate={}; state.pour=null; state.second=state.abv='';
      state.format=btn.dataset.format; state.selectedKey = key; state.q = state.data.menu.find(m => m.key === key)?.name ?? '';
      state.view = 'log'; store.set('view', 'log'); state.manual = false; window.scrollTo(0, 0); render(); break;
    case 'log': logSelected(); break;
    case 'undo': undoLast(); break;
    case 'manual': state.rate={}; state.second=state.abv=''; state.pour=null; state.manual = true; state.selectedKey = null; render(); $('#m-brewery')?.focus(); break;
    case 'menu': state.manual = false; render(); break;
    case 'more': state.histLimit += 200; render(); break;
    case 'alias': decideAlias(Number(val), btn.dataset.verdict); break;
    case 'unmerge': unmerge(key, Number(val), Number(btn.dataset.entry)); break;
    case 'rep-same': decideRepeat(key, Number(val), 'same'); break;
    case 'rep-diff': decideRepeat(key, Number(val), 'different'); break;
    case 'pickme': club.recommend(); break;
    case 'special':
      state.format=btn.dataset.format; state.selectedKey = key; state.q = state.data.menu.find(m => m.key === key)?.name ?? '';
      state.manual = false; render(); $('#results')?.scrollIntoView({ block: 'nearest' }); break;
    case 'edit-open': openEdit(Number(val)); break;
    case 'rate': state.rate[key] = val; render(); break;
    case 'erate': { const r = state.edit?.refs.find(x => x.drinker === key); if (r) r.newRating = val; render(); break; }
    case 'edit-toggle': {
      const r = state.edit.refs.find(x => x.drinker === key); if (r) r.on = !r.on; state.editConfirm = false; render(); break; }
    case 'edit-save': saveEdit(); break;
    case 'edit-delete': deleteEdit(); break;
    case 'edit-cancel': state.edit = null; state.editConfirm = false; state.view = state.fromNight?'tonight':'history'; render(); break;
    case 'fix-failed': {
      const f = state.failed[Number(val)];
      const brewery = prompt('Brewery', f.brewery)?.trim();
      if (!brewery) break;
      const name = prompt('Beer', f.name)?.trim();
      if (!name) break;
      const date = prompt('Date (YYYY-MM-DD)',f.date);
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date>today()) return toast('Check the date');
      Object.assign(f,{brewery,name,date,menuKey:''}); persist(); render(); break;
    }
    case 'retry-failed':
    case 'dismiss-failed': {
      if(action==='retry-failed'&&state.failed[Number(val)]?.recorded)return;
      if (action==='dismiss-failed' && !confirm(state.failed[Number(val)]?.recorded?'Dismiss this notice? The recorded beer will stay in History.':'Discard this unsaved entry?')) break;
      const [f]=state.failed.splice(Number(val),1);
      if (action==='retry-failed') state.outbox.push(f);
      if (!persist()) { if(action==='retry-failed') state.outbox.pop(); state.failed.splice(Number(val),0,f); }
      else scheduleSync();
      render(); break;
    }
    case 'sync':
      if(!tokenFresh()||state.error||state.failed.length||state.extras.length){club.close();state.view='more';render();window.scrollTo(0,0);}
      scheduleSync(0); break;
    case 'signout': signOut(); render(); break;
  }
});

document.addEventListener('change', (ev) => {
  const t=ev.target;
  if(t.id==='date'){state.date=t.value;state.pickedDate=true;}
  if(t.id==='e-date' && state.edit)state.edit.date=t.value;
  const k = ev.target.dataset?.sort;
  if (k) { state[k] = ev.target.value; store.set(k, state[k]); render(); }
});

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.id === 'm-name') state.manualName = t.value;
  if (t.id === 'm-brewery') state.manualBrewery = t.value;
  if (t.id === 'second') state.second = t.value;
  if (t.id === 'q') { state.second=state.abv=''; state.rate={}; state.pour=null; state.q = t.value; state.selectedKey = null; const dv = derived(); $('#results').innerHTML = searchResults(dv); const b = $('.cta .primary'); if (b) { b.disabled = true; b.textContent = `Pick a beer${(state.who || 'Both') === 'Both' ? ' for both' : ` for ${state.who}`}`; } }
  if (t.id === 'hq') { state.histQ = t.value; $('#hist-list').innerHTML = historyRows(derived()); }
  if (t.id === 'date') { state.date = t.value; state.pickedDate=true; }
  if (t.id === 'pour-oz') { const n = parseFloat(t.value); state.pour = Number.isFinite(n) && n > 0 ? n : null; }
  if (t.id === 'abv') state.abv = t.value;
  if (t.id === 'day-pick' && t.value) { state.day = t.value===barNight()?null:t.value; render(); }
  if (state.edit && t.id === 'e-pour') state.edit.pour = t.value;
  if (state.edit && t.id === 'e-abv') state.edit.abv = t.value;
  if (state.edit && t.id === 'e-date') state.edit.date = t.value;
  if (state.edit && t.id === 'e-brewery') state.edit.brewery = t.value;
  if (state.edit && t.id === 'e-name') state.edit.name = t.value;
});

window.addEventListener('storage',event=>{
  if(event.key!=='mbl.queueV18'||state.syncing||storageError)return;
  const remote=store.get('queueV18',null);
  if(!remote||!['outbox','failed','extras'].every(k=>Array.isArray(remote[k])))return;
  if(JSON.stringify(remote)===queueVersion)return;
  queueVersion=JSON.stringify(remote);
  state.outbox=remote.outbox;state.extras=remote.extras;state.failed=remote.failed;memo.key=null;
  if(state.undo&&!remote.outbox.some(x=>state.undo.ids.includes(x.id)))state.undo=null;
  if(document.visibilityState==='visible')scheduleSync(UNDO_MS+250);
});
window.addEventListener('online', () => scheduleSync(0));
window.addEventListener('offline', render);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(500, true); });
onAuthChange((u) => { if (u) { state.error = null; scheduleSync(0); } render(); });
setInterval(()=>{
  if(state.syncing)return;
  const s=statusText();
  $('#status-text').textContent=s.text;
  $('#status').className='status '+s.cls;
  const inline=$('#sync-summary');
  if(inline)inline.textContent=s.text;
  if(!tokenFresh()&&state.data&&$('#signin-banner').hidden){
    $('#signin-banner').hidden=false;
    renderSignInButton($('#banner-btn')).catch(()=>{});
  }
},30000);

/* ---------- start ---------- */
if ('serviceWorker' in navigator) {
  // when a new version takes over, reload once so the new code runs
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded && !state.manual && !state.edit && !state.selectedKey && !storageError) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(reg => document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update?.().catch(() => {}); }))
    .catch(() => {});
}
render();
if (tokenFresh()) scheduleSync(0);
else if (state.data) promptSilently();
