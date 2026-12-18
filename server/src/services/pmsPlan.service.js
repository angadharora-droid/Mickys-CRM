const PmsItem = require('../models/PmsItem');
const PmsBom = require('../models/PmsBom');
const PmsMove = require('../models/PmsMove');
const PmsIndent = require('../models/PmsIndent');
const PmsPo = require('../models/PmsPo');
const PmsOut = require('../models/PmsOut');
const PmsBatch = require('../models/PmsBatch');
const PmsPacking = require('../models/PmsPacking');
const SalesOrder = require('../models/SalesOrder');
const ProductionPlan = require('../models/ProductionPlan');
const Setting = require('../models/Setting');
const stock = require('./pmsStock.service');
const { istDateKey } = require('../utils/istDate');
const { round2, round3, nameKey, dayToDate } = require('../config/pms');

/**
 * The working behind the monthly plan (models/PmsPlan.js):
 *
 *   demand     average of the last three full months + open orders, per item
 *   to make    demand + to keep − in the store (boxes pull pouches with them)
 *   batches    pouches × pouch weight ÷ what one batch gives after wastage
 *   material   batches × the recipe, + an empty pouch per pouch filled, + a
 *              box per box packed
 *   to buy     material − in the plant − on its way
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
  const [held, indents, orders] = await Promise.all([
    // Expired material is not there to make anything with.
    stock.balances({ items: itemIds, locations: ['rm_store', 'floor', 'qc_hold'], skipExpired: true }),
    PmsIndent.find({ kind: 'purchase', status: { $in: ['open', 'pending'] }, 'lines.item': { $in: itemIds } }).select('lines').lean(),
    PmsPo.find({ status: { $in: ['draft', 'pending', 'approved'] }, 'lines.item': { $in: itemIds } }).select('lines').lean(),
  ]);
  const add = (id, field, qty) => {
    const row = map.get(String(id));
    if (row) row[field] = round3(row[field] + qty);
  };
  const FIELD = { rm_store: 'inStore', floor: 'onFloor', qc_hold: 'inQc' };
  for (const b of held) add(b.item, FIELD[b.location], b.qty);
  for (const d of indents) for (const l of d.lines) add(l.item, 'onIndent', Math.max(0, l.qty - l.orderedQty));
  for (const d of orders) for (const l of d.lines) add(l.item, 'onOrder', Math.max(0, l.qty - (l.receivedQty || 0)));
  return map;
}

const whole = (n) => Math.max(0, Math.ceil((Number(n) || 0) - 1e-9));

/**
 * Works the whole plan out again from the books as they stand, keeping what
 * the planner typed. `edits`:
 *   products  [{ item, demand, safety }]  — a figure equal to the suggestion
 *             means "follow the suggestion"
 *   recipes   [{ bom (root id), batches }] — null means "work it out"
 * Changes the plan document in place; the caller saves it.
 */
