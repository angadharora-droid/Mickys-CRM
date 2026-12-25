const PmsItem = require('../models/PmsItem');
const PmsBom = require('../models/PmsBom');
const PmsMove = require('../models/PmsMove');
const PmsIndent = require('../models/PmsIndent');
const PmsPo = require('../models/PmsPo');
const PmsOut = require('../models/PmsOut');
const PmsBatch = require('../models/PmsBatch');
const SalesOrder = require('../models/SalesOrder');
const ProductionPlan = require('../models/ProductionPlan');
const Setting = require('../models/Setting');
const stock = require('./pmsStock.service');
const floor = require('./pmsFloor.service');
const { istDateKey } = require('../utils/istDate');
const { round2, round3, nameKey, dayToDate } = require('../config/pms');

/**
 * The working behind the monthly plan (models/PmsPlan.js):
 *
 *   demand     average of the last three full months + open orders, per item
 *   kilos      what the planner types for each product; demand + to keep −
 *              in the store is shown as a suggestion. Planned and cooked in
 *              kilos, never in batches: 600 kg of a product is one cook. The
 *              pouch sizes are production's to fill in (user, 2026-12-19)
 *   material   kilos × the recipe
 *   to buy     material − in the plant − on its way
 *
 * A recipe's ingredient can be made here too: pouches of another SFG, or a
 * raw material another recipe cooks and keeps loose (ginger garlic paste).
 * The plan then cooks that as well, the working day before it is first used
 * in a week, instead of buying it.
 *
 * Nothing here moves stock. The plan only reads the books and raises an
 * indent when it is approved.
 */

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const monthLabel = (month) => {
  const [y, m] = String(month).split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
};
const addMonths = (month, n) => {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
/** The instant an IST month begins. */
const monthStart = (month) => new Date(`${month}-01T00:00:00+05:30`);
const daysOf = (month) => {
  const [y, m] = String(month).split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
};
const isSunday = (dayKey) => new Date(`${dayKey}T00:00:00.000Z`).getUTCDay() === 0;
const today = () => istDateKey(new Date());
const nextDay = (day) => new Date(dayToDate(day).getTime() + 86400000).toISOString().slice(0, 10);
const currentMonth = () => today().slice(0, 7);

/**
 * The three months the average is taken over: the last three that are over.
 * A plan made on the 25th for next month leaves the running month out — it is
 * not a full month yet.
 */
function historyMonthsFor(month) {
  const lastFull = addMonths(currentMonth(), -1);
  const before = addMonths(month, -1);
  const last = before < lastFull ? before : lastFull;
  return [addMonths(last, -2), addMonths(last, -1), last];
}

const idOf = (v) => String(v?._id || v);

/**
 * A sales-order line is tied to a plant item by the item's Tally name, else by
 * its own name — the same rule the dispatch screen uses.
 */
function matcher(products) {
  const byKey = new Map();
  for (const p of products) if (p.tallyName) byKey.set(nameKey(p.tallyName), p);
  for (const p of products) if (!byKey.has(nameKey(p.name))) byKey.set(nameKey(p.name), p);
  return (line) => byKey.get(line.nameKey) || byKey.get(nameKey(line.tallyItem)) || byKey.get(nameKey(line.name)) || null;
}

/**
 * What was sold in each of the months, per plant item: the larger of what the
 * sales orders booked and what the stores dispatched, so a sale is counted
 * once whichever book saw it. Returns { sold: Map(itemId → [q, q, q]),
 * unmatched: Set(names) }.
 */
async function soldByMonth(months, match) {
  const from = months[0];
  const until = addMonths(months[months.length - 1], 1);
  const blank = () => months.map(() => 0);
  const booked = new Map();
  const sent = new Map();
  const unmatched = new Set();
  const bump = (map, id, idx, qty) => {
    if (!map.has(id)) map.set(id, blank());
    map.get(id)[idx] += Number(qty) || 0;
  };

  const orders = await SalesOrder.find({ status: { $ne: 'cancelled' }, createdAt: { $gte: monthStart(from), $lt: monthStart(until) } })
    .select('createdAt items.name items.nameKey items.tallyItem items.qty')
    .lean();
  for (const o of orders) {
    const idx = months.indexOf(istDateKey(o.createdAt).slice(0, 7));
    if (idx < 0) continue;
    for (const line of o.items || []) {
      const p = match(line);
      if (p) bump(booked, String(p._id), idx, line.qty);
      else if (line.name) unmatched.add(line.name);
    }
  }

  const moves = await PmsMove.aggregate([
    { $match: { docType: 'dispatch', to: 'customer', reversal: false, reversedBy: null, dayKey: { $gte: `${from}-01`, $lt: `${until}-01` } } },
    { $group: { _id: { item: '$item', month: { $substrBytes: ['$dayKey', 0, 7] } }, qty: { $sum: '$qty' } } },
  ]);
  for (const m of moves) {
    const idx = months.indexOf(m._id.month);
    if (idx >= 0) bump(sent, String(m._id.item), idx, m.qty);
  }

  const sold = new Map();
  for (const id of new Set([...booked.keys(), ...sent.keys()])) {
    const b = booked.get(id) || blank();
    const s = sent.get(id) || blank();
    sold.set(id, months.map((_, i) => round3(Math.max(b[i], s[i]))));
  }
  return { sold, unmatched };
}

/**
 * What is on sales orders that have not left the plant yet, per plant item:
 * orders still open, confirmed or invoiced, less anything the stores have
 * already dispatched against them.
 */
async function openOrderQty(match) {
  const orders = await SalesOrder.find({ status: { $in: ['open', 'confirmed', 'invoiced'] } })
    .select('items.name items.nameKey items.tallyItem items.qty')
    .lean();
  const unmatched = new Set();
  const wanted = new Map(); // orderId|itemId → qty
  for (const o of orders) {
    for (const line of o.items || []) {
      const p = match(line);
      if (!p) {
        if (line.name) unmatched.add(line.name);
        continue;
      }
      const key = `${o._id}|${p._id}`;
      wanted.set(key, (wanted.get(key) || 0) + (Number(line.qty) || 0));
    }
  }
  if (wanted.size) {
    const gone = await PmsOut.find({ kind: 'dispatch', status: 'posted', salesOrder: { $in: orders.map((o) => o._id) } })
      .select('salesOrder lines.item lines.qty')
      .lean();
    for (const d of gone) {
      for (const l of d.lines) {
        const key = `${d.salesOrder}|${l.item}`;
        if (wanted.has(key)) wanted.set(key, wanted.get(key) - l.qty);
      }
    }
  }
  const open = new Map();
  for (const [key, qty] of wanted) {
    if (qty <= 0) continue;
    const id = key.split('|')[1];
    open.set(id, round3((open.get(id) || 0) + qty));
  }
  return { open, unmatched };
}

/** Where each raw or packing item stands: in the plant, and on its way. */
async function availability(itemIds) {
  const blank = () => ({ inStore: 0, onFloor: 0, inQc: 0, onOrder: 0, onIndent: 0 });
  const map = new Map(itemIds.map((id) => [String(id), blank()]));
  if (!itemIds.length) return map;
  const [held, indents, orders, kept] = await Promise.all([
    // Expired material is not there to make anything with.
    stock.balances({ items: itemIds, locations: ['rm_store', 'floor', 'qc_hold'], skipExpired: true }),
    PmsIndent.find({ kind: 'purchase', status: { $in: ['open', 'pending'] }, 'lines.item': { $in: itemIds } }).select('lines').lean(),
    PmsPo.find({ status: { $in: ['draft', 'pending', 'approved'] }, 'lines.item': { $in: itemIds } }).select('lines').lean(),
    floor.keptForBatches(),
  ]);
  const add = (id, field, qty) => {
    const row = map.get(String(id));
    if (row) row[field] = round3(row[field] + qty);
  };
  const FIELD = { rm_store: 'inStore', floor: 'onFloor', qc_hold: 'inQc' };
  for (const b of held) add(b.item, FIELD[b.location], b.qty);
  // What the Day Store keeps for batches already started is not there for the
  // rest of the plan: the plan's need leaves those batches out as well.
  for (const [id, row] of map) row.onFloor = round3(Math.max(0, row.onFloor - floor.keptQty(kept, id)));
  for (const d of indents) for (const l of d.lines) add(l.item, 'onIndent', Math.max(0, l.qty - l.orderedQty));
  for (const d of orders) for (const l of d.lines) add(l.item, 'onOrder', Math.max(0, l.qty - (l.receivedQty || 0)));
  return map;
}

const whole = (n) => Math.max(0, Math.ceil((Number(n) || 0) - 1e-9));
const sumKg = (list, pick) => round3(list.reduce((s, x) => s + (Number(pick(x)) || 0), 0));
/** What is left of each cooked kilo after the loss the recipe expects. */
const keepOf = (pct) => 1 - Math.min(Math.max(Number(pct) || 0, 0), 99) / 100;
/** Weighed things run to grams; pouches, cartons and the like are whole. */
const WEIGHED = ['kg', 'g', 'ltr', 'ml'];

/**
 * A plan made in batches (before 2026-12-19), read in kilos: a batch was the
 * recipe's own size. Changes the plan it is given — a document or a plain
 * object — and leaves one already in kilos alone.
 */
function inKilos(plan) {
  if (!plan) return plan;
  let old = false;
  const size = new Map();
  for (const r of plan.recipes || []) {
    size.set(String(r.bomRoot), r.batchSizeKg || 0);
    if (r.kg !== null && r.kg !== undefined) continue;
    old = true;
    r.kg = round3((r.batches || 0) * (r.batchSizeKg || 0));
    r.suggestedKg = round3((r.suggestedBatches || 0) * (r.batchSizeKg || 0));
    r.kgSet = Boolean(r.batchesSet);
  }
  for (const d of plan.days || []) {
    if (d.kg === null || d.kg === undefined) d.kg = round3((d.batches || 0) * (size.get(String(d.bomRoot)) || 0));
  }
  if (old && plan.totals) {
    plan.totals.kg = sumKg(plan.recipes, (r) => r.kg);
    plan.totals.recipes = plan.recipes.filter((r) => r.kg > 0).length;
  }
  return plan;
}

/**
 * The recipes in use and how they feed each other.
 *   makerOf   item id → the recipe that makes it (the first that lists it)
 *   order     the recipes with every user of a thing before its maker, so a
 *             plan worked down the list knows what is asked of each in full
 */
async function kitchen() {
  const boms = await PmsBom.find({ status: 'active', kind: { $ne: 'fg' } }).sort({ name: 1 }).lean();
  const ids = new Set(boms.flatMap((b) => [...(b.ingredients || []), ...(b.outputs || [])].map((l) => String(l.item))));
  const items = await PmsItem.find({ _id: { $in: [...ids] } }).select('name unit type packGrams pouchItem').lean();
  const itemOf = new Map(items.map((i) => [String(i._id), i]));
  const makerOf = new Map();
  for (const b of boms) for (const o of b.outputs || []) if (!makerOf.has(String(o.item))) makerOf.set(String(o.item), b);

  const order = [];
  const state = new Map(); // root → 'open' while its makers are being walked, then 'done'
  const loops = new Set();
  const walk = (bom) => {
    const root = String(bom.rootId);
    if (state.get(root) === 'done') return;
    state.set(root, 'open');
    for (const ing of bom.ingredients || []) {
      const maker = makerOf.get(String(ing.item));
      if (!maker) continue;
      // Recipes cannot be saved in a ring; one made by hand is not followed round.
      if (state.get(String(maker.rootId)) === 'open') loops.add(maker.name);
      else walk(maker);
    }
    state.set(root, 'done');
    order.unshift(bom);
  };
  [...boms].reverse().forEach(walk);
  return { boms, itemOf, makerOf, order, loops: [...loops] };
}

/** The empty pouch a size is filled into: the recipe's, else the item card's. */
function pouchFor(bom, item) {
  const out = (bom?.outputs || []).find((o) => String(o.item) === String(item._id));
  const id = out?.pouchItem || item.pouchItem;
  return id ? String(id) : '';
}

const isOlder = (p) => p.suggestedMake === null || p.suggestedMake === undefined;

/**
 * The kilos the planner typed for each recipe (root → kg). Only the planner
 * decides what to make: nothing is filled in (user, 2026-12-19). On a draft
 * made in pouches it is what those pouches came to, bar the figures the system
 * had filled in itself.
 */
function typedKilos(plan) {
  const out = new Map();
  for (const r of plan.recipes || []) {
    const root = String(r.bomRoot);
    let kg = r.makeKg;
    if ((kg === null || kg === undefined) && r.kgSet) kg = r.kg;
    if (kg === null || kg === undefined) {
      const own = (plan.products || []).filter((p) => String(p.bomRoot || '') === root && (!isOlder(p) || p.demandSet || p.safetySet || plan.submittedAt));
      kg = sumKg(own, (p) => ((p.toMake || 0) * (p.packGrams || 0)) / 1000) / keepOf(r.expectedWastagePct);
    }
    out.set(root, whole(kg));
  }
  return out;
}

/**
 * Works the whole plan out again from the books as they stand, keeping what
 * the planner typed. `edits`:
 *   recipes   [{ bom (root id), kg }] — kilos to cook, 0 is none
 * Changes the plan document in place; the caller saves it.
 */
async function workOut(plan, edits = {}) {
  inKilos(plan);
  const wasKg = new Map((plan.recipes || []).map((r) => [String(r.bomRoot), r.kg || 0]));
  const [items, cook] = await Promise.all([
    // Pouches only: a box can hold any pouches, mixed (user, 2026-12-10), so
    // boxes are not planned product by product. Pouch stock counts both the
    // SFG store (loose) and the FG store (packed).
    PmsItem.find({ type: 'sfg', isActive: true })
      .select('name code unit type minLevel tallyName packGrams pouchItem')
      .sort({ name: 1 })
      .lean(),
    kitchen(),
  ]);
  const { makerOf, itemOf } = cook;
  const months = historyMonthsFor(plan.month);
  const match = matcher(items);
  const [{ sold, unmatched: unsold }, { open, unmatched: unopen }, held] = await Promise.all([
    soldByMonth(months, match),
    openOrderQty(match),
    stock.balances({ items: items.map((i) => i._id), locations: ['sfg_store', 'fg_store'], skipExpired: true }),
  ]);
  const inStore = new Map();
  for (const b of held) inStore.set(b.item, round3((inStore.get(b.item) || 0) + b.qty));

  const typed = typedKilos(plan);
  for (const e of edits.recipes || []) typed.set(String(e.bom), whole(e.kg));
  // The days of an older plan that had been sent are days somebody stood by.
  if (plan.submittedAt && plan.days?.length && (plan.products || []).some(isOlder)) plan.daysSet = true;
  const warnings = [];

  // ---- Step 1: what sells, what to keep and what is there, pouch by pouch ----
  const lines = items.map((item) => {
    const id = String(item._id);
    const history = sold.get(id) || months.map(() => 0);
    const avgQty = Math.round(history.reduce((s, q) => s + q, 0) / months.length);
    const openQty = whole(open.get(id));
    const suggested = avgQty + openQty;
    return {
      item: item._id,
      type: item.type,
      madeFrom: item.type === 'fg' ? item.madeFrom || null : null,
      unitsPerPack: item.type === 'fg' ? item.unitsPerPack || 0 : 0,
      packGrams: item.type === 'sfg' ? item.packGrams || 0 : 0,
      bomRoot: makerOf.get(id)?.rootId || null,
      history, avgQty, openQty, suggested, demand: suggested, safety: whole(item.minLevel),
      stock: inStore.get(id) || 0,
      forPacking: 0, forCooking: 0, suggestedMake: 0,
      _item: item,
    };
  });

  // ---- Step 2: the kilos to cook, and what they take ----
  // Down the kitchen's order: by the time a recipe is reached, everything that
  // uses what it makes has already said how much.
  const need = new Map(); // raw / packing item → quantity
  const pouchesFor = new Map(); // pouch item → pouches other recipes take
  const add = (map, id, qty) => {
    if (id && qty > 0) map.set(String(id), round3((map.get(String(id)) || 0) + qty));
  };
  const toFill = (l) => {
    l.forCooking = whole(pouchesFor.get(String(l.item)));
    l.suggestedMake = whole(l.demand + l.safety + l.forPacking + l.forCooking - l.stock);
  };
  const looseIds = [...makerOf.keys()].filter((id) => itemOf.get(id) && itemOf.get(id).type !== 'sfg');
  const looseAt = await availability(looseIds);
  const about = (id) => {
    const at = looseAt.get(id);
    return at ? at.inStore + at.onFloor + at.inQc + at.onOrder + at.onIndent : 0;
  };

  const emptyPouches = new Map(); // empty pouch → names of the sizes on the plan it is filled with
  const worked = new Map();
  for (const bom of cook.order) {
    const root = String(bom.rootId);
    const outs = lines.filter((l) => String(l.bomRoot || '') === root);
    outs.forEach(toFill);
    const fills = outs.filter((l) => l.packGrams > 0);
    // Kept loose, in kilos, for the recipes that use it.
    const looseKg = sumKg(
      (bom.outputs || []).map((o) => String(o.item)).filter((id) => looseIds.includes(id) && makerOf.get(id) === bom),
      (id) => Math.max(0, (need.get(id) || 0) - about(id))
    );
    const keep = keepOf(bom.expectedWastagePct);
    // What fills pouches is planned in kilos, also when its pouch is marked not
    // in use or another recipe fills the same one. Only loose paste is not.
    const loose = !(bom.outputs || []).some((o) => itemOf.get(String(o.item))?.type === 'sfg');
    const makeKg = loose ? 0 : typed.get(root) || 0;
    const kg = whole(makeKg + looseKg / keep);
    const plannedKg = round3(kg * keep);
    // Pouches of it other recipes open, beyond what is in the store.
    const openedKg = sumKg(fills, (l) => (Math.max(0, l.forCooking - l.stock) * l.packGrams) / 1000);
    if (openedKg > makeKg * keep + 0.1) {
      warnings.push(`Other recipes on this plan use ${bom.name}: at least ${whole(openedKg / keep)} kg of it must be made`);
    }

    if (kg > 0) {
      for (const ing of bom.ingredients || []) {
        const qty = bom.batchSizeKg > 0 ? (kg * ing.qty) / bom.batchSizeKg : 0;
        add(itemOf.get(String(ing.item))?.type === 'sfg' ? pouchesFor : need, ing.item, qty);
      }
      if (makeKg > 0) {
        for (const l of fills) {
          const pouch = pouchFor(bom, l._item);
          if (pouch) emptyPouches.set(pouch, [...(emptyPouches.get(pouch) || []), l._item.name]);
        }
      }
    }
    worked.set(root, {
      bom: bom._id, bomRoot: bom.rootId, name: bom.name, version: bom.version,
      batchSizeKg: bom.batchSizeKg, expectedWastagePct: bom.expectedWastagePct || 0,
      makeKg, suggestedKg: whole(sumKg(fills, (l) => (l.suggestedMake * l.packGrams) / 1000) / keep),
      kgNeeded: round3(makeKg * keep + looseKg), forCookingKg: round3(looseKg + Math.min(openedKg, makeKg * keep)), kg, plannedKg,
      loose,
    });
  }
  // In the order the recipes are listed everywhere else: by name.
  const recipes = cook.boms.map((b) => worked.get(String(b.rootId))).filter(Boolean);

  for (const l of lines) {
    if (l.bomRoot) continue;
    toFill(l);
    if (l.forCooking > l.stock) warnings.push(`Recipes on this plan use ${l.forCooking} ${l._item.unit} of ${l._item.name}, and no approved recipe makes it`);
  }
  if (cook.loops.length) warnings.push(`These recipes use each other in a ring, so their kilos may be short: ${cook.loops.join(', ')}`);
  // Empty pouches and box material (cartons, tape) are not worked out here:
  // the size is decided in production, the box at packing. They are bought to
  // their minimum level; the pouches in the plant are shown, to be looked at.

  // ---- Step 3: material, less what is here and on its way ----
  const materialItems = need.size || emptyPouches.size
    ? await PmsItem.find({ _id: { $in: [...new Set([...need.keys(), ...emptyPouches.keys()])] } }).select('name unit type avgCost lastCost isActive').lean()
    : [];
  const where = await availability(materialItems.map((i) => i._id));
  const materials = materialItems
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => {
      const id = String(item._id);
      const at = where.get(id);
      const qty = need.get(id) || 0;
      const short = round3(Math.max(0, qty - at.inStore - at.onFloor - at.inQc - at.onOrder - at.onIndent));
      // Cooked here: the plan makes it, purchase is not asked for it.
      const madeHere = makerOf.has(id);
      const toBuy = madeHere ? 0 : short;
      const rate = item.avgCost || item.lastCost || 0;
      return { item: item._id, need: qty, ...at, madeHere, toMake: madeHere ? short : 0, toBuy, rate, value: round2(toBuy * rate), pouch: !need.has(id), fills: emptyPouches.get(id) || [] };
    });

  const strangers = new Set([...unsold, ...unopen]);
  if (strangers.size) {
    const names = [...strangers].sort();
    warnings.push(
      `${names.length} sales-order item${names.length === 1 ? ' is' : 's are'} not tied to a plant item, so ${names.length === 1 ? 'its' : 'their'} sales are not counted: ` +
        `${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}. Put the Tally name on the item card to tie them.`
    );
  }

  plan.historyMonths = months;
  plan.products = lines.map(({ _item, ...l }) => l);
  plan.recipes = recipes;
  plan.materials = materials;
  plan.warnings = warnings.slice(0, 40);
  plan.totals = {
    kg: sumKg(recipes, (r) => r.kg),
    recipes: recipes.filter((r) => r.kg > 0).length,
    toBuyLines: materials.filter((m) => m.toBuy > 0).length,
    toBuyValue: round2(materials.reduce((s, m) => s + m.value, 0)),
  };
  plan.computedAt = new Date();
  keepDays(plan, wasKg);
  return plan;
}

