const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsVendor = require('../models/PmsVendor');
const PmsVendorRate = require('../models/PmsVendorRate');
const PmsBom = require('../models/PmsBom');
const PmsMove = require('../models/PmsMove');
const PmsOpening = require('../models/PmsOpening');
const Setting = require('../models/Setting');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const stock = require('../services/pmsStock.service');
const planner = require('../services/pmsPlan.service');
const { askedOfStore, keptForBatches, keptQty } = require('../services/pmsFloor.service');
const tasks = require('../services/pmsTasks.service');
const dayClose = require('../services/pmsDayClose.service');
const {
  LOCATIONS, LOCATION_KEYS, STOCK_LOCATIONS, STORES, PLANT_FLOW, HOME_STORE, DOC_TYPES, ITEM_TYPES,
  PMS_DESKS, hasDesk, canSeeCost, locationLabel, round2, round3, dayToDate, isDayKey,
} = require('../config/pms');

/**
 * Stock as the ledger gives it — by store and batch, the ledger itself, the
 * plant overview — and opening stock, the one paper that starts it all.
 */

// GET /api/pms/stock?location=&type=&search=&low=1
const listStock = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  const location = STOCK_LOCATIONS.includes(req.query.location) ? req.query.location : undefined;
  const rows = await stock.stockRows({
    location,
    type: ITEM_TYPES.includes(req.query.type) ? req.query.type : undefined,
    search: req.query.search,
    lowOnly: req.query.low === '1',
    warnDays: setting.pms.expiryWarnDays,
  });
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: showCost
      ? rows
      : rows.map((r) => ({ ...r, value: undefined, item: { ...r.item, avgCost: undefined }, lots: r.lots.map((l) => ({ ...l, unitCost: undefined })) })),
    meta: {
      showCost,
      total: rows.length,
      low: rows.filter((r) => r.low).length,
      value: showCost ? round2(rows.reduce((s, r) => s + r.value, 0)) : undefined,
      expiryWarnDays: setting.pms.expiryWarnDays,
    },
  });
});

// GET /api/pms/stock/ledger?item=&location=&docType=&from=&to=&search=&page=&limit=
const listLedger = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '50' });
  const filter = {};
  if (req.query.item) filter.item = req.query.item;
  if (DOC_TYPES.includes(req.query.docType)) filter.docType = req.query.docType;
  if (LOCATION_KEYS.includes(req.query.location)) {
    filter.$or = [{ from: req.query.location }, { to: req.query.location }];
  }
  if (req.query.from || req.query.to) {
    filter.dayKey = {};
    if (req.query.from) filter.dayKey.$gte = req.query.from;
    if (req.query.to) filter.dayKey.$lte = req.query.to;
  }
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$and = [{ $or: [{ docNo: rx }, { itemName: rx }, { lotNo: rx }] }];
  }
  const [rows, total] = await Promise.all([
    PmsMove.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).populate('createdBy', 'name').lean(),
    PmsMove.countDocuments(filter),
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: showCost ? rows : rows.map((m) => ({ ...m, unitCost: undefined, value: undefined })),
    meta: { ...buildMeta(total, page, limit), showCost },
  });
});

/**
 * How each store's status table reads. Every move in or out of the store
 * falls in one of three buckets by the paper that made it, so
 * opening + in − out + other always comes to the closing figure.
 */