async function workOut(plan, edits = {}) {
  const [items, boms] = await Promise.all([
    // Pouches only: a box can hold any pouches, mixed (user, 2026-12-10), so
    // boxes are not planned product by product. Pouch stock counts both the
    // SFG store (loose) and the FG store (packed).
    PmsItem.find({ type: 'sfg', isActive: true })
      .select('name code unit type minLevel tallyName packGrams pouchItem')
      .sort({ name: 1 })
      .lean(),
    // SFG recipes: what the plan cooks.
    PmsBom.find({ status: 'active', kind: { $ne: 'fg' } }).sort({ name: 1 }).lean(),
  ]);
  const months = historyMonthsFor(plan.month);
  const match = matcher(items);
  const [{ sold, unmatched: unsold }, { open, unmatched: unopen }, held] = await Promise.all([
    soldByMonth(months, match),
    openOrderQty(match),
    stock.balances({ items: items.map((i) => i._id), locations: ['sfg_store', 'fg_store'], skipExpired: true }),
  ]);
  const inStore = new Map();
  for (const b of held) inStore.set(b.item, round3((inStore.get(b.item) || 0) + b.qty));

  // The recipe that fills each pouch size (the first in use that lists it).
  const recipeOf = new Map();
  for (const bom of boms) for (const out of bom.outputs || []) if (!recipeOf.has(String(out.item))) recipeOf.set(String(out.item), bom);

  const prev = new Map((plan.products || []).map((p) => [String(p.item), p]));
  const typed = new Map((edits.products || []).map((e) => [String(e.item), e]));
  const warnings = [];

  // ---- Step 1: demand, and what each item must end the month with ----
  const lines = items.map((item) => {
    const id = String(item._id);
    const history = sold.get(id) || months.map(() => 0);
    const avgQty = Math.round(history.reduce((s, q) => s + q, 0) / months.length);
    const openQty = whole(open.get(id));
    const suggested = avgQty + openQty;
    const keep = whole(item.minLevel);
    const before = prev.get(id);
    const edit = typed.get(id);

    let demandSet = Boolean(before?.demandSet);
    let demand = demandSet ? before.demand : suggested;
    if (edit && edit.demand !== undefined) {
      const sent = Math.round(edit.demand);
      demandSet = sent !== (before ? before.suggested : suggested);
      demand = demandSet ? sent : suggested;
    }
    let safetySet = Boolean(before?.safetySet);
    let safety = safetySet ? before.safety : keep;
    if (edit && edit.safety !== undefined) {
      const sent = Math.round(edit.safety);
      safetySet = sent !== keep;
      safety = sent;
    }
    return {
      item: item._id,
      type: item.type,
      madeFrom: item.type === 'fg' ? item.madeFrom || null : null,
      unitsPerPack: item.type === 'fg' ? item.unitsPerPack || 0 : 0,
      packGrams: item.type === 'sfg' ? item.packGrams || 0 : 0,
      bomRoot: item.type === 'sfg' ? recipeOf.get(id)?.rootId || null : null,
      history, avgQty, openQty, suggested, demand, demandSet, safety, safetySet,
      stock: inStore.get(id) || 0,
      forPacking: 0, toMake: 0, planned: 0,
      _item: item,
    };
  });

  // ---- Step 2: pouches to fill ----
  for (const l of lines.filter((x) => x.type === 'sfg')) {
    l.toMake = whole(l.demand + l.safety + l.forPacking - l.stock);
    if (!l.toMake) continue;
    if (!l.bomRoot) warnings.push(`No approved recipe fills ${l._item.name} — its ${l.toMake} ${l._item.unit} are not on the plan`);
    else if (!(l.packGrams > 0)) warnings.push(`${l._item.name} has no pouch weight on its item card — its batches cannot be worked out`);
  }

  // ---- Step 3: batches of each recipe ----
  const prevRecipe = new Map((plan.recipes || []).map((r) => [String(r.bomRoot), r]));
  const typedRecipe = new Map((edits.recipes || []).map((r) => [String(r.bom), r]));
  const need = new Map(); // raw / packing item → quantity
  const want = (id, qty) => {
    if (id && qty > 0) need.set(String(id), round3((need.get(String(id)) || 0) + qty));
  };
  const recipes = [];
  for (const bom of boms) {
    const root = String(bom.rootId);
    const outs = lines.filter((l) => l.type === 'sfg' && String(l.bomRoot || '') === root && l.packGrams > 0);
    const kgNeeded = round3(outs.reduce((s, l) => s + (l.toMake * l.packGrams) / 1000, 0));
    const lossPct = Math.min(Math.max(bom.expectedWastagePct || 0, 0), 99);
    const goodKgPerBatch = round3(bom.batchSizeKg * (1 - lossPct / 100));
    const suggestedBatches = goodKgPerBatch > 0 ? whole(kgNeeded / goodKgPerBatch) : 0;

    const before = prevRecipe.get(root);
    const edit = typedRecipe.get(root);
    let batchesSet = Boolean(before?.batchesSet);
    let batches = batchesSet ? before.batches : suggestedBatches;
    if (edit) {
      const sent = edit.batches === null || edit.batches === undefined ? null : Math.round(edit.batches);
      batchesSet = sent !== null && sent !== (before ? before.suggestedBatches : suggestedBatches);
      batches = batchesSet ? sent : suggestedBatches;
    }
    const plannedKg = round3(batches * goodKgPerBatch);

    // Whole batches are cooked, so the pouches come out at or above the need.
    if (batches > 0) {
      if (kgNeeded > 0) {
        for (const l of outs) l.planned = Math.floor((l.toMake * plannedKg) / kgNeeded + 1e-6);
      } else if (outs.length) {
        // Batches the planner added with no demand behind them: shared evenly.
        for (const l of outs) l.planned = Math.floor(((plannedKg / outs.length) * 1000) / l.packGrams + 1e-6);
      }
      for (const ing of bom.ingredients || []) want(ing.item, batches * ing.qty);
      // Every pouch filled uses an empty one, the rejected ones too.
      for (const l of outs) if (l.planned > 0) want(l._item.pouchItem, Math.ceil(l.planned / (1 - lossPct / 100)));
    }
    recipes.push({
      bom: bom._id, bomRoot: bom.rootId, name: bom.name, version: bom.version,
      batchSizeKg: bom.batchSizeKg, expectedWastagePct: bom.expectedWastagePct || 0,
      goodKgPerBatch, kgNeeded, suggestedBatches, batches, batchesSet, plannedKg,
    });
  }
  // Box material (cartons, tape) is not worked out here: which box a pouch
  // goes into is decided at packing. It is bought to its minimum level.

  // ---- Step 4: material, less what is here and on its way ----
  const materialItems = need.size
    ? await PmsItem.find({ _id: { $in: [...need.keys()] } }).select('name unit type avgCost lastCost isActive').lean()
    : [];
  const where = await availability(materialItems.map((i) => i._id));
  const materials = materialItems
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => {
      const id = String(item._id);
      const at = where.get(id);
      const qty = need.get(id);
      const toBuy = round3(Math.max(0, qty - at.inStore - at.onFloor - at.inQc - at.onOrder - at.onIndent));
      const rate = item.avgCost || item.lastCost || 0;
      return { item: item._id, need: qty, ...at, toBuy, rate, value: round2(toBuy * rate) };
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
    batches: recipes.reduce((s, r) => s + r.batches, 0),
    kg: round3(recipes.reduce((s, r) => s + r.plannedKg, 0)),
    toBuyLines: materials.filter((m) => m.toBuy > 0).length,
    toBuyValue: round2(materials.reduce((s, m) => s + m.value, 0)),
  };
  plan.computedAt = new Date();
  placeDays(plan);
  return plan;
}