/**
 * The days as the planner set them, bar recipes that have left the plan.
 * Nothing is put on a day by itself (user, 2026-12-19): the planner does, or
 * asks for the month to be spread. A product whole on one day stays whole
 * there when its kilos change, and leaves its days when it is no longer made,
 * so a figure changed in "What to make" is not to be put right twice.
 *   wasKg   root → the kilos the plan had before it was worked out again
 */
function keepDays(plan, wasKg = new Map()) {
  const now = new Map(plan.recipes.map((r) => [String(r.bomRoot), r.kg]));
  const kept = plan.daysSet ? plan.days.filter((d) => now.has(String(d.bomRoot)) && d.kg > 0) : [];
  plan.days = kept.filter((d) => {
    const root = String(d.bomRoot);
    const was = wasKg.get(root) || 0;
    if (!(was > 0)) return true; // put there without being on the month's plan
    if (!(now.get(root) > 0)) return false;
    const alone = kept.filter((x) => String(x.bomRoot) === root).length === 1;
    if (alone && Math.abs(d.kg - was) < 0.1) d.kg = now.get(root);
    return true;
  });
}

/**
 * Kilos put on the days of a draft count as kilos to make: a product put on a
 * day without being in "What to make" left the plan at 0 kg, and it could not
 * be sent (user, 2026-12-25: "why its not going on step 3"). Raises the
 * month's kilos to what the days hold and works the plan out again. `roots`
 * are products just given more on a day; without it only those the month has
 * nothing of are raised, so a figure the planner lowered stays lowered.
 * Returns the recipes raised.
 */
