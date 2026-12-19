const PmsItem = require('../models/PmsItem');
const PmsBatch = require('../models/PmsBatch');
const PmsBom = require('../models/PmsBom');
const PmsMove = require('../models/PmsMove');
const { round2, round3, dayToDate, isLooseBatch } = require('../config/pms');

/**
 * Cost of production (COP) for management: every posted batch of a period,
 * what its recipe (BOM) says it should cost against what it actually used,
 * both valued at one rate per item that management picks:
 *
 *   average   what was paid on average for the item in the period (by quantity)
 *   lowest    the lowest rate paid for it in the period
 *   highest   the highest rate paid for it in the period
 *   last      the last rate paid for it up to the end of the period
 *
 * "Paid" = goods QC accepted into the store, at the purchase order rate. An
 * item not bought in the period takes its last purchase rate before it, and
 * failing that the value it is carried at in stock — the report says which.
 *
 * Because both columns use the same rate, the difference between them is
 * only what the floor used over or under the recipe, and what it lost in
 * filling. Batch cost = raw material + empty pouches + making cost (Plant
 * Settings, per cooked kg). Per kg: the recipe on the kg it expects to fill
 * (batch size less its expected loss), actual on the kg actually filled.
 * The choice changes this report only — not the stock value.
 *
 * Material cooked here for other recipes (ginger garlic paste) has its own
 * row, at the value it is carried at; the total leaves it out, because its
 * cost is already in the batches that used it.
 */

const BASES = ['average', 'lowest', 'highest', 'last'];
const sum = (list, pick) => list.reduce((s, x) => s + (Number(pick(x)) || 0), 0);
const perKg = (cost, kg) => (kg > 0 ? round2(cost / kg) : 0);
const pctOf = (part, whole) => (whole > 0 ? round2((part / whole) * 100) : 0);

/**
 * One rate per item for the period on the chosen basis:
 * Map(itemId → { rate, from: 'period'|'before'|'book'|'none', lastDay }).
 */
async function ratesFor(items, { from, to, basis }) {
  const ids = items.map((i) => i._id);
  const moves = await PmsMove.find({
    docType: 'qc', from: 'qc_hold', to: { $ne: 'vendor_return' }, reversal: false, reversedBy: null,
    item: { $in: ids }, dayKey: { $lte: to }, qty: { $gt: 0 },
  })
    .select('item qty value dayKey date')
    .sort({ dayKey: 1, date: 1 })
    .lean();
  const byItem = new Map();
  for (const m of moves) {
    const list = byItem.get(String(m.item)) || [];
    list.push(m);
    byItem.set(String(m.item), list);
  }
  const out = new Map();
  for (const item of items) {
    const list = byItem.get(String(item._id)) || [];
    const inPeriod = list.filter((m) => m.dayKey >= from);
    const last = list[list.length - 1];
    const rateOf = (m) => m.value / m.qty;
    let rate = 0;
    let source = 'none';
    if (inPeriod.length && basis !== 'last') {
      source = 'period';
      if (basis === 'average') rate = sum(inPeriod, (m) => m.value) / sum(inPeriod, (m) => m.qty);
      else if (basis === 'lowest') rate = Math.min(...inPeriod.map(rateOf));
      else rate = Math.max(...inPeriod.map(rateOf));
    } else if (last) {
      source = last.dayKey >= from ? 'period' : 'before';
      rate = rateOf(last);
    } else if (item.avgCost > 0 || item.lastCost > 0) {
      source = 'book';
      rate = item.avgCost || item.lastCost;
    }
    out.set(String(item._id), { rate: round2(rate), from: source, lastDay: last?.dayKey || '' });
  }
  return out;
}