const STATUS_SPEC = {
  // Issued = taken for production: at a batch's start (issue), or straight
  // from the store when a batch or packing used more than was taken.
  // Material cooked here for other recipes (ginger garlic paste) comes in from production.
  rm_store: { types: ['rm', 'pm'], in: ['qc', 'production'], out: ['issue', 'production', 'packing'], inLabel: 'Received', outLabel: 'Issued' },
  sfg_store: { types: ['sfg'], in: ['production'], out: ['packing'], inLabel: 'Produced', outLabel: 'Issued to FG' },
  // The FG store holds packed pouches (SFG items — a box can hold any of them, mixed);
  // 'fg' stays for boxes packed before that change.
  fg_store: { types: ['sfg', 'fg'], in: ['packing'], out: ['dispatch'], inLabel: 'Transfer from SFG', outLabel: 'Dispatch' },
};
// GET /api/pms/stock/status?store=rm_store|sfg_store|fg_store&from=YYYY-MM-DD&to=YYYY-MM-DD
// The store's stock status for a period: opening, what came in, what went
// out, closing — one line per item, worked out from the stock entries.
const storeStatus = asyncHandler(async (req, res) => {
  const store = STORES.includes(req.query.store) ? req.query.store : 'rm_store';
  const spec = STATUS_SPEC[store];
  const today = planner.today();
  let from = isDayKey(req.query.from) ? req.query.from : today;
  let to = isDayKey(req.query.to) ? req.query.to : from > today ? from : today;
  if (to < from) [from, to] = [to, from];

  const [items, moves] = await Promise.all([
    PmsItem.find({ type: { $in: spec.types } }).select('code name unit type minLevel isActive').sort({ name: 1 }).lean(),
    PmsMove.aggregate([
      { $match: { $or: [{ from: store }, { to: store }], dayKey: { $lte: to } } },
      {
        $project: {
          item: 1, docType: 1,
          before: { $lt: ['$dayKey', from] },
          signed: { $cond: [{ $eq: ['$to', store] }, '$qty', { $multiply: ['$qty', -1] }] },
          // Which way the paper moves stock; a reversal is the same paper taken back.
          into: { $ne: [{ $eq: ['$to', store] }, { $eq: ['$reversal', true] }] },
        },
      },
      { $group: { _id: { item: '$item', before: '$before', docType: '$docType', into: '$into' }, qty: { $sum: '$signed' } } },
    ]),
  ]);

  const blank = () => ({ opening: 0, received: 0, issued: 0, other: 0 });
  const fig = new Map();
  for (const m of moves) {
    const id = String(m._id.item);
    if (!fig.has(id)) fig.set(id, blank());
    const f = fig.get(id);
    // The opening stock sheet is the opening balance, whatever day it was posted.
    if (m._id.before || m._id.docType === 'opening') f.opening += m.qty;
    else if (m._id.into && spec.in.includes(m._id.docType)) f.received += m.qty;
    else if (!m._id.into && spec.out.includes(m._id.docType)) f.issued -= m.qty;
    else f.other += m.qty;
  }

  // RM only, and only when the period runs up to today: what today's production
  // will still take from the store (user, 2026-12-25: "for day only", it was the
  // rest of the month). `shortAll` is what the store lacks for all approved
  // production from today on (user, 2026-12-25: the box "should be for all").
  const showWaiting = store === 'rm_store' && to >= today;
  let waiting = new Map();
  let waitingAll = new Map();
  const expiredQty = new Map();
  let waitingTo = '';
  let allTo = '';
  let planNumbers = [];
  if (showWaiting) {
    waitingTo = today;
    allTo = await planner.lastPlannedDay(today);
    const [day, whole, onFloor, all, usable, kept, askedDay, askedAll] = await Promise.all([
      planner.needForRange(today, waitingTo),
      planner.needForRange(today, allTo),
      stock.balances({ locations: ['floor'], skipExpired: true }),
      stock.balances({ locations: [store] }),
      stock.balances({ locations: [store], skipExpired: true }),
      keptForBatches(),
      askedOfStore(waitingTo),
      askedOfStore(allTo),
    ]);
    // Expired stock is in the closing figure but cannot be used for the plan.
    const add = (map, b) => map.set(b.item, round3((map.get(b.item) || 0) + b.qty));
    const usableQty = new Map();
    for (const b of usable) add(usableQty, b);
    for (const b of all) add(expiredQty, b);
    for (const [id, qty] of expiredQty) expiredQty.set(id, round3(Math.max(0, qty - (usableQty.get(id) || 0))));
    planNumbers = day.plans.map((p) => p.number);
    const floor = new Map();
    for (const b of onFloor) floor.set(b.item, round3((floor.get(b.item) || 0) + b.qty));
    for (const [id, qty] of floor) floor.set(id, round3(Math.max(0, qty - keptQty(kept, id))));
    // What is free in the Day Store does not have to leave the store again,
    // and what is cooked here in those days comes into it first.
    // The plan leaves out a batch once it is started, but what it asked for is
    // in the store until the store gives it.
    const fromStore = ({ need, makes }, asked) => {
      const out = new Map([...need].map(([id, qty]) => [id, round3(Math.max(0, qty - (floor.get(id) || 0) - (makes.get(id) || 0)))]));
      for (const [id, qty] of asked) out.set(id, round3((out.get(id) || 0) + qty));
      return out;
    };
    waiting = fromStore(day, askedDay);
    waitingAll = fromStore(whole, askedAll);
  }

  const rows = items
    .map((item) => {
      const f = fig.get(String(item._id)) || blank();
      const opening = round3(f.opening);
      const received = round3(f.received);
      const issued = round3(f.issued);
      const other = round3(f.other);
      const closing = round3(opening + received - issued + other);
      const row = { item: { _id: item._id, code: item.code, name: item.name, unit: item.unit, type: item.type, minLevel: item.minLevel }, opening, received, issued, other, closing };
      if (showWaiting) {
        row.waiting = waiting.get(String(item._id)) || 0;
        row.expired = expiredQty.get(String(item._id)) || 0;
        row.estimated = round3(closing - row.expired - row.waiting);
        row.waitingAll = waitingAll.get(String(item._id)) || 0;
        row.shortAll = round3(Math.max(0, row.waitingAll - Math.max(0, closing - row.expired)));
      }
      row.low = item.minLevel > 0 && closing < item.minLevel;
      row.moved = Boolean(received || issued || other);
      row.active = item.isActive;
      return row;
    })
    // An item no longer in use shows only while it still has stock or moved in the period.
    .filter((r) => r.active || r.opening || r.closing || r.moved);

  res.json({
    success: true,
    data: rows,
    meta: {
      store, label: locationLabel(store), from, to, today,
      inLabel: spec.inLabel, outLabel: spec.outLabel,
      showWaiting, waitingTo, allTo, planNumbers,
      low: rows.filter((r) => r.low).length,
    },
  });
});