async function countDays(plan, roots = null) {
  if (plan.status !== 'draft') return [];
  const edits = [];
  for (const r of plan.recipes || []) {
    const root = String(r.bomRoot);
    if (r.loose || (roots ? !roots.has(root) : r.kg > 0)) continue;
    const onDays = sumKg(plan.days.filter((d) => String(d.bomRoot) === root), (d) => d.kg);
    if (onDays > (r.kg || 0) + 0.1) edits.push({ bom: root, kg: (r.makeKg || 0) + onDays - (r.kg || 0) });
  }
  if (!edits.length) return [];
  await workOut(plan, { recipes: edits });
  return plan.recipes.filter((r) => edits.some((e) => e.bom === String(r.bomRoot)));
}

/** A cook that is one of several is put at a round figure: 450 kg, not 427. */
const ROUND_KG = 50;
/** Less than this of a paste is not worth a cook of its own: it joins the one beside it. */
const SMALL_KG = 10;

/** The Monday of a day's week, to group days by the week they are in. */
const weekOf = (day) => {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/**
 * The month's kilos spread over the working days left in it (Sundays off), when
 * the planner asks for it:
 *
 *  - a product is cooked as few times as it can be — its kilos over the most
 *    cooked of one product in a day (Plant Settings) — spaced through the
 *    month, each cook on the emptiest day of its stretch;
 *  - what other recipes use is cooked once for each week's use, on the working
 *    day before the first of it (or that day, at the very start); a few kilos
 *    are cooked with the week before.
 *
 * On an approved plan the days gone by are what the floor worked to: they
 * stay, and only the kilos they did not take are spread.
 */
function placeDays(plan, cook, maxCookKg = 0) {
  const onPlan = new Map(plan.recipes.map((r) => [String(r.bomRoot), r]));
  const from = plan.month === currentMonth() ? today() : `${plan.month}-01`;
  const gone = plan.status === 'approved' ? plan.days.filter((d) => d.date < from && onPlan.has(String(d.bomRoot))) : [];
  const toPlace = (r) => round3(Math.max(0, r.kg - sumKg(gone.filter((d) => String(d.bomRoot) === String(r.bomRoot)), (d) => d.kg)));
  const working = daysOf(plan.month).filter((d) => d >= from && !isSunday(d));
  const n = working.length;
  const load = working.map(() => 0); // kilos already on each day
  const placed = new Map(); // root → kilos on each day
  const put = (root, i, kg) => {
    if (!(kg > 0)) return;
    if (!placed.has(root)) placed.set(root, working.map(() => 0));
    placed.get(root)[i] = round3(placed.get(root)[i] + kg);
    load[i] += kg;
  };
  /** Near-equal cooks in round kilos (the last takes what is left), each on the emptiest day of its stretch. */
  const spread = (root, kg) => {
    const cooks = Math.min(n, maxCookKg > 0 ? Math.ceil(kg / maxCookKg - 1e-9) : 1);
    const even = kg / cooks;
    const round = Math.ceil(even / ROUND_KG - 1e-9) * ROUND_KG;
    const size = maxCookKg > 0 && round > maxCookKg ? Math.max(even, maxCookKg) : round;
    let done = 0;
    for (let i = 0; i < cooks; i += 1) {
      const upTo = i === cooks - 1 ? kg : Math.min(kg, round3(size * (i + 1)));
      const start = Math.floor((i * n) / cooks);
      const end = Math.max(start + 1, Math.floor(((i + 1) * n) / cooks));
      let at = start;
      for (let k = start + 1; k < end; k += 1) if (load[k] < load[at] - 1e-9) at = k;
      put(root, at, round3(upTo - done));
      done = upTo;
    }
  };
  /** Kilos of `bom` the recipes already placed take from it, day by day. */
  const usedByDay = (bom) => {
    const use = working.map(() => 0);
    for (const [root, kgs] of placed) {
      const user = cook.order.find((b) => String(b.rootId) === root);
      if (!user || !(user.batchSizeKg > 0)) continue;
      for (const ing of user.ingredients || []) {
        if (cook.makerOf.get(String(ing.item)) !== bom) continue;
        const item = cook.itemOf.get(String(ing.item));
        const kgEach = item?.type === 'sfg' ? (item.packGrams || 0) / 1000 : 1;
        kgs.forEach((kg, i) => {
          use[i] += (kg * ing.qty * kgEach) / user.batchSizeKg / keepOf(bom.expectedWastagePct);
        });
      }
    }
    return use;
  };

  if (n) {
    const sold = plan.recipes.filter((r) => toPlace(r) > 0 && !(r.forCookingKg > 0));
    for (const r of sold.sort((a, b) => b.kg - a.kg)) spread(String(r.bomRoot), toPlace(r));
    for (const bom of cook.order) {
      const r = onPlan.get(String(bom.rootId));
      if (!r || !(toPlace(r) > 0) || !(r.forCookingKg > 0)) continue;
      const use = usedByDay(bom);
      const forCooking = Math.min(toPlace(r), whole(r.forCookingKg / keepOf(r.expectedWastagePct)));
      // What is already in the plant covers the first days' use.
      let covered = Math.max(0, use.reduce((s, x) => s + x, 0) - forCooking);
      const weeks = new Map(); // Monday → { first day index, kg }
      use.forEach((kg, i) => {
        const left = Math.max(0, kg - covered);
        covered = Math.max(0, covered - kg);
        if (left < 0.0005) return;
        const week = weeks.get(weekOf(working[i])) || { first: i, kg: 0 };
        week.kg += left;
        weeks.set(weekOf(working[i]), week);
      });
      const list = [];
      for (const w of weeks.values()) {
        const last = list[list.length - 1];
        if (last && (w.kg < SMALL_KG || last.kg < SMALL_KG)) last.kg += w.kg;
        else list.push(w);
      }
      let used = 0;
      let done = 0;
      list.forEach((w, i) => {
        used += w.kg;
        const upTo = i === list.length - 1 ? forCooking : Math.min(forCooking, whole(used));
        put(String(r.bomRoot), Math.max(0, w.first - 1), round3(upTo - done));
        done = Math.max(done, upTo);
      });
      // The rest of it is for sale, like any other product.
      if (toPlace(r) - done > 0.0005) spread(String(r.bomRoot), round3(toPlace(r) - done));
    }
  }

  const days = gone.map((d) => ({ date: d.date, bomRoot: d.bomRoot, kg: d.kg }));
  for (const [root, kgs] of placed) {
    kgs.forEach((kg, i) => {
      if (kg > 0) days.push({ date: working[i], bomRoot: onPlan.get(root).bomRoot, kg });
    });
  }
  plan.days = days.sort((a, b) => a.date.localeCompare(b.date));
}

/** The days spread out by the system because the planner asked: from then on they are the planner's. */
async function spreadDays(plan) {
  const [cook, setting] = await Promise.all([kitchen(), Setting.getGlobal()]);
  placeDays(plan, cook, setting.pms.maxCookKg);
  plan.daysSet = true;
}

/**
 * How the month is going against the plan: kilos cooked of each recipe, the
 * same day by day, and the pouches made.
 */
async function progress(plan) {
  const start = dayToDate(`${plan.month}-01`);
  const end = dayToDate(`${addMonths(plan.month, 1)}-01`);
  const batches = await PmsBatch.find({ date: { $gte: start, $lt: end }, status: { $in: ['requested', 'draft', 'posted'] } })
    .select('number bomRoot bomName date status plannedKg outputs.item outputs.goodQty totals.goodKg')
    .sort({ number: 1 })
    .lean();
  const recipes = {};
  const days = {};
  const made = {};
  for (const b of batches) {
    const root = String(b.bomRoot || '');
    const date = b.date.toISOString().slice(0, 10);
    const r = (recipes[root] = recipes[root] || { madeKg: 0, startedKg: 0, goodKg: 0 });
    days[date] = days[date] || {};
    const d = (days[date][root] = days[date][root] || { name: b.bomName, madeKg: 0, startedKg: 0, batches: [] });
    d.batches.push({ _id: b._id, number: b.number, status: b.status, kg: b.plannedKg });
    const field = b.status === 'posted' ? 'madeKg' : 'startedKg';
    r[field] = round3(r[field] + (b.plannedKg || 0));
    d[field] = round3(d[field] + (b.plannedKg || 0));
    if (b.status === 'posted') {
      r.goodKg = round3(r.goodKg + (b.totals?.goodKg || 0));
      for (const o of b.outputs || []) made[String(o.item)] = round3((made[String(o.item)] || 0) + (o.goodQty || 0));
    }
  }
  return { recipes, days, products: made };
}

/**
 * The pouches each day's kilos should give, by the pouch's Tally name —
 * what the Day End Report calls "planned production". Only a plan made in
 * pouches says so; one made in kilos leaves the sizes to production.
 */
async function dayEndTargets(plan) {
  const want = new Map();
  if (plan.status !== 'approved' || !plan.days.length) return want;
  const pouches = plan.products.filter((p) => p.type === 'sfg' && p.planned > 0 && p.bomRoot);
  const names = new Map(
    (await PmsItem.find({ _id: { $in: pouches.map((p) => p.item) } }).select('tallyName').lean()).map((i) => [String(i._id), (i.tallyName || '').trim()])
  );
  const recipe = new Map(plan.recipes.map((r) => [String(r.bomRoot), r]));
  for (const d of plan.days) {
    const r = recipe.get(String(d.bomRoot));
    if (!r || !(r.kg > 0)) continue;
    for (const p of pouches) {
      if (String(p.bomRoot) !== String(d.bomRoot)) continue;
      const name = names.get(String(p.item));
      if (!name) continue;
      const key = `${d.date}|${name}`;
      want.set(key, (want.get(key) || 0) + (p.planned * d.kg) / r.kg);
    }
  }
  for (const [key, qty] of want) want.set(key, Math.round(qty));
  return want;
}

/**
 * Keeps the Day End Report's planned production in step with the plan's day
 * targets — only when the plant settings ask for it. A figure somebody typed
 * on the report is never overwritten: the plan writes a day's figure only
 * where there is none, or where the one there is its own from last time.
 * Changes plan.dayEndFeed; the caller saves the plan.
 */
async function feedDayEnd(plan, user) {
  const setting = await Setting.getGlobal();
  const want = setting.pms.planFeedsDayEnd ? await dayEndTargets(plan) : new Map();
  const mine = new Map((plan.dayEndFeed || []).map((f) => [`${f.date}|${f.item}`, f.qty]));
  const keys = [...new Set([...mine.keys(), ...want.keys()])];
  if (!keys.length) return { written: 0, kept: 0 };
  const split = (key) => {
    const i = key.indexOf('|');
    return { date: key.slice(0, i), item: key.slice(i + 1) };
  };
  const dates = [...new Set(keys.map((k) => split(k).date))];
  const there = new Map((await ProductionPlan.find({ date: { $in: dates } }).lean()).map((p) => [`${p.date}|${p.item}`, p.qty]));

  const ops = [];
  const feed = [];
  let kept = 0;
  for (const key of keys) {
    const { date, item } = split(key);
    const qty = want.get(key) || 0;
    const ours = mine.has(key) && there.get(key) === mine.get(key);
    if (qty > 0) {
      if (!there.has(key) || ours) {
        ops.push({ updateOne: { filter: { date, item }, update: { $set: { qty, updatedBy: user?._id } }, upsert: true } });
        feed.push({ date, item, qty });
      } else {
        kept += 1; // typed on the report by hand — left alone
      }
    } else if (ours) {
      ops.push({ deleteOne: { filter: { date, item, qty: mine.get(key) } } });
    }
  }
  if (ops.length) await ProductionPlan.bulkWrite(ops, { ordered: false });
  plan.dayEndFeed = feed;
  return { written: feed.length, kept };
}

/**
 * What cooking one kilo of each recipe on the plan takes and gives, from the
 * recipe version the plan was made with:
 *   takes   item id → quantity per cooked kilo (raw material, pouches of
 *           another SFG if it uses them, and on a plan made in pouches the
 *           empty ones)
 *   gives   item id → quantity per cooked kilo, of what other recipes can use
 */
async function perKilo(plan) {
  const [boms, pouches] = await Promise.all([
    PmsBom.find({ _id: { $in: (plan.recipes || []).map((r) => r.bom) } }).select('rootId batchSizeKg ingredients outputs').lean(),
    PmsItem.find({ _id: { $in: (plan.products || []).filter((p) => p.bomRoot).map((p) => idOf(p.item)) } }).select('pouchItem').lean(),
  ]);
  const ids = new Set(boms.flatMap((b) => [...(b.ingredients || []), ...(b.outputs || [])].map((l) => String(l.item))));
  const makes = new Map(boms.flatMap((b) => (b.outputs || []).map((o) => [String(o.item), b])));
  const pouchOf = new Map(pouches.map((p) => [String(p._id), pouchFor(makes.get(String(p._id)), p)]).filter(([, id]) => id));
  for (const id of pouchOf.values()) ids.add(id);
  const items = new Map((await PmsItem.find({ _id: { $in: [...ids] } }).select('code name unit type').lean()).map((i) => [String(i._id), i]));
  const bomOf = new Map(boms.map((b) => [String(b.rootId), b]));
  const add = (map, id, qty) => {
    if (id && qty > 0) map.set(String(id), (map.get(String(id)) || 0) + qty);
  };
  const out = new Map();
  for (const r of plan.recipes || []) {
    const root = String(r.bomRoot);
    const bom = bomOf.get(root);
    if (!bom || !(bom.batchSizeKg > 0)) continue;
    const keep = keepOf(r.expectedWastagePct);
    const takes = new Map();
    const gives = new Map();
    for (const ing of bom.ingredients || []) add(takes, ing.item, ing.qty / bom.batchSizeKg);
    const sizes = (plan.products || []).filter((p) => String(p.bomRoot || '') === root && p.packGrams > 0);
    if (r.makeKg === null || r.makeKg === undefined) {
      const split = r.kg > 0 && sizes.some((p) => p.planned > 0);
      for (const p of sizes) {
        // The split between pouch sizes the plan settled on, else an even one.
        const each = split ? p.planned / r.kg : (keep * 1000) / p.packGrams / sizes.length;
        add(gives, idOf(p.item), each);
        add(takes, pouchOf.get(idOf(p.item)), each / keep);
      }
    } else {
      // Sizes are production's choice; the pouches other recipes open are
      // taken to be filled out of it, in the size they ask for.
      const asked = (p) => ((p.forCooking || 0) * p.packGrams) / 1000;
      const all = sumKg(sizes, asked);
      const used = r.kg > 0 ? Math.min(keep, all / r.kg) : keep;
      if (all > 0) for (const p of sizes) add(gives, idOf(p.item), (used * (asked(p) / all) * 1000) / p.packGrams);
    }
    const loose = (bom.outputs || []).map((o) => String(o.item)).filter((id) => items.get(id) && items.get(id).type !== 'sfg');
    for (const id of loose) {
      const line = (plan.materials || []).find((m) => idOf(m.item) === id);
      const share = !sizes.length ? 1 / loose.length : r.kgNeeded > 0 ? (line?.toMake || 0) / r.kgNeeded : 0;
      add(gives, id, keep * share);
    }
    out.set(root, { takes, gives });
  }
  return { recipes: out, items };
}

/**
 * What the plan's kilos between two days take and give, in items:
 *   need    raw and packing material, and pouches of an SFG used as an
 *           ingredient
 *   makes   what other recipes can use of what is cooked in those days
 * `done` (Map 'YYYY-MM-DD|bomRoot' → kilos already started) is taken off, so
 * a cook on the floor is not asked for twice.
 */
async function materialNeed(plan, from, to, done = new Map(), rates = null) {
  const { recipes, items } = rates || (await perKilo(plan));
  const need = new Map();
  const makes = new Map();
  for (const d of plan.days || []) {
    if (d.date < from || d.date > to) continue;
    const r = recipes.get(String(d.bomRoot));
    const left = Math.max(0, d.kg - (done.get(`${d.date}|${d.bomRoot}`) || 0));
    if (!r || !(left > 0)) continue;
    for (const [id, qty] of r.takes) need.set(id, (need.get(id) || 0) + qty * left);
    for (const [id, qty] of r.gives) makes.set(id, (makes.get(id) || 0) + qty * left);
  }
  const weighed = (id) => WEIGHED.includes(items.get(id)?.unit);
  for (const [id, qty] of need) need.set(id, weighed(id) ? round3(qty) : whole(round3(qty)));
  for (const [id, qty] of makes) makes.set(id, weighed(id) ? round3(qty) : Math.floor(qty + 1e-6));
  return { need, makes, items };
}

/** Kilos already started (in progress or posted), keyed 'YYYY-MM-DD|bomRoot'. */
async function startedByDay(from, to) {
  const rows = await PmsBatch.find({ date: { $gte: dayToDate(from), $lte: dayToDate(to) }, status: { $in: ['requested', 'draft', 'posted'] } })
    .select('bomRoot date status number plannedKg')
    .lean();
  const done = new Map();
  for (const b of rows) {
    const key = `${b.date.toISOString().slice(0, 10)}|${b.bomRoot}`;
    done.set(key, round3((done.get(key) || 0) + (b.plannedKg || 0)));
  }
  return { done, rows };
}

/**
 * What the approved plans need between two days, in raw and packing material.
 * Returns { need, makes: Map(itemId → qty), madeHere: Set(itemId), plans } —
 * empty maps when no approved plan covers the range. `madeHere` is what a
 * recipe cooks: never bought, whether or not these days cook it.
 */
async function needForRange(from, to) {
  const PmsPlan = require('../models/PmsPlan');
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m, 1)) months.push(m);
  const [plans, cook] = await Promise.all([PmsPlan.find({ month: { $in: months }, status: 'approved' }).lean(), kitchen()]);
  const need = new Map();
  const makes = new Map();
  const madeHere = new Set(cook.makerOf.keys());
  if (!plans.length) return { need, makes, madeHere, plans: [] };
  const { done } = await startedByDay(from, to);
  for (const plan of plans.map(inKilos)) {
    const part = await materialNeed(plan, from, to, done);
    for (const [id, qty] of part.need) need.set(id, round3((need.get(id) || 0) + qty));
    for (const [id, qty] of part.makes) makes.set(id, round3((makes.get(id) || 0) + qty));
  }
  return { need, makes, madeHere, plans: plans.map((p) => ({ _id: p._id, number: p.number, month: p.month })) };
}

