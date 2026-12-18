/**
 * McNellie's Beer Log: Apps Script backend.
 *
 * A thin data layer over the "McNellies Challenge" spreadsheet. The front end talks
 * to it through one HTTPS endpoint, so it can be replaced by a SQLite-backed API that
 * implements the same three actions (bootstrap, log, alias) without touching the UI.
 *
 * Bind this script to the McNellies Challenge spreadsheet (Extensions > Apps Script).
 *
 * Script properties (Project Settings > Script properties):
 *   CLIENT_ID          OAuth web client ID from Google Cloud, e.g. 1234-abc.apps.googleusercontent.com
 *   ALLOWED_USERS      email=Drinker pairs, comma separated: you@gmail.com=James,her@gmail.com=Rachel
 *   MENU_SPREADSHEET_ID  ID of the current month's menu spreadsheet
 *   MENU_TAB           Optional. Tab name in the menu spreadsheet. Default "Beer Menu"
 */

const DRINKERS = ['James', 'Rachel'];
const LOG_TAB = '_Log';
const ALIAS_TAB = 'Aliases';
const LOG_HEADERS = ['Entry ID', 'Logged At', 'Drinker', 'Date', 'Brewery', 'Name', 'Menu Key', 'Logged By', 'Action', 'Rows', 'Previous'];
const ALIAS_HEADERS = ['History Brewery', 'History Name', 'Menu Key', 'Verdict', 'Decided By', 'Decided At'];
const EXCLUDED_MENU_SECTIONS = ['beer mixes', 'non-alcoholics']; // v4: non-alcoholic items aren't part of the club
const MAX_ENTRIES_PER_CALL = 50;
const API_VERSION = 6;
/** Ratings live in column D of each drinker's tab. Blank means neutral. */
const RATING_WORDS = { neutral: 'Neutral', love: 'Love', like: 'Like', dislike: 'Dislike', hate: 'Hate' };
const RATING_HEADER = 'Rating';
// v4: what was poured, when the menu doesn't say or you had a different size (columns E and F).
const POUR_HEADER = 'Pour (oz)';
const ABV_HEADER = 'ABV %';

/* ------------------------------------------------------------------ */
/* HTTP entry points                                                   */
/* ------------------------------------------------------------------ */

/** Health check. Returns no data, so it is safe to open in a browser. */
function doGet() {
  return json_({ ok: true, service: 'mcnellies-beer-log', version: API_VERSION });
}

/**
 * All data calls. The client sends a text/plain POST body (a "simple" request,
 * so the browser skips the CORS preflight that Apps Script can't answer):
 *   { "action": "bootstrap" | "log" | "alias" | "edit" | "delete" (ratings: v3), "idToken": "<Google ID token>", ... }
 */
function doPost(e) {
  try {
    const req = parseBody_(e);
    const user = verifyIdToken_(req.idToken);
    switch (req.action) {
      case 'bootstrap':
        return json_(Object.assign({ ok: true, version: API_VERSION, user: user }, bootstrap_()));
      case 'club': return json_(Object.assign({ok:true},clubWrite_(req,user)));
      case 'log':
        return json_(Object.assign({ ok: true }, logEntries_(req.entries, user)));
      case 'alias':
        return json_(Object.assign({ ok: true }, saveAlias_(req.alias, user)));
      case 'edit':
      case 'delete':
        return json_(Object.assign({ ok: true }, changeRows_(req.changes, user, req.action)));
      default:
        throw apiError_('bad_request', 'Unknown action: ' + req.action);
    }
  } catch (err) {
    if (!err.code) console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: err.code || 'server_error', message: String(err.message || err) });
  }
}

/* ------------------------------------------------------------------ */
/* One-time setup: run from the editor                                 */
/* ------------------------------------------------------------------ */

/**
 * Creates the Aliases and _Log tabs, checks the script properties and the menu
 * spreadsheet, and triggers the authorization prompt. Safe to run more than once.
 */
