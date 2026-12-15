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
const ORDER = {
  abv: ['Non-alcoholic', 'Under 5%', '5–6.9%', '7–8.9%', '9% and up', 'Not listed'],
  pour: ['10 oz or less', '11–12 oz (33 cl, bottle)', '16 oz pint', '17–22 oz', 'Large bottle (25 oz+)', 'Not listed'],
  price: ['$6 or less', '$6–$9', '$9–$15', '$15 and up', 'Not listed'],
  rating: RATINGS.map(r => r.label)
};

/** ctx: { specials: Set of keys on special this month } */
export function menuFacets(ctx = {}) {
  return [
    { id: 'family', label: 'Type', key: m => flavorFamily(m) || 'Other' },
    { id: 'section', label: 'Where on the menu', key: m => m.section },
    { id: 'abv', label: 'ABV', key: m => abvBucket(menuAbv(m)) },
    { id: 'pour', label: 'Pour size', key: m => pourBucket(menuPour(m).oz) },
    { id: 'price', label: 'Price', key: m => priceBucket(num(m.price)) },
    { id: 'brewery', label: 'Brewery', key: m => m.brewery, many: true },
    { id: 'origin', label: 'Origin', key: m => m.origin || 'Not listed' },
    { id: 'extra', label: 'Only', key: m => [m.isNew ? 'New this month' : null, ctx.specials?.has(m.key) ? 'On special this month' : null].filter(Boolean) }
  ];
}

/** History rows carry { date, brewery, name, rating, pour, abv, item } (item = menu match, if any). */
export function historyFacets() {
  return [
    { id: 'year', label: 'Year', key: h => (h.date || '').slice(0, 4) || 'No date', desc: true },
    { id: 'rating', label: 'Rating', key: h => RATINGS.find(r => r.code === (h.rating || ''))?.label ?? 'No rating' },
    { id: 'family', label: 'Type', key: h => flavorFamily(h.item || h) || 'Other' },
    { id: 'abv', label: 'ABV', key: h => abvBucket(num(h.abv) ?? menuAbv(h.item)) },
    { id: 'pour', label: 'Pour size', key: h => pourBucket(num(h.pour) ?? menuPour(h.item).oz) },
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
    for (const v of picked[f.id] || []) if (!counts.has(v)) counts.set(v, 0);
    let values = [...counts].map(([value, count]) => ({ value, count }));
    const order = ORDER[f.id];
    if (order) values.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
    else if (f.desc) values.sort((a, b) => b.value.localeCompare(a.value));
    else if (f.many) values.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    else values.sort((a, b) => a.value.localeCompare(b.value));
    return { ...f, values };
  });
}

export const activeCount = (picked) => Object.values(picked).reduce((t, v) => t + (v?.length || 0), 0);
