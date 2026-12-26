const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const { runTime } = require('../utils/runTime');
const PmsItem = require('../models/PmsItem');
const PmsBom = require('../models/PmsBom');
const PmsLot = require('../models/PmsLot');
const PmsBatch = require('../models/PmsBatch');
const PmsIndent = require('../models/PmsIndent');
const PmsPacking = require('../models/PmsPacking');
const Setting = require('../models/Setting');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const stock = require('../services/pmsStock.service');
const dayClose = require('../services/pmsDayClose.service');
const planner = require('../services/pmsPlan.service');
const floor = require('../services/pmsFloor.service');
const dayReport = require('./pmsDayReport.controller');
const { hasDesk, canSeeCost, round2, round3, dayToDate, qcResult, isLooseBatch } = require('../config/pms');

/**
 * Making the product: the production batch (cook + fill into pouches) and the
 * packing entry (pouches into boxes). Both take what they use off the floor
 * and put what they make into a store under the batch number.
 *
 * A batch is any number of kilos: 600 kg of a product is one batch, its
 * material worked out from the recipe (user, 2026-12-19).
 *
 * What a batch uses can be made here as well. Material cooked loose for other
 * recipes (ginger garlic paste, an RM item) goes into the RM store in kilos
 * and is asked for like any other. Pouches of another SFG are opened on the
 * floor: they are drawn from the SFG store when the batch is posted.
 */

const DAY = 86400000;
const EPS = 0.0005;
// Raw and packing material, and pouches of another SFG used as an ingredient.
const USABLE = ['rm', 'pm', 'sfg'];
const idOf = (v) => String(v?._id || v);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (list, fn) => list.reduce((s, x) => s + (Number(fn(x)) || 0), 0);

/** The production head signs off a posted batch: the planning desk, or management. */
const isHead = (user) => hasDesk(user, 'planning', 'management');
const prodMeta = (user) => ({
  canMake: hasDesk(user, 'production', 'management'),
  canReverse: hasDesk(user, 'management'),
  canApprove: isHead(user),
  showCost: canSeeCost(user),
});
/** The shifts and lines the plant runs, for the batch form. */
const shiftsAndLines = (setting) => ({
  shifts: [...(setting.pms.shifts || [])], lines: [...(setting.pms.lines || [])], retorts: [...(setting.pms.retorts || [])],
});

/** The next retort cycle number for a batch: one more than the highest written on the day's other batches. */
async function nextRetortCycle(batch) {
  const batches = await PmsBatch.find({ _id: { $ne: batch._id }, date: batch.date, status: { $in: ['requested', 'draft', 'posted'] } }).select('retortCycle report.cycles.cycleNo').lean();
  const nums = batches.flatMap((b) => [b.retortCycle, ...(b.report?.cycles || []).map((c) => c.cycleNo)]).map((s) => parseInt(s, 10)).filter((n) => n > 0);
  return String(nums.length ? Math.max(...nums) + 1 : 1);
}

// ---------------------------------------------------------------------------
// Production batches
// ---------------------------------------------------------------------------

const BATCH_REFS = [
  { path: 'uses.item', select: 'code name unit type' },
  { path: 'outputs.item', select: 'code name unit type packGrams shelfLifeDays qcChecklist' },
  { path: 'outputs.pouchItem', select: 'code name unit' },
  { path: 'createdBy', select: 'name' },
  { path: 'postedBy', select: 'name' },
  { path: 'closedBy', select: 'name' },
  { path: 'approval.by', select: 'name' },
  { path: 'store.by', select: 'name' },
  { path: 'startIndent', select: 'number status' },
  { path: 'report.by', select: 'name' },
];

/**
 * The plant's own batch number: product code, day, a letter for the month
 * (A = January … L = December) and the year — OT06L26 is Onion Tomato cooked
 * on 6 December 2026. A second cook of the same product on the same day gets
 * -2, a third -3. A number already on a batch or on stock is never given again.
 */
const MONTH_LETTERS = 'ABCDEFGHIJKL';
const dayBatchNo = (prefix, day) => `${prefix}${day.slice(8, 10)}${MONTH_LETTERS[Number(day.slice(5, 7)) - 1]}${day.slice(2, 4)}`;
async function nextBatchNumber(prefix, day) {
  const base = dayBatchNo(prefix, day);
  for (let n = 1; ; n += 1) {
    const number = n === 1 ? base : `${base}-${n}`;
    if (!(await PmsBatch.exists({ number })) && !(await PmsLot.exists({ lotNo: number }))) return number;
  }
}

const filledOf = (o) => (o.goodQty || 0) + (o.rejectedQty || 0) + (o.sampleQty || 0);

/** What the pouches of a batch weigh, from the numbers on the form. */
function batchWeights(batch) {
  const kg = (pick) => round3(sum(batch.outputs, (o) => (pick(o) * (o.packGrams || 0)) / 1000));
  const goodKg = kg((o) => o.goodQty || 0);
  return {
    filledKg: kg(filledOf),
    goodKg,
    rejectedKg: kg((o) => o.rejectedQty || 0),
    sampleKg: kg((o) => o.sampleQty || 0),
    yieldPct: batch.plannedKg > 0 ? round2((goodKg / batch.plannedKg) * 100) : 0,
    expectedYieldPct: round2(100 - (batch.expectedWastagePct || 0)),
  };
}

function presentBatch(doc, user, extra = {}) {
  const o = doc.toObject ? doc.toObject() : doc;
  const showCost = canSeeCost(user);
  const weights = o.status === 'posted' || o.status === 'reversed' ? {} : batchWeights(o);
  const out = { ...o, totals: { ...o.totals, ...weights }, ...extra };
  if (!showCost) {
    out.uses = out.uses.map((u) => ({ ...u, value: undefined }));
    out.outputs = out.outputs.map((x) => ({ ...x, unitCost: undefined, filledCost: undefined }));
    const { filledKg, goodKg, rejectedKg, sampleKg, yieldPct, expectedYieldPct } = out.totals;
    out.totals = { filledKg, goodKg, rejectedKg, sampleKg, yieldPct, expectedYieldPct };
  }
  return out;
}

/** Posted forms the production head has not looked at yet. */
const TO_APPROVE = { status: 'posted', 'approval.status': 'pending' };
/** Posted batches whose batch report is not filled yet. */
const REPORT_TO_FILL = { status: 'posted', 'report.at': null };

// GET /api/pms/batches?status=draft|posted|to_approve|closed|all&search=&page=&limit=
const listBatches = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '30' });
  const filter = {};
  const { status } = req.query;
  if (['requested', 'draft', 'posted'].includes(status)) filter.status = status;
  else if (status === 'closed') filter.status = { $in: ['cancelled', 'reversed'] };
  else if (status === 'report') Object.assign(filter, REPORT_TO_FILL);
  else if (status === 'to_approve') Object.assign(filter, TO_APPROVE);
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ number: rx }, { bomName: rx }];
  }
  const [docs, total, drafts, toApprove, requested, reportsToFill] = await Promise.all([
    PmsBatch.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).populate('outputs.item', 'name unit').populate('createdBy', 'name').lean(),
    PmsBatch.countDocuments(filter),
    PmsBatch.countDocuments({ status: 'draft' }),
    PmsBatch.countDocuments(TO_APPROVE),
    PmsBatch.countDocuments({ status: 'requested' }),
    PmsBatch.countDocuments(REPORT_TO_FILL),
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: docs.map((d) => {
      const w = d.status === 'posted' || d.status === 'reversed' ? d.totals : batchWeights(d);
      return {
        _id: d._id, number: d.number, bomName: d.bomName, date: d.date, status: d.status, plannedKg: d.plannedKg,
        shift: d.shift || '', line: d.line || '', retort: d.retort || '', approval: d.status === 'posted' ? d.approval?.status || '' : '',
        reportDone: d.status === 'posted' ? Boolean(d.report?.at) : undefined,
        outputs: d.outputs.filter((x) => x.item && filledOf(x) > 0).map((x) => ({ name: x.item.name, unit: x.item.unit, loose: Boolean(x.loose), goodQty: x.goodQty, rejectedQty: x.rejectedQty })),
        goodKg: w.goodKg, yieldPct: w.yieldPct, expectedYieldPct: w.expectedYieldPct,
        totalCost: showCost ? d.totals?.totalCost : undefined,
        costPerKg: showCost ? d.totals?.costPerKg : undefined,
        createdBy: d.createdBy,
      };
    }),
    meta: { ...buildMeta(total, page, limit), ...prodMeta(req.user), drafts, toApprove, requested, reportsToFill },
  });
});