/**
 * Day targets. Until the planner places them by hand the batches of each
 * recipe are spread evenly over the working days left in the month (Sundays
 * off); once placed by hand they are kept, bar recipes that left the plan.
 */
function placeDays(plan) {
  const live = new Map(plan.recipes.filter((r) => r.batches > 0).map((r) => [String(r.bomRoot), r]));
  if (plan.daysSet) {
    plan.days = plan.days.filter((d) => live.has(String(d.bomRoot)) && d.batches > 0);
    return;
  }
  const from = plan.month === currentMonth() ? today() : `${plan.month}-01`;
  const working = daysOf(plan.month).filter((d) => d >= from && !isSunday(d));
  const days = [];
  const n = working.length;
  [...live.values()].forEach((r, idx) => {
    if (!n) return;
    // Start each recipe a little later than the one before so they do not all
    // land on the same days.
    const phase = (idx * 2) % n;
    for (let i = 0; i < n; i += 1) {
      const count = Math.floor(((i + 1 + phase) * r.batches) / n) - Math.floor(((i + phase) * r.batches) / n);
      if (count > 0) days.push({ date: working[i], bomRoot: r.bomRoot, batches: count });
    }
  });
  plan.days = days.sort((a, b) => a.date.localeCompare(b.date));
}

/** How the month is going against the plan: batches, pouches and boxes made. */
async function progress(plan) {
  const start = dayToDate(`${plan.month}-01`);
  const end = dayToDate(`${addMonths(plan.month, 1)}-01`);
  const [batches, packs] = await Promise.all([
    PmsBatch.find({ date: { $gte: start, $lt: end }, status: { $in: ['requested', 'draft', 'posted'] } })
      .select('bomRoot status outputs.item outputs.goodQty totals.goodKg')
      .lean(),
    PmsPacking.find({ date: { $gte: start, $lt: end }, status: 'posted' }).select('lines.fg lines.boxes').lean(),
  ]);
  const recipes = {};
  const made = {};
  for (const b of batches) {
    const root = String(b.bomRoot || '');
    const r = (recipes[root] = recipes[root] || { made: 0, started: 0, goodKg: 0 });
    if (b.status === 'posted') {
      r.made += 1;
      r.goodKg = round3(r.goodKg + (b.totals?.goodKg || 0));
      for (const o of b.outputs || []) made[String(o.item)] = round3((made[String(o.item)] || 0) + (o.goodQty || 0));
    } else {
      r.started += 1;
    }
  }
  for (const p of packs) for (const l of p.lines || []) made[String(l.fg)] = round3((made[String(l.fg)] || 0) + (l.boxes || 0));
  return { recipes, products: made };
}

