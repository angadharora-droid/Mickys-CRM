const mongoose = require('mongoose');
const ApiError = require('../utils/ApiError');
const Counter = require('../models/Counter');
const PmsItem = require('../models/PmsItem');
const PmsLot = require('../models/PmsLot');
const PmsMove = require('../models/PmsMove');
const { STOCK_LOCATIONS, HOME_STORE, locationLabel, round2, round3, isExpired } = require('../config/pms');
const { istDateKey } = require('../utils/istDate');
const { assertDayOpen } = require('./pmsDayClose.service');

/**
 * The stock ledger. Stock is never stored: every figure here is worked out
 * from the moves (PmsMove), so a skipped or wrong entry can only ever show up
 * as a difference at the next physical count, never as a silently wrong
 * balance.
 */

const idOf = (v) => String(v?._id || v);
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));
const balKey = (item, location, lot) => `${idOf(item)}|${location}|${lot ? idOf(lot) : ''}`;
// Float dust from adding 0.1 kg lines must not block an issue of "all of it".
const EPS = 0.0005;

/**
 * Posting a paper is "check what is there, then write the moves". Two papers
 * posted at the same instant could both pass the check on the same stock, so
 * every post runs through this one queue (the app is a single process).
 */
let chain = Promise.resolve();
function withStockLock(fn) {
  const run = chain.then(fn);
  chain = run.then(() => {}, () => {});
  return run;
}

/**
 * A double click, or a phone resending on a weak signal, sends the same paper
 * twice. The queue above makes the two run one after the other, and each
 * would pass its stock check, so the paper would post twice. The same user
 * sending the same paper again within a few seconds is refused instead; a
 * paper that failed can be sent again at once.
 */
const REPEAT_MS = 10 * 1000;
const recentPapers = new Map(); // key -> when it was saved

/** The key of a paper: who sent it, what kind it is, and exactly what it says. */
const submitKey = (req, kind) => `${idOf(req.user?._id)}|${kind}|${JSON.stringify(req.body ?? {})}`;

/** withStockLock that also refuses a repeat of a paper just saved (see above). */
function postOnce(key, fn) {
  return withStockLock(async () => {
    const now = Date.now();
    for (const [k, at] of recentPapers) if (now - at >= REPEAT_MS) recentPapers.delete(k);
    if (recentPapers.has(key)) {
      throw ApiError.conflict('This was saved a moment ago — check the list before entering it again');
    }
    const result = await fn();
    recentPapers.set(key, Date.now());
    return result;
  });
}