// GET /api/pms/batches/recipes — the approved recipes a batch can be started from.
const batchRecipes = asyncHandler(async (req, res) => {
  // Batches are cooked from SFG recipes only; an FG recipe is how a box is packed.
  const boms = await PmsBom.find({ status: 'active', kind: { $ne: 'fg' } }).sort({ name: 1 })
    .populate('ingredients.item', 'name unit type packGrams').populate('outputs.item', 'name unit type packGrams').lean();
  const setting = await Setting.getGlobal();
  const held = await stockOf([...new Set(boms.flatMap((b) => b.ingredients.filter((i) => i.item).map((i) => String(i.item._id))))]);
  await leaveKept(held);
  // Material a recipe cooks here is made when it runs short, not bought.
  const madeHere = new Set(boms.flatMap((b) => b.outputs.filter((o) => o.item).map((o) => String(o.item._id))));
  res.json({
    success: true,
    data: boms.map((b) => ({
      _id: b._id, name: b.name, version: b.version, batchPrefix: b.batchPrefix, batchSizeKg: b.batchSizeKg,
      expectedWastagePct: b.expectedWastagePct,
      // The number a batch started today will most likely get.
      nextNumber: dayBatchNo(b.batchPrefix, planner.today()),
      ingredients: b.ingredients.filter((i) => i.item).map((i) => ({
        item: i.item._id, name: i.item.name, unit: i.item.unit, type: i.item.type, packGrams: i.item.packGrams || 0, qty: i.qty,
        inStore: held[i.item.type === 'sfg' ? 'sfg_store' : 'rm_store'][String(i.item._id)] || 0,
        onFloor: i.item.type === 'sfg' ? 0 : held.floor[String(i.item._id)] || 0,
        madeHere: madeHere.has(String(i.item._id)),
      })),
      outputs: b.outputs.filter((x) => x.item).map((x) => ({ item: x.item._id, name: x.item.name, loose: x.item.type !== 'sfg', packGrams: x.item.packGrams })),
    })),
    meta: { ...prodMeta(req.user), ...shiftsAndLines(setting) },
  });
});

/** What the floor and the RM store hold together — what packing can draw on (floor first, then the store). */
async function inStock(itemIds) {
  const held = await stockOf(itemIds);
  const out = { ...held.floor };
  for (const [id, qty] of Object.entries(held.rm_store)) out[id] = round3((out[id] || 0) + qty);
  return out;
}

/**
 * What the RM store, the floor and the SFG store hold of each item, as
 * { rm_store: {id: qty}, floor: {id: qty}, sfg_store: {id: qty} }. Pouches on
 * the floor are rejects and QC's, never an ingredient.
 */
async function stockOf(itemIds) {
  const out = { rm_store: {}, floor: {}, sfg_store: {} };
  if (!itemIds.length) return out;
  // Expired batches cannot be used, so they are not counted as there.
  for (const b of await stock.balances({ items: itemIds, locations: ['rm_store', 'floor', 'sfg_store'], skipExpired: true })) {
    out[b.location][b.item] = round3((out[b.location][b.item] || 0) + b.qty);
  }
  return out;
}

/** Takes what the Day Store keeps for batches already started out of `held.floor`: it is not free for another one. */
async function leaveKept(held) {
  const kept = await floor.keptForBatches();
  for (const id of Object.keys(held.floor)) held.floor[id] = round3(Math.max(0, held.floor[id] - floor.keptQty(kept, id)));
}

/**
 * An unfinished batch is filled into the empty pouches of the approved recipe,
 * also when they were changed after it was started (user, 2026-12-26). A size
 * the recipe no longer has keeps its pouch, and a finished batch keeps the
 * pouches it took from stock.
 */
async function followRecipePouches(batch) {
  if (!['draft', 'requested'].includes(batch.status)) return;
  const sizes = batch.outputs.filter((o) => !o.loose);
  if (!sizes.length) return;
  const bom = await PmsBom.findOne({ rootId: batch.bomRoot, status: 'active' }).select('outputs').lean();
  const onRecipe = new Map((bom?.outputs || []).map((o) => [String(o.item), o.pouchItem]));
  for (const o of sizes) {
    const pouch = onRecipe.get(String(o.item));
    if (pouch && String(pouch) !== String(o.pouchItem)) o.pouchItem = pouch;
  }
}

// GET /api/pms/batches/:id
const getBatch = asyncHandler(async (req, res) => {
  const doc = await PmsBatch.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Batch not found');
  await followRecipePouches(doc);
  await doc.populate(BATCH_REFS);
  const ids = [...doc.uses.map((u) => idOf(u.item)), ...doc.outputs.filter((o) => o.pouchItem).map((o) => idOf(o.pouchItem))];
  // A draft shows what is on the floor and in the RM store: what it uses comes
  // off the floor first, the rest straight from the store.
  const held = ['draft', 'requested'].includes(doc.status) ? await stockOf([...new Set(ids)]) : { floor: {}, rm_store: {}, sfg_store: {} };
  // Pouches used as an ingredient come from the SFG store alone.
  for (const u of doc.uses) {
    if (u.item?.type !== 'sfg') continue;
    held.floor[idOf(u.item)] = 0;
    held.rm_store[idOf(u.item)] = held.sfg_store[idOf(u.item)] || 0;
  }
  const setting = await Setting.getGlobal();
  // Names typed before (machines, operators), offered on the batch report.
  const hints = doc.status === 'posted' ? await dayReport.suggestions() : null;
  res.json({
    success: true,
    data: presentBatch(doc, req.user, { onFloor: held.floor, inStore: held.rm_store }),
    meta: { ...prodMeta(req.user), ...shiftsAndLines(setting), hints, nextCycle: doc.status === 'draft' ? await nextRetortCycle(doc) : '' },
  });
});

/**
 * The floor starts only what the plan asks for: today's kilos and what
 * earlier days left over, on days management approved. Anything else is the
 * production head's call. Material for a batch may be asked for one day
 * before it is made (user, 2026-12-25) — nobody asks earlier than that.
 */
async function assertPlanned(user, bom, date, kg) {
  const today = planner.today();
  const ahead = date === planner.nextDay(today);
  if (date > today && !ahead) throw ApiError.badRequest('Material can be asked for only one day before the batch is made');
  if (isHead(user)) return;
  if (date !== today && !ahead) throw ApiError.badRequest('A batch is started on the day it is made, and its material is asked for that day or one day before');
  const when = ahead ? 'tomorrow' : 'today';
  const board = await planner.dayBoard(date);
  const target = board.targets.find((t) => String(t.bomRoot) === String(bom.rootId));
  if (board.today && board.today.status !== 'approved' && !(target?.leftKg > 0)) {
    throw ApiError.badRequest(
      board.today.status === 'returned'
        ? `Management sent ${when}'s plan back for changes. ${ahead ? 'Material can be asked for' : 'Production can start'} once it is changed and approved.`
        : `${ahead ? "Tomorrow's" : "Today's"} plan is waiting for management to approve it. ${ahead ? 'Material can be asked for' : 'Production can start'} after that.`
    );
  }
  if (!target || !(target.leftKg > 0)) {
    throw ApiError.badRequest(
      target
        ? `Everything planned of ${bom.name} is already started. Ask the production head if more is needed.`
        : `${bom.name} is not on the plan for ${when}. Ask the production head to start it.`
    );
  }
  if (kg > target.leftKg + EPS) {
    throw ApiError.badRequest(`Only ${target.leftKg} kg of ${bom.name} is left to start ${ahead ? 'for tomorrow' : 'today'}, not ${kg} kg. Ask the production head to plan more.`);
  }
}