/**
 * The pouches each day's batches should give, by the pouch's Tally name —
 * what the Day End Report calls "planned production".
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
    if (!r || !(r.batches > 0)) continue;
    for (const p of pouches) {
      if (String(p.bomRoot) !== String(d.bomRoot)) continue;
      const name = names.get(String(p.item));
      if (!name) continue;
      const key = `${d.date}|${name}`;
      want.set(key, (want.get(key) || 0) + (p.planned * d.batches) / r.batches);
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
 * Raw and packing material the plan's batches between two days will take:
 * batches × the recipe, an empty pouch for every pouch filled, a box for every
 * box packed. `done` (Map 'YYYY-MM-DD|bomRoot' → batches already started) is
 * taken off, so a batch on the floor is not asked for twice.
 */
async function materialNeed(plan, from, to, done = new Map()) {
  const need = new Map();
  const want = (id, qty) => {
    if (id && qty > 0) need.set(String(id), round3((need.get(String(id)) || 0) + qty));
  };
  const recipes = new Map((plan.recipes || []).map((r) => [String(r.bomRoot), r]));
  const inRange = new Map(); // bomRoot → batches still to make in the range
  for (const d of plan.days || []) {
    if (d.date < from || d.date > to) continue;
    const left = Math.max(0, d.batches - (done.get(`${d.date}|${d.bomRoot}`) || 0));
    if (left > 0) inRange.set(String(d.bomRoot), (inRange.get(String(d.bomRoot)) || 0) + left);
  }
  if (!inRange.size) return need;

  const bomIds = [...inRange.keys()].map((root) => recipes.get(root)?.bom).filter(Boolean);
  const [boms, items] = await Promise.all([
    PmsBom.find({ _id: { $in: bomIds } }).select('rootId ingredients').lean(),
    PmsItem.find({ _id: { $in: (plan.products || []).map((p) => p.item) } }).select('pouchItem boxItem packExtras').lean(),
  ]);
  const bomOf = new Map(boms.map((b) => [String(b.rootId), b]));
  const itemOf = new Map(items.map((i) => [String(i._id), i]));
  const productOf = new Map((plan.products || []).map((p) => [String(p.item), p]));

  for (const [root, batches] of inRange) {
    const r = recipes.get(root);
    if (!r || !(r.batches > 0)) continue;
    const share = batches / r.batches;
    const lossPct = Math.min(Math.max(r.expectedWastagePct || 0, 0), 99);
    for (const ing of bomOf.get(root)?.ingredients || []) want(ing.item, batches * ing.qty);
    for (const p of plan.products || []) {
      if (p.type === 'sfg' && String(p.bomRoot || '') === root && p.planned > 0) {
        want(itemOf.get(String(p.item))?.pouchItem, Math.ceil((p.planned * share) / (1 - lossPct / 100)));
      }
      // Boxes follow the pouches they are packed from.
      if (p.type === 'fg' && p.toMake > 0 && p.madeFrom && String(productOf.get(String(p.madeFrom))?.bomRoot || '') === root) {
        const boxes = Math.ceil(p.toMake * share);
        want(itemOf.get(String(p.item))?.boxItem, boxes);
        for (const x of itemOf.get(String(p.item))?.packExtras || []) want(x.item, boxes * x.qty);
      }
    }
  }
  return need;
}

