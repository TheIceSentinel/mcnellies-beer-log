// Filters for the menu (Not tried) and History. Each facet turns an item into one or more
// values; picking values ORs within a facet and ANDs across facets. Pure functions.
import { flavorFamily } from './extras.js';
import { menuPour, menuAbv } from './pour.js';
import { RATINGS } from './ratings.js';

const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : null; };

export function abvBucket(abv) {
  if (abv == null) return 'Not listed';
  if (abv === 0) return 'Non-alcoholic';
  if (abv < 5) return 'Under 5%';
  if (abv < 7) return '5–6.9%';
  if (abv < 9) return '7–8.9%';
  return '9% and up';
}
export function pourBucket(oz) {
  if (oz == null) return 'Not listed';
  if (oz <= 10) return '10 oz or less';
  if (oz <= 12.5) return '11–12 oz (33 cl, bottle)';
  if (oz <= 16.5) return '16 oz pint';
  if (oz <= 22) return '17–22 oz';
  return 'Large bottle (25 oz+)';
}
export function priceBucket(p) {
  if (p == null) return 'Not listed';
  if (p <= 6) return '$6 or less';
  if (p <= 9) return '$6–$9';
  if (p <= 15) return '$9–$15';
  return '$15 and up';
}
// McNellie's seven flavor families, with the codes printed on the menu.
export const CORE_TYPES = [
  ['LR', 'Light & Refreshing'], ['BA', 'Belgian Artistry'], ['DR', 'Dark & Roasty'], ['MT', 'Malty & Toasty'],
  ['AB', 'Aromatic & Bitter'], ['TF', 'Tart & Funky'], ['FB', 'Fruit Beers']
];
const typeLabel = (fam) => {
  const c = CORE_TYPES.find(t => t[1] === fam);
  if (c) return `${c[1]} (${c[0]})`;
  if (fam === 'Cider' || fam === 'Seltzer') return 'Cider & seltzer';
  if (fam === 'Non-Alcoholic') return 'Non-alcoholic';
  return 'Other';
};
const TYPE_ORDER = [...CORE_TYPES.map(t => `${t[1]} (${t[0]})`), 'Cider & seltzer', 'Non-alcoholic', 'Other'];

const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'Washington, D.C.' };
const COUNTRIES = { BEL: 'Belgium', GER: 'Germany', ENG: 'England', SCO: 'Scotland', IRL: 'Ireland', MEX: 'Mexico', CAN: 'Canada',
  JPN: 'Japan', DEN: 'Denmark', FRA: 'France', CZ: 'Czechia', ITA: 'Italy', JAM: 'Jamaica', NED: 'Netherlands', HOL: 'Netherlands',
  KOR: 'South Korea', AUS: 'Australia', AUT: 'Austria', ESP: 'Spain', CHN: 'China', THA: 'Thailand', NZ: 'New Zealand' };
/** Menu origin code to { country, state }. Two letters are a US state, except Czechia (CZ). */
export function origin(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return { country: null, state: null };
  if (STATES[c]) return { country: 'United States', state: STATES[c] };
  return { country: COUNTRIES[c] || c, state: null };
}

const ORDER = {
  family: TYPE_ORDER,
  abv: ['Non-alcoholic', 'Under 5%', '5–6.9%', '7–8.9%', '9% and up', 'Not listed'],
  pour: ['10 oz or less', '11–12 oz (33 cl, bottle)', '16 oz pint', '17–22 oz', 'Large bottle (25 oz+)', 'Not listed'],
  price: ['$6 or less', '$6–$9', '$9–$15', '$15 and up', 'Not listed'],
  rating: RATINGS.map(r => r.label)
};

/** ctx: { specials: Set of keys on special this month } */
export function menuFacets(ctx = {}) {
  return [
    { id: 'family', label: 'Type', key: m => typeLabel(flavorFamily(m)), always: TYPE_ORDER.slice(0, 7) },
    { id: 'abv', label: 'ABV', key: m => abvBucket(menuAbv(m)) },
    { id: 'price', label: 'Price', key: m => priceBucket(num(m.price)) },
    { id: 'pour', label: 'Pour size', key: m => pourBucket(menuPour(m).oz) },
    { id: 'country', label: 'Country', key: m => origin(m.origin).country, many: true },
    { id: 'state', label: 'US state', key: m => origin(m.origin).state, many: true },
    { id: 'brewery', label: 'Brewery', key: m => m.brewery, many: true },
    { id: 'section', label: 'Menu section', key: m => m.section },
    { id: 'extra', label: 'New & specials', key: m => [m.isNew ? 'New this month' : null, ctx.specials?.has(m.key) ? 'On special this month' : null].filter(Boolean) }
  ];
}