/**
 * A batch asked for a day ahead only gets its material ready. It is filled in
 * and finished on its own day, not before (user, 2026-12-25).
 */
function assertItsDay(batch, date) {
  const day = batch.date.toISOString().slice(0, 10);
  if (day > planner.today()) {
    throw ApiError.badRequest(`${batch.number} is for ${dayText(day)}. Its material can be kept ready in the Day Store, but the batch is filled in and finished only on that day`);
  }
  if (date > planner.today()) throw ApiError.badRequest('A batch cannot be dated on a day that has not come yet');
}
const dayText = (day) => day.split('-').reverse().join('-');

/** Pouches are opened whole: what a recipe takes of one is rounded up. */
const usedQty = (item, qty) => (item?.type === 'sfg' ? Math.ceil(round3(qty) - EPS) : round3(qty));

// POST /api/pms/batches — start a batch. It gets its number now, because the
// number goes on the pouches, and what production says it is using of each
// recipe line is asked from the RM store as a material indent. The batch waits
// (`requested`) until the store gives it (POST /batches/:id/give) — without
// that it cannot be started (user, 2026-12-15). Material left on the floor
// from an earlier batch only makes up what the store is short of; a batch that
// needs nothing from the store starts at once.
const startBatch = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.body.bom);
  if (!bom) throw ApiError.notFound('Recipe not found');
  if (bom.kind === 'fg') throw ApiError.badRequest(`${bom.name} is an FG recipe — boxes are used on the packing screen, not cooked as a batch`);
  if (bom.status !== 'active') throw ApiError.badRequest(`${bom.name} is not an approved recipe — a batch is made only from one`);
  await dayClose.assertDayOpen(req.body.date);
  const makes = new Map((await PmsItem.find({ _id: { $in: bom.outputs.map((o) => o.item) } })).map((i) => [String(i._id), i]));
  const plannedKg = round3(req.body.plannedKg || bom.batchSizeKg);
  const scale = bom.batchSizeKg > 0 ? plannedKg / bom.batchSizeKg : 1;

  // What is being used of each recipe line; a line left out is the recipe's quantity.
  const items = new Map((await PmsItem.find({ _id: { $in: bom.ingredients.map((i) => i.item) } }).select('name type unit avgCost')).map((i) => [String(i._id), i]));
  const recipe = bom.ingredients.map((i) => ({ item: String(i.item), plannedQty: usedQty(items.get(String(i.item)), i.qty * scale) }));
  const given = new Map();
  for (const u of req.body.uses || []) {
    if (!recipe.some((r) => r.item === String(u.item))) {
      throw ApiError.badRequest("Only the recipe's material is taken when a batch starts — add anything else on the batch form");
    }
    given.set(String(u.item), usedQty(items.get(String(u.item)), u.qty));
  }
  const uses = recipe.map((r) => ({ item: r.item, plannedQty: r.plannedQty, qty: given.has(r.item) ? given.get(r.item) : r.plannedQty }));

  // One queue for the plan check, the number and the stock: two taps at once
  // would both see the planned kilos left, pick the same number or the same stock.
  const { doc, slip } = await stock.postOnce(stock.submitKey(req, 'batch'), async () => {
    await assertPlanned(req.user, bom, req.body.date, plannedKg);
    const batch = new PmsBatch({
      number: await nextBatchNumber(bom.batchPrefix, req.body.date),
      bom: bom._id, bomRoot: bom.rootId, bomName: bom.name, bomVersion: bom.version,
      date: dayToDate(req.body.date),
      shift: req.body.shift || '',
      line: req.body.line || '',
      plannedKg,
      expectedWastagePct: bom.expectedWastagePct,
      // The batch form starts from these numbers; the floor corrects what differed.
      uses,
      outputs: bom.outputs.filter((o) => makes.has(String(o.item))).map((o) => {
        const item = makes.get(String(o.item));
        // Loose material is counted in kilos: a "pouch" of 1000 g, with nothing to fill.
        return item.type === 'sfg' ? { item: item._id, packGrams: item.packGrams, pouchItem: o.pouchItem } : { item: item._id, loose: true, packGrams: 1000 };
      }),
      createdBy: req.user._id,
    });
    await batch.validate();

    // The store gives what it has; only when it is short does material left
    // on the floor from an earlier batch make up the rest. Nothing moves yet.
    const held = await stockOf(uses.map((u) => u.item));
    await leaveKept(held);
    const take = [];
    for (const u of uses) {
      if (!(u.qty > 0)) continue;
      const item = items.get(u.item);
      if (!item) throw ApiError.badRequest('An item of this recipe no longer exists');
      // Pouches used as an ingredient are not asked of the RM store: they
      // leave the SFG store when the batch is posted.
      if (item.type === 'sfg') {
        const there = held.sfg_store[u.item] || 0;
        if (there + EPS < u.qty) {
          throw ApiError.badRequest(`Not enough ${item.name}: ${there} ${item.unit} in the SFG store, ${u.qty} ${item.unit} needed — make it first, or enter less`);
        }
        continue;
      }
      const inStore = held.rm_store[u.item] || 0;
      const onFloor = held.floor[u.item] || 0;
      if (inStore + onFloor + EPS < u.qty) {
        const madeHere = await PmsBom.exists({ status: 'active', 'outputs.item': item._id });
        throw ApiError.badRequest(
          `Not enough ${item.name}: ${inStore} ${item.unit} in the RM store${onFloor > 0 ? ` and ${onFloor} ${item.unit} free in the Day Store` : ''}, ${u.qty} ${item.unit} needed — ${madeHere ? 'make it first' : 'ask purchase for it'}, or enter less`
        );
      }
      const qty = round3(Math.min(u.qty, inStore));
      if (qty > 0) take.push({ item: u.item, qty });
    }
    let asked = null;
    if (take.length) {
      asked = new PmsIndent({
        number: await stock.nextNumber('MI'),
        kind: 'material',
        neededBy: dayToDate(req.body.date),
        note: `For batch ${batch.number}`,
        bom: bom._id,
        bomName: bom.name,
        batches: 1,
        lines: take.map((l) => ({ item: l.item, qty: l.qty, issuedQty: 0 })),
        status: 'pending',
        raisedBy: req.user._id,
      });
      await asked.save();
      batch.startIndent = asked._id;
      batch.status = 'requested';
    }
    await batch.save();
    return { doc: batch, slip: asked };
  });
  await logActivity({
    userId: req.user._id, action: slip ? 'PMS_BATCH_REQUESTED' : 'PMS_BATCH_STARTED', entity: 'PmsBatch', entityId: doc._id,
    details: slip
      ? `Asked the RM store for the material of batch ${doc.number} (${bom.name}, ${plannedKg} kg) on ${slip.number}`
      : `Started batch ${doc.number} (${bom.name}, ${plannedKg} kg) — everything it needs is in the Day Store`,
    ip: req.ip,
  });
  const ahead = req.body.date > planner.today();
  res.status(201).json({
    success: true,
    message: slip
      ? `Batch ${doc.number}: material asked from the RM store (${slip.number}). ${ahead ? `The batch can be made on ${dayText(req.body.date)}` : 'You can start it once the store gives it'}`
      : ahead
        ? `Batch ${doc.number} is ready for ${dayText(req.body.date)} — everything it needs is already in the Day Store`
        : `Batch ${doc.number} started — everything it needs is already in the Day Store. Print this number on the pouches`,
    data: doc,
  });
});

// ---------------------------------------------------------------------------
// The RM store's answer to a batch's material request
// ---------------------------------------------------------------------------

