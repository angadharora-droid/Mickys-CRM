const mongoose = require('mongoose');
const ApiError = require('../utils/ApiError');
const Counter = require('../models/Counter');
const Setting = require('../models/Setting');
const PmsBatch = require('../models/PmsBatch');
const PmsBom = require('../models/PmsBom');
const PmsCount = require('../models/PmsCount');
const PmsDayClose = require('../models/PmsDayClose');
const PmsDayReport = require('../models/PmsDayReport');
const PmsGrn = require('../models/PmsGrn');
const PmsIndent = require('../models/PmsIndent');
const PmsIssue = require('../models/PmsIssue');
const PmsItem = require('../models/PmsItem');
const PmsLot = require('../models/PmsLot');
const PmsMove = require('../models/PmsMove');
const PmsOpening = require('../models/PmsOpening');
const PmsOut = require('../models/PmsOut');
const PmsPacking = require('../models/PmsPacking');
const PmsPlan = require('../models/PmsPlan');
const PmsPo = require('../models/PmsPo');
const PmsVendor = require('../models/PmsVendor');
const PmsVendorRate = require('../models/PmsVendorRate');
const { round2 } = require('../config/pms');
const planner = require('./pmsPlan.service');
const stock = require('./pmsStock.service');

/**
 * Clearing the plant's trial entries before real work starts (user,
 * 2026-12-19: "clear all the details i edited only the stock and ledger
 * transfer … only for pms nothing else should be changed").
 *
 * Goes: every paper (plans, indents, orders, receipts, batches, packing,
 * dispatch, counts, reports, closed days), the vendor rates typed in, and the
 * stock entries and batches of stock that came from them.
 * Stays: the items, vendors and recipes, and the opening stock with its
 * entries, so the stock is again what was transferred from Tally. Records
 * somebody added to those lists by hand go only when they are named.
 *
 * Nothing outside the plant's own records is written, apart from day targets
 * a plan itself had put on the Day End Report, which the plan takes back. A
 * copy of everything is kept first. After the first time it is refused unless
 * the caller names the clearing it saw (`again`), so a repeated or stale
 * request can never take away entries made since (user, 2026-12-25: a new
 * Tally closing stock, "remove every thing that has been done on that").
 */

const COPIES = 'pmsclearedcopies';

// Every paper, in the order the work goes, with what it is called on screen.
const PAPERS = [
  [PmsPlan, 'Monthly plans', 'number'],
  [PmsIndent, 'Purchase and material indents', 'number'],
  [PmsPo, 'Purchase orders', 'number'],
  [PmsGrn, 'Goods received', 'number'],
  [PmsIssue, 'Material slips', 'number'],
  [PmsBatch, 'Production batches', 'number'],
  [PmsPacking, 'Packing into boxes', 'number'],
  [PmsOut, 'Dispatch, wastage and sample notes', 'number'],
  [PmsCount, 'Stock counts', 'number'],
  [PmsDayReport, 'Daily production reports', 'date'],
  [PmsDayClose, 'Days closed', 'day'],
  [PmsVendorRate, 'Vendor rates', null],
];
const LISTS = [PmsItem, PmsVendor, PmsBom, PmsOpening, PmsMove, PmsLot];
const PMS_COUNTERS = { key: /^PMS-/ };

const ids = (docs) => docs.map((d) => d._id);

/** What is there now, for the person to read before anything goes. */
async function preview() {
  const [setting, boms, openings, openingEntries, entries] = await Promise.all([
    Setting.getGlobal(),
    PmsBom.find({}).select('rootId version status name kind outputs.item createdAt').sort({ name: 1, version: 1 }).lean(),
    PmsOpening.find({}).select('number store date status note lines.qty lines.rate createdAt').sort({ number: 1 }).lean(),
    PmsMove.countDocuments({ docType: 'opening' }),
    PmsMove.countDocuments({}),
  ]);
  const papers = [];
  for (const [Model, label, field] of PAPERS) {
    const count = await Model.countDocuments({});
    const some = field && count ? await Model.find({}).select(field).sort({ _id: 1 }).limit(12).lean() : [];
    papers.push({ label, count, numbers: some.map((d) => d[field]).filter(Boolean) });
  }
  return {
    clearedAt: setting.pms.trialClearedAt || null,
    papers,
    stockEntries: entries - openingEntries,
    openings: openings.map((o) => ({
      _id: o._id, number: o.number, store: o.store, date: o.date, status: o.status, note: o.note, createdAt: o.createdAt,
      lines: o.lines.length, value: round2(o.lines.reduce((s, l) => s + l.qty * (l.rate || 0), 0)),
    })),
    boms,
  };
}