/** GRN-0031, ISS-0102… one running number per kind of paper. */
async function nextNumber(prefix) {
  const seq = await Counter.next(`PMS-${prefix}`);
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

/**
 * Net quantity per item, place and lot — what came in less what went out.
 * `asOf` gives the stock as it stood at that instant.
 */
async function balances({ items, locations = STOCK_LOCATIONS, asOf, skipExpired = false } = {}) {
  const match = { $or: [{ from: { $in: locations } }, { to: { $in: locations } }] };
  if (items) match.item = { $in: items.map(oid) };
  if (asOf) match.date = { $lte: asOf };
  const rows = await PmsMove.aggregate([
    { $match: match },
    {
      $project: {
        item: 1,
        lot: 1,
        legs: [
          { loc: '$to', qty: '$qty', value: { $ifNull: ['$value', 0] } },
          { loc: '$from', qty: { $multiply: ['$qty', -1] }, value: { $multiply: [{ $ifNull: ['$value', 0] }, -1] } },
        ],
      },
    },
    { $unwind: '$legs' },
    { $match: { 'legs.loc': { $in: locations } } },
    { $group: { _id: { item: '$item', loc: '$legs.loc', lot: '$lot' }, qty: { $sum: '$legs.qty' }, value: { $sum: '$legs.value' } } },
  ]);
  let out = rows
    .map((r) => ({
      item: String(r._id.item),
      location: r._id.loc,
      lot: r._id.lot ? String(r._id.lot) : null,
      qty: round3(r.qty),
      // What the ledger says this stock is worth where it sits.
      value: round2(r.value),
    }))
    .filter((r) => r.qty !== 0);
  // What can still be used: expired batches stay in the books until a
  // wastage note takes them out, but nothing may plan on them or draw them.
  if (skipExpired) {
    const lotIds = [...new Set(out.filter((b) => b.lot).map((b) => b.lot))];
    const dead = new Set(
      (await PmsLot.find({ _id: { $in: lotIds }, expiryDate: { $ne: null } }).select('expiryDate').lean())
        .filter((l) => isExpired(l.expiryDate))
        .map((l) => String(l._id))
    );
    out = out.filter((b) => !b.lot || !dead.has(b.lot));
  }
  return out;
}

/** Quantity of one item in one place (one lot, or all of them). */
async function qtyAt(item, location, lot) {
  const rows = await balances({ items: [item], locations: [location] });
  return round3(
    rows.filter((r) => lot === undefined || (r.lot || '') === (lot ? idOf(lot) : '')).reduce((s, r) => s + r.qty, 0)
  );
}

/**
 * Writes the moves of one paper. Every line is { item, qty, from, to } with an
 * optional lot, unitCost, note and reason. Refuses the whole paper if any
 * place inside the plant would be drawn below zero.
 *
 * Call inside withStockLock together with whatever else the paper saves.
 */
async function postMoves(lines, { docType, docId, docNo, date = new Date(), user, reversal = false }) {
  const clean = lines.filter((l) => round3(l.qty) > 0);
  if (!clean.length) return [];
  // A closed day takes no more stock moves (management reopens it if needed).
  await assertDayOpen(date);

  const itemIds = [...new Set(clean.map((l) => idOf(l.item)))];
  const items = new Map((await PmsItem.find({ _id: { $in: itemIds } })).map((i) => [String(i._id), i]));
  const lotIds = [...new Set(clean.filter((l) => l.lot).map((l) => idOf(l.lot)))];
  const lots = new Map((await PmsLot.find({ _id: { $in: lotIds } })).map((l) => [String(l._id), l]));

  // What each place has to give up, added across the lines of the paper.
  const need = new Map();
  for (const l of clean) {
    if (!items.has(idOf(l.item))) throw ApiError.badRequest('An item on this entry no longer exists');
    if (l.from === l.to) throw ApiError.badRequest('A move needs two different places');
    if (!STOCK_LOCATIONS.includes(l.from)) continue;
    const key = balKey(l.item, l.from, l.lot);
    need.set(key, round3((need.get(key) || 0) + Number(l.qty)));
  }
  if (need.size) {
    const have = new Map((await balances({ items: itemIds })).map((b) => [balKey(b.item, b.location, b.lot), b.qty]));
    for (const [key, qty] of need) {
      const there = have.get(key) || 0;
      if (there + EPS < qty) {
        const [itemId, loc, lotId] = key.split('|');
        const item = items.get(itemId);
        const lotNo = lotId ? ` (batch ${lots.get(lotId)?.lotNo || '?'})` : '';
        throw ApiError.badRequest(
          `Not enough ${item.name}${lotNo} in ${locationLabel(loc)}: ${round3(there)} ${item.unit} there, ${round3(qty)} ${item.unit} needed`
        );
      }
    }
  }

  const docs = clean.map((l) => {
    const item = items.get(idOf(l.item));
    const lot = l.lot ? lots.get(idOf(l.lot)) : null;
    const unitCost =
      Number.isFinite(l.unitCost) && l.unitCost >= 0 ? l.unitCost : lot?.unitCost > 0 ? lot.unitCost : item.avgCost || 0;
    const qty = round3(l.qty);
    return {
      date,
      dayKey: istDateKey(date),
      item: item._id,
      itemName: item.name,
      unit: item.unit,
      qty,
      from: l.from,
      to: l.to,
      lot: lot?._id || null,
      lotNo: lot?.lotNo || '',
      unitCost: round2(unitCost),
      value: round2(qty * unitCost),
      docType,
      docId,
      docNo,
      note: l.note || '',
      reason: l.reason || '',
      reversal,
      reversalOf: l.reversalOf || null,
      createdBy: user?._id,
    };
  });
  return PmsMove.insertMany(docs);
}

/**
 * Undoes a posted paper by moving everything back. The original lines stay
 * and are marked as reversed. Fails if the stock has already moved on (the
 * place it went to no longer holds it).
 */
async function reverseDoc({ docType, docId, docNo, user, note = '' }) {
  const moves = await PmsMove.find({ docType, docId, reversal: false, reversedBy: null });
  if (!moves.length) return [];
  const back = await postMoves(
    moves.map((m) => ({
      item: m.item, qty: m.qty, from: m.to, to: m.from, lot: m.lot, unitCost: m.unitCost,
      note: note || `Reversal of ${m.docNo}`, reason: m.reason, reversalOf: m._id,
    })),
    { docType, docId, docNo: docNo || moves[0].docNo, user, reversal: true }
  );
  await PmsMove.bulkWrite(
    back.map((b) => ({ updateOne: { filter: { _id: b.reversalOf }, update: { $set: { reversedBy: b._id } } } }))
  );
  return back;
}

/** Stock that carries a value: everything inside the plant except QC hold. */
const VALUED = STOCK_LOCATIONS.filter((l) => l !== 'qc_hold');

/**
 * Raw and packing material are valued at the weighted average of what was
 * paid. Call this just BEFORE the moves that bring `qty` into valued stock at
 * `rate`, so the stock already there is weighed against the new lot.
 */
async function applyReceiptCost(itemId, qty, rate) {
  if (!(rate > 0) || !(qty > 0)) return;
  const item = await PmsItem.findById(itemId);
  if (!item) return;
  const held = (await balances({ items: [itemId], locations: VALUED })).reduce((s, b) => s + b.qty, 0);
  const avg = held > 0 && item.avgCost > 0 ? (held * item.avgCost + qty * rate) / (held + qty) : rate;
  item.avgCost = round2(avg);
  item.lastCost = round2(rate);
  await item.save();
}

/**
 * The reverse, when a receipt is taken back out. `alreadyOut` says the
 * reversing moves are posted, so the stock on hand no longer includes it.
 */
async function removeReceiptCost(itemId, qty, rate, { alreadyOut = false } = {}) {
  if (!(rate > 0) || !(qty > 0)) return;
  const item = await PmsItem.findById(itemId);
  if (!item) return;
  const now = (await balances({ items: [itemId], locations: VALUED })).reduce((s, b) => s + b.qty, 0);
  const held = alreadyOut ? now + qty : now;
  const left = held - qty;
  if (left > EPS) {
    const avg = (held * item.avgCost - qty * rate) / left;
    if (avg > 0) item.avgCost = round2(avg);
    await item.save();
  }
}

/** Finds or makes the lot of an item (lot numbers are unique per item). */
async function ensureLot({ item, lotNo, expiryDate = null, mfgDate = null, unitCost, sourceType = '', sourceNo = '', vendorName = '' }) {
  const no = String(lotNo || '').trim().toUpperCase();
  if (!no) return null;
  let lot = await PmsLot.findOne({ item: idOf(item), lotNo: no });
  if (!lot) {
    lot = await PmsLot.create({
      item: idOf(item), lotNo: no, expiryDate, mfgDate, unitCost: round2(unitCost || 0), sourceType, sourceNo, vendorName,
    });
  } else {
    if (expiryDate && !lot.expiryDate) lot.expiryDate = expiryDate;
    if (unitCost > 0 && !(lot.unitCost > 0)) lot.unitCost = round2(unitCost);
    if (lot.isModified()) await lot.save();
  }
  return lot;
}

/**
 * Which lots to draw `qty` from in a place, oldest expiry first (lots with no
 * expiry after dated ones, in the order they arrived). Returns the picks and
 * how much could not be covered.
 */
async function pickLots(itemId, location, qty, { lot, taken, expired = false } = {}) {
  // `taken` carries what earlier lines of the same paper already drew, so two
  // lines for one item do not both count on the same stock. `lot` (an id, or
  // null for stock with no batch) keeps the draw to that one batch. Expired
  // batches are left alone unless `expired` is set — only a wastage note (or
  // moving stock between places inside the plant) may take them.
  const held = (await balances({ items: [itemId], locations: [location] }))
    .map((b) => ({ ...b, heldCost: b.qty > 0 ? b.value / b.qty : 0, qty: round3(b.qty - (taken?.get(balKey(b.item, b.location, b.lot)) || 0)) }))
    .filter((b) => b.qty > 0 && (lot === undefined || (b.lot || '') === (lot ? idOf(lot) : '')));
  const lots = new Map(
    (await PmsLot.find({ _id: { $in: held.filter((b) => b.lot).map((b) => b.lot) } })).map((l) => [String(l._id), l])
  );
  const far = 8.64e15;
  const all = held.map((b) => ({ ...b, lotDoc: b.lot ? lots.get(b.lot) : null }));
  const dead = (r) => isExpired(r.lotDoc?.expiryDate);
  const expiredQty = expired ? 0 : round3(all.filter(dead).reduce((s, r) => s + r.qty, 0));
  const expiredLots = expired ? [] : all.filter(dead).map((r) => ({ lotNo: r.lotDoc.lotNo, expiryDate: r.lotDoc.expiryDate, qty: r.qty }));
  const rows = all
    .filter((r) => expired || !dead(r))
    .sort(
      (a, b) =>
        (a.lotDoc?.expiryDate?.getTime() ?? far) - (b.lotDoc?.expiryDate?.getTime() ?? far) ||
        (a.lotDoc?.createdAt?.getTime() ?? 0) - (b.lotDoc?.createdAt?.getTime() ?? 0)
    );
  let left = round3(qty);
  const picks = [];
  for (const r of rows) {
    if (left <= EPS) break;
    const take = round3(Math.min(r.qty, left));
    picks.push({
      lot: r.lot, lotNo: r.lotDoc?.lotNo || '', expiryDate: r.lotDoc?.expiryDate || null, mfgDate: r.lotDoc?.mfgDate || null,
      lotCost: r.lotDoc?.unitCost || 0, qty: take,
      // What one unit of this batch is worth where it sits, by the ledger.
      heldCost: r.heldCost,
    });
    if (taken) {
      const key = balKey(itemId, location, r.lot);
      taken.set(key, round3((taken.get(key) || 0) + take));
    }
    left = round3(left - take);
  }
  return { picks, short: left > EPS ? left : 0, have: round3(qty - (left > EPS ? left : 0)), expiredQty, expiredLots };
}

const fmtDay = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
/** " (3 kg more is there but expired — put it in wastage)", or nothing. */
const expiredNote = (qty, unit) => (qty > EPS ? ` (${round3(qty)} ${unit} more is there but expired — put it in wastage)` : '');

/**
 * The move lines that take `qty` of an item out of a place, oldest expiry
 * first, each carrying the cost it leaves at (the batch's own cost, else the
 * item's average). Refuses in plain words when the place does not hold it.
 * Extra fields (`note`, `reason`) ride along on every line.
 */
async function drawLines({ item, location, qty, to, lot, taken, hint = '', expired = false, ...rest }) {
  const doc = item?.name && item.type ? item : await PmsItem.findById(idOf(item)).select('name unit type avgCost');
  if (!doc) throw ApiError.badRequest('An item on this entry no longer exists');
  const { picks, short, have, expiredQty, expiredLots } = await pickLots(doc._id, location, qty, { lot, taken, expired });
  if (short > 0) {
    // The one batch asked for has expired: say so plainly, not "not enough".
    if (lot && !have && expiredLots.length) {
      const x = expiredLots[0];
      throw ApiError.badRequest(`Batch ${x.lotNo} of ${doc.name} expired on ${fmtDay(x.expiryDate)} — it can only go on a wastage note`);
    }
    throw ApiError.badRequest(
      `Not enough ${doc.name} in ${locationLabel(location)}: ${have} ${doc.unit} there, ${round3(qty)} ${doc.unit} needed${expiredNote(expiredQty, doc.unit)}${hint ? ` — ${hint}` : ''}`
    );
  }
  // Pouches on the production floor are a batch's rejected and QC pouches:
  // their cost is already carried by the batch's good pouches, so they leave
  // at what the ledger holds them at (nothing, usually), not the batch's cost.
  const atHeld = location === 'floor' && (doc.type === 'sfg' || doc.type === 'fg');
  return picks.map((p) => {
    const unitCost = atHeld ? round2(p.heldCost) : round2(p.lotCost > 0 ? p.lotCost : doc.avgCost || 0);
    return {
      item: doc._id, qty: p.qty, from: location, to, lot: p.lot, lotNo: p.lotNo, expiryDate: p.expiryDate, mfgDate: p.mfgDate,
      unitCost, value: round2(p.qty * unitCost), ...rest,
    };
  });
}

/**
 * What production uses (a batch's material and empty pouches, packing's boxes
 * and extras) comes off the floor first — what was taken from the store when
 * the batch was started, or is left from an earlier one — and anything more
 * straight from the RM store, so a form never waits for another indent.
 * Refuses only when the floor and the store together are short.
 */
async function drawForProduction({ item, qty, to, taken, ...rest }) {
  const doc = item?.name && item.type ? item : await PmsItem.findById(idOf(item)).select('name unit type avgCost');
  if (!doc) throw ApiError.badRequest('An item on this entry no longer exists');
  const want = round3(qty);
  // Look first without taking (a copy of `taken`), then draw for real.
  const floorLook = await pickLots(doc._id, 'floor', want, { taken: new Map(taken || []) });
  const onFloor = floorLook.have;
  const fromFloor = round3(Math.min(want, onFloor));
  const fromStore = round3(want - fromFloor);
  if (fromStore > EPS) {
    const storeLook = await pickLots(doc._id, 'rm_store', fromStore, { taken: new Map(taken || []) });
    const inStore = storeLook.have;
    if (inStore + EPS < fromStore) {
      throw ApiError.badRequest(
        `Not enough ${doc.name}: ${round3(onFloor)} ${doc.unit} in the Day Store and ${round3(inStore)} ${doc.unit} in the RM store, ${want} ${doc.unit} needed${expiredNote(floorLook.expiredQty + storeLook.expiredQty, doc.unit)} — ask purchase for it, or enter less`
      );
    }
  }
  const out = [];
  if (fromFloor > EPS) out.push(...(await drawLines({ item: doc, location: 'floor', qty: fromFloor, to, taken, ...rest })));
  if (fromStore > EPS) out.push(...(await drawLines({ item: doc, location: 'rm_store', qty: fromStore, to, taken, ...rest })));
  return out;
}

/** The picks of a set of drawn lines, as a paper stores them. */
const picksOf = (lines) => lines.map((l) => ({ lot: l.lot || null, lotNo: l.lotNo || '', expiryDate: l.expiryDate || null, qty: l.qty }));

/**
 * Stock by item and place for the stock screens: quantity, the lots behind
 * it, its value and whether the item is under its minimum level. An item
 * that is homed in the place asked for but has nothing there is listed at
 * zero when it has a minimum level, so "we have run out" is visible.
 */
async function stockRows({ location, type, search, lowOnly = false, itemIds, warnDays = 30 } = {}) {
  const filter = { isActive: true };
  if (type) filter.type = type;
  if (itemIds) filter._id = { $in: itemIds };
  if (search) {
    const terms = String(search).trim().split(/\s+/).slice(0, 6);
    filter.$and = terms.map((t) => {
      const rx = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      return { $or: [{ name: rx }, { code: rx }, { category: rx }] };
    });
  }
  const items = await PmsItem.find(filter).sort({ name: 1 }).lean();
  if (!items.length) return [];
  const byId = new Map(items.map((i) => [String(i._id), i]));

  const held = await balances({ items: items.map((i) => i._id) });
  const lots = new Map(
    (await PmsLot.find({ _id: { $in: [...new Set(held.filter((b) => b.lot).map((b) => b.lot))] } }).lean()).map((l) => [
      String(l._id), l,
    ])
  );

  // Quantity in the item's own store decides "low"; stock on the floor or in
  // QC hold does not count as available to the store.
  const homeQty = new Map();
  for (const b of held) {
    const item = byId.get(b.item);
    if (b.location === HOME_STORE[item.type]) homeQty.set(b.item, round3((homeQty.get(b.item) || 0) + b.qty));
  }
  const isLow = (item) => item.minLevel > 0 && (homeQty.get(String(item._id)) || 0) < item.minLevel;

  const today = istDateKey(new Date());
  const soon = new Date(new Date(today).getTime() + warnDays * 86400000).toISOString().slice(0, 10);
  const groups = new Map();
  for (const b of held) {
    if (location && b.location !== location) continue;
    const item = byId.get(b.item);
    const key = `${b.item}|${b.location}`;
    if (!groups.has(key)) {
      groups.set(key, { item, location: b.location, qty: 0, value: 0, lots: [], expiring: 0, expired: 0 });
    }
    const g = groups.get(key);
    const lot = b.lot ? lots.get(b.lot) : null;
    // Rejected and QC pouches on the floor are worth what the ledger holds them at.
    const atHeld = b.location === 'floor' && (item.type === 'sfg' || item.type === 'fg');
    const cost = atHeld ? (b.qty ? round2(b.value / b.qty) : 0) : lot?.unitCost > 0 ? lot.unitCost : item.avgCost || 0;
    g.qty = round3(g.qty + b.qty);
    g.value = round2(g.value + (atHeld ? b.value : b.qty * cost));
    if (lot) {
      const day = lot.expiryDate ? new Date(lot.expiryDate).toISOString().slice(0, 10) : null;
      const expired = isExpired(lot.expiryDate, today);
      if (day && b.qty > 0) {
        if (expired) g.expired += 1;
        else if (day <= soon) g.expiring += 1;
      }
      g.lots.push({ _id: lot._id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, mfgDate: lot.mfgDate, qty: b.qty, unitCost: cost, expired });
    } else if (b.qty !== 0) {
      g.lots.push({ _id: null, lotNo: '', expiryDate: null, mfgDate: null, qty: b.qty, unitCost: cost });
    }
  }
  // Run-out items: homed here, nothing here, but a minimum level is set.
  for (const item of items) {
    const home = HOME_STORE[item.type];
    if (location && location !== home) continue;
    const key = `${item._id}|${home}`;
    if (!groups.has(key) && item.minLevel > 0) {
      groups.set(key, { item, location: home, qty: 0, value: 0, lots: [], expiring: 0, expired: 0 });
    }
  }

  const far = 8.64e15;
  let rows = [...groups.values()].map((g) => ({
    item: {
      _id: g.item._id, code: g.item.code, name: g.item.name, type: g.item.type, unit: g.item.unit,
      category: g.item.category, minLevel: g.item.minLevel, avgCost: g.item.avgCost,
    },
    location: g.location,
    qty: g.qty,
    value: g.value,
    low: g.location === HOME_STORE[g.item.type] && isLow(g.item),
    expiring: g.expiring,
    expired: g.expired,
    lots: g.lots
      .filter((l) => l.qty !== 0)
      .sort((a, b) => (a.expiryDate ? new Date(a.expiryDate).getTime() : far) - (b.expiryDate ? new Date(b.expiryDate).getTime() : far)),
  }));
  if (lowOnly) rows = rows.filter((r) => r.low);
  return rows.sort((a, b) => a.item.name.localeCompare(b.item.name) || a.location.localeCompare(b.location));
}

module.exports = {
  withStockLock, postOnce, submitKey, nextNumber, balances, qtyAt, postMoves, reverseDoc,
  applyReceiptCost, removeReceiptCost, ensureLot, pickLots, drawLines, drawForProduction, picksOf, stockRows, VALUED,
};