// GET /api/pms/material-requests — batches waiting for the RM store to give
// their material, oldest first, with what the store holds of each line.
const materialRequests = asyncHandler(async (req, res) => {
  const batches = await PmsBatch.find({ status: 'requested' }).sort({ createdAt: 1 }).populate('createdBy', 'name').lean();
  const indents = new Map(
    (await PmsIndent.find({ _id: { $in: batches.map((b) => b.startIndent).filter(Boolean) } }).populate('lines.item', 'code name unit').lean())
      .map((d) => [String(d._id), d])
  );
  const ids = [...new Set([...indents.values()].flatMap((d) => d.lines.filter((l) => l.item).map((l) => String(l.item._id))))];
  const used = new Map(
    (await PmsItem.find({ _id: { $in: batches.flatMap((b) => b.uses.map((u) => u.item)) }, type: 'sfg' }).select('code name unit').lean()).map((i) => [String(i._id), i])
  );
  const held = await stockOf([...ids, ...used.keys()]);
  res.json({
    success: true,
    data: batches.map((b) => {
      const indent = indents.get(String(b.startIndent));
      return {
        _id: b._id, number: b.number, bomName: b.bomName, date: b.date, plannedKg: b.plannedKg, shift: b.shift || '', line: b.line || '',
        askedBy: b.createdBy, askedAt: b.createdAt,
        indent: indent ? { _id: indent._id, number: indent.number } : null,
        lines: (indent?.lines || []).filter((l) => l.item).map((l) => {
          const inStore = held.rm_store[String(l.item._id)] || 0;
          return { item: l.item, qty: l.qty, inStore, short: inStore + EPS < l.qty };
        }),
        // Pouches it opens: nothing to give here, they leave the SFG store when the batch is posted.
        pouches: b.uses.filter((u) => used.has(String(u.item)) && u.qty > 0).map((u) => ({
          item: used.get(String(u.item)), qty: u.qty, inStore: held.sfg_store[String(u.item)] || 0,
        })),
      };
    }),
    meta: { canGive: hasDesk(req.user, 'stores', 'management') },
  });
});

/** A batch whose material request is still waiting for the store. */
async function requestedBatch(id) {
  const batch = await PmsBatch.findById(id);
  if (!batch) throw ApiError.notFound('Batch not found');
  if (batch.status !== 'requested') {
    throw ApiError.badRequest(batch.status === 'cancelled' ? `${batch.number} was cancelled` : `The material for ${batch.number} has already been given`);
  }
  return batch;
}

// POST /api/pms/batches/:id/give — the RM store gives the batch what it asked
// for: the material moves to the Day Store and the batch is started.
const giveMaterial = asyncHandler(async (req, res) => {
  const { doc, slip } = await stock.withStockLock(async () => {
    const batch = await requestedBatch(req.params.id);
    const indent = await PmsIndent.findById(batch.startIndent).populate('raisedBy', 'name');
    if (!indent || indent.status !== 'pending') throw ApiError.badRequest('This request is no longer waiting for the store');
    const items = new Map((await PmsItem.find({ _id: { $in: indent.lines.map((l) => l.item) } }).select('name type unit avgCost')).map((i) => [String(i._id), i]));
    const issued = await floor.issueToFloor({
      lines: indent.lines.map((l) => ({ item: String(l.item), qty: l.qty })),
      items, user: req.user, note: `For batch ${batch.number}`, indent, askedBy: indent.raisedBy?.name || '',
      hint: 'buy it first, or refuse the request so production can ask for less',
    });
    batch.startSlip = issued.issue._id;
    batch.status = 'draft';
    batch.store = { by: req.user._id, at: new Date(), note: '' };
    await batch.save();
    return { doc: batch, slip: issued.issue };
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_MATERIAL_GIVEN', entity: 'PmsBatch', entityId: doc._id,
    details: `Gave the material for batch ${doc.number} (${doc.bomName}) on ${slip.number} — the batch is started`, ip: req.ip,
  });
  res.json({ success: true, message: `Material for batch ${doc.number} is in the Day Store (${slip.number}) — production can ${doc.date.toISOString().slice(0, 10) > planner.today() ? `make it on ${dayText(doc.date.toISOString().slice(0, 10))}` : 'start it now'}`, data: doc });
});

// POST /api/pms/batches/:id/refuse — the store cannot give it; the batch is
// cancelled with the store's reason, and production can ask again for less.
const refuseMaterial = asyncHandler(async (req, res) => {
  const note = String(req.body.note || '').trim();
  if (!note) throw ApiError.badRequest('Say why, so production knows');
  const doc = await stock.withStockLock(async () => {
    const batch = await requestedBatch(req.params.id);
    const at = new Date();
    batch.status = 'cancelled';
    batch.store = { by: req.user._id, at, note };
    batch.closedBy = req.user._id;
    batch.closedAt = at;
    batch.closeNote = `The RM store did not give the material — ${note}`;
    await batch.save();
    await PmsIndent.updateOne({ _id: batch.startIndent, status: 'pending' }, { $set: { status: 'rejected', approval: { by: req.user._id, at, note } } });
    return batch;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_MATERIAL_REFUSED', entity: 'PmsBatch', entityId: doc._id,
    details: `Did not give the material for batch ${doc.number} (${doc.bomName}) — ${note}`, ip: req.ip,
  });
  res.json({ success: true, message: `Batch ${doc.number} was not given its material — production sees why`, data: doc });
});

/**
 * The retort the pouches go into and the cycle number, picked while the batch
 * is being made, not when it is started (user, 2026-12-19). Material kept
 * loose for other recipes is not filled, so it goes into none.
 */
function applyRetort(batch, body, retorts) {
  if (isLooseBatch(batch)) {
    Object.assign(batch, { retort: '', retortCycle: '' });
    return;
  }
  const typed = body.retort || batch.retort || (retorts.length === 1 ? retorts[0] : '');
  const known = retorts.find((r) => r.toLowerCase() === typed.toLowerCase());
  // One picked before the list in the settings was changed stays.
  if (typed && retorts.length && !known && typed !== batch.retort) {
    throw ApiError.badRequest(`${typed} is not one of the plant's retorts (${retorts.join(', ')})`);
  }
  batch.retort = known || typed;
  if (body.retortCycle !== undefined) batch.retortCycle = body.retortCycle;
}

/** Writes the form's numbers onto a draft batch (no stock moves yet). */
async function applyBatchForm(batch, body) {
  assertItsDay(batch, body.date);
  const bom = await PmsBom.findById(batch.bom);
  const plannedKg = round3(body.plannedKg);
  const scale = bom?.batchSizeKg > 0 ? plannedKg / bom.batchSizeKg : 1;
  const ingredients = bom?.ingredients || [];
  const items = new Map(
    (await PmsItem.find({ _id: { $in: [...body.uses.map((u) => u.item), ...ingredients.map((i) => i.item)] } }).select('name type unit')).map((i) => [String(i._id), i])
  );
  const recipe = new Map(ingredients.map((i) => [String(i.item), usedQty(items.get(String(i.item)), i.qty * scale)]));
  const typed = new Map();
  for (const u of body.uses) {
    const item = items.get(u.item);
    if (!item) throw ApiError.badRequest('An item on this batch no longer exists');
    if (!USABLE.includes(item.type)) throw ApiError.badRequest(`${item.name} is not something a batch can use`);
    if (batch.outputs.some((o) => String(o.item) === u.item)) throw ApiError.badRequest(`${item.name} is what this batch makes — it cannot use it as well`);
    if (typed.has(u.item)) throw ApiError.badRequest(`${item.name} is on this batch twice — add the quantities into one line`);
    typed.set(u.item, round3(u.qty));
  }
  // Every recipe line stays on the form (at zero when it was not used); lines
  // added by hand follow.
  const uses = [...recipe.entries()].map(([item, plannedQty]) => ({ item, plannedQty, qty: typed.get(item) ?? 0 }));
  for (const [item, qty] of typed) if (!recipe.has(item) && qty > 0) uses.push({ item, plannedQty: 0, qty });

  await followRecipePouches(batch);
  const sent = new Map(body.outputs.map((o) => [o.item, o]));
  for (const o of batch.outputs) {
    const t = sent.get(String(o.item));
    if (!t) continue;
    o.goodQty = round3(t.goodQty || 0);
    if (o.loose) {
      // Kept loose, in kilos: what came out is all there is to enter.
      Object.assign(o, { rejectedQty: 0, rejectReason: '', sampleQty: 0, pouchQty: 0 });
      if (Array.isArray(t.checks)) o.checks = t.checks.map((c) => ({ label: c.label, ok: Boolean(c.ok) }));
      continue;
    }
    o.rejectedQty = round3(t.rejectedQty || 0);
    o.rejectReason = o.rejectedQty > 0 ? String(t.rejectReason || '').trim() : '';
    o.sampleQty = round3(t.sampleQty || 0);
    // Blank = one empty pouch for each one filled.
    o.pouchQty = o.pouchItem ? round3(t.pouchQty ?? filledOf(o)) : 0;
    if (Array.isArray(t.checks)) o.checks = t.checks.map((c) => ({ label: c.label, ok: Boolean(c.ok) }));
  }
  await dayClose.assertDayOpen(body.date);
  batch.date = dayToDate(body.date);
  // A form that does not send them leaves the shift and line as they were.
  if (body.shift) batch.shift = body.shift;
  if (body.line) batch.line = body.line;
  applyRetort(batch, body, (await Setting.getGlobal()).pms.retorts || []);
  batch.plannedKg = plannedKg;
  batch.note = body.note;
  batch.uses = uses;
}