async function cop({ from, to, basis = 'average' }) {
  if (!BASES.includes(basis)) basis = 'average';
  const batches = await PmsBatch.find({ status: 'posted', date: { $gte: dayToDate(from), $lte: dayToDate(to) } })
    .select('number date bom bomRoot bomName bomVersion plannedKg expectedWastagePct uses outputs totals')
    .sort({ date: 1, number: 1 })
    .lean();

  const itemIds = new Set();
  for (const b of batches) {
    for (const u of b.uses || []) itemIds.add(String(u.item));
    for (const o of b.outputs || []) if (o.pouchItem) itemIds.add(String(o.pouchItem));
  }
  const [items, boms] = await Promise.all([
    PmsItem.find({ _id: { $in: [...itemIds] } }).select('code name unit type avgCost lastCost').lean(),
    PmsBom.find({ _id: { $in: [...new Set(batches.map((b) => String(b.bom)))] } }).select('rootId version name batchPrefix').lean(),
  ]);
  const itemOf = new Map(items.map((i) => [String(i._id), i]));
  const bomOf = new Map(boms.map((b) => [String(b._id), b]));
  const rates = await ratesFor(items, { from, to, basis });
  const rateOf = (id) => rates.get(String(id))?.rate || 0;

  const rows = batches.map((b) => {
    const lines = new Map();
    const line = (id) => {
      const key = String(id);
      if (!lines.has(key)) {
        const item = itemOf.get(key) || { name: 'Item', unit: '', code: '' };
        lines.set(key, { item: { _id: key, code: item.code, name: item.name, unit: item.unit, type: item.type }, bomQty: 0, actualQty: 0, rate: rateOf(key) });
      }
      return lines.get(key);
    };
    for (const u of b.uses || []) {
      const l = line(u.item);
      l.bomQty += u.plannedQty || 0;
      l.actualQty += u.qty || 0;
    }
    // Empty pouches: the recipe allows one per pouch filled; actual is what the
    // machine used, spoiled ones included.
    let pouches = 0;
    for (const o of b.outputs || []) {
      const filled = (o.goodQty || 0) + (o.rejectedQty || 0) + (o.sampleQty || 0);
      if (!o.loose) pouches += o.goodQty || 0;
      if (!o.pouchItem) continue;
      const l = line(o.pouchItem);
      l.bomQty += filled;
      l.actualQty += o.pouchQty || 0;
    }
    const list = [...lines.values()].map((l) => ({
      ...l,
      bomQty: round3(l.bomQty),
      actualQty: round3(l.actualQty),
      bomValue: round2(l.bomQty * l.rate),
      actualValue: round2(l.actualQty * l.rate),
      diffValue: round2((l.actualQty - l.bomQty) * l.rate),
    }));
    const making = round2((b.totals?.makingRate || 0) * (b.plannedKg || 0));
    const bomCost = round2(sum(list, (l) => l.bomValue) + making);
    const actualCost = round2(sum(list, (l) => l.actualValue) + making);
    const expectedKg = round3((b.plannedKg || 0) * (1 - (b.expectedWastagePct || 0) / 100));
    const filledKg = round3(b.totals?.filledKg || 0);
    const bomPerKg = perKg(bomCost, expectedKg);
    const actualPerKg = perKg(actualCost, filledKg);
    const recipe = bomOf.get(String(b.bom));
    return {
      _id: b._id,
      number: b.number,
      date: b.date,
      product: {
        root: String(b.bomRoot || recipe?.rootId || b.bom),
        name: b.bomName || recipe?.name || 'Recipe',
        code: recipe?.batchPrefix || '',
        recipe: recipe ? `${recipe.batchPrefix}-v${recipe.version}` : `v${b.bomVersion || 1}`,
      },
      loose: isLooseBatch(b),
      plannedKg: b.plannedKg || 0,
      expectedKg,
      filledKg,
      goodKg: round3(b.totals?.goodKg || 0),
      pouches,
      making,
      bomCost,
      actualCost,
      diff: round2(actualCost - bomCost),
      bomPerKg,
      actualPerKg,
      diffPerKg: filledKg > 0 && expectedKg > 0 ? round2(actualPerKg - bomPerKg) : null,
      diffPct: filledKg > 0 && bomPerKg > 0 ? pctOf(actualPerKg - bomPerKg, bomPerKg) : null,
      lines: list.sort((x, y) => Math.abs(y.diffValue) - Math.abs(x.diffValue)),
    };
  });

  // Product-wise: every batch of one recipe, whatever version it was made with.
  const products = new Map();
  for (const r of rows) {
    const key = r.product.root;
    if (!products.has(key)) products.set(key, { product: { ...r.product, recipes: [] }, rows: [] });
    const p = products.get(key);
    if (!p.product.recipes.includes(r.product.recipe)) p.product.recipes.push(r.product.recipe);
    p.rows.push(r);
  }
  const total = (list) => {
    const bomCost = round2(sum(list, (r) => r.bomCost));
    const actualCost = round2(sum(list, (r) => r.actualCost));
    const expectedKg = round3(sum(list, (r) => r.expectedKg));
    const filledKg = round3(sum(list, (r) => r.filledKg));
    const bomPerKg = perKg(bomCost, expectedKg);
    const actualPerKg = perKg(actualCost, filledKg);
    return {
      batches: list.length,
      plannedKg: round3(sum(list, (r) => r.plannedKg)),
      expectedKg,
      filledKg,
      pouches: sum(list, (r) => r.pouches),
      bomCost,
      actualCost,
      diff: round2(actualCost - bomCost),
      bomPerKg,
      actualPerKg,
      diffPerKg: filledKg > 0 && expectedKg > 0 ? round2(actualPerKg - bomPerKg) : null,
      diffPct: filledKg > 0 && bomPerKg > 0 ? pctOf(actualPerKg - bomPerKg, bomPerKg) : null,
    };
  };
  const productRows = [...products.values()]
    .map((p) => ({ product: p.product, loose: p.rows.every((r) => r.loose), ...total(p.rows) }))
    .sort((a, b) => a.product.name.localeCompare(b.product.name));

  // Items priced from outside the period, so management knows.
  const notes = items
    .map((i) => ({ item: { _id: i._id, code: i.code, name: i.name, unit: i.unit }, ...rates.get(String(i._id)) }))
    .filter((r) => r.from !== 'period')
    .sort((a, b) => a.item.name.localeCompare(b.item.name));

  return {
    period: { from, to },
    basis,
    batches: rows,
    products: productRows,
    total: total(rows.filter((r) => !r.loose)),
    rates: items
      .map((i) => ({ item: { _id: i._id, code: i.code, name: i.name, unit: i.unit, type: i.type }, ...rates.get(String(i._id)) }))
      .sort((a, b) => a.item.name.localeCompare(b.item.name)),
    notes,
  };
}

module.exports = { cop, BASES };