/** A copy of every plant record as it stood, read back and counted before anything goes. */
async function keepCopy(stamp, user) {
  const copies = mongoose.connection.db.collection(COPIES);
  const all = [];
  for (const Model of [...PAPERS.map(([M]) => M), ...LISTS]) {
    for (const doc of await Model.collection.find({}).toArray()) all.push({ stamp, from: Model.collection.name, doc });
  }
  for (const doc of await Counter.collection.find(PMS_COUNTERS).toArray()) all.push({ stamp, from: Counter.collection.name, doc });
  const setting = await Setting.collection.findOne({ key: 'global' });
  all.push({ stamp, from: 'settings.pms', doc: setting?.pms || {}, by: user._id });
  await copies.insertMany(all);
  const kept = await copies.countDocuments({ stamp });
  if (kept !== all.length) throw new Error(`The copy is not complete (${kept} of ${all.length}) — nothing was cleared`);
  return kept;
}

/** Records named to go must not be needed by what stays. */
async function checkRemovals(remove) {
  const [openings, boms, items] = await Promise.all([
    PmsOpening.find({ _id: { $nin: remove.openings } }).select('number lines.item').lean(),
    PmsBom.find({ _id: { $nin: remove.boms } }).select('name product ingredients.item outputs.item outputs.pouchItem').lean(),
    PmsItem.find({ _id: { $nin: remove.items } }).select('name pouchItem madeFrom boxItem packExtras.item').lean(),
  ]);
  if (!openings.length) throw ApiError.badRequest('No opening stock sheet would be left — nothing was cleared');
  if (!items.length) throw ApiError.badRequest('No item would be left — nothing was cleared');
  const gone = new Set(remove.items);
  const needs = (list) => list.some((id) => id && gone.has(String(id)));
  const user = openings.find((o) => needs(o.lines.map((l) => l.item)))?.number
    || boms.find((b) => needs([b.product, ...b.ingredients.map((l) => l.item), ...b.outputs.flatMap((o) => [o.item, o.pouchItem])]))?.name
    || items.find((i) => needs([i.pouchItem, i.madeFrom, i.boxItem, ...(i.packExtras || []).map((x) => x.item)]))?.name;
  if (user) throw ApiError.badRequest(`An item to be removed is still used by ${user} — nothing was cleared`);
}

/** Cost of an item as its opening stock left it (0 where it never had one). */
async function openingCosts() {
  const out = new Map();
  // Oldest first, so the last opening entry with a rate decides; a sheet that
  // is posted now decides over one that was taken back.
  const moves = await PmsMove.find({ docType: 'opening', reversal: false, unitCost: { $gt: 0 } }).sort({ _id: 1 }).select('item qty unitCost reversedBy').lean();
  for (const m of moves) if (m.reversedBy) out.set(String(m.item), round2(m.unitCost));
  const now = new Map();
  for (const m of moves.filter((x) => !x.reversedBy)) {
    const t = now.get(String(m.item)) || { qty: 0, value: 0 };
    t.qty += m.qty;
    t.value += m.qty * m.unitCost;
    now.set(String(m.item), t);
  }
  for (const [item, t] of now) if (t.qty > 0) out.set(item, round2(t.value / t.qty));
  return out;
}

/** The next number of a series: 0 starts it again at 0001. */
const highest = (texts) => texts.reduce((max, t) => Math.max(max, Number(/(\d+)$/.exec(t || '')?.[1] || 0)), 0);