function assertDraft(batch) {
  if (!batch) throw ApiError.notFound('Batch not found');
  if (batch.status === 'requested') throw ApiError.badRequest(`${batch.number} is waiting for the RM store to give its material — it cannot be filled in before that`);
  if (batch.status !== 'draft') {
    throw ApiError.badRequest(batch.status === 'posted' ? `${batch.number} is posted and locked` : `${batch.number} is ${batch.status}`);
  }
}

// PUT /api/pms/batches/:id — save the form as the shift goes on.
const updateBatch = asyncHandler(async (req, res) => {
  const doc = await PmsBatch.findById(req.params.id);
  assertDraft(doc);
  await applyBatchForm(doc, req.body);
  await doc.save();
  res.json({ success: true, message: `${doc.number} saved`, data: doc });
});

// POST /api/pms/batches/:id/post — the batch is finished: the stock moves and
// the form is locked.
const postBatch = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  const batch = await stock.withStockLock(async () => {
    const doc = await PmsBatch.findById(req.params.id);
    assertDraft(doc);
    await applyBatchForm(doc, req.body);

    const makes = new Map((await PmsItem.find({ _id: { $in: doc.outputs.map((o) => o.item) } })).map((i) => [String(i._id), i]));
    const made = doc.outputs.filter((o) => filledOf(o) > 0);
    if (!made.length) {
      throw ApiError.badRequest(`${isLooseBatch(doc) ? 'Enter how many kilos came out' : 'Enter how many pouches were filled'}. If the whole batch was lost before filling, cancel it and raise a wastage note for the material`);
    }
    for (const o of made) {
      const item = makes.get(String(o.item));
      if (!item) throw ApiError.badRequest('An item this batch makes no longer exists');
      if (!o.loose) {
        if (!(item.packGrams > 0)) throw ApiError.badRequest(`${item.name} has no pouch weight — set it in the item list first`);
        o.packGrams = item.packGrams;
      }
      if (o.rejectedQty > 0 && !o.rejectReason) throw ApiError.badRequest(`${item.name}: say why ${o.rejectedQty} pouches were rejected`);
      // Good pouches go into stock only with every QC check ticked.
      const qc = qcResult(item, o.checks);
      if (o.goodQty > 0 && qc.missing.length) {
        throw ApiError.badRequest(`${item.name}: tick every QC check (${qc.missing.join(', ')}) before posting${o.loose ? '' : ' — pouches that did not pass are rejected, not posted as good'}`);
      }
      o.checks = qc.checks;
      if (o.pouchItem && o.pouchQty < filledOf(o)) {
        throw ApiError.badRequest(`${item.name}: ${filledOf(o)} pouches were filled, so at least that many empty pouches were used`);
      }
    }
    const used = doc.uses.filter((u) => u.qty > 0);
    if (!used.length) throw ApiError.badRequest('Enter what was used to make this batch');
    if (setting.pms.shifts?.length && !doc.shift) throw ApiError.badRequest('Choose the shift that made this batch');
    if (setting.pms.lines?.length && !doc.line) throw ApiError.badRequest('Choose the line this batch ran on');
    if (setting.pms.retorts?.length && !doc.retort && made.some((o) => !o.loose)) throw ApiError.badRequest('Choose the retort the pouches went into');

    // Everything used comes off the floor first (what was taken when the batch
    // started), oldest expiry first, and anything more straight from the RM store.
    // Pouches of another SFG come straight from the SFG store.
    const pouchIds = new Set((await PmsItem.find({ _id: { $in: used.map((u) => u.item) }, type: 'sfg' }).select('_id').lean()).map((i) => String(i._id)));
    const taken = new Map();
    const moves = [];
    for (const u of doc.uses) {
      if (!(u.qty > 0)) {
        u.picks = [];
        u.value = 0;
        continue;
      }
      const drawn = pouchIds.has(String(u.item))
        ? await stock.drawLines({ item: u.item, location: 'sfg_store', qty: u.qty, to: 'production', taken, hint: 'make it first, or enter less' })
        : await stock.drawForProduction({ item: u.item, qty: u.qty, to: 'production', taken });
      u.picks = stock.picksOf(drawn);
      u.value = round2(sum(drawn, (d) => d.value));
      moves.push(...drawn);
    }
    const pouchValue = new Map();
    for (const o of made) {
      if (!o.pouchItem || !(o.pouchQty > 0)) continue;
      const drawn = await stock.drawForProduction({ item: o.pouchItem, qty: o.pouchQty, to: 'production', taken });
      pouchValue.set(String(o._id), round2(sum(drawn, (d) => d.value)));
      moves.push(...drawn);
    }

    // Cost. Everything the batch used, plus the making cost, is carried by
    // its good pouches: a rejected pouch, or one QC keeps, cost money to fill
    // but is worth nothing in a store, so what went into it raises the cost
    // of the rest.
    //   the cook (material + making cost)   by weight, over the good kilos
    //   the empty pouches of a size         over that size's good pouches
    // A size that gave no good pouch hands its empty pouches to the cook.
    const weights = batchWeights(doc);
    const materialCost = round2(sum(doc.uses, (u) => u.value));
    const pouchCost = round2(sum([...pouchValue.values()], (v) => v));
    const makingRate = setting.pms.makingCostPerKg || 0;
    const makingCost = round2(makingRate * doc.plannedKg);
    const cook = materialCost + makingCost;
    const ownPouches = (o) => pouchValue.get(String(o._id)) || 0;
    // No good pouch in the whole batch: nothing reaches a store, so the lost
    // pouches keep the cost and the wastage shows what the batch cost.
    const anyGood = weights.goodKg > 0;
    const strayPouches = anyGood ? sum(made.filter((o) => !(o.goodQty > 0)), ownPouches) : 0;
    const goodPerKg = anyGood ? (cook + strayPouches) / weights.goodKg : 0;
    const filledPerKg = cook / weights.filledKg;

    const expiryFor = (item) => (item.shelfLifeDays > 0 ? new Date(doc.date.getTime() + item.shelfLifeDays * DAY) : null);
    let wastageValue = 0;
    let sampleValue = 0;
    for (const o of made) {
      const item = makes.get(String(o.item));
      const kgEach = o.packGrams / 1000;
      // What one pouch took to fill, and what one good pouch is worth in the store.
      const filledCost = round2(filledPerKg * kgEach + ownPouches(o) / filledOf(o));
      const unitCost = o.goodQty > 0 ? round2(goodPerKg * kgEach + ownPouches(o) / o.goodQty) : 0;
      const lostAt = anyGood ? 0 : filledCost;
      const lot = await stock.ensureLot({
        item: item._id, lotNo: doc.number, mfgDate: doc.date, expiryDate: expiryFor(item), unitCost: anyGood ? unitCost : filledCost,
        sourceType: 'production', sourceNo: doc.number,
      });
      o.lot = lot._id;
      o.unitCost = unitCost;
      o.filledCost = filledCost;
      if (o.goodQty > 0 && o.loose) {
        // Raw material made here: weighed into the store's average like a delivery.
        await stock.applyReceiptCost(item._id, o.goodQty, unitCost);
        moves.push({ item: item._id, qty: o.goodQty, from: 'production', to: 'rm_store', lot: lot._id, unitCost });
      } else if (o.goodQty > 0) {
        item.avgCost = unitCost;
        item.lastCost = unitCost;
        await item.save();
        moves.push({ item: item._id, qty: o.goodQty, from: 'production', to: 'sfg_store', lot: lot._id, unitCost });
      }
      // Rejected pouches and QC's pouches stay on the production floor. Nothing
      // goes to wastage or samples by itself: someone puts them there on a
      // wastage or sample note (Day Store).
      if (o.rejectedQty > 0) {
        moves.push({ item: item._id, qty: o.rejectedQty, from: 'production', to: 'floor', lot: lot._id, unitCost: lostAt, reason: `Rejected: ${o.rejectReason}` });
        wastageValue += o.rejectedQty * filledCost;
      }
      if (o.sampleQty > 0) {
        moves.push({ item: item._id, qty: o.sampleQty, from: 'production', to: 'floor', lot: lot._id, unitCost: lostAt, reason: 'QC retention sample' });
        sampleValue += o.sampleQty * filledCost;
      }
    }

    const totalCost = round2(materialCost + pouchCost + makingCost);
    doc.totals = {
      ...weights, materialCost, pouchCost, makingRate, makingCost, totalCost,
      costPerKg: weights.goodKg > 0 ? round2(totalCost / weights.goodKg) : 0,
      wastageValue: round2(wastageValue),
      sampleValue: round2(sampleValue),
    };
    doc.status = 'posted';
    doc.postedBy = req.user._id;
    doc.postedAt = new Date();
    // The supervisor posts, the production head signs it off. A head who
    // posts the form has already looked at it.
    doc.approval = isHead(req.user)
      ? { status: 'approved', by: req.user._id, at: doc.postedAt, note: '' }
      : { status: 'pending', by: null, at: null, note: '' };
    await doc.validate();
    await stock.postMoves(moves, { docType: 'production', docId: doc._id, docNo: doc.number, user: req.user });
    await doc.save();
    return doc;
  });

  // Finished: it goes onto its day's production report if that is already
  // saved. Where somebody is saving that sheet just now, the sheet offers it.
  await dayReport.syncBatchIntoDayReport(batch._id).catch(() => null);

  const good = sum(batch.outputs.filter((o) => !o.loose), (o) => o.goodQty);
  const looseKg = round3(sum(batch.outputs.filter((o) => o.loose), (o) => o.goodQty));
  const into = [good > 0 ? `${good} pouches are in the SFG store` : '', looseKg > 0 ? `${looseKg} kg is in the RM store for other recipes` : ''].filter(Boolean).join(' and ');
  const lost = sum(batch.outputs, (o) => (o.rejectedQty || 0) + (o.sampleQty || 0));
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_POSTED', entity: 'PmsBatch', entityId: batch._id,
    details: `Posted batch ${batch.number} (${batch.bomName}) — ${good ? `${good} good pouches, ` : ''}${batch.totals.goodKg} kg, yield ${batch.totals.yieldPct}%`, ip: req.ip,
  });
  res.json({
    success: true,
    message: `Batch ${batch.number} posted — ${into || 'no good pouch came out'} (yield ${batch.totals.yieldPct}%)${
      lost > 0 ? `. ${lost} rejected / QC pouches are in the Day Store — put them in wastage or samples` : ''
    }. Now fill the batch report`,
    data: presentBatch(batch, req.user),
  });
});