// GET /api/pms/overview — the plant on one screen: what each place holds,
// what needs attention, what is waiting on this user, and (until the plant is
// set up) what is still missing.
const overview = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  const showCost = canSeeCost(req.user);
  const [rows, recent, itemCount, vendorCount, rateCount, recipeCount, openingPosted, waiting, closedUpTo] = await Promise.all([
    stock.stockRows({ warnDays: setting.pms.expiryWarnDays }),
    PmsMove.find({}).sort({ _id: -1 }).limit(8).lean(),
    PmsItem.countDocuments({ isActive: true }),
    PmsVendor.countDocuments({ isActive: true }),
    PmsVendorRate.countDocuments(PmsVendorRate.inForce()),
    PmsBom.countDocuments({ status: 'active' }),
    PmsOpening.countDocuments({ status: 'posted' }),
    tasks.forUser(req.user),
    dayClose.closedUpTo(),
  ]);

  const places = PLANT_FLOW.map((key) => {
    const here = rows.filter((r) => r.location === key && r.qty > 0);
    return {
      key,
      label: locationLabel(key),
      items: here.length,
      value: showCost ? round2(here.reduce((s, r) => s + r.value, 0)) : undefined,
    };
  });

  res.json({
    success: true,
    data: {
      desks: PMS_DESKS.filter((d) => hasDesk(req.user, d)),
      places,
      alerts: {
        low: rows.filter((r) => r.low).length,
        expiring: rows.reduce((s, r) => s + r.expiring, 0),
        expired: rows.reduce((s, r) => s + r.expired, 0),
      },
      setup: {
        items: itemCount,
        vendors: vendorCount,
        rates: rateCount,
        recipes: recipeCount,
        openingPosted,
        goLiveDate: setting.pms.goLiveDate,
      },
      tasks: waiting,
      // Closing the plant for the day: is today closed already?
      day: { today: dayClose.today(), closedUpTo, todayClosed: Boolean(closedUpTo) && closedUpTo >= dayClose.today() },
      recent: recent.map((m) => ({
        _id: m._id, date: m.date, docNo: m.docNo, docType: m.docType, itemName: m.itemName,
        qty: m.qty, unit: m.unit, from: m.from, to: m.to, lotNo: m.lotNo, reversal: m.reversal,
      })),
      showCost,
    },
  });
});