/** The last day the approved plans reach, from `from` on — `from` itself when none does. */
async function lastPlannedDay(from) {
  const PmsPlan = require('../models/PmsPlan');
  const plan = await PmsPlan.findOne({ month: { $gte: from.slice(0, 7) }, status: 'approved' }).sort({ month: -1 }).select('month').lean();
  return plan ? daysOf(plan.month).pop() : from;
}

/**
 * The material a stretch of the plan's days takes — one day, or a week —
 * against what will be there for it: what is in the plant now, plus what is
 * cooked here up to then, less what the days before it take. Days gone by are
 * left out; what they did not make is cooked when it is cooked.
 */
async function materialFor(plan, from, to) {
  const now = today();
  if (to < now) return [];
  const start = from < now ? now : from;
  const monthStartDay = `${plan.month}-01`;
  const first = now > monthStartDay ? now : monthStartDay;
  const [{ done }, rates, { makerOf }] = await Promise.all([startedByDay(first, to), perKilo(plan), kitchen()]);
  const here = await materialNeed(plan, start, to, done, rates);
  const dayBefore = new Date(dayToDate(start).getTime() - 86400000).toISOString().slice(0, 10);
  const before = start > first ? await materialNeed(plan, first, dayBefore, done, rates) : { need: new Map(), makes: new Map() };
  const ids = [...here.need.keys()].filter((id) => rates.items.has(id));
  const pouches = ids.filter((id) => rates.items.get(id).type === 'sfg');
  const [at, loose] = await Promise.all([
    availability(ids.filter((id) => !pouches.includes(id))),
    pouches.length ? stock.balances({ items: pouches, locations: ['sfg_store'], skipExpired: true }) : [],
  ]);
  const get = (map, id) => map.get(id) || 0;
  return ids
    .map((id) => {
      const a = at.get(id);
      const inPlant = a ? round3(a.inStore + a.onFloor) : sumKg(loose.filter((b) => b.item === id), (b) => b.qty);
      const free = round3(Math.max(0, inPlant + get(before.makes, id) + get(here.makes, id) - get(before.need, id)));
      const item = rates.items.get(id);
      return {
        item: { _id: item._id, code: item.code, name: item.name, unit: item.unit, type: item.type },
        need: get(here.need, id), inPlant, free,
        coming: a ? round3(a.inQc + a.onOrder + a.onIndent) : 0,
        short: round3(Math.max(0, get(here.need, id) - free)),
        madeHere: makerOf.has(id),
      };
    })
    .sort((x, y) => (y.short > 0) - (x.short > 0) || x.item.name.localeCompare(y.item.name));
}