// POST /api/pms/batches/:id/approve — the production head has read the posted
// form and agrees with it. The stock moved when the form was posted; this is
// the second pair of eyes on what was used, what came out and why.
const approveBatch = asyncHandler(async (req, res) => {
  const doc = await PmsBatch.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Batch not found');
  if (doc.status !== 'posted') throw ApiError.badRequest(doc.status === 'draft' ? `${doc.number} is not posted yet` : `${doc.number} is ${doc.status}`);
  if (doc.approval?.status === 'approved') throw ApiError.badRequest(`${doc.number} is already signed off`);
  doc.approval = { status: 'approved', by: req.user._id, at: new Date(), note: req.body.note || '' };
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_APPROVED', entity: 'PmsBatch', entityId: doc._id,
    details: `Signed off batch ${doc.number} (${doc.bomName})${doc.approval.note ? ` — ${doc.approval.note}` : ''}`, ip: req.ip,
  });
  await doc.populate(BATCH_REFS);
  res.json({ success: true, message: `Batch ${doc.number} signed off`, data: presentBatch(doc, req.user) });
});

// POST /api/pms/batches/:id/cancel — a batch started and not made. The number is not reused.
// The material taken when it started goes back to the RM store, unless some
// of it has been used on the floor since — then it stays on the floor.
const cancelBatch = asyncHandler(async (req, res) => {
  const { doc, back } = await stock.withStockLock(async () => {
    const d = await PmsBatch.findById(req.params.id);
    if (d?.status === 'requested') {
      // Nothing was given yet: the request is simply withdrawn.
      await PmsIndent.updateOne(
        { _id: d.startIndent, status: 'pending' },
        { $set: { status: 'cancelled', closedBy: req.user._id, closedAt: new Date(), closeNote: req.body.note || 'Batch cancelled' } }
      );
    } else {
      assertDraft(d);
    }
    const returned = d.startSlip ? await floor.takeBackIssue(d.startSlip, req.user, `Batch ${d.number} cancelled`) : null;
    d.status = 'cancelled';
    d.closedBy = req.user._id;
    d.closedAt = new Date();
    d.closeNote = req.body.note || '';
    await d.save();
    return { doc: d, back: returned };
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_CANCELLED', entity: 'PmsBatch', entityId: doc._id,
    details: `Cancelled batch ${doc.number} (${doc.bomName})${doc.closeNote ? ` — ${doc.closeNote}` : ''}`, ip: req.ip,
  });
  const material = back === null ? '' : back ? ' Its material is back in the RM store.' : ' Its material stays in the Day Store, as some of it has been used.';
  res.json({ success: true, message: `Batch ${doc.number} cancelled — its number will not be used again.${material}`, data: doc });
});

// POST /api/pms/batches/:id/reverse — management takes a posted batch back
// out: the pouches leave the SFG store, the material is back where it came from.
const reverseBatch = asyncHandler(async (req, res) => {
  const batch = await stock.withStockLock(async () => {
    const doc = await PmsBatch.findById(req.params.id);
    if (!doc) throw ApiError.notFound('Batch not found');
    if (doc.status !== 'posted') throw ApiError.badRequest('Only a posted batch can be reversed');
    try {
      await stock.reverseDoc({ docType: 'production', docId: doc._id, docNo: doc.number, user: req.user, note: req.body.note || '' });
    } catch (err) {
      if (err.statusCode !== 400) throw err;
      throw ApiError.badRequest(`What ${doc.number} made has already been packed, used in another batch, sent out or put in wastage / samples — reverse those papers first`);
    }
    for (const o of doc.outputs) if (o.loose && o.goodQty > 0) await stock.removeReceiptCost(o.item, o.goodQty, o.unitCost, { alreadyOut: true });
    doc.status = 'reversed';
    doc.closedBy = req.user._id;
    doc.closedAt = new Date();
    doc.closeNote = req.body.note || '';
    await doc.save();
    return doc;
  });
  await dayReport.dropBatchFromDayReport(batch).catch(() => null);
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_REVERSED', entity: 'PmsBatch', entityId: batch._id,
    details: `Reversed batch ${batch.number}${batch.closeNote ? ` — ${batch.closeNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `Batch ${batch.number} reversed — the material is back in stock`, data: batch });
});

