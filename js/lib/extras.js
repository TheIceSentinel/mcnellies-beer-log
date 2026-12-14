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

/**
 * Picks an untried beer, weighted toward the styles these drinkers have tried most.
 * tried: Map<menuKey, row> per drinker; targets: drinkers who must not have had it.
 * exclude: keys already suggested this round. rand is injectable for tests.
 * Returns { item, style, share } or null.
 */
export function pickForMe(menu, tried, targets, exclude = new Set(), rand = Math.random) {
  const styleCounts = new Map();
  let total = 0;
  for (const dr of targets) {
    for (const key of tried[dr].keys()) {
      const item = menu.find(m => m.key === key);
      const style = item?.category;
      if (!style) continue;
      styleCounts.set(style, (styleCounts.get(style) ?? 0) + 1);
      total++;
    }
  }
  const pool = menu.filter(m => !exclude.has(m.key)
    && m.section !== 'Non-Alcoholics'
    && targets.every(dr => !tried[dr].has(m.key)));
  if (!pool.length) return null;
  const weight = (m) => 1 + 4 * ((styleCounts.get(m.category) ?? 0) / Math.max(1, total)) * 10;
  const weights = pool.map(weight);
  let r = rand() * weights.reduce((a, b) => a + b, 0);
  let i = 0;
  for (; i < pool.length - 1; i++) { r -= weights[i]; if (r <= 0) break; }
  const item = pool[i];
  const share = total ? Math.round(100 * (styleCounts.get(item.category) ?? 0) / total) : 0;
  return { item, style: item.category, share };
}

export const normalizeName = normalize;
