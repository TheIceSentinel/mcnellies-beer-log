// Tonight, specials and "pick for me". Pure functions over menu and history data.
import { normalize, menuKey } from './challenge.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * The date a beer belongs to. Before 4 a.m. counts as the previous night,
 * so a 12:30 a.m. pour lands on the same night as the rest.
 */
export function barNight(now = new Date()) {
  const d = new Date(now);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  return iso(d);
}

/**
 * US standard drinks: fluid ounces × ABV ÷ 0.6 oz of pure alcohol.
 * Returns null when the menu has no pour size (the smaller traditional glassware).
 */
export function stdDrinks(item) {
  if (!item) return null;
  const abv = parseFloat(item.abv);
  const oz = parseFloat(item.volumeOz);
  if (abv === 0) return 0;
  if (!abv || !oz) return null;
  return (oz * abv / 100) / 0.6;
}

/** Finds the menu item for a logged beer, by exact cleaned-up name. */
export function menuItemFor(menu, brewery, name) {
  const k = menuKey(brewery, name);
  return menu.find(m => m.key === k) ?? null;
}

function parseDay(monthWord, day, year) {
  const m = MONTHS.indexOf(String(monthWord).slice(0, 3).toLowerCase());
  return m < 0 ? null : new Date(year, m, Number(day));
}

/**
 * Reads "Beer Geek Special Dec 14-20 ($9)", "Beer Geek Special Dec 28-Jan 3 ($5)"
 * and "Pint Night Dec 14" out of the menu's notes.
 * Returns [{ item, kind, start, end, price }] with ISO dates.
 */
