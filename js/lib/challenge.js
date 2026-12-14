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
  return 0.3 * brew + 0.7 * nameScore(hn, inn);
}

// Words that only describe the pour, dropped before comparing names.
const FILLER = new Set(['ale', 'beer', 'the', 'nitro', 'on', 'draft', 'draught']);
// Style words a menu often adds to the same beer ("Tank 7" vs "Tank 7 Farmhouse Ale").
const STYLE_WORDS = new Set(['ipa', 'dipa', 'lager', 'pils', 'pilsner', 'stout', 'porter', 'wheat', 'sour', 'saison',
  'wit', 'witbier', 'tripel', 'quad', 'dubbel', 'farmhouse', 'scotch', 'pale', 'hazy', 'imperial', 'double', 'cerveza',
  'kolsch', 'gose', 'cider', 'radler', 'hefeweizen', 'amber', 'blonde', 'brown', 'red', 'golden', 'light', 'organic']);
const tokens = (s) => s.split(' ').filter(t => t && !FILLER.has(t));
const numbersIn = (ts) => ts.filter(t => /^\d+$/.test(t));

/**
 * How sure two beer names are the same beer, 0..1.
 *  - Different numbers ("Love Child #10" vs "#6") are different beers.
 *  - A vintage on the menu ("Bourbon Barrel Quad 2015") is only a maybe without one in history.
 *  - Extra style words ("Celebration" vs "Celebration IPA") are the same beer.
 *  - One small typo ("Tremons", "Limew") is the same beer.
 *  - Swapping one real word ("Sunny Little Thing" vs "Hazy Little Thing") is a different beer.
 */
export function nameScore(a, b) {
  if (!a || !b) return 0;
  const ta = tokens(a), tb = tokens(b);
  const na = numbersIn(ta), nb = numbersIn(tb);
  if (na.length && nb.length && na.join() !== nb.join()) return 0.3;
  const vintage = (ns) => ns.some(n => /^(19|20)\d\d$/.test(n));
  const cap = vintage(nb) !== vintage(na) ? 0.8 : 1;
  const sa = new Set(ta), sb = new Set(tb);
  const [small, big] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
  if (!small.size) return 0;
  if ([...small].every(t => big.has(t))) {
    if (small.size === big.size) return Math.min(cap, 1);
    const extra = [...big].filter(t => !small.has(t));
    const harmless = extra.every(t => STYLE_WORDS.has(t) || (t.length <= 2 && !/\d/.test(t)));
    return Math.min(cap, harmless ? 0.95 : 0.85);
  }
  // same words except one: a typo, or a genuinely different beer
  const onlyA = ta.filter(t => !sb.has(t)), onlyB = tb.filter(t => !sa.has(t));
  if (onlyA.length === 1 && onlyB.length === 1) {
    const [x, y] = [onlyA[0], onlyB[0]];
    const d = distance(x, y);
    const typo = Math.min(x.length, y.length) >= 4 && (d === 1 || (d === 2 && Math.min(x.length, y.length) >= 8));
    const sharedReal = ta.filter(t => sb.has(t) && !STYLE_WORDS.has(t)).length;
    if (typo) return Math.min(cap, 0.95);
    if (sharedReal) return 0.5;
  }
  return Math.min(cap, similarity(ta.join(' '), tb.join(' ')));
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
  const resolve = sameResolver(aliases);
  const seen = new Set();
  for (const h of history) {
    if (IGNORE_BREWERIES.has(normalize(h.brewery))) continue;
    seen.add(resolve(historyKey(h)).key);
  }
  return seen.size;
}

const historyKey = (h) => `${normalize(h.brewery)}|${normalize(h.name)}`;

/**
 * Follows "same beer" answers to one key per beer. An answer can point at a menu item
 * or at another history row (a spelling variant), and that row may itself point at a
 * menu item, so this follows the chain. Returns { key, alias } (the first alias used).
 */
function sameResolver(aliases) {
  const sameAs = new Map(aliases.filter(a => a.verdict === 'same')
    .map(a => [`${normalize(a.historyBrewery)}|${normalize(a.historyName)}`, a]));
  return (key) => {
    let k = key, first = null;
    for (let i = 0; i < 5; i++) {
      const a = sameAs.get(k);
      if (!a || a.menuKey === k) break;
      first = first || a; k = a.menuKey;
    }
    return { key: k, alias: first };
  };
}

export function findRepeats(history, aliases = []) {
  const resolve = sameResolver(aliases);
  const groups = new Map();
  for (const h of history) {
    if (IGNORE_BREWERIES.has(normalize(h.brewery))) continue;
    const { key: gk, alias } = resolve(historyKey(h));
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push({ ...h, alias });
  }
  // a menu key can also equal a plain history key ("shiner|cheer"), which is the same beer
  return [...groups.values()].filter(g => g.length > 1)
    .map(entries => ({ entries: entries.sort((a, b) => a.date.localeCompare(b.date)) }))
    .sort((a, b) => b.entries.at(-1).date.localeCompare(a.entries.at(-1).date));
}

/**
 * Pairs of history rows that are probably the same beer spelled two ways
 * ("O'Dell Sipping Tropical" and "ODell Sippein Tropical"), which would otherwise
 * count twice. Each pair is asked once; the answer is saved like any alias, with the
 * earlier row's key standing in for the menu key.
 */
export function possibleRepeats(history, aliases = []) {
  const resolve = sameResolver(aliases);
  const decided = new Set(aliases.map(a => `${normalize(a.historyBrewery)}|${normalize(a.historyName)}>${a.menuKey}`));
  const rows = history.filter(h => !h.pending && !IGNORE_BREWERIES.has(normalize(h.brewery)))
    .slice().sort((a, b) => a.date.localeCompare(b.date));
  const bare = (b) => normalize(b).replace(/\b(brewing|brewery|co|company|s)\b/g, '').replace(/ /g, '');
  const out = [], seenPair = new Set();
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], b = rows[j];
      const ka = historyKey(a), kb = historyKey(b);
      if (ka === kb || resolve(ka).key === resolve(kb).key) continue;
      if (decided.has(`${kb}>${ka}`) || decided.has(`${ka}>${kb}`)) continue;
      if (similarity(bare(a.brewery), bare(b.brewery)) < 0.8) continue;
      const na = normalize(a.name), nb = normalize(b.name);
      const ns = nameScore(na, nb);
      if (ns <= 0.3) continue; // different numbers mean different beers
      // close names, or the same words with a spelling slip ("Sipping" vs "Sippein")
      const close = ns >= 0.85 || similarity(na, nb) >= 0.85;
      const pair = `${ka}>${kb}`;
      if (close && !seenPair.has(pair)) { seenPair.add(pair); out.push({ earlier: a, later: b }); }
    }
  }
  return out;
}

/** { count, reached: tier|null, next: tier|null, toGo } */
export function tierProgress(count) {
  const reached = [...TIERS].reverse().find(t => count >= t.count) ?? null;
  const next = TIERS.find(t => count < t.count) ?? null;
  return { count, reached, next, toGo: next ? next.count - count : 0 };
}