// ---------------------------------------------------------------------------
// Opening stock
// ---------------------------------------------------------------------------

const OPENING_REFS = [
  { path: 'lines.item', select: 'code name unit type trackExpiry avgCost' },
  { path: 'createdBy', select: 'name' },
  { path: 'postedBy', select: 'name' },
];

const openingValue = (doc) => round2(doc.lines.reduce((s, l) => s + (l.qty || 0) * (l.rate || 0), 0));

/** Each line's item must exist, be active and belong in the sheet's store. */
async function checkOpeningLines(store, lines) {
  const items = new Map(
    (await PmsItem.find({ _id: { $in: lines.map((l) => l.item) } }).select('name type isActive')).map((i) => [String(i._id), i])
  );
  for (const line of lines) {
    const item = items.get(line.item);
    if (!item) throw ApiError.badRequest('An item on this sheet no longer exists');
    if (HOME_STORE[item.type] !== store) {
      throw ApiError.badRequest(`${item.name} is kept in ${locationLabel(HOME_STORE[item.type])}, not ${locationLabel(store)}`);
    }
  }
  return items;
}

// GET /api/pms/opening
const listOpenings = asyncHandler(async (req, res) => {
  const docs = await PmsOpening.find({}).sort({ createdAt: -1 }).limit(200).populate('createdBy postedBy', 'name').lean();
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: docs.map((d) => ({
      _id: d._id, number: d.number, store: d.store, date: d.date, status: d.status, note: d.note,
      lineCount: d.lines.length, value: showCost ? openingValue(d) : undefined,
      createdBy: d.createdBy, postedBy: d.postedBy, postedAt: d.postedAt, createdAt: d.createdAt,
    })),
    meta: {
      canEdit: hasDesk(req.user, 'stores', 'management'),
      canPost: hasDesk(req.user, 'management'),
      showCost,
    },
  });
});

// GET /api/pms/opening/:id — with what each item already has in the store,
// so a sheet entered twice is visible before it is posted.
const getOpening = asyncHandler(async (req, res) => {
  const doc = await PmsOpening.findById(req.params.id).populate(OPENING_REFS);
  if (!doc) throw ApiError.notFound('Opening stock sheet not found');
  const held = await stock.balances({ items: doc.lines.map((l) => l.item?._id).filter(Boolean), locations: [doc.store] });
  const existing = {};
  for (const b of held) existing[b.item] = round3((existing[b.item] || 0) + b.qty);
  const showCost = canSeeCost(req.user);
  const data = { ...doc.toObject(), existing };
  // The store counts; the rate is filled in by a desk that works with money.
  if (!showCost) {
    for (const l of data.lines) {
      delete l.rate;
      if (l.item) delete l.item.avgCost;
    }
  }
  res.json({
    success: true,
    data,
    meta: {
      canEdit: hasDesk(req.user, 'stores', 'management'),
      canPost: hasDesk(req.user, 'management'),
      showCost,
    },
  });
});

/**
 * Lines as they are stored. A desk that does not see rates cannot set them:
 * its lines keep the rate already on the sheet for that item (and batch).
 */