/** What is cooked on each day, written out: the same text means the same products and kilos. */
function daySigs(plan) {
  const byDay = new Map();
  for (const d of plan.days || []) {
    if (!(d.kg > 0)) continue;
    if (!byDay.has(d.date)) byDay.set(d.date, []);
    byDay.get(d.date).push(`${d.bomRoot}:${round3(d.kg)}`);
  }
  return new Map([...byDay].map(([date, list]) => [date, list.sort().join('|')]));
}

/**
 * How each planned day of an approved plan stands with management (user,
 * 2026-12-25: the daily plan is approved too): 'approved', 'returned' or
 * 'waiting'. An answer given for other products or kilos no longer counts.
 */
function dayStates(plan) {
  const out = new Map();
  if (plan?.status !== 'approved') return out;
  const answers = new Map((plan.dayDecisions || []).map((d) => [d.date, d]));
  for (const [date, sig] of daySigs(plan)) {
    const a = answers.get(date);
    out.set(date, a && a.sig === sig ? { status: a.status, sig, note: a.note || '', by: a.by || null, at: a.at || null } : { status: 'waiting', sig });
  }
  return out;
}

/** Writes management's answer on days of the plan; the caller saves it. */
function decideDays(plan, dates, status, user, note = '') {
  const sigs = daySigs(plan);
  const at = new Date();
  const given = dates.filter((date) => sigs.has(date)).map((date) => ({ date, status, sig: sigs.get(date), note, by: user._id, at }));
  plan.dayDecisions = [...(plan.dayDecisions || []).filter((d) => !dates.includes(d.date) && sigs.has(d.date)), ...given]
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** A few hundred grams off the planned figure is not work left to do. */
const leftOver = (planned, left) => (left > Math.max(0.0005, Math.min(1, planned * 0.02)) ? round3(left) : 0);

/**
 * The floor's list for a day, in kilos: per recipe, what is planned for that
 * day, what earlier days of the month left over, and what is started. A batch
 * is started from this list — `leftKg` is what may still be started, in one
 * go (user, 2026-12-19: 600 kg is made at once, not as six batches). Only
 * days management approved are on it; `today` says how this day stands. For a
 * day still to come only its own kilos count: what today has not made yet may
 * still be made today.
 */
async function dayBoard(day = today()) {
  const PmsPlan = require('../models/PmsPlan');
  const plan = inKilos(await PmsPlan.findOne({ month: day.slice(0, 7), status: 'approved' }).lean());
  if (!plan) return { plan: null, date: day, targets: [], today: null };
  const states = dayStates(plan);
  const from = day > today() ? day : `${plan.month}-01`;
  const { rows } = await startedByDay(from, day);
  const recipes = new Map(plan.recipes.map((r) => [String(r.bomRoot), r]));
  const board = new Map();
  const line = (root) => {
    if (!board.has(root)) board.set(root, { planned: new Map(), started: new Map(), postedToday: 0, open: [] });
    return board.get(root);
  };
  const bump = (map, key, kg) => map.set(key, round3((map.get(key) || 0) + kg));
  for (const d of plan.days) if (d.date >= from && d.date <= day && states.get(d.date)?.status === 'approved') bump(line(String(d.bomRoot)).planned, d.date, d.kg);
  for (const b of rows) {
    const l = line(String(b.bomRoot));
    const on = b.date.toISOString().slice(0, 10);
    bump(l.started, on, b.plannedKg || 0);
    if (on === day && b.status === 'posted') l.postedToday = round3(l.postedToday + (b.plannedKg || 0));
    if (b.status === 'draft' || b.status === 'requested') l.open.push({ _id: b._id, number: b.number, date: b.date, status: b.status, kg: b.plannedKg });
  }
  const targets = [...board.entries()]
    .map(([root, l]) => {
      const r = recipes.get(root);
      // What earlier days left undone carries forward day by day. A day that
      // made more than its plan clears older leftovers, but earns no credit
      // against the days after it.
      let carried = 0;
      for (const d of [...new Set([...l.planned.keys(), ...l.started.keys()])].filter((x) => x < day).sort()) {
        const planned = carried + (l.planned.get(d) || 0);
        carried = leftOver(planned, Math.max(0, planned - (l.started.get(d) || 0)));
      }
      const kg = l.planned.get(day) || 0;
      const startedKg = l.started.get(day) || 0;
      const leftKg = leftOver(carried + kg, Math.max(0, carried + kg - startedKg));
      return {
        bom: r?.bom || null, bomRoot: root, name: r?.name || 'Recipe', batchSizeKg: r?.batchSizeKg || 0, loose: Boolean(r?.loose),
        kg, startedKg, postedKg: l.postedToday,
        leftKg, carriedKg: round3(Math.max(0, leftKg - Math.max(0, kg - startedKg))), open: l.open,
      };
    })
    // A recipe with nothing planned today, nothing left over and nothing on the go is not on the list.
    .filter((t) => t.bom && (t.kg > 0 || t.leftKg > 0 || t.open.length > 0))
    // What other recipes use is cooked first.
    .sort((a, b) => b.loose - a.loose || a.name.localeCompare(b.name));
  return {
    plan: { _id: plan._id, number: plan.number, month: plan.month, monthLabel: monthLabel(plan.month) }, date: day, targets,
    today: states.has(day)
      ? { status: states.get(day).status, note: states.get(day).note || '', kg: sumKg(plan.days.filter((d) => d.date === day), (d) => d.kg) }
      : null,
  };
}

module.exports = {
  monthLabel, addMonths, daysOf, isSunday, today, currentMonth, historyMonthsFor, nextDay,
  workOut, countDays, typedKilos, keepDays, placeDays, spreadDays, inKilos, kitchen, progress, feedDayEnd, idOf, matcher,
  materialNeed, materialFor, needForRange, lastPlannedDay, dayBoard, availability, dayStates, decideDays,
};