function setup() {
  const ss = SpreadsheetApp.getActive();
  DRINKERS.forEach(function (d) {
    if (!ss.getSheetByName(d)) throw new Error('Missing tab "' + d + '" in ' + ss.getName());
  });
  ensureTab_(ss, ALIAS_TAB, ALIAS_HEADERS, false);
  ensureLog_(ss);

  const clientId = prop_('CLIENT_ID', true);
  const users = allowedUsers_();
  const menu = readMenu_();
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo', { muteHttpExceptions: true }); // asks for the external-request scope now

  console.log('Spreadsheet: ' + ss.getName() + ' (time zone ' + ss.getSpreadsheetTimeZone() + ')');
  console.log('CLIENT_ID: ' + clientId);
  console.log('Allowed users: ' + Object.keys(users).map(function (k) { return k + ' as ' + users[k]; }).join(', '));
  console.log('Menu beers loaded: ' + menu.length);
  DRINKERS.forEach(function (d) { console.log(d + ' history rows: ' + readHistory_(ss, d).length); });
  console.log('Setup OK');
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** Everything the app needs on launch, in one round trip. */
function bootstrap_() {
  const ss = SpreadsheetApp.getActive();
  const history = {};
  DRINKERS.forEach(function (d) { history[d] = readHistory_(ss, d); });
  const club=clubData_(ss), aliases=readAliases_(ss);
  const latest=Object.keys(club.menus).sort().pop();
  try {dailyClub_(ss,club,history,aliases);} catch(e){club.warning='Automatic backup failed. Try a manual backup.';}
  return {
    club:club, drinkers: DRINKERS,
    history: history,
    menu: latest ? club.menus[latest] : readMenu_(),
    aliases: aliases,
    serverTime: new Date().toISOString()
  };
}

/**
 * Appends entries to the James and/or Rachel tabs. Each entry carries a client-made
 * ID; an ID already in _Log is skipped, so the offline queue can retry safely.
 */
function logEntries_(entries, user) {
  if (!Array.isArray(entries) || entries.length === 0) throw apiError_('bad_request', 'No entries');
  if (entries.length > MAX_ENTRIES_PER_CALL) throw apiError_('bad_request', 'Too many entries in one call');
  const clean = entries.map(validateEntry_); // validate all before writing any

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw apiError_('busy', 'Another save is in progress, try again');
  try {
    const ss = SpreadsheetApp.getActive();
    const log = ensureLog_(ss);
    const logged=log.getDataRange().getValues().slice(1);
    const seen = new Map(logged.map(row=>[String(row[0]),row]));
    const tz = ss.getSpreadsheetTimeZone(); // may differ from the script's time zone
    const results = [];
    clean.forEach(function (en) {
      if (seen.has(en.id)) {
        const prior=seen.get(en.id);
        if(prior[2]!==en.who || isoDate_(prior[3],tz)!==en.date ||
           stripQuote_(prior[4])!==en.brewery || stripQuote_(prior[5])!==en.name)
          throw apiError_('conflict','Already saved with other details. Check History.');
        const refs=String(prior[9]).split(',');
        const verified=refs.map(ref=>{
          const [dr,num]=ref.split(':'),row=Number(num);
          if(!DRINKERS.includes(dr)||!Number.isInteger(row)||row<2)throw apiError_('conflict','Check original log reference');
          const sh=ss.getSheetByName(dr),v=sh.getRange(row,1,1,3).getValues()[0];
          if(stripQuote_(v[1])!==en.brewery || stripQuote_(v[2])!==en.name || isoDate_(v[0],tz)!==en.date)
            throw apiError_('conflict','Previously logged entry changed. Check History before retrying.');
          return {drinker:dr,row:row};
        });
        results.push({ id: en.id, status: 'duplicate', rows:verified }); return;
      }
      const day = Utilities.parseDate(en.date, tz, 'yyyy-MM-dd'); // midnight in the sheet's zone
      const targets = en.who === 'Both' ? DRINKERS : [en.who];
      targets.forEach(function (d) { ensureExtraColumns_(ss.getSheetByName(d)); });
      const rows = targets.map(function (d) {
        const sh = ss.getSheetByName(d);
        const r = sh.getLastRow() + 1;
        sh.getRange(r, 1, 1, 6).setValues([[daySerial_(en.date), safeText_(en.brewery), safeText_(en.name), ratingWord_(en.ratings[d]), en.pour, en.abv]]);
        sh.getRange(r, 1).setNumberFormat('M/d/yyyy');
        const out = { drinker: d, row: r };
        if (!confirmDate_(sh, r, en.date, tz)) out.warning = 'date_not_saved';
        return out;
      });
      log.appendRow([en.id, new Date(), en.who, day, safeText_(en.brewery), safeText_(en.name), en.menuKey, user.email,
        'add', rows.map(function (x) { return x.drinker + ':' + x.row; }).join(','), '']);
      seen.set(en.id,[en.id,null,en.who,en.date,en.brewery,en.name,null,null,"add",rows.map(x=>x.drinker+":"+x.row).join(",")]);
      results.push({ id: en.id, status: 'saved', rows: rows });
    });
    SpreadsheetApp.flush();
    return { results: results };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Records a match-review decision: is a history name the same beer as a menu item?
 * Upserts on (history brewery, history name, menu key).
 */
function saveAlias_(alias, user) {
  if (!alias) throw apiError_('bad_request', 'Missing alias');
  const hb = requireText_(alias.historyBrewery, 'historyBrewery', 120);
  const hn = requireText_(alias.historyName, 'historyName', 160);
  const mk = requireText_(alias.menuKey, 'menuKey', 300);
  const verdict = String(alias.verdict || '');
  if (verdict !== 'same' && verdict !== 'different') throw apiError_('bad_request', 'verdict must be "same" or "different"');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw apiError_('busy', 'Another save is in progress, try again');
  try {
    const sh = ensureTab_(SpreadsheetApp.getActive(), ALIAS_TAB, ALIAS_HEADERS, false);
    const row = [safeText_(hb), safeText_(hn), mk, verdict, user.email, new Date()];
    const last = sh.getLastRow();
    if (last > 1) {
      const vals = sh.getRange(2, 1, last - 1, 3).getValues();
      for (let i = 0; i < vals.length; i++) {
        if (stripQuote_(vals[i][0]) === hb && stripQuote_(vals[i][1]) === hn && vals[i][2] === mk) {
          sh.getRange(i + 2, 1, 1, row.length).setValues([row]);
          return { alias: { historyBrewery: hb, historyName: hn, menuKey: mk, verdict: verdict }, status: 'updated' };
        }
      }
    }
    sh.appendRow(row);
    return { alias: { historyBrewery: hb, historyName: hn, menuKey: mk, verdict: verdict }, status: 'created' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Fixes or removes existing rows in the James/Rachel tabs.
 * changes: [{ drinker, row, expect: {date, brewery, name}, set?: {date, brewery, name} }], at most 2
 * (one per drinker, for a beer you both had). Every row is checked against "expect"
 * before anything is written; if any row no longer matches (someone edited the sheet,
 * or rows moved), nothing changes and the call fails with "conflict".
 * The old values of every changed row are written to _Log, so any change can be undone by hand.
 */
function changeRows_(changes, user, mode) {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > DRINKERS.length) throw apiError_('bad_request', 'Send one change per drinker');
  const seenDrinker = {};
  const clean = changes.map(function (c) {
    if (!c || DRINKERS.indexOf(c.drinker) < 0) throw apiError_('bad_request', 'Unknown drinker');
    if (seenDrinker[c.drinker]) throw apiError_('bad_request', 'One change per drinker');
    seenDrinker[c.drinker] = true;
    const row = Number(c.row);
    if (!Number.isInteger(row) || row < 2) throw apiError_('bad_request', 'Bad row');
    const ex = c.expect || {};
    const expect = { date: String(ex.date || ''), brewery: String(ex.brewery || '').trim(), name: String(ex.name || '').trim() };
    ['pour','abv'].forEach(function(k){if(ex[k] !== undefined) expect[k]=ex[k];});
    let set = null;
    if (mode === 'edit') {
      const v = validateEntry_({ id: 'edit-check', who: c.drinker, date: c.set && c.set.date, brewery: c.set && c.set.brewery, name: c.set && c.set.name });
      set = { date: v.date, brewery: v.brewery, name: v.name };
      if (c.set && c.set.rating !== undefined) set.rating = validateRating_(c.set.rating);
      if (c.set && c.set.pour !== undefined) set.pour = optionalNumber_(c.set.pour, 'pour', 1, 40);
      if (c.set && c.set.abv !== undefined) set.abv = optionalNumber_(c.set.abv, 'abv', 0, 20);
    }
    return { drinker: c.drinker, row: row, expect: expect, set: set };
  });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw apiError_('busy', 'Another save is in progress, try again');
  try {
    const ss = SpreadsheetApp.getActive();
    const tz = ss.getSpreadsheetTimeZone();
    const log = ensureLog_(ss);
    // 1. check every row before touching any
    clean.forEach(function (c) {
      const sh = ss.getSheetByName(c.drinker);
      if (c.row > sh.getLastRow()) throw apiError_('conflict', 'That row is gone. Refresh and try again');
      const v = sh.getRange(c.row, 1, 1, 6).getValues()[0];
      const cur = { date: isoDate_(v[0], tz), brewery: stripQuote_(v[1]), name: stripQuote_(v[2]), rating: String(v[3] == null ? '' : v[3]),
        pour: v[4] === '' ? '' : v[4], abv: v[5] === '' ? '' : v[5] };
      if (['pour','abv'].some(function(k){return c.expect[k] !== undefined && c.expect[k] !== cur[k];}) ||
          cur.date !== c.expect.date || cur.brewery !== c.expect.brewery || cur.name !== c.expect.name) {
        throw apiError_('conflict', c.drinker + "'s row " + c.row + ' changed in the sheet. Refresh and try again');
      }
      if (mode === 'edit' && (c.set.pour !== undefined || c.set.abv !== undefined)) ensureExtraColumns_(sh);
      c.cur = cur;
      c.sheet = sh;
    });
    // 2. apply: edits in place, deletes bottom-up
    const results = [];
    clean.slice().sort(function (a, b) { return b.row - a.row; }).forEach(function (c) {
      if (mode === 'edit') {
        if(c.set.date!==c.cur.date){
          const cell=c.sheet.getRange(c.row,1);
          cell.setValue(daySerial_(c.set.date)).setNumberFormat('M/d/yyyy');
          if(!confirmDate_(c.sheet,c.row,c.set.date,tz))throw apiError_('conflict','Date was not saved. Check this entry in History.');
        }
        if(c.set.brewery!==c.cur.brewery||c.set.name!==c.cur.name)
          c.sheet.getRange(c.row,2,1,2).setValues([[safeText_(c.set.brewery),safeText_(c.set.name)]]);
        if (c.set.rating !== undefined) { ensureRatingColumn_(c.sheet); c.sheet.getRange(c.row, 4).setValue(ratingWord_(c.set.rating)); }
        if (c.set.pour !== undefined || c.set.abv !== undefined) ensureExtraColumns_(c.sheet);
        if (c.set.pour !== undefined) c.sheet.getRange(c.row, 5).setValue(c.set.pour);
        if (c.set.abv !== undefined) c.sheet.getRange(c.row, 6).setValue(c.set.abv);
      } else {
        c.sheet.deleteRow(c.row);
      }
      log.appendRow([Utilities.getUuid(), new Date(), c.drinker,
        mode === 'edit' ? Utilities.parseDate(c.set.date, tz, 'yyyy-MM-dd') : '',
        mode === 'edit' ? safeText_(c.set.brewery) : '', mode === 'edit' ? safeText_(c.set.name) : '',
        '', user.email, mode, c.drinker + ':' + c.row, JSON.stringify(c.cur)]);
      results.push({ drinker: c.drinker, row: c.row, status: mode === 'edit' ? 'edited' : 'deleted' });
    });
    SpreadsheetApp.flush();
    return { results: results };
  } finally {
    lock.releaseLock();
  }
}

/** The _Log tab, with the Action/Rows/Previous columns added if it predates them. */
function ensureLog_(ss) {
  const log = ensureTab_(ss, LOG_TAB, LOG_HEADERS, false);
  if (String(log.getRange(1, 9).getValue()) !== 'Action') {
    log.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]).setFontWeight('bold');
  }
  return log;
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

function readHistory_(ss, tab) {
  const sh = ss.getSheetByName(tab);
  if (!sh) throw apiError_('config', 'Missing tab ' + tab);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = ss.getSpreadsheetTimeZone();
  return sh.getRange(2, 1, last - 1, 6).getValues()
    .map(function (r, i) {
      return { row: i + 2, date: isoDate_(r[0], tz), brewery: stripQuote_(r[1]), name: stripQuote_(r[2]), rating: ratingCode_(r[3]),
        pour: typeof r[4] === 'number' ? r[4] : '', abv: typeof r[5] === 'number' ? r[5] : '' };
    })
    .filter(function (h) { return h.brewery || h.name; });
}

function readAliases_(ss) {
  const sh = ss.getSheetByName(ALIAS_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues()
    .filter(function (r) { return r[0] || r[1]; })
    .map(function (r) {
      return { historyBrewery: stripQuote_(r[0]), historyName: stripQuote_(r[1]), menuKey: String(r[2]), verdict: String(r[3]) };
    });
}

/** Reads the menu by header name, so column order in the menu sheet doesn't matter. */
function readMenu_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('menu_v3');
  if (cached) return JSON.parse(cached);

  const id = prop_('MENU_SPREADSHEET_ID', true);
  const tabName = prop_('MENU_TAB', false) || 'Beer Menu';
  const sh = SpreadsheetApp.openById(id).getSheetByName(tabName);
  if (!sh) throw apiError_('config', 'Menu tab "' + tabName + '" not found');
  const values = sh.getDataRange().getDisplayValues();
  const head = values.shift().map(function (h) { return String(h).trim().toLowerCase(); });
  const col = function (name) { return head.indexOf(name); };
  const c = {
    section: col('section'), category: col('category / origin'), brewery: col('brewery'), name: col('beer name'),
    listing: col('menu listing'), style: col('style code'), abv: col('abv (%)'), volume: col('volume (oz)'),
    origin: col('origin code'), price: col('price ($)'), isNew: col('new addition'), notes: col('notes')
  };
  if (c.section < 0 || c.style < 0) throw apiError_('config','Missing Section or Style Code in the menu');
  if (c.brewery < 0 || c.name < 0) throw apiError_('config', 'Menu tab needs "Brewery" and "Beer Name" columns');
  const get = function (row, i) { return i < 0 ? '' : String(row[i] || '').trim(); };

  const menu = values
    .filter(function (r) { return get(r, c.name) && EXCLUDED_MENU_SECTIONS.indexOf(get(r, c.section).toLowerCase()) < 0; })
    .map(function (r) {
      const brewery = get(r, c.brewery), name = get(r, c.name);
      return {
        key: menuKey_(brewery, name),
        section: get(r, c.section), category: get(r, c.category), brewery: brewery, name: name,
        listing: get(r, c.listing), style: get(r, c.style), abv: get(r, c.abv), volumeOz: get(r, c.volume),
        origin: get(r, c.origin), price: get(r, c.price),
        isNew: /^(yes|true)$/i.test(get(r, c.isNew)), notes: get(r, c.notes)
      };
    });
  try { cache.put('menu_v3', JSON.stringify(menu), 600); } catch (e) { /* over the 100 KB cache limit: skip caching */ }
  return menu;
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

/**
 * Verifies a Google ID token with Google's tokeninfo endpoint, then checks the
 * audience, issuer, expiry and verified email against ALLOWED_USERS.
 * Verified tokens are cached until shortly before they expire.
 */
function verifyIdToken_(token) {
  if (!token || typeof token !== 'string') throw apiError_('unauthenticated', 'Sign in again');
  const cache = CacheService.getScriptCache();
  const key = 'tok_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token, Utilities.Charset.UTF_8));
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo', {
    method: 'post', payload: { id_token: token }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw apiError_('unauthenticated', 'Sign-in expired, sign in again');
  const claims = JSON.parse(res.getContentText());

  if (claims.aud !== prop_('CLIENT_ID', true)) throw apiError_('unauthenticated', 'Token was issued for another app');
  if (claims.iss !== 'accounts.google.com' && claims.iss !== 'https://accounts.google.com') throw apiError_('unauthenticated', 'Bad token issuer');
  const exp = Number(claims.exp);
  if (!exp || exp * 1000 <= Date.now()) throw apiError_('unauthenticated', 'Sign-in expired, sign in again');
  if (String(claims.email_verified) !== 'true') throw apiError_('forbidden', 'Email not verified');

  const email = String(claims.email || '').toLowerCase();
  const drinker = allowedUsers_()[email];
  if (!drinker) throw apiError_('forbidden', email + ' is not allowed to use this app');

  const user = { email: email, drinker: drinker, name: claims.given_name || drinker };
  const ttl = Math.floor(exp - Date.now() / 1000) - 60;
  if (ttl > 0) cache.put(key, JSON.stringify(user), Math.min(ttl, 21600));
  return user;
}

function allowedUsers_() {
  const out = {};
  prop_('ALLOWED_USERS', true).split(',').forEach(function (pair) {
    const parts = pair.split('=');
    const email = (parts[0] || '').trim().toLowerCase();
    const drinker = (parts[1] || '').trim();
    if (!email) return;
    if (DRINKERS.indexOf(drinker) < 0) throw apiError_('config', 'ALLOWED_USERS: "' + drinker + '" must be one of ' + DRINKERS.join(', '));
    out[email] = drinker;
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Validation and helpers                                              */
/* ------------------------------------------------------------------ */

function validateEntry_(en) {
  if (!en || typeof en !== 'object') throw apiError_('bad_request', 'Bad entry');
  const id = String(en.id || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw apiError_('bad_request', 'Bad entry id');
  const who = String(en.who || '');
  if (who !== 'Both' && DRINKERS.indexOf(who) < 0) throw apiError_('bad_request', 'who must be James, Rachel or Both');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(en.date || ''));
  if (!m) throw apiError_('bad_request', 'date must be YYYY-MM-DD');
  const dateObj = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (dateObj.getMonth() !== Number(m[2]) - 1) throw apiError_('bad_request', 'Not a real date');
  if (dateObj.getFullYear() < 2021 || dateObj.getTime() > Date.now() + 36 * 3600 * 1000) throw apiError_('bad_request', 'Date out of range');
  return {
    id: id, who: who, date: en.date, dateObj: dateObj,
    brewery: requireText_(en.brewery, 'brewery', 120),
    name: requireText_(en.name, 'name', 160),
    menuKey: en.menuKey ? String(en.menuKey).slice(0, 300) : '',
    ratings: validateRatings_(en.ratings),
    pour: optionalNumber_(en.pour, 'pour', 1, 40),
    abv: optionalNumber_(en.abv, 'abv', 0, 20)
  };
}

/** { James: 'love', Rachel: '' } -> same, checked. Missing drinkers mean no rating. */
function validateRatings_(ratings) {
  const out = {};
  if (ratings == null) return out;
  if (typeof ratings !== 'object') throw apiError_('bad_request', 'ratings must be an object');
  Object.keys(ratings).forEach(function (d) {
    if (DRINKERS.indexOf(d) < 0) throw apiError_('bad_request', 'Unknown drinker in ratings');
    out[d] = validateRating_(ratings[d]);
  });
  return out;
}

function validateRating_(v) {
  const code = String(v == null ? '' : v).toLowerCase();
  if (code !== '' && !RATING_WORDS[code]) throw apiError_('bad_request', 'Rating must be love, like, dislike, hate or blank');
  return code;
}

/** Sheet text -> code. Anything unrecognized reads as neutral and is left untouched in the sheet. */
function ratingCode_(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return RATING_WORDS[s] ? s : '';
}
function ratingWord_(code) { return code ? RATING_WORDS[code] : ''; }

/** Puts "Rating" in D1 if it's empty; refuses to touch a column D that holds something else. */
/** Rating, Pour (oz) and ABV % headers in D, E and F; refuses to overwrite anything else there. */
function ensureExtraColumns_(sh) {
  ensureRatingColumn_(sh);
  [[5, POUR_HEADER], [6, ABV_HEADER]].forEach(function (p) {
    const h = String(sh.getRange(1, p[0]).getValue()).trim();
    if (h === p[1]) return;
    if (h === '') { sh.getRange(1, p[0]).setValue(p[1]).setFontWeight('bold'); return; }
    throw apiError_('config', sh.getName() + ' column ' + 'ABCDEF'.charAt(p[0] - 1) + ' is "' + h + '", expected "' + p[1] + '" or empty');
  });
}

/**
 * Makes sure the date really landed in column A. One logged row once came back with a
 * blank date even though _Log had it, so check, and write it once more if needed.
 */
function daySerial_(iso) {
  // Numeric dates survive Sheet filters that silently drop Apps Script Date objects.
  const millis=Date.parse(iso+'T00:00:00Z');
  if (!Number.isFinite(millis)||new Date(millis).toISOString().slice(0,10)!==iso)
    throw apiError_('bad_request','Invalid calendar day');
  return millis/86400000+25569;
}
function confirmDate_(sh,r,iso,tz) {
  const cell=sh.getRange(r,1);
  SpreadsheetApp.flush();
  if(isoDate_(cell.getValue(),tz)===iso)return true;
  cell.setValue(daySerial_(iso)).setNumberFormat('M/d/yyyy');
  SpreadsheetApp.flush();
  return isoDate_(cell.getValue(),tz)===iso;
}

function optionalNumber_(v, field, min, max) {
  if (v === undefined || v === null || v === '') return '';
  const n = Number(v);
  if (!isFinite(n) || n < min || n > max) throw apiError_('bad_request', field + ' must be between ' + min + ' and ' + max);
  return Math.round(n * 10) / 10;
}

function ensureRatingColumn_(sh) {
  const h = String(sh.getRange(1, 4).getValue()).trim();
  if (h === RATING_HEADER) return;
  if (h === '') { sh.getRange(1, 4).setValue(RATING_HEADER).setFontWeight('bold'); return; }
  throw apiError_('config', sh.getName() + ' column D is "' + h + '", expected "Rating" or empty');
}

function requireText_(v, field, max) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (!s) throw apiError_('bad_request', field + ' is required');
  if (s.length > max) throw apiError_('bad_request', field + ' is too long');
  return s;
}

/** Stops a value starting with = + - @ from being read as a formula. */
function safeText_(s) { return /^[=+\-@]/.test(s) ? "'" + s : s; }
function stripQuote_(v) { return String(v == null ? '' : v).replace(/^'/, '').trim(); }

/** Must match menuKey() in the front end's challenge.js. */
function menuKey_(brewery, name) { return normalize_(brewery) + '|' + normalize_(name); }
function normalize_(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[‘’']/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function isoDate_(v, tz) {
  if (typeof v==='number' && Number.isInteger(v) && v>=44197 && v<100000)
    return new Date((v-25569)*86400000).toISOString().slice(0,10);
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v).trim());
  if (m) return m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
  return String(v || '');
}

function columnValues_(sh, col) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, col, last - 1, 1).getValues().map(function (r) { return String(r[0]); });
}

function ensureTab_(ss, name, headers, hidden) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (hidden) sh.hideSheet();
  }
  return sh;
}

function prop_(key, required) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (required && !v) throw apiError_('config', 'Script property ' + key + ' is not set');
  return v ? v.trim() : '';
}

function parseBody_(e) {
  try { return JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (x) { throw apiError_('bad_request', 'Body must be JSON'); }
}

function apiError_(code, message) { const e = new Error(message); e.code = code; return e; }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run once from the editor before publishing v4. Never replace existing values. */
function migrateCentennial() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActive();
    if (ss.getName() !== 'McNellies Challenge') throw Error('Unexpected workbook');
    const menu = readMenu_();
    if (!menu.length) throw Error('Empty menu');
    const sheets = DRINKERS.map(function (name) {
      const sh = ss.getSheetByName(name);
      const cols = sh.getRange(1, 4, sh.getLastRow(), 3).getValues();
      if (cols[0][0] !== RATING_HEADER) throw Error('Unexpected Rating column');
      [POUR_HEADER, ABV_HEADER].forEach(function (header,i) {
        if (cols[0][i+1] === header) return;
        if (cols.some(function(row){return row[i+1] !== '';} ) ||
            sh.getRange(1,i+5,sh.getLastRow(),1).getFormulas().some(function(row){return !!row[0];}))
          throw Error('Occupied column in '+name);
      });
      return sh;
    });
    const snapshot = function(){return JSON.stringify(DRINKERS.map(function(name){return readHistory_(ss,name);}));};
    const before = snapshot();
    sheets.forEach(ensureExtraColumns_);
    SpreadsheetApp.flush();
    if (before !== snapshot()) throw Error('Unexpected history difference');
    console.log('Verified v4. Rows '+JSON.parse(before).map(function(h){return h.length;}).join('/')+', menu '+menu.length);
  } finally { lock.releaseLock(); }
}


/* Phase 4. Immutable monthly menus and revision-checked shared records.
   The original history columns A:F and alias rules stay intact. */
const CLUB_FIELDS = ['Key','Revision','JSON','Updated','Member'];
const MENU_FIELDS = ['Month','Part','Parts','Listings','JSON'];
function clubRows_(ss,tab,n) {
  const sh=ss.getSheetByName(tab);
  return !sh || sh.getLastRow()<2 ? [] : sh.getRange(2,1,sh.getLastRow()-1,n).getValues();
}
function clubData_(ss) {
  const records={};
  clubRows_(ss,'ClubRecords',3).forEach(function(r){records[r[0]]={rev:r[1],value:JSON.parse(r[2])};});
  const menus={};
  clubRows_(ss,'MenuHistory',5).forEach(function(r){
    if(!/^\d{4}-\d{2}$/.test(r[0])) throw Error('Invalid menu month');
    const rows=menus[r[0]] || (menus[r[0]]=[]);
    rows.push.apply(rows,JSON.parse(r[4]));
    if(r[1]===r[2] && rows.length!==r[3]) throw Error('Incomplete menu archive');
  });
  return {records:records,menus:menus,backups:clubRows_(ss,'BackupLog',3).slice(-30).reverse()};
}
function archiveMonth_(ss,month,items) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !Array.isArray(items) || !items.length || items.length>1200)
    throw apiError_('bad_request','Check month and menu size');
  const clean=items.map(function(m){
    const row={};
    ['name','brewery','section','style','category','listing','origin','price','abv','volumeOz','notes'].forEach(function(k){
      row[k]=String(m[k]==null?'':m[k]).trim();
      if(row[k].length>1000) throw apiError_('bad_request','Menu field too long');
    });
    if(!row.name || !row.section || /^(beer mixes|non-alcoholics?)$/i.test(row.section)) throw apiError_('bad_request','Invalid menu row');
    row.key=menuKey_(row.brewery,row.name);
    row.isNew=m.isNew===true;return row;
  });
  const groups=[];let chunk=[];
  clean.forEach(function(row){
    if(JSON.stringify(chunk).length>34000){groups.push(chunk);chunk=[];}
    chunk.push(row);
  });
  groups.push(chunk);
  const sh=ensureTab_(ss,'MenuHistory',MENU_FIELDS,false);
  const rows=groups.map((g,i)=>[month,i+1,groups.length,clean.length,JSON.stringify(g)]);
  sh.getRange(sh.getLastRow()+1,1,rows.length,1).setNumberFormat('@');
  sh.getRange(sh.getLastRow()+1,1,rows.length,5).setValues(rows);
}
function backupClub_(ss,reason) {
  SpreadsheetApp.flush();
  const date=Utilities.formatDate(new Date(),'America/Chicago','yyyy-MM-dd HH:mm:ss');
  const file=ss.copy('Centennial Club · '+date+' · '+reason);
  for(const name of DRINKERS.concat(['Aliases','_Log','MenuHistory','ClubRecords'])){
    const old=ss.getSheetByName(name);
    if(old && old.getLastRow()!==file.getSheetByName(name).getLastRow()) throw Error('Backup verification failed');
  }
  ensureTab_(ss,'BackupLog',['Timestamp','Reason','Workbook'],false).appendRow([date,reason,file.getId()]);
  return file.getId();
}
function initializeClub() {
  const ss=SpreadsheetApp.getActive();
  if(ss.getName()!=='McNellies Challenge') throw Error('Unexpected workbook');
  const lock=LockService.getScriptLock(); lock.waitLock(20000);
  try{
    const before=JSON.stringify(DRINKERS.map(d=>readHistory_(ss,d)));
    const live=readMenu_();
    if(!live.length) throw Error('Empty menu');
    if(!ss.getSheetByName('MenuHistory')){
      const menuBook=SpreadsheetApp.openById(prop_('MENU_SPREADSHEET_ID',true));
      const saved=menuBook.copy('Centennial menu before Phase 4 · '+new Date().toISOString());
      if(saved.getSheets().length!==menuBook.getSheets().length) throw Error('Menu backup failed');
      console.log('Menu backup '+saved.getId());
      backupClub_(ss,'Before Phase 4');
    }
    if(!clubData_(ss).menus['2026-12']) archiveMonth_(ss,'2026-12',live);
    ensureTab_(ss,'ClubRecords',CLUB_FIELDS,false);
    const club=clubData_(ss);
    if(club.menus['2026-12'].length!==live.length || before!==JSON.stringify(DRINKERS.map(d=>readHistory_(ss,d)))) throw Error('Migration mismatch');
    console.log('Verified '+live.length+' listings and histories '+JSON.parse(before).map(x=>x.length).join('/'));
  }finally{lock.releaseLock();}
}
function clubWrite_(req,user){
  const ss=SpreadsheetApp.getActive(),lock=LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh=ss.getSheetByName('ClubRecords');
    if(!sh) throw Error('Initialize Club first');
    if(req.kind==='backup') return {id:backupClub_(ss,'Manual')};
    if(req.kind==='menu'){
      if(user.drinker!=='James') throw apiError_('forbidden','Only James can publish a menu');
      const months=Object.keys(clubData_(ss).menus).sort();
      if(!months.length || String(req.month)<=months.pop()) throw apiError_('conflict','Choose a later month');
      backupClub_(ss,'Before menu');
      archiveMonth_(ss,req.month,req.items);
      return {month:req.month};
    }
    const key=String(req.key||''), encoded=JSON.stringify(req.value);
    if(!/^(list|taste|pref|visit|goal|meta|filter|review):[^\r\n]{1,420}$/.test(key) || !encoded || encoded.length>24000 ||
       !req.value || typeof req.value!=='object' || Array.isArray(req.value)) throw apiError_('bad_request','Invalid record');
    const all=clubRows_(ss,'ClubRecords',3),i=all.findIndex(r=>r[0]===key);
    const rev=i<0?0:Number(all[i][1]);
    if(req.rev!==rev) throw apiError_('conflict','Updated elsewhere. Sync and review first.');
    const row=[key,rev+1,encoded,new Date(),user.drinker];
    if(i>=0) sh.getRange(i+2,1,1,5).setValues([row]); else sh.appendRow(row);
    SpreadsheetApp.flush();
    return {rev:rev+1};
  }finally{lock.releaseLock();}
}
// A full recovery point on the first sync following changes each Chicago day.
function dailyClub_(ss,club,history,aliases){
  if(!ss.getSheetByName('ClubRecords')) return;
  const props=PropertiesService.getScriptProperties();
  const day=Utilities.formatDate(new Date(),'America/Chicago','yyyy-MM-dd');
  if(props.getProperty('CLUB_DAY')===day)return;
  const digest=Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify([history,aliases,club.records,Object.keys(club.menus)])));
  if(props.getProperty('CLUB_HASH')===digest)return;
  const lock=LockService.getScriptLock();if(!lock.tryLock(1000))return;
  try{
    if(props.getProperty('CLUB_DAY')!==day){
      const id=backupClub_(ss,'Daily');
      props.setProperties({CLUB_DAY:day,CLUB_HASH:digest});
      club.backups.unshift([day,'Daily',id]);
    }
  }finally{lock.releaseLock();}
}