// ---------------------------------------------------------------------------
// Packing
// ---------------------------------------------------------------------------

const PACK_REFS = [
  { path: 'pouches.item', select: 'code name unit packGrams' },
  { path: 'boxes.materials.item', select: 'code name unit' },
  { path: 'lines.fg', select: 'code name unit' },
  { path: 'lines.sfg', select: 'code name unit' },
  { path: 'lines.boxItem', select: 'code name unit' },
  { path: 'postedBy', select: 'name' },
  { path: 'reversedBy', select: 'name' },
];

/** The carton of a box recipe: the first packing material taken one to a box. Spoiled cartons count against it. */
const cartonOf = (ingredients) => ingredients.find((l) => l.item && l.item.type === 'pm' && l.qty === 1) || null;

const presentPacking = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  const legacy = !(o.pouches || []).length && (o.lines || []).length > 0;
  const out = {
    ...o,
    legacy,
    pouchCount: legacy ? sum(o.lines, (l) => l.pouches) : sum(o.pouches, (l) => l.qty),
    boxCount: legacy ? sum(o.lines, (l) => l.boxes) : sum(o.boxes, (l) => l.boxes),
  };
  if (canSeeCost(user)) {
    out.value = legacy ? round2(sum(o.lines, (l) => l.value)) : round2(sum(o.pouches, (l) => l.value));
    out.boxValue = round2(sum(o.boxes || [], (l) => l.value));
  } else {
    out.lines = (o.lines || []).map((l) => ({ ...l, unitCost: undefined, value: undefined }));
    out.pouches = (o.pouches || []).map((l) => ({ ...l, unitCost: undefined, value: undefined }));
    out.boxes = (o.boxes || []).map((l) => ({ ...l, value: undefined, materials: (l.materials || []).map((m) => ({ ...m, value: undefined })) }));
  }
  return out;
};

// GET /api/pms/packing?page=&limit=
const listPacking = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '30' });
  const filter = {};
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ number: rx }, { 'pouches.lotNo': rx }, { 'lines.lotNo': rx }];
  }
  const [docs, total] = await Promise.all([
    PmsPacking.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit)
      .populate('pouches.item', 'name unit').populate('lines.fg', 'name unit').populate('lines.sfg', 'name unit').populate('postedBy', 'name').lean(),
    PmsPacking.countDocuments(filter),
  ]);
  res.json({
    success: true,
    data: docs.map((d) => {
      const legacy = !(d.pouches || []).length;
      return {
        _id: d._id, number: d.number, date: d.date, status: d.status, postedBy: d.postedBy,
        // What went into the boxes: pouches of each product and batch.
        lines: legacy
          ? d.lines.filter((l) => l.sfg).map((l) => ({ name: l.sfg.name, unit: l.sfg.unit, qty: l.pouches, lotNo: l.lotNo }))
          : d.pouches.filter((l) => l.item).map((l) => ({ name: l.item.name, unit: l.item.unit, qty: l.qty, lotNo: l.lotNo })),
        boxCount: legacy ? sum(d.lines, (l) => l.boxes) : sum(d.boxes, (l) => l.boxes),
      };
    }),
    meta: { ...buildMeta(total, page, limit), ...prodMeta(req.user) },
  });
});

// GET /api/pms/packing/options — the loose pouches waiting in the SFG store
// (any product, any batch: a box can hold them mixed), and the box recipes in
// use with what one box takes and how much of it is in stock.
const packingOptions = asyncHandler(async (req, res) => {
  const [held, boxBoms] = await Promise.all([
    // Expired pouches are not packed; they wait in the SFG store for a wastage note.
    stock.balances({ locations: ['sfg_store'], skipExpired: true }),
    PmsBom.find({ kind: 'fg', status: 'active' }).sort({ name: 1 }).populate('ingredients.item', 'name unit type').lean(),
  ]);
  const waiting = held.filter((b) => b.qty > 0.0005);
  const [items, lots, have] = await Promise.all([
    PmsItem.find({ _id: { $in: [...new Set(waiting.map((b) => b.item))] } }).select('code name unit type packGrams').lean(),
    PmsLot.find({ _id: { $in: waiting.filter((b) => b.lot).map((b) => b.lot) } }).lean(),
    inStock([...new Set(boxBoms.flatMap((m) => m.ingredients.filter((l) => l.item).map((l) => String(l.item._id))))]),
  ]);
  const itemOf = new Map(items.map((i) => [String(i._id), i]));
  const lotOf = new Map(lots.map((l) => [String(l._id), l]));
  const far = 8.64e15;
  const products = new Map();
  for (const b of waiting) {
    const item = itemOf.get(b.item);
    const lot = b.lot ? lotOf.get(b.lot) : null;
    if (!item || !lot) continue; // pouches always carry their batch; anything without one is fixed by a stock count
    if (!products.has(b.item)) products.set(b.item, { _id: item._id, code: item.code, name: item.name, unit: item.unit, packGrams: item.packGrams || 0, batches: [] });
    products.get(b.item).batches.push({ lot: lot._id, lotNo: lot.lotNo, expiryDate: lot.expiryDate || null, mfgDate: lot.mfgDate || null, pouches: round3(b.qty) });
  }
  const byExpiry = (x, y) => (x.expiryDate ? new Date(x.expiryDate).getTime() : far) - (y.expiryDate ? new Date(y.expiryDate).getTime() : far) || x.lotNo.localeCompare(y.lotNo);
  res.json({
    success: true,
    data: {
      products: [...products.values()].map((p) => ({ ...p, batches: p.batches.sort(byExpiry) })).sort((x, y) => x.name.localeCompare(y.name)),
      // `inStock` = floor + RM store: what packing can draw on, floor first.
      boxes: boxBoms.map((m) => {
        const carton = cartonOf(m.ingredients);
        return {
          _id: m._id, name: m.name,
          materials: m.ingredients.filter((l) => l.item).map((l) => ({
            _id: l.item._id, name: l.item.name, unit: l.item.unit, perBox: l.qty, inStock: have[String(l.item._id)] || 0,
            carton: carton ? String(carton.item._id) === String(l.item._id) : false,
          })),
        };
      }),
    },
    meta: prodMeta(req.user),
  });
});

// GET /api/pms/packing/:id
const getPacking = asyncHandler(async (req, res) => {
  const doc = await PmsPacking.findById(req.params.id).populate(PACK_REFS);
  if (!doc) throw ApiError.notFound('Packing entry not found');
  res.json({ success: true, data: presentPacking(doc, req.user), meta: prodMeta(req.user) });
});