/** History rows carry { date, brewery, name, rating, pour, abv, item } (item = menu match, if any). */
export function historyFacets() {
  return [
    { id: 'year', label: 'Year', key: h => (h.date || '').slice(0, 4) || 'No date', desc: true },
    { id: 'rating', label: 'Rating', key: h => RATINGS.find(r => r.code === (h.rating || ''))?.label ?? 'No rating' },
    { id: 'family', label: 'Type', key: h => typeLabel(flavorFamily(h.item || h)), always: TYPE_ORDER.slice(0, 7) },
    { id: 'abv', label: 'ABV', key: h => abvBucket(num(h.abv) ?? menuAbv(h.item)) },
    { id: 'pour', label: 'Pour size', key: h => pourBucket(num(h.pour) ?? menuPour(h.item).oz) },
    { id: 'country', label: 'Country', key: h => origin(h.item?.origin).country, many: true },
    { id: 'state', label: 'US state', key: h => origin(h.item?.origin).state, many: true },
    { id: 'brewery', label: 'Brewery', key: h => String(h.brewery || '').trim(), many: true }
  ];
}

const keysOf = (f, x) => { const k = f.key(x); return (Array.isArray(k) ? k : [k]).filter(v => v != null && v !== ''); };

/** Items that pass every facet with something picked. picked: { facetId: [values] } */
export function applyFilters(items, facets, picked) {
  const active = facets.filter(f => picked[f.id]?.length);
  if (!active.length) return items;
  return items.filter(x => active.every(f => keysOf(f, x).some(v => picked[f.id].includes(v))));
}

/**
 * Values for each facet with counts. Counts respect every other facet's picks, so a
 * number shows what you'd get by adding that value.
 */
export function facetOptions(items, facets, picked) {
  return facets.map(f => {
    const others = { ...picked, [f.id]: [] };
    const base = applyFilters(items, facets, others);
    const counts = new Map();
    for (const x of base) for (const v of new Set(keysOf(f, x))) counts.set(v, (counts.get(v) || 0) + 1);
    for (const v of [...(picked[f.id] || []), ...(f.always || [])]) if (!counts.has(v)) counts.set(v, 0);
    let values = [...counts].map(([value, count]) => ({ value, count }));
    const order = ORDER[f.id];
    if (order) values.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
    else if (f.desc) values.sort((a, b) => b.value.localeCompare(a.value));
    else if (f.many) values.sort((a, b) => a.value.localeCompare(b.value));
    else values.sort((a, b) => a.value.localeCompare(b.value));
    // "Not listed" last; a section with nothing to choose between is left out
    values.sort((a, b) => (a.value === 'Not listed') - (b.value === 'Not listed'));
    return { ...f, values };
  }).filter(f => f.values.filter(v => v.value !== 'Not listed').length > 1 || picked[f.id]?.length);
}

export const activeCount = (picked) => Object.values(picked).reduce((t, v) => t + (v?.length || 0), 0);

/**
 * Drops picks that no longer exist (an older app version used other labels), and
 * renames old type labels to the current ones. Returns a new picked object.
 */
export function cleanPicked(items, facets, picked) {
  const out = {};
  for (const f of facets) {
    let vals = picked[f.id] || [];
    if (f.id === 'family') vals = vals.map(v => {
      const c = CORE_TYPES.find(t => t[1] === v);
      return c ? `${c[1]} (${c[0]})` : (v === 'Cider' || v === 'Seltzer') ? 'Cider & seltzer' : v;
    });
    if (!vals.length) continue;
    const known = new Set(f.always || []);
    for (const x of items) for (const v of keysOf(f, x)) known.add(v);
    vals = [...new Set(vals)].filter(v => known.has(v));
    if (vals.length) out[f.id] = vals;
  }
  return out;
}