export function parseSpecials(menu, today) {
  const year = Number(today.slice(0, 4));
  const thisMonth = Number(today.slice(5, 7)) - 1;
  const out = [];
  for (const item of menu) {
    const notes = item.notes || '';
    let m = /Beer Geek Special\s+([A-Za-z]{3,9})\s+(\d{1,2})\s*-\s*(?:([A-Za-z]{3,9})\s+)?(\d{1,2})(?:\s*\((\$[\d.]+)\))?/i.exec(notes);
    if (m) {
      let start = parseDay(m[1], m[2], year);
      let end = parseDay(m[3] || m[1], m[4], year);
      if (start && end) {
        // a menu printed in December can list a special that starts in late November
        if (start.getMonth() === 11 && thisMonth === 0) { start.setFullYear(year - 1); end.setFullYear(year - 1); }
        if (end < start) end.setFullYear(end.getFullYear() + 1);
        out.push({ item, kind: 'Beer Geek Special', start: iso(start), end: iso(end), price: m[5] || '' });
      }
    }
    m = /Pint Night\s+([A-Za-z]{3,9})\s+(\d{1,2})/i.exec(notes);
    if (m) {
      const day = parseDay(m[1], m[2], year);
      if (day) out.push({ item, kind: 'Pint Night', start: iso(day), end: iso(day), price: '' });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Specials running today, plus the next one of each kind coming up within a week. */
export function currentSpecials(specials, today) {
  const now = specials.filter(s => s.start <= today && today <= s.end);
  const weekOut = iso(new Date(new Date(today + 'T12:00:00').getTime() + 7 * 86400000));
  const soon = [];
  for (const kind of ['Beer Geek Special', 'Pint Night']) {
    if (now.some(s => s.kind === kind)) continue;
    const next = specials.find(s => s.kind === kind && s.start > today && s.start <= weekOut);
    if (next) soon.push(next);
  }
  return { now, soon };
}

/* ---------- Pick for me ---------- */

// How much each rating pulls toward (or away from) a style or brewery.
// A beer with no rating still counts a little: you chose it and didn't mark it down.
const GHOSTS = 6;
export const RATING_SCORE = { love: 3, like: 1.5, '': 0.3, dislike: -1.5, hate: -3 };

// Keyword guesses for beers that aren't on this month's menu, using McNellie's own
// flavor families. Checked in order, so "Grapefruit IPA" is Aromatic & Bitter, not fruit.
const FAMILY_WORDS = [
  ['Tart & Funky', /\b(sour|gose|berliner|lambic|kriek|tart|tartlandia|brett|wild ale|flanders|rouge)\b/],
  ['Dark & Roasty', /\b(stout|porter|schwarz|baltic|darkness|black butte)\b/],
  ['Aromatic & Bitter', /\b(ipa|dipa|pale ale|hazy|hop|hoppy|tdhipa)\b/],
  ['Belgian Artistry', /\b(tripel|trippel|triple|quad|dubbel|wit|witbier|saison|abbey|trappist|belgian|ephemere|fin du monde|kwak|tremens|deliria|delirium|chimay|orval|rochefort)\b/],
  ['Cider', /\b(cider|perry|pearsecco)\b/],
  ['Seltzer', /\b(seltzer|white claw|high noon|nutrl|long drink)\b/],
  ['Fruit Beers', /\b(radler|shandy|fruit|raspberry|blackberry|strawberry|blueberry|cherry|peach|mango|grapefruit|lemon|lime|watermelon|apricot|passion ?fruit|guava|kiwi|banana|tangerine|citrus|hibiscus|pineapple|cassis|peche|pomme|framboise|melon|coconut)\b/],
  ['Malty & Toasty', /\b(oktoberfest|octoberfest|marzen|festbier|amber|bock|dunkel|dunkelweiss|scottish|brown|red|vienna|pumpkin|irish ale|munich|altbier|rye|barleywine|old ale)\b/],
  ['Light & Refreshing', /\b(lager|pils|pilsner|pilsener|kolsch|wheat|hefeweizen|hefe|weizen|blonde|golden|light|lite|helles|cream ale|ultra|banquet|mexican)\b/]
];
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ');

// Too few ciders get logged to judge them alone, so their ratings pool with fruit beers.
const TASTE_GROUP = { Cider: 'Fruit Beers' };
const tasteKey = (fam) => TASTE_GROUP[fam] || fam;

/** McNellie's flavor family for a menu item or a history row (brewery + name). */
// The menu's style codes. The "Category / Origin" column holds the type only for draft
// beers (and spells it "Light and Refreshing"); for bottles it's the country or state.
export const STYLE_CODES = { LR: 'Light & Refreshing', BA: 'Belgian Artistry', DR: 'Dark & Roasty', MT: 'Malty & Toasty',
  AB: 'Aromatic & Bitter', TF: 'Tart & Funky', FB: 'Fruit Beers', NA: 'Non-Alcoholic' };
const FAMILY_NAMES = new Set(Object.values(STYLE_CODES));

export function flavorFamily(item) {
  const code = String(item?.style || '').trim().toUpperCase();
  if (STYLE_CODES[code]) return STYLE_CODES[code];
  if (/cider/i.test(code)) return 'Cider';
  if (/seltzer/i.test(code)) return 'Seltzer';
  const cat = String(item?.category || '').replace(/\band\b/gi, '&').replace(/\s+/g, ' ').trim()
    .replace(/(^|\s)(\w)/g, (m, sp, c) => sp + c.toUpperCase()).replace(/ & (\w)/g, (m, c) => ` & ${c.toUpperCase()}`);
  if (FAMILY_NAMES.has(cat)) return cat;
  if (/cider|seltzer/i.test(item?.section || '')) return /seltzer/i.test(item?.name || '') ? 'Seltzer' : 'Cider';
  const text = ` ${plain(item?.brewery)} ${plain(item?.name)} `;
  for (const [fam, re] of FAMILY_WORDS) if (re.test(text)) return fam;
  return '';
}

/**
 * What each drinker thinks of each flavor family and brewery, from every logged beer
 * and its rating. Smoothed toward neutral so one beer doesn't decide a whole style.
 * history: { drinker: [{brewery, name, rating}] }; menuFor: (row) => menu item or undefined.
 */
export function tasteProfile(history, drinkers, menuFor = () => undefined) {
  const profile = {};
  for (const dr of drinkers) {
    const fam = new Map(), brew = new Map();
    let all = 0, count = 0;
    for (const h of history[dr] || []) {
      if (/^\*?blend\*?$/i.test(String(h.brewery).trim())) continue;
      const s = RATING_SCORE[h.rating || ''] ?? 0;
      const f = tasteKey(flavorFamily(menuFor(h) || h));
      const b = plain(h.brewery).trim();
      const add = (m, k) => { if (!k) return; const v = m.get(k) || { sum: 0, n: 0, love: 0, like: 0, dislike: 0, hate: 0 }; v.sum += s; v.n++; if (h.rating) v[h.rating]++; m.set(k, v); };
      add(fam, f); add(brew, b);
      all += s; count++;
    }
    // Score is relative to this drinker's own average, so it means "likes this more
    // (or less) than usual". A few average "ghost" beers are mixed in, so a style
    // tried once or twice stays close to neutral.
    const mean = count ? all / count : 0;
    const finish = (m) => { for (const v of m.values()) v.score = (v.sum + GHOSTS * mean) / (v.n + GHOSTS) - mean; return m; };
    profile[dr] = { family: finish(fam), brewery: finish(brew) };
  }
  return profile;
}

/**
 * Picks a beer nobody in `targets` has had, weighted by how they've rated that
 * flavor family and that brewery. Styles you love come up far more often; styles
 * you've marked down still appear now and then, so there's room to be surprised.
 * Picking for both: a style one of you dislikes is held back even if the other loves it.
 *
 * Specials (from parseSpecials): any Pint Night or Beer Geek Special beer that's still
 * coming up this month is locked until its day, so it's still new when it's on special.
 * You can still log one by hand. One running today gets its own lane and comes up
 * most of the time. Once a special has passed, the beer is fair game again.
 * opts: { exclude: Set of keys already suggested, rand, history, menuFor, specials, today }.
 * Returns { item, style, reason, special? } or null.
 */
export const SPECIAL_SHARE = 0.6;

export function pickForMe(menu, tried, targets, opts = {}) {
  const { exclude = new Set(), rand = Math.random, history = {}, menuFor, specials = [], today = '' } = opts;
  const prof = tasteProfile(history, targets, menuFor);
  const runningNow = new Map(), held = new Map();
  for (const sp of today ? specials : []) {
    if (sp.start <= today && today <= sp.end) runningNow.set(sp.item.key, sp);
    else if (sp.start > today && !held.has(sp.item.key)) held.set(sp.item.key, sp);
  }
  for (const k of runningNow.keys()) held.delete(k); // on special now: go ahead
  const pool = menu.filter(m => !exclude.has(m.key)
    && m.section !== 'Non-Alcoholics'
    && flavorFamily(m) !== 'Seltzer' // it's a beer picker
    && !held.has(m.key)
    && targets.every(dr => !tried[dr].has(m.key)));
  if (!pool.length) return null;

  const scoreFor = (m) => {
    const fam = flavorFamily(m);
    const b = plain(m.brewery).trim();
    const famS = targets.map(dr => prof[dr].family.get(tasteKey(fam))?.score ?? 0);
    const brewS = targets.map(dr => prof[dr].brewery.get(b)?.score ?? 0);
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    // for two people, lean toward the less happy one
    const famScore = targets.length > 1 ? 0.5 * avg(famS) + 0.5 * Math.min(...famS) : famS[0];
    const brewScore = targets.length > 1 ? 0.5 * avg(brewS) + 0.5 * Math.min(...brewS) : brewS[0];
    return { fam, b, famScore, brewScore };
  };
  const scored = pool.map(m => ({ m, ...scoreFor(m) }));
  // A special running today gets first shot; taste still picks between several.
  const onSpecial = scored.filter(s => runningNow.has(s.m.key));
  if (onSpecial.length && rand() < SPECIAL_SHARE) {
    const pick = onSpecial[weighted(onSpecial, s => Math.exp(2 * clamp(s.famScore + 0.5 * s.brewScore)), rand)];
    const sp = runningNow.get(pick.m.key);
    return { item: pick.m, style: pick.fam, special: sp, reason: specialReason(sp, today) };
  }
  // Step 1: choose a flavor family by how it's been rated. The square root keeps a
  // big family (the menu has a lot of IPAs) from crowding out a small favorite.
  const fams = new Map();
  for (const s of scored) { const g = fams.get(s.fam) || { score: s.famScore, list: [] }; g.list.push(s); fams.set(s.fam, g); }
  const famList = [...fams.values()];
  const g = famList[weighted(famList, f => Math.exp(3 * clamp(f.score)) * Math.sqrt(f.list.length), rand)];
  // Step 2: within it, lean toward breweries that have treated you well.
  const pick = g.list[weighted(g.list, s => Math.exp(2 * clamp(s.brewScore)), rand)];
  return { item: pick.m, style: pick.fam, reason: pickReason(pick, targets, prof) };
}

const clamp = (x) => Math.max(-1.5, Math.min(1.5, x));
const shortDate = (day) => new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function specialReason(sp, today) {
  if (sp.kind === 'Pint Night') return 'it’s Pint Night for this one tonight';
  return `it’s the Beer Geek Special${sp.price ? ` (${sp.price})` : ''} through ${shortDate(sp.end)}${sp.end === today ? ', last day' : ''}`;
}

/** Untried specials still to come, which Pick for me is saving for their day. */
export function heldSpecials(specials, tried, targets, today) {
  const running = new Set(specials.filter(s => s.start <= today && today <= s.end).map(s => s.item.key));
  return specials.filter(s => s.start > today && !running.has(s.item.key)
    && targets.some(dr => !tried[dr].has(s.item.key)));
}
function weighted(list, w, rand) {
  const ws = list.map(w);
  let r = rand() * ws.reduce((a, b) => a + b, 0);
  let i = 0;
  for (; i < list.length - 1; i++) { r -= ws[i]; if (r <= 0) break; }
  return i;
}

function pickReason(pick, targets, prof) {
  const who = targets.length > 1 ? 'you both' : 'you';
  const tally = (key, map) => targets.reduce((t, dr) => {
    const v = prof[dr][map].get(key);
    if (v) { t.love += v.love; t.like += v.like; t.down += v.dislike + v.hate; t.n += v.n; }
    return t;
  }, { love: 0, like: 0, down: 0, n: 0 });
  const brewName = pick.m.brewery;
  if (pick.brewScore > 0.25) {
    const t = tally(pick.b, 'brewery');
    return `${who} have rated ${brewName} well (${t.love ? `${t.love} ❤️ ` : ''}${t.like} 👍 over ${t.n} beers)`;
  }
  if (!pick.fam) return 'something different to try';
  const t = tally(tasteKey(pick.fam), 'family');
  const label = TASTE_GROUP[pick.fam] ? `${pick.fam} (rated with ${TASTE_GROUP[pick.fam].toLowerCase()})` : pick.fam;
  if (pick.famScore > 0.12 && t.n >= 4) return `${label} is a favorite: ${t.love ? `${t.love} ❤️, ` : ''}${t.like} 👍 out of ${t.n} beers`;
  if (pick.famScore < -0.12 && t.n >= 4) return `a wildcard: ${label} hasn’t been a hit (${t.down} 👎 of ${t.n}), but this one is new`;
  return t.n >= 4 ? `${label}: ${t.n} tried, mixed reviews` : `${label}: a style ${who} haven’t explored much`;
}

export const normalizeName = normalize;

/** Non-alcoholic items aren't part of the club or the picker, so the app leaves them out. */
export function isNonAlcoholic(item) {
  return /non-?alcoholic/i.test(item?.section || '') || String(item?.style || '').toUpperCase() === 'NA'
    || (item?.abv !== '' && item?.abv != null && parseFloat(item.abv) === 0) || /\bNA\b/.test(item?.name || '');
}