function openingLines(lines, user, previous = []) {
  const keepRates = !canSeeCost(user);
  const old = new Map();
  for (const l of previous) {
    old.set(`${l.item}|${l.lotNo || ''}`, l.rate || 0);
    if (!old.has(String(l.item))) old.set(String(l.item), l.rate || 0);
  }
  return lines.map((l) => ({
    ...l,
    rate: keepRates ? old.get(`${l.item}|${l.lotNo || ''}`) ?? old.get(String(l.item)) ?? 0 : l.rate || 0,
    expiryDate: dayToDate(l.expiryDate),
  }));
}

/** A sheet as just saved: the rates stay with the desks that work with money. */
const savedOpening = (doc, user) => {
  const o = doc.toObject();
  if (!canSeeCost(user)) for (const l of o.lines) delete l.rate;
  return o;
};

// POST /api/pms/opening
const createOpening = asyncHandler(async (req, res) => {
  const { store, date, note, lines } = req.body;
  await checkOpeningLines(store, lines);
  const doc = await stock.postOnce(stock.submitKey(req, 'opening'), async () =>
    PmsOpening.create({
      number: await stock.nextNumber('OPN'),
      store,
      date: dayToDate(date),
      note,
      lines: openingLines(lines, req.user),
      createdBy: req.user._id,
    })
  );
  await logActivity({
    userId: req.user._id, action: 'PMS_OPENING_CREATED', entity: 'PmsOpening', entityId: doc._id,
    details: `Drafted opening stock ${doc.number} for ${locationLabel(doc.store)} — ${doc.lines.length} line${doc.lines.length === 1 ? '' : 's'}`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `${doc.number} saved as a draft`, data: savedOpening(doc, req.user) });
});