/** Batches already started (in progress or posted), keyed 'YYYY-MM-DD|bomRoot'. */
async function startedByDay(from, to) {
  const rows = await PmsBatch.find({ date: { $gte: dayToDate(from), $lte: dayToDate(to) }, status: { $in: ['requested', 'draft', 'posted'] } })
    .select('bomRoot date status number')
    .lean();
  const done = new Map();
  for (const b of rows) {
    const key = `${b.date.toISOString().slice(0, 10)}|${b.bomRoot}`;
    done.set(key, (done.get(key) || 0) + 1);
  }
  return { done, rows };
}

/**
 * What the approved plans need between two days, in raw and packing material.
 * Returns { need: Map(itemId → qty), plans: [{ _id, number, month }] } — an
 * empty map when no approved plan covers the range.
 */
async function needForRange(from, to) {
  const PmsPlan = require('../models/PmsPlan');
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m, 1)) months.push(m);
  const plans = await PmsPlan.find({ month: { $in: months }, status: 'approved' }).lean();
  const need = new Map();
  if (!plans.length) return { need, plans: [] };
  const { done } = await startedByDay(from, to);
  for (const plan of plans) {
    for (const [id, qty] of await materialNeed(plan, from, to, done)) need.set(id, round3((need.get(id) || 0) + qty));
  }
  return { need, plans: plans.map((p) => ({ _id: p._id, number: p.number, month: p.month })) };
}

/**
 * The floor's list for a day: per recipe, the batches planned for that day,
 * those left over from earlier days of the month, and how many are started.
 * A batch is started from this list — `left` is what may still be started.
 */
async function dayBoard(day = today()) {
  const PmsPlan = require('../models/PmsPlan');
  const plan = await PmsPlan.findOne({ month: day.slice(0, 7), status: 'approved' }).lean();
  if (!plan) return { plan: null, date: day, targets: [] };
  const { rows } = await startedByDay(`${plan.month}-01`, day);
  const recipes = new Map(plan.recipes.map((r) => [String(r.bomRoot), r]));
  const board = new Map();
  const line = (root) => {
    if (!board.has(root)) board.set(root, { planned: new Map(), started: new Map(), postedToday: 0, open: [] });
    return board.get(root);
  };
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  for (const d of plan.days) {
    if (d.date > day) continue;
    const l = line(String(d.bomRoot));
    l.planned.set(d.date, (l.planned.get(d.date) || 0) + d.batches);
  }
  for (const b of rows) {
    const l = line(String(b.bomRoot));
    const on = b.date.toISOString().slice(0, 10);
    bump(l.started, on);
    if (on === day && b.status === 'posted') l.postedToday += 1;
    if (b.status === 'draft' || b.status === 'requested') l.open.push({ _id: b._id, number: b.number, date: b.date, status: b.status });
  }
  const targets = [...board.entries()]
    .map(([root, l]) => {
      const r = recipes.get(root);
      // What earlier days left undone carries forward day by day. A day that
      // made more than its plan clears older leftovers, but earns no credit
      // against the days after it.
      let carried = 0;
      for (const d of [...new Set([...l.planned.keys(), ...l.started.keys()])].filter((x) => x < day).sort()) {
        carried = Math.max(0, carried + (l.planned.get(d) || 0) - (l.started.get(d) || 0));
      }
      const today = l.planned.get(day) || 0;
      const startedToday = l.started.get(day) || 0;
      const left = Math.max(0, carried + today - startedToday);
      const leftToday = Math.max(0, today - startedToday);
      return {
        bom: r?.bom || null, bomRoot: root, name: r?.name || 'Recipe', batchSizeKg: r?.batchSizeKg || 0,
        batches: today, started: startedToday, posted: l.postedToday,
        left, pending: Math.max(0, left - leftToday), open: l.open,
      };
    })
    // A recipe with nothing planned today, nothing left over and nothing on the go is not on the list.
    .filter((t) => t.bom && (t.batches > 0 || t.left > 0 || t.open.length > 0))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { plan: { _id: plan._id, number: plan.number, month: plan.month, monthLabel: monthLabel(plan.month) }, date: day, targets };
}

module.exports = {
  monthLabel, addMonths, daysOf, isSunday, today, currentMonth, historyMonthsFor,
  workOut, placeDays, progress, feedDayEnd, idOf, matcher,
  materialNeed, needForRange, dayBoard, availability,
};