// POST /api/pms/packing — loose pouches (any products, mixed) go into boxes:
// they move from the SFG store to the FG store under their own batch number,
// and the boxes used take their carton, tape… off the floor, then the RM store.
const createPacking = asyncHandler(async (req, res) => {
  const { date, note, pouches, boxes } = req.body;
  await dayClose.assertDayOpen(date);
  const entry = await stock.postOnce(stock.submitKey(req, 'packing'), async () => {
    const [items, lots, boms] = await Promise.all([
      PmsItem.find({ _id: { $in: pouches.map((l) => l.item) } }),
      PmsLot.find({ _id: { $in: pouches.map((l) => l.lot) } }),
      PmsBom.find({ _id: { $in: boxes.map((b) => b.bom) } }).populate('ingredients.item', 'name unit type'),
    ]);
    const itemOf = new Map(items.map((i) => [String(i._id), i]));
    const lotOf = new Map(lots.map((l) => [String(l._id), l]));
    const bomOf = new Map(boms.map((m) => [String(m._id), m]));
    const taken = new Map();
    const moves = [];

    // ---- The pouches: SFG store → FG store, same batch, same cost ----
    const seen = new Set();
    const pouchLines = [];
    for (const l of pouches) {
      const item = itemOf.get(l.item);
      if (!item || item.type !== 'sfg') throw ApiError.badRequest('Only loose pouches (SFG) go into boxes');
      const lot = lotOf.get(l.lot);
      if (!lot || String(lot.item) !== String(item._id)) throw ApiError.badRequest(`${item.name}: that batch is not a batch of these pouches`);
      if (seen.has(`${l.item}|${l.lot}`)) throw ApiError.badRequest(`${item.name}, batch ${lot.lotNo} is on this entry twice — add the pouches into one line`);
      seen.add(`${l.item}|${l.lot}`);
      const drawn = await stock.drawLines({ item: item._id, location: 'sfg_store', qty: l.qty, to: 'fg_store', lot: lot._id, taken });
      const value = round2(sum(drawn, (d) => d.value));
      moves.push(...drawn);
      pouchLines.push({ item: item._id, lot: lot._id, lotNo: lot.lotNo, qty: l.qty, unitCost: l.qty > 0 ? round2(value / l.qty) : 0, value });
    }

    // ---- The boxes: what each box recipe takes, per box ----
    const boxLines = [];
    const usedBom = new Set();
    for (const b of boxes) {
      const bom = bomOf.get(b.bom);
      if (!bom || bom.kind !== 'fg') throw ApiError.badRequest('A box on this entry is not an FG recipe');
      if (bom.status !== 'active') throw ApiError.badRequest(`"${bom.name}" is not an approved FG recipe in use`);
      if (usedBom.has(String(bom._id))) throw ApiError.badRequest(`"${bom.name}" is on this entry twice — add the boxes into one line`);
      usedBom.add(String(bom._id));
      const carton = cartonOf(bom.ingredients);
      const spoiled = Number(b.spoiled) || 0;
      if (spoiled > 0 && !carton) throw ApiError.badRequest(`"${bom.name}" has no carton in its recipe, so no carton can be spoiled`);
      const materials = [];
      for (const ing of bom.ingredients.filter((x) => x.item)) {
        const qty = round3(b.boxes * ing.qty + (carton && ing === carton ? spoiled : 0));
        if (!(qty > 0)) continue;
        const drawn = await stock.drawForProduction({ item: ing.item._id, qty, to: 'production', taken });
        moves.push(...drawn);
        materials.push({ item: ing.item._id, qty, value: round2(sum(drawn, (d) => d.value)) });
      }
      boxLines.push({ bom: bom._id, name: bom.name, boxes: b.boxes, spoiled, materials, value: round2(sum(materials, (m) => m.value)) });
    }

    const number = await stock.nextNumber('PCK');
    const doc = new PmsPacking({ number, date: dayToDate(date), note, pouches: pouchLines, boxes: boxLines, postedBy: req.user._id });
    await doc.validate();
    await stock.postMoves(moves, { docType: 'packing', docId: doc._id, docNo: number, user: req.user });
    await doc.save();
    return doc;
  });

  const pouchCount = sum(entry.pouches, (l) => l.qty);
  const boxCount = sum(entry.boxes, (l) => l.boxes);
  await logActivity({
    userId: req.user._id, action: 'PMS_PACKING_POSTED', entity: 'PmsPacking', entityId: entry._id,
    details: `Packing ${entry.number} — ${pouchCount} ${pouchCount === 1 ? 'pouch' : 'pouches'} in ${boxCount} ${boxCount === 1 ? 'box' : 'boxes'} into the FG store (${[...new Set(entry.pouches.map((l) => l.lotNo))].join(', ')})`,
    ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: `${entry.number} saved — ${pouchCount} ${pouchCount === 1 ? 'pouch' : 'pouches'} in ${boxCount} ${boxCount === 1 ? 'box' : 'boxes'} are now in the FG store`,
    data: presentPacking(entry, req.user),
  });
});

// POST /api/pms/packing/:id/reverse — a packing entry made wrongly: the boxes
// leave the FG store, the pouches are loose again.
const reversePacking = asyncHandler(async (req, res) => {
  const entry = await stock.withStockLock(async () => {
    const doc = await PmsPacking.findById(req.params.id);
    if (!doc) throw ApiError.notFound('Packing entry not found');
    if (doc.status !== 'posted') throw ApiError.badRequest('This packing entry is already reversed');
    const mine = String(doc.postedBy) === String(req.user._id);
    if (!mine && !hasDesk(req.user, 'management')) throw ApiError.forbidden('Only the person who made this entry, or management, can reverse it');
    try {
      await stock.reverseDoc({ docType: 'packing', docId: doc._id, docNo: doc.number, user: req.user, note: req.body.note || '' });
    } catch (err) {
      if (err.statusCode !== 400) throw err;
      throw ApiError.badRequest(`Pouches packed on ${doc.number} have already left the FG store — reverse that dispatch first`);
    }
    doc.status = 'reversed';
    doc.reversedBy = req.user._id;
    doc.reversedAt = new Date();
    doc.reverseNote = req.body.note || '';
    await doc.save();
    return doc;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_PACKING_REVERSED', entity: 'PmsPacking', entityId: entry._id,
    details: `Reversed packing ${entry.number}`, ip: req.ip,
  });
  res.json({ success: true, message: `${entry.number} reversed — the pouches are loose in the SFG store again and the box material is back`, data: presentPacking(entry, req.user) });
});

// PUT /api/pms/batches/:id/report — the batch report, filled once the batch
// is posted (user, 2026-12-15): kettle output, filling machine, its
// start and end time,
// operators and retort cycles. A record only — no stock moves. It is written
// onto that day's Daily Production Report.
const saveBatchReport = asyncHandler(async (req, res) => {
  const doc = await PmsBatch.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Batch not found');
  if (doc.status !== 'posted') throw ApiError.badRequest('The batch report is filled once the batch is posted');
  await dayClose.assertDayOpen(doc.date);
  const b = req.body;
  if (!(Number(b.kettleKg) > 0)) throw ApiError.badRequest('Enter the kettle output in kg');
  const sizes = new Set(doc.outputs.map((o) => String(o.item)));
  const cycles = (b.cycles || [])
    .filter((c) => c.cycleNo || c.start || c.end || c.pouches !== undefined)
    .map((c) => {
      if (c.item && !sizes.has(String(c.item))) throw ApiError.badRequest('A retort cycle names a pouch size this batch did not make');
      return {
        retort: c.retort || '', cycleNo: c.cycleNo || '', item: c.item || (doc.outputs.length === 1 ? doc.outputs[0].item : null),
        start: c.start || '', end: c.end || '', pouches: c.pouches ?? null,
      };
    });
  const first = !doc.report?.at;
  doc.report = {
    machine: b.machine || '', kettleKg: round3(b.kettleKg),
    machineStart: b.machineStart || '', machineEnd: b.machineEnd || '', runTime: runTime(b.machineStart, b.machineEnd) || b.runTime || '',
    machineOperator: b.machineOperator || '', kettleOperator: b.kettleOperator || '', lot: b.lot || '', note: b.note || '',
    cycles, by: req.user._id, at: new Date(),
  };
  await doc.save();
  const sheet = await dayReport.syncBatchIntoDayReport(doc._id);
  await logActivity({
    userId: req.user._id, action: 'PMS_BATCH_REPORT', entity: 'PmsBatch', entityId: doc._id,
    details: `${first ? 'Filled' : 'Changed'} the batch report of ${doc.number} — kettle ${doc.report.kettleKg} kg, ${plural(cycles.length, 'retort cycle')}`, ip: req.ip,
  });
  const fresh = await PmsBatch.findById(doc._id).populate(BATCH_REFS);
  res.json({
    success: true,
    message: `Batch report saved — it is on the Daily Production Report of ${doc.date.toISOString().slice(0, 10).split('-').reverse().join('-')}${sheet ? '' : ' when that sheet is opened'}`,
    data: presentBatch(fresh, req.user),
  });
});

module.exports = {
  listBatches, batchRecipes, getBatch, startBatch, updateBatch, postBatch, approveBatch, cancelBatch, reverseBatch, saveBatchReport,
  materialRequests, giveMaterial, refuseMaterial,
  listPacking, packingOptions, getPacking, createPacking, reversePacking,
};