// PUT /api/pms/opening/:id
const updateOpening = asyncHandler(async (req, res) => {
  const doc = await PmsOpening.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Opening stock sheet not found');
  if (doc.status !== 'draft') throw ApiError.badRequest('This sheet is posted — reverse it to change it');
  const { store, date, note, lines } = req.body;
  await checkOpeningLines(store, lines);
  Object.assign(doc, {
    store,
    date: dayToDate(date),
    note,
    lines: openingLines(lines, req.user, doc.lines),
  });
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_OPENING_UPDATED', entity: 'PmsOpening', entityId: doc._id,
    details: `Changed draft opening stock ${doc.number} — ${doc.lines.length} line${doc.lines.length === 1 ? '' : 's'}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Draft saved', data: savedOpening(doc, req.user) });
});

// POST /api/pms/opening/:id/post — the count becomes stock.
const postOpening = asyncHandler(async (req, res) => {
  const result = await stock.withStockLock(async () => {
    const doc = await PmsOpening.findById(req.params.id);
    if (!doc) throw ApiError.notFound('Opening stock sheet not found');
    if (doc.status !== 'draft') throw ApiError.badRequest('This sheet is already posted');
    const items = await checkOpeningLines(doc.store, doc.lines.map((l) => ({ item: String(l.item) })));

    // One weighted rate per item starts (or joins) its average cost.
    const perItem = new Map();
    for (const l of doc.lines) {
      const key = String(l.item);
      const t = perItem.get(key) || { qty: 0, value: 0 };
      t.qty += l.qty;
      t.value += l.qty * (l.rate || 0);
      perItem.set(key, t);
    }
    for (const [itemId, t] of perItem) {
      if (t.value > 0) await stock.applyReceiptCost(itemId, t.qty, t.value / t.qty);
    }

    const moves = [];
    for (const l of doc.lines) {
      const item = await PmsItem.findById(l.item).select('type trackExpiry');
      // SFG and FG always sit in a batch; raw material only where expiry matters.
      const needsLot = item.type === 'sfg' || item.type === 'fg' || item.trackExpiry || l.lotNo;
      const lot = needsLot
        ? await stock.ensureLot({
            item: l.item, lotNo: l.lotNo || 'OPENING', expiryDate: l.expiryDate, unitCost: l.rate,
            sourceType: 'opening', sourceNo: doc.number,
          })
        : null;
      moves.push({ item: l.item, qty: l.qty, from: 'opening', to: doc.store, lot: lot?._id, unitCost: l.rate || 0 });
    }
    await stock.postMoves(moves, { docType: 'opening', docId: doc._id, docNo: doc.number, date: doc.date, user: req.user });

    doc.status = 'posted';
    doc.postedBy = req.user._id;
    doc.postedAt = new Date();
    await doc.save();

    const setting = await Setting.getGlobal();
    if (!setting.pms.goLiveDate) {
      setting.pms.goLiveDate = doc.date.toISOString().slice(0, 10);
      await setting.save();
    }
    return { doc, itemCount: items.size };
  });

  await logActivity({
    userId: req.user._id, action: 'PMS_OPENING_POSTED', entity: 'PmsOpening', entityId: result.doc._id,
    details: `Posted opening stock ${result.doc.number} — ${result.itemCount} items into ${locationLabel(result.doc.store)}`, ip: req.ip,
  });
  res.json({
    success: true,
    message: `${result.doc.number} posted — ${result.itemCount} item${result.itemCount === 1 ? '' : 's'} now in ${locationLabel(result.doc.store)}`,
    data: result.doc,
  });
});

// POST /api/pms/opening/:id/reverse — takes a wrongly posted sheet back out
// (only while its stock is still in the store) and reopens it as a draft.
const reverseOpening = asyncHandler(async (req, res) => {
  const doc = await stock.withStockLock(async () => {
    const d = await PmsOpening.findById(req.params.id);
    if (!d) throw ApiError.notFound('Opening stock sheet not found');
    if (d.status !== 'posted') throw ApiError.badRequest('Only a posted sheet can be reversed');
    const perItem = new Map();
    for (const l of d.lines) {
      const key = String(l.item);
      const t = perItem.get(key) || { qty: 0, value: 0 };
      t.qty += l.qty;
      t.value += l.qty * (l.rate || 0);
      perItem.set(key, t);
    }
    await stock.reverseDoc({ docType: 'opening', docId: d._id, docNo: d.number, user: req.user });
    for (const [itemId, t] of perItem) {
      // The moves are already back out, so weigh against what was there before.
      if (t.value > 0) await stock.removeReceiptCost(itemId, t.qty, t.value / t.qty, { alreadyOut: true });
    }
    d.status = 'draft';
    d.postedBy = undefined;
    d.postedAt = null;
    await d.save();
    return d;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_OPENING_REVERSED', entity: 'PmsOpening', entityId: doc._id,
    details: `Reversed opening stock ${doc.number}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} reversed — it is a draft again`, data: doc });
});

// DELETE /api/pms/opening/:id
const deleteOpening = asyncHandler(async (req, res) => {
  const doc = await PmsOpening.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Opening stock sheet not found');
  if (doc.status !== 'draft') throw ApiError.badRequest('A posted sheet cannot be deleted — reverse it first');
  // A sheet that was posted and reversed keeps its ledger lines; only a sheet
  // that never touched stock can disappear.
  if (await PmsMove.exists({ docType: 'opening', docId: doc._id })) {
    throw ApiError.badRequest('This sheet has ledger entries (it was posted and reversed), so it is kept as a draft');
  }
  await doc.deleteOne();
  await logActivity({
    userId: req.user._id, action: 'PMS_OPENING_DELETED', entity: 'PmsOpening', entityId: doc._id,
    details: `Deleted draft opening stock ${doc.number}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Draft deleted' });
});

// GET /api/pms/meta — the fixed lists the screens need (places, stores).
const meta = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: {
      locations: LOCATIONS,
      stores: STORES,
      desks: PMS_DESKS.filter((d) => hasDesk(req.user, d)),
      showCost: canSeeCost(req.user),
    },
  });
});

module.exports = {
  listStock, listLedger, storeStatus, overview, meta,
  listOpenings, getOpening, createOpening, updateOpening, postOpening, reverseOpening, deleteOpening,
};
