// Challenge logic shared by the screens: name matching, "not tried yet", and
// Centennial Club progress. Pure functions, no network, so they work offline.

/** Centennial Club tiers from McNellie's December 2026 menu. */
export const TIERS = [
  { count: 100, reward: 'Club T-shirt' },
  { count: 200, reward: '$100 gift card and a plaque on the wall' },
  { count: 300, reward: 'A mug' }
];

const IGNORE_BREWERIES = new Set(['blend']); // old *BLEND* rows are beer mixes, which don't count

/** Must match normalize_() in the backend's Code.gs. */
export function normalize(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[‘’']/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

export const menuKey = (brewery, name) => `${normalize(brewery)}|${normalize(name)}`;

/** Edit distance, for typos like "Dogfsh Head" or "Stella Atrois". */
function distance(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** 0..1, where 1 is identical after normalizing. */
function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.85; // "Tank 7" vs "Tank 7 Farmhouse Ale": likely, but ask
  return 1 - distance(a, b) / Math.max(a.length, b.length);
}

/**
 * Scores one history row against one menu item.
 * Brewery names drift ("Rahr and Sons" vs "Rahr & Sons", "Roughtail Brewing"),
 * so the brewery only has to be close; the beer name carries most of the weight.
 */
export function matchScore(hist, item) {
  const hb = normalize(hist.brewery).replace(/\b(brewing|brewery|co|company)\b/g, '').trim();
  const ib = normalize(item.brewery).replace(/\b(brewing|brewery|co|company)\b/g, '').trim();
  const hn = normalize(hist.name);
  const inn = normalize(item.name);
  const brew = similarity(hb, ib);
  if (brew < 0.6) {
    // Some history rows put the whole beer in Name ("Pilsner" under "Urquell")
    return similarity(`${hb} ${hn}`, `${ib} ${inn}`) >= 0.85 ? 0.8 : 0;
  }
  return 0.3 * brew + 0.7 * similarity(hn, inn);
}

const SURE = 0.92;   // counts as tried without asking
const MAYBE = 0.72;  // goes to the one-time review screen

/**
 * For one drinker, decides which menu items they've tried.
 * aliases: [{historyBrewery, historyName, menuKey, verdict: 'same'|'different'}]
 * Returns { tried: Map<menuKey, historyRow>, review: [{hist, item, score}] }
 */
export function matchHistoryToMenu(history, menu, aliases = []) {
  const decided = new Map(aliases.map(a => [`${normalize(a.historyBrewery)}|${normalize(a.historyName)}|${a.menuKey}`, a.verdict]));
  const tried = new Map();
  const review = [];
  for (const hist of history) {
    if (IGNORE_BREWERIES.has(normalize(hist.brewery))) continue;
    let best = null;
    for (const item of menu) {
      const verdict = decided.get(`${normalize(hist.brewery)}|${normalize(hist.name)}|${item.key}`);
      if (verdict === 'same') { best = { item, score: 1 }; break; }
      if (verdict === 'different') continue;
      const score = matchScore(hist, item);
      if (!best || score > best.score) best = { item, score };
    }
    if (!best || best.score < MAYBE) continue;
    if (best.score >= SURE) {
      const prev = tried.get(best.item.key);
      if (!prev || prev.date > hist.date) tried.set(best.item.key, hist); // keep the first time
    } else {
      review.push({ hist, item: best.item, score: Number(best.score.toFixed(2)) });
    }
  }
  return { tried, review };
}

/**
 * Distinct beers a drinker has logged, for the Centennial Club count.
 * Repeats (Orval twice) and beer mixes don't count. Confirmed aliases merge
 * spelling variants that point at the same menu item.
 */
export function distinctBeerCount(history, aliases = []) {
  const sameAs = new Map(aliases.filter(a => a.verdict === 'same')
    .map(a => [`${normalize(a.historyBrewery)}|${normalize(a.historyName)}`, a.menuKey]));
  const seen = new Set();
  for (const h of history) {
    if (IGNORE_BREWERIES.has(normalize(h.brewery))) continue;
    const k = `${normalize(h.brewery)}|${normalize(h.name)}`;
    seen.add(sameAs.get(k) ?? k);
  }
  return seen.size;
}

/**
 * Entries that count as one beer for the Centennial Club, so you can check them.
 * Returns [{ entries: [{...historyRow, alias}] }] for every group with 2+ entries.
 * alias is set when a "same beer" answer from the review merged that row;
 * entries without one were merged because the names match after cleanup.
 */
export function findRepeats(history, aliases = []) {
  const sameAs = new Map(aliases.filter(a => a.verdict === 'same')
    .map(a => [`${normalize(a.historyBrewery)}|${normalize(a.historyName)}`, a]));
  const groups = new Map();
  for (const h of history) {
    if (IGNORE_BREWERIES.has(normalize(h.brewery))) continue;
    const k = `${normalize(h.brewery)}|${normalize(h.name)}`;
    const alias = sameAs.get(k) ?? null;
    const gk = alias ? alias.menuKey : k;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push({ ...h, alias });
  }
  // a menu key can also equal a plain history key ("shiner|cheer"), which is the same beer
  return [...groups.values()].filter(g => g.length > 1)
    .map(entries => ({ entries: entries.sort((a, b) => a.date.localeCompare(b.date)) }))
    .sort((a, b) => b.entries.at(-1).date.localeCompare(a.entries.at(-1).date));
}

/** { count, reached: tier|null, next: tier|null, toGo } */
export function tierProgress(count) {
  const reached = [...TIERS].reverse().find(t => count >= t.count) ?? null;
  const next = TIERS.find(t => count < t.count) ?? null;
  return { count, reached, next, toGo: next ? next.count - count : 0 };
}