async function clear({ remove, again = null, user }) {
  return stock.withStockLock(async () => {
    const setting = await Setting.getGlobal();
    const last = setting.pms.trialClearedAt;
    if (last && (!again || new Date(again).getTime() !== new Date(last).getTime())) {
      throw ApiError.badRequest('The plant entries are already cleared. Nothing was cleared again');
    }
    await checkRemovals(remove);

    const stamp = new Date().toISOString();
    const copied = await keepCopy(stamp, user);
    const cleared = {};

    // Day targets a plan wrote on the Day End Report go back out first; a
    // figure somebody typed there is left alone.
    for (const plan of await PmsPlan.find({ 'dayEndFeed.0': { $exists: true } })) {
      plan.status = 'cancelled';
      await planner.feedDayEnd(plan, user);
      await plan.save();
    }

    for (const [Model, label] of PAPERS) cleared[label] = (await Model.deleteMany({})).deletedCount;

    // The stock: only what the opening sheets that stay brought in.
    await PmsOpening.deleteMany({ _id: { $in: remove.openings } });
    const sheets = ids(await PmsOpening.find({}).select('_id').lean());
    const opening = { docType: 'opening', docId: { $in: sheets } };
    cleared['Stock entries'] = (await PmsMove.deleteMany({ $nor: [opening] })).deletedCount;
    const lots = (await PmsMove.distinct('lot', opening)).filter(Boolean);
    cleared['Batches of stock'] = (await PmsLot.deleteMany({ _id: { $nin: lots } })).deletedCount;

    // Lists: only the records named.
    const roots = await PmsBom.distinct('rootId', { _id: { $in: remove.boms } });
    cleared.Recipes = (await PmsBom.deleteMany({ _id: { $in: remove.boms } })).deletedCount;
    // A changed recipe goes back to its newest version that is left.
    for (const rootId of roots) {
      if (await PmsBom.exists({ rootId, status: 'active' })) continue;
      const last = await PmsBom.findOne({ rootId, status: 'archived' }).sort({ version: -1 });
      if (last) await PmsBom.updateOne({ _id: last._id }, { $set: { status: 'active' } });
    }
    cleared.Items = (await PmsItem.deleteMany({ _id: { $in: remove.items } })).deletedCount;
    cleared.Vendors = (await PmsVendor.deleteMany({ _id: { $in: remove.vendors } })).deletedCount;
    await PmsItem.updateMany({ primaryVendor: { $in: remove.vendors } }, { $set: { primaryVendor: null } });

    // Costs moved by the trial go back to the opening rates.
    const costs = await openingCosts();
    const items = await PmsItem.find({}).select('code avgCost lastCost').lean();
    const recost = items
      .map((i) => ({ i, cost: costs.get(String(i._id)) || 0 }))
      .filter(({ i, cost }) => (i.avgCost || 0) !== cost || (i.lastCost || 0) !== cost)
      .map(({ i, cost }) => ({ updateOne: { filter: { _id: i._id }, update: { $set: { avgCost: cost, lastCost: cost } } } }));
    if (recost.length) await PmsItem.bulkWrite(recost);

    // Paper numbers start again at 0001; items and opening sheets carry on.
    await Counter.deleteMany({ key: { $regex: /^PMS-(?!ITEM-|OPN$)/ } });
    const left = await PmsOpening.find({}).select('number').lean();
    await Counter.updateOne({ key: 'PMS-OPN' }, { $set: { seq: highest(left.map((o) => o.number)) } });
    for (const c of await Counter.find({ key: /^PMS-ITEM-/ }).lean()) {
      const prefix = `${c.key.slice('PMS-ITEM-'.length)}-`;
      await Counter.updateOne({ _id: c._id }, { $set: { seq: highest(items.filter((i) => i.code.startsWith(prefix) && /^\d{1,4}$/.test(i.code.slice(prefix.length))).map((i) => i.code)) } });
    }

    await Setting.updateOne({ key: 'global' }, { $set: { 'pms.trialClearedAt': new Date() } });
    return { stamp, copied, cleared };
  });
}

module.exports = { preview, clear, COPIES };
