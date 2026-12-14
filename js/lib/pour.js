// Pour sizes and standard drinks.
// A US standard drink is 0.6 fl oz of pure alcohol (NIAAA). Pour comes from, in order:
// what you logged, the menu's size, then a stated assumption. ABV the same way, minus
// the assumption: without an ABV there's no honest guess.

export const POUR_CHOICES = [
  { oz: 8, label: '8 oz' },
  { oz: 10, label: '10 oz' },
  { oz: 11.2, label: '33 cl' },
  { oz: 12, label: '12 oz' },
  { oz: 16, label: '16 oz' },
  { oz: 20, label: '20 oz' },
  { oz: 25.4, label: '75 cl' }
];

export const ASSUMPTIONS = {
  glassware: { oz: 10, why: 'small traditional glassware, assumed 10 oz' },
  draught: { oz: 16, why: 'draft pint, assumed 16 oz' }
};

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

/** What the menu says, or what we'd assume, for one menu item. source: menu | assumed | unknown */
export function menuPour(item) {
  if (!item) return { oz: null, source: 'unknown', why: 'not on the menu' };
  const v = num(item.volumeOz);
  if (v) return { oz: v, source: 'menu', why: `${fmtOz(v)} on the menu` };
  if (/small traditional glassware/i.test(item.notes || '')) return { ...ASSUMPTIONS.glassware, source: 'assumed' };
  if (item.section === 'Draught') return { ...ASSUMPTIONS.draught, source: 'assumed' };
  return { oz: null, source: 'unknown', why: 'size not on the menu' };
}

export const menuAbv = (item) => num(item?.abv);

/** Standard drinks for one logged row. { std|null, oz, abv, assumed, missing: [] } */
export function rowStd(row, item) {
  const mp = menuPour(item);
  const oz = num(row.pour) ?? mp.oz;
  const abv = num(row.abv) ?? menuAbv(item);
  const missing = [];
  if (oz == null) missing.push('pour');
  if (abv == null) missing.push('ABV');
  const assumed = num(row.pour) == null && mp.source === 'assumed';
  if (abv === 0) return { std: 0, oz, abv, assumed, missing: [] };
  return { std: missing.length ? null : (oz * abv / 100) / 0.6, oz, abv, assumed, missing };
}

export function fmtOz(oz) {
  const c = POUR_CHOICES.find(p => Math.abs(p.oz - oz) < 0.05 && p.label.endsWith('cl'));
  return c ? `${c.label} (${oz} oz)` : `${oz} oz`;
}
