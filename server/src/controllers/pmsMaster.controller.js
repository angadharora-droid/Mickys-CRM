const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsVendor = require('../models/PmsVendor');
const PmsVendorRate = require('../models/PmsVendorRate');
const PmsBom = require('../models/PmsBom');
const PmsMove = require('../models/PmsMove');
const StockItem = require('../models/StockItem');
const Vendor = require('../models/Vendor');
const Setting = require('../models/Setting');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const { istDateKey, istDateLabel } = require('../utils/istDate');
const stock = require('../services/pmsStock.service');
const itemDelete = require('../services/pmsItemDelete.service');
const bomDelete = require('../services/pmsBomDelete.service');
const {
  ITEM_TYPES, HOME_STORE, STOCK_LOCATIONS, hasDesk, canSeeCost, nameKey, round2, round3, dayToDate,
} = require('../config/pms');

/**
 * Plant masters: the item list, vendors with their rate lists, and recipes.
 * Set up once and kept current; none of these move stock.
 */

const ITEM_REFS = [
  { path: 'pouchItem', select: 'code name unit' },
  { path: 'madeFrom', select: 'code name unit packGrams' },
  { path: 'boxItem', select: 'code name unit' },
  { path: 'primaryVendor', select: 'name' },
  { path: 'packExtras.item', select: 'code name unit type' },
];

/** Rates and costs are not sent to desks that do not work with money. */
const withoutCost = (doc) => {
  const o = doc.toObject ? doc.toObject() : { ...doc };
  delete o.avgCost;
  delete o.lastCost;
  delete o.sellingPrice;
  return o;
};

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

/** The linked items must exist and be of the kind the link expects. */
async function checkItemLinks(body) {
  const want = [['pouchItem', 'pm', 'The pouch must be a packing material item']];
  for (const [field, type, message] of want) {
    if (!body[field]) continue;
    const linked = await PmsItem.findById(body[field]).select('type');
    if (!linked || linked.type !== type) throw ApiError.badRequest(message);
  }
  // Only bought material has a vendor.
  if (!['rm', 'pm'].includes(body.type)) body.primaryVendor = null;
  if (body.primaryVendor) {
    const vendor = await PmsVendor.findById(body.primaryVendor).select('isActive name');
    if (!vendor) throw ApiError.badRequest('Choose the primary vendor again — that one no longer exists');
    if (!vendor.isActive) throw ApiError.badRequest(`${vendor.name} is not in use any more`);
  }
  // Links only mean something on the type they belong to.
  if (body.type !== 'sfg') {
    body.pouchItem = null;
    body.packGrams = 0;
  }
  // What goes into a box (the pouches, the carton, other material) is set by
  // the box's FG recipe in the Recipe Master, never from the item form.
  if (body.type === 'fg') {
    delete body.madeFrom;
    delete body.boxItem;
    delete body.unitsPerPack;
    delete body.packExtras;
  } else {
    body.madeFrom = null;
    body.boxItem = null;
    body.unitsPerPack = 0;
    body.packExtras = [];
  }
  // SFG and FG always carry their production batch.
  if (body.type === 'sfg' || body.type === 'fg') body.trackExpiry = true;
  // Only what is sold (pouches and boxes) has a selling price. Left out of
  // the form, it keeps what the item had.
  if (body.type !== 'sfg' && body.type !== 'fg') body.sellingPrice = 0;
  else if (body.sellingPrice === undefined || body.sellingPrice === null) delete body.sellingPrice;
}

// GET /api/pms/items?type=&search=&active=&page=&limit=
const listItems = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const filter = {};
  if (ITEM_TYPES.includes(req.query.type)) filter.type = req.query.type;
  if (req.query.active === 'false') filter.isActive = false;
  else if (req.query.active !== 'all') filter.isActive = true;
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ name: rx }, { code: rx }, { category: rx }, { tallyName: rx }];
  }
  const [rows, total, counts] = await Promise.all([
    PmsItem.find(filter).sort({ name: 1 }).skip(skip).limit(limit).populate(ITEM_REFS),
    PmsItem.countDocuments(filter),
    PmsItem.aggregate([{ $match: { isActive: true } }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: showCost ? rows : rows.map(withoutCost),
    meta: {
      ...buildMeta(total, page, limit),
      counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
      canEdit: hasDesk(req.user, 'purchase', 'planning', 'management'),
      canDelete: req.user.role === 'admin',
      showCost,
    },
  });
});

// GET /api/pms/items/options?type=rm,pm&search=&stockAt=rm_store&limit=
// The light list every item picker reads. `stockAt` adds what a place holds;
// "batch" is what a batch can draw: material on the floor and in the RM store,
// pouches in the SFG store.
const itemOptions = asyncHandler(async (req, res) => {
  const forBatch = req.query.stockAt === 'batch';
  if (req.query.stockAt && !forBatch && !STOCK_LOCATIONS.includes(req.query.stockAt)) throw ApiError.badRequest('Unknown place for stockAt');
  const filter = { isActive: true };
  const types = String(req.query.type || '').split(',').filter((t) => ITEM_TYPES.includes(t));
  if (types.length) filter.type = { $in: types };
  if (req.query.search) {
    const terms = String(req.query.search).trim().split(/\s+/).slice(0, 6);
    filter.$and = terms.map((t) => {
      const rx = searchRegex(t);
      return { $or: [{ name: rx }, { code: rx }] };
    });
  }
  const limit = Math.min(Math.max(parseInt(req.query.limit || '30', 10) || 30, 1), 200);
  const items = await PmsItem.find(filter)
    .sort({ name: 1 })
    .limit(limit)
    .select('code name type unit category packGrams trackExpiry shelfLifeDays avgCost minLevel pouchItem madeFrom unitsPerPack boxItem gstPercent')
    .populate('pouchItem', 'code name unit')
    .lean();

  let held = new Map();
  if (req.query.stockAt && items.length) {
    const pouches = new Set(items.filter((i) => i.type === 'sfg').map((i) => String(i._id)));
    const rows = await stock.balances({
      items: items.map((i) => i._id), locations: forBatch ? ['floor', 'rm_store', 'sfg_store'] : [req.query.stockAt], skipExpired: forBatch,
    });
    for (const r of rows) if (!forBatch || pouches.has(r.item) === (r.location === 'sfg_store')) held.set(r.item, round3((held.get(r.item) || 0) + r.qty));
  }
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: items.map((i) => ({
      ...i,
      avgCost: showCost ? i.avgCost : undefined,
      store: HOME_STORE[i.type],
      ...(req.query.stockAt ? { stock: held.get(String(i._id)) || 0 } : {}),
    })),
  });
});

// GET /api/pms/items/tally?search= — Tally stock items no plant item is tied
// to yet (SFG and FG; raw material is not mirrored from Tally).
const tallyItemCandidates = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.search) filter.name = searchRegex(req.query.search);
  const [tally, linked] = await Promise.all([
    StockItem.find(filter).sort({ name: 1 }).limit(300).select('name group baseUnits code').lean(),
    PmsItem.find({}).select('nameKey tallyName').lean(),
  ]);
  const taken = new Set(linked.flatMap((i) => [i.nameKey, nameKey(i.tallyName)]).filter(Boolean));
  res.json({ success: true, data: tally.filter((t) => !taken.has(nameKey(t.name))).slice(0, 100) });
});

// GET /api/pms/items/:id — the item card: where it is, its lots, its last moves.
const getItem = asyncHandler(async (req, res) => {
  const item = await PmsItem.findById(req.params.id).populate(ITEM_REFS);
  if (!item) throw ApiError.notFound('Item not found');
  const setting = await Setting.getGlobal();
  const [rows, moves, rates] = await Promise.all([
    stock.stockRows({ itemIds: [item._id], warnDays: setting.pms.expiryWarnDays }),
    PmsMove.find({ item: item._id }).sort({ date: -1, _id: -1 }).limit(25).populate('createdBy', 'name').lean(),
    canSeeCost(req.user)
      ? PmsVendorRate.find({ item: item._id, ...PmsVendorRate.inForce() }).populate('vendor', 'name').sort({ rate: 1 }).lean()
      : [],
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: {
      item: showCost ? item : withoutCost(item),
      stock: rows.map((r) => (showCost ? r : { ...r, value: undefined, lots: r.lots.map((l) => ({ ...l, unitCost: undefined })) })),
      moves: moves.map((m) => (showCost ? m : { ...m, unitCost: undefined, value: undefined })),
      rates,
      showCost,
    },
  });
});

// POST /api/pms/items
const createItem = asyncHandler(async (req, res) => {
  const body = { ...req.body };
  await checkItemLinks(body);
  if (await PmsItem.exists({ nameKey: nameKey(body.name) })) throw ApiError.conflict(`"${body.name}" is already on the item list`);
  if (body.code) {
    body.code = body.code.toUpperCase();
    if (await PmsItem.exists({ code: body.code })) throw ApiError.conflict(`Item code ${body.code} is already used`);
  } else {
    body.code = await PmsItem.nextCode(body.type);
  }
  const item = await PmsItem.create({ ...body, createdBy: req.user._id });
  await logActivity({
    userId: req.user._id, action: 'PMS_ITEM_CREATED', entity: 'PmsItem', entityId: item._id,
    details: `Added plant item ${item.code} "${item.name}"`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `${item.name} added`, data: await item.populate(ITEM_REFS) });
});

// ---------------------------------------------------------------------------
// QC parameters: the checks for each item. Raw and packing material are
// checked when a delivery is received (the QC desk ticks them on the GRN);
// SKUs (SFG pouches) are checked on every finished batch.
// ---------------------------------------------------------------------------

// GET /api/pms/qc-parameters
const listQcParameters = asyncHandler(async (req, res) => {
  const items = await PmsItem.find({ isActive: true, type: { $in: ['rm', 'pm', 'sfg'] } })
    .select('code name type unit category qcChecklist')
    .sort({ name: 1 })
    .lean();
  const shape = (i) => ({ _id: i._id, code: i.code, name: i.name, type: i.type, unit: i.unit, category: i.category, checks: i.qcChecklist || [] });
  res.json({
    success: true,
    data: {
      incoming: items.filter((i) => i.type !== 'sfg').map(shape),
      batch: items.filter((i) => i.type === 'sfg').map(shape),
    },
    meta: { canEdit: hasDesk(req.user, 'qc', 'management') },
  });
});

// PUT /api/pms/items/:id/qc — only the checks; nothing else on the item changes.
const updateQcParameters = asyncHandler(async (req, res) => {
  const item = await PmsItem.findById(req.params.id);
  if (!item) throw ApiError.notFound('Item not found');
  if (!['rm', 'pm', 'sfg'].includes(item.type)) throw ApiError.badRequest('QC checks are kept for raw material, packing material and SKUs');
  const seen = new Set();
  const checks = [];
  for (const c of req.body.checks) {
    const key = c.toLowerCase();
    if (!seen.has(key)) { seen.add(key); checks.push(c); }
  }
  item.qcChecklist = checks;
  await item.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_QC_PARAMETERS', entity: 'PmsItem', entityId: item._id,
    details: `QC checks for "${item.name}" set to ${checks.length}`, ip: req.ip,
  });
  res.json({
    success: true,
    message: checks.length ? `${item.name}: ${checks.length} check${checks.length === 1 ? '' : 's'} saved` : `${item.name}: no checks now`,
    data: { _id: item._id, checks },
  });
});

// PUT /api/pms/items/:id
const updateItem = asyncHandler(async (req, res) => {
  const item = await PmsItem.findById(req.params.id);
  if (!item) throw ApiError.notFound('Item not found');
  const body = { ...req.body };
  await checkItemLinks(body);

  // Once an item has moved, its type and unit are part of the stock record.
  if ((body.type !== item.type || body.unit !== item.unit) && (await PmsMove.exists({ item: item._id }))) {
    throw ApiError.badRequest('This item already has stock entries, so its type and unit cannot be changed');
  }
  if (nameKey(body.name) !== item.nameKey && (await PmsItem.exists({ nameKey: nameKey(body.name), _id: { $ne: item._id } }))) {
    throw ApiError.conflict(`"${body.name}" is already on the item list`);
  }
  if (body.code) {
    body.code = body.code.toUpperCase();
    if (body.code !== item.code && (await PmsItem.exists({ code: body.code }))) {
      throw ApiError.conflict(`Item code ${body.code} is already used`);
    }
  } else {
    delete body.code;
  }
  Object.assign(item, body);
  await item.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_ITEM_UPDATED', entity: 'PmsItem', entityId: item._id,
    details: `Updated plant item ${item.code} "${item.name}"`, ip: req.ip,
  });
  res.json({ success: true, message: 'Item saved', data: await item.populate(ITEM_REFS) });
});

// DELETE /api/pms/items/:id — admin only, and only an item nothing uses.
const deleteItem = asyncHandler(async (req, res) => {
  const { item, oldRecipes } = await itemDelete.deleteItem(req.params.id);
  await logActivity({
    userId: req.user._id, action: 'PMS_ITEM_DELETED', entity: 'PmsItem', entityId: item._id,
    details: `Deleted plant item ${item.code} "${item.name}"${oldRecipes.length ? ` — was in old recipe ${oldRecipes.join(', ')}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${item.name} deleted` });
});

// POST /api/pms/items/bulk — rows pasted from Excel. Names already on the
// list are skipped and reported, never duplicated.
const bulkCreateItems = asyncHandler(async (req, res) => {
  const { type, unit, rows } = req.body;
  const existing = new Set((await PmsItem.find({}).select('nameKey').lean()).map((i) => i.nameKey));
  const added = [];
  const skipped = [];
  for (const row of rows) {
    const key = nameKey(row.name);
    if (existing.has(key)) {
      skipped.push(row.name);
      continue;
    }
    existing.add(key);
    const item = await PmsItem.create({
      code: await PmsItem.nextCode(type),
      name: row.name,
      type,
      unit: row.unit || unit,
      category: row.category || '',
      minLevel: row.minLevel || 0,
      tallyName: row.tallyName || '',
      trackExpiry: type === 'sfg' || type === 'fg',
      createdBy: req.user._id,
    });
    added.push(item.name);
  }
  await logActivity({
    userId: req.user._id, action: 'PMS_ITEMS_IMPORTED', entity: 'PmsItem',
    details: `Imported ${added.length} plant items (${skipped.length} already on the list)`, ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: `${added.length} item${added.length === 1 ? '' : 's'} added${skipped.length ? `, ${skipped.length} already on the list` : ''}`,
    data: { added: added.length, skipped },
  });
});

// ---------------------------------------------------------------------------
// Vendors and rate lists
// ---------------------------------------------------------------------------

// GET /api/pms/vendors?search=&active=
const listVendors = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.active === 'false') filter.isActive = false;
  else if (req.query.active !== 'all') filter.isActive = true;
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ name: rx }, { contactPerson: rx }, { phone: rx }];
  }
  const [vendors, rateCounts] = await Promise.all([
    PmsVendor.find(filter).sort({ name: 1 }).limit(500).lean(),
    PmsVendorRate.aggregate([{ $match: PmsVendorRate.inForce() }, { $group: { _id: '$vendor', n: { $sum: 1 } } }]),
  ]);
  const counts = new Map(rateCounts.map((c) => [String(c._id), c.n]));
  res.json({
    success: true,
    data: vendors.map((v) => ({ ...v, rateCount: counts.get(String(v._id)) || 0 })),
    meta: { canEdit: hasDesk(req.user, 'purchase', 'management') },
  });
});

// GET /api/pms/vendors/tally?search= — Tally vendor ledgers not added yet.
const tallyVendorCandidates = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.search) filter.name = searchRegex(req.query.search);
  const [tally, mine] = await Promise.all([
    Vendor.find(filter).sort({ name: 1 }).limit(200).select('name group').lean(),
    PmsVendor.find({}).select('nameKey tallyName').lean(),
  ]);
  const taken = new Set(mine.flatMap((v) => [v.nameKey, nameKey(v.tallyName)]).filter(Boolean));
  res.json({ success: true, data: tally.filter((t) => !taken.has(nameKey(t.name))).slice(0, 50) });
});

// POST /api/pms/vendors
const createVendor = asyncHandler(async (req, res) => {
  if (await PmsVendor.exists({ nameKey: nameKey(req.body.name) })) {
    throw ApiError.conflict(`"${req.body.name}" is already on the vendor list`);
  }
  const vendor = await PmsVendor.create({ ...req.body, createdBy: req.user._id });
  await logActivity({
    userId: req.user._id, action: 'PMS_VENDOR_CREATED', entity: 'PmsVendor', entityId: vendor._id,
    details: `Added vendor "${vendor.name}"`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `${vendor.name} added`, data: vendor });
});

// PUT /api/pms/vendors/:id
const updateVendor = asyncHandler(async (req, res) => {
  const vendor = await PmsVendor.findById(req.params.id);
  if (!vendor) throw ApiError.notFound('Vendor not found');
  if (
    nameKey(req.body.name) !== vendor.nameKey &&
    (await PmsVendor.exists({ nameKey: nameKey(req.body.name), _id: { $ne: vendor._id } }))
  ) {
    throw ApiError.conflict(`"${req.body.name}" is already on the vendor list`);
  }
  Object.assign(vendor, req.body);
  await vendor.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_VENDOR_UPDATED', entity: 'PmsVendor', entityId: vendor._id,
    details: `Updated vendor "${vendor.name}"${vendor.isActive ? '' : ' (not in use)'}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Vendor saved', data: vendor });
});

const RATE_REFS = [
  { path: 'vendor', select: 'name isActive' },
  { path: 'item', select: 'code name unit type' },
];

const DAY_MS = 86400000;
/** The day a rate's last day is stored as (one cut before 2026-12-25 kept its last millisecond). */
const lastDay = (rate) => (rate.validTo ? dayToDate(rate.validTo.toISOString().slice(0, 10)) : null);
const todayDate = () => dayToDate(istDateKey(new Date()));
/** 'now' in force today, 'next' starts later, 'ended' its last day is over. */
function rateStatus(rate, today = todayDate()) {
  if (rate.validFrom > today) return 'next';
  const to = lastDay(rate);
  return to && to < today ? 'ended' : 'now';
}
const rateSpan = (rate) => `${istDateLabel(rate.validFrom)}${rate.validTo ? ` to ${istDateLabel(lastDay(rate))}` : ' onwards'}`;

// GET /api/pms/vendor-rates?vendor=&item=&search=&on=&history=1
// Rates in force today (or on the day asked for: a purchase order's own date),
// or with history=1 every rate ever set.
const listVendorRates = asyncHandler(async (req, res) => {
  const filter = req.query.history === '1' ? {} : PmsVendorRate.inForce(req.query.on ? dayToDate(req.query.on) : new Date());
  if (req.query.vendor) filter.vendor = req.query.vendor;
  if (req.query.item) filter.item = req.query.item;
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    const [items, vendors] = await Promise.all([
      PmsItem.find({ $or: [{ name: rx }, { code: rx }] }).select('_id').lean(),
      PmsVendor.find({ name: rx }).select('_id').lean(),
    ]);
    filter.$and = [{ $or: [{ item: { $in: items.map((i) => i._id) } }, { vendor: { $in: vendors.map((v) => v._id) } }] }];
  }
  const today = todayDate();
  const found = await PmsVendorRate.find(filter).sort({ validFrom: -1 }).limit(5000).populate(RATE_REFS).lean();
  const seen = new Set();
  const rates = found.filter((r) => r.item && r.vendor).map((r) => {
    const pair = `${r.vendor._id}|${r.item._id}`;
    const latest = !seen.has(pair); // newest first, so the first of a pair is its last rate
    seen.add(pair);
    return { ...r, endedEarly: undefined, validTo: lastDay(r), status: rateStatus(r, today), latest };
  });

  // The lowest rate in force per item, so the list can flag the best vendor.
  const best = new Map();
  for (const r of rates) {
    if (r.status !== 'now') continue;
    const key = String(r.item._id);
    if (!best.has(key) || r.rate < best.get(key)) best.set(key, r.rate);
  }
  res.json({
    success: true,
    data: rates
      .map((r) => ({ ...r, best: r.status === 'now' && best.get(String(r.item._id)) === r.rate }))
      .sort((a, b) => a.item.name.localeCompare(b.item.name) || a.vendor.name.localeCompare(b.vendor.name) || b.validFrom - a.validFrom),
    // Rates are kept up to date by purchase (moved off the RM store, user
    // 2026-12-15).
    meta: { canEdit: hasDesk(req.user, 'purchase', 'management') },
  });
});

// POST /api/pms/vendor-rates — a rate for a vendor and item, from one day to
// another. A rate still running when it starts ends the day before.
const setVendorRate = asyncHandler(async (req, res) => {
  const { vendor: vendorId, item: itemId, rate, validFrom, validTo, moq, leadDays, note } = req.body;
  const [vendor, item] = await Promise.all([PmsVendor.findById(vendorId), PmsItem.findById(itemId)]);
  if (!vendor) throw ApiError.notFound('Vendor not found');
  if (!item) throw ApiError.notFound('Item not found');
  if (!['rm', 'pm'].includes(item.type)) throw ApiError.badRequest('Rates are kept for raw and packing material only');

  const from = dayToDate(validFrom);
  const to = dayToDate(validTo);
  // Read the rates and end the running one in one queue, so two saves at once
  // cannot leave two rates for the same days.
  const doc = await stock.withStockLock(async () => {
    const all = await PmsVendorRate.find({ vendor: vendorId, item: itemId }).sort({ validFrom: 1 });
    const later = all.find((r) => r.validFrom > from && r.validFrom <= to);
    if (later) {
      throw ApiError.badRequest(`There is already a rate of ₹${later.rate} from ${rateSpan(later)}. End this rate before ${istDateLabel(later.validFrom)}, or remove that one first`);
    }
    const same = all.find((r) => r.validFrom.getTime() === from.getTime());
    if (same) {
      // Same start date: a correction of the rate already entered.
      Object.assign(same, { rate, validTo: to, moq: moq || 0, leadDays: leadDays || 0, note });
      same.set('endedEarly', { to: null, by: null });
      return same.save();
    }
    const fresh = new PmsVendorRate({
      vendor: vendorId, item: itemId, rate, validFrom: from, validTo: to, moq: moq || 0, leadDays: leadDays || 0, note, createdBy: req.user._id,
    });
    for (const r of all) {
      if (r.validFrom > from || (r.validTo && r.validTo < from)) continue;
      r.set('endedEarly', { to: r.validTo, by: fresh._id });
      r.validTo = new Date(from.getTime() - DAY_MS);
      await r.save();
    }
    return fresh.save();
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_RATE_SET', entity: 'PmsVendorRate', entityId: doc._id,
    details: `Rate ₹${rate}/${item.unit} for ${item.name} from ${vendor.name}, ${rateSpan(doc)}`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `Rate saved — ${rateSpan(doc)}`, data: await doc.populate(RATE_REFS) });
});

// DELETE /api/pms/vendor-rates/:id — a rate not over yet; the one it ended
// early gets its days back.
const deleteVendorRate = asyncHandler(async (req, res) => {
  const { rate, previous } = await stock.withStockLock(async () => {
    const found = await PmsVendorRate.findById(req.params.id);
    if (!found) throw ApiError.notFound('Rate not found');
    if (rateStatus(found) === 'ended') throw ApiError.badRequest('This rate has ended — it is kept as history and cannot be removed');
    const before = await PmsVendorRate.findOne({ vendor: found.vendor, item: found.item, validFrom: { $lt: found.validFrom } }).sort({ validFrom: -1 });
    await found.deleteOne();
    const cutByIt = before && String(before.endedEarly?.by || '') === String(found._id);
    // One cut before rates had an end date: it ran up to the moment this one started.
    const cutOldWay = before && before.validTo && before.validTo.getTime() === found.validFrom.getTime() - 1;
    if (cutByIt || cutOldWay) {
      before.validTo = cutByIt ? before.endedEarly.to : null;
      before.set('endedEarly', { to: null, by: null });
      await before.save();
    }
    // The names, for the activity log.
    await found.populate(RATE_REFS);
    return { rate: found, previous: cutByIt || cutOldWay ? before : null };
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_RATE_REMOVED', entity: 'PmsVendorRate', entityId: rate._id,
    details: `Removed rate ₹${rate.rate}/${rate.item?.unit || 'unit'} for ${rate.item?.name || 'an item'} from ${rate.vendor?.name || 'a vendor'}${previous ? ` — ₹${previous.rate} applies again, ${rateSpan(previous)}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: previous ? `Rate removed — the earlier rate of ₹${previous.rate} applies again, ${rateSpan(previous)}` : 'Rate removed' });
});

// ---------------------------------------------------------------------------
// Recipes (bills of material)
// ---------------------------------------------------------------------------

const BOM_REFS = [
  { path: 'product', select: 'code name unit isActive' },
  { path: 'ingredients.item', select: 'code name unit type avgCost packGrams' },
  { path: 'outputs.item', select: 'code name unit type packGrams pouchItem', populate: { path: 'pouchItem', select: 'code name unit' } },
  { path: 'outputs.pouchItem', select: 'code name unit' },
  { path: 'createdBy', select: 'name' },
  { path: 'approvedBy', select: 'name' },
];

/**
 * SFG recipe: expected good kg, pouches per size and material cost of one
 * batch. FG recipe: material cost of one box.
 */
function bomFigures(bom, showCost) {
  if (bom.kind === 'fg') {
    const boxCost = round2((bom.ingredients || []).reduce((s, l) => s + (l.qty || 0) * (l.item?.avgCost || 0), 0));
    return showCost ? { boxCost } : {};
  }
  const goodKg = round3(bom.batchSizeKg * (1 - (bom.expectedWastagePct || 0) / 100));
  const materialCost = round2(
    (bom.ingredients || []).reduce((s, l) => s + (l.qty || 0) * (l.item?.avgCost || 0), 0)
  );
  return {
    goodKg,
    outputs: (bom.outputs || []).map((o) => ({
      item: o.item?._id,
      // Kept loose in kilos for other recipes, or filled into pouches.
      loose: Boolean(o.item) && o.item.type !== 'sfg',
      pouches: o.item?.type === 'sfg' && o.item.packGrams > 0 ? Math.floor((goodKg * 1000) / o.item.packGrams) : 0,
    })),
    ...(showCost
      ? { materialCost, costPerKg: goodKg > 0 ? round2(materialCost / goodKg) : 0 }
      : {}),
  };
}

const shapeBom = (bom, showCost) => {
  const o = bom.toObject ? bom.toObject() : bom;
  if (!showCost) for (const l of o.ingredients || []) if (l.item) delete l.item.avgCost;
  return { ...o, figures: bomFigures(bom, showCost) };
};

/**
 * FG recipe = a box recipe: what ONE box takes — the carton, tape, a
 * leaflet… (raw or packing material). It names no product: any SFG pouches
 * can go into a box, mixed (user, 2026-12-10). Packing says which pouches
 * went in and how many boxes of which recipe were used.
 */
async function checkFgBomBody(body, rootId) {
  body.name = String(body.name || '').trim();
  const clash = await PmsBom.findOne({ kind: 'fg', name: new RegExp(`^${body.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), rootId: { $ne: rootId || null } }).select('_id');
  if (clash) throw ApiError.conflict(`An FG recipe called "${body.name}" already exists — open it and revise it instead`);
  const ids = body.ingredients.map((l) => l.item);
  if (new Set(ids).size !== ids.length) throw ApiError.badRequest('An item is listed twice — add the quantities into one line');
  const items = new Map((await PmsItem.find({ _id: { $in: ids } }).select('name type')).map((i) => [String(i._id), i]));
  for (const l of body.ingredients) {
    const item = items.get(l.item);
    if (!item || !['rm', 'pm'].includes(item.type)) throw ApiError.badRequest('A box takes packing or raw material (carton, tape, leaflet) — the pouches are chosen when packing');
  }
  if (!body.ingredients.some((l) => items.get(l.item).type === 'pm')) throw ApiError.badRequest('Add the carton one box takes');
  body.product = null;
  body.batchPrefix = '';
  body.batchSizeKg = 0;
  body.expectedWastagePct = 0;
  body.outputs = [];
}

/**
 * A recipe may use what another recipe makes (ginger garlic paste in a gravy),
 * but never, directly or through others, what it makes itself. Walks the
 * recipes in use from its ingredients down.
 */
async function assertNoRing(body, rootId) {
  const own = new Set(body.outputs.map((o) => String(o.item)));
  const others = await PmsBom.find({ status: 'active', kind: { $ne: 'fg' }, rootId: { $ne: rootId || null } }).select('name ingredients.item outputs.item').lean();
  const makerOf = new Map();
  for (const b of others) for (const o of b.outputs || []) if (!makerOf.has(String(o.item))) makerOf.set(String(o.item), b);
  const seen = new Set();
  const walk = (list, through) => {
    for (const l of list || []) {
      const id = String(l.item?._id || l.item);
      if (own.has(id)) {
        throw ApiError.badRequest(
          through ? `"${through}" already uses what this recipe makes, so this recipe cannot use it` : 'A recipe cannot use what it makes itself'
        );
      }
      const maker = makerOf.get(id);
      if (!maker || seen.has(String(maker._id))) continue;
      seen.add(String(maker._id));
      walk(maker.ingredients, maker.name);
    }
  };
  walk(body.ingredients, '');
}

/**
 * SFG recipe. Ingredients are raw or packing material, or pouches of another
 * SFG opened on the floor. It is filled into pouch sizes with a weight, or
 * kept loose, in kilos, as a raw material other recipes use (user,
 * 2026-12-19: raw material can be made here, e.g. ginger garlic paste).
 */
async function checkBomBody(body, rootId) {
  if (body.kind === 'fg') return checkFgBomBody(body, rootId);
  body.product = null;
  const ingredientIds = body.ingredients.map((l) => l.item);
  const outputIds = body.outputs.map((o) => o.item);
  if (new Set(ingredientIds).size !== ingredientIds.length) throw ApiError.badRequest('An ingredient is listed twice');
  if (new Set(outputIds).size !== outputIds.length) throw ApiError.badRequest('A pouch size is listed twice');
  const pouchIds = body.outputs.map((o) => o.pouchItem).filter(Boolean);
  const items = new Map(
    (await PmsItem.find({ _id: { $in: [...ingredientIds, ...outputIds, ...pouchIds] } }).select('name type unit packGrams pouchItem')).map((i) => [String(i._id), i])
  );
  for (const id of ingredientIds) {
    const item = items.get(id);
    if (!item || !['rm', 'pm', 'sfg'].includes(item.type)) throw ApiError.badRequest('An ingredient is raw or packing material, or an SFG made here');
  }
  for (const id of outputIds) {
    const item = items.get(id);
    if (!item || !['sfg', 'rm'].includes(item.type)) throw ApiError.badRequest('A recipe is filled into SFG pouches, or kept loose as a raw material other recipes use');
    if (item.type === 'sfg' && !(item.packGrams > 0)) throw ApiError.badRequest(`Set the pouch weight on "${item.name}" first (Items)`);
    if (item.type === 'rm' && item.unit !== 'kg') throw ApiError.badRequest(`"${item.name}" is kept in ${item.unit} — only a raw material in kg can be made here`);
  }
  // The empty pouch each size is filled into. One not named is the item card's.
  for (const o of body.outputs) {
    const item = items.get(o.item);
    if (item.type !== 'sfg') { o.pouchItem = null; continue; }
    if (o.pouchItem && items.get(o.pouchItem)?.type !== 'pm') throw ApiError.badRequest(`The empty pouch of "${item.name}" must be a packing material item`);
    o.pouchItem = o.pouchItem || item.pouchItem || null;
    if (!o.pouchItem) throw ApiError.badRequest(`Choose the empty pouch "${item.name}" is filled into`);
  }
  await assertNoRing(body, rootId);
  // Batch numbers are prefix + running number, so two recipes cannot share one.
  const clash = await PmsBom.findOne({ kind: { $ne: 'fg' }, batchPrefix: body.batchPrefix, rootId: { $ne: rootId || null } }).select('name');
  if (clash) throw ApiError.conflict(`Batch prefix ${body.batchPrefix} is already used by "${clash.name}"`);
}

// GET /api/pms/boms?search= — one row per recipe: the version in use (or the
// newest), and whether a newer version is waiting.
const listBoms = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.search) filter.name = searchRegex(req.query.search);
  const all = await PmsBom.find(filter).sort({ version: -1 }).populate(BOM_REFS);
  const showCost = canSeeCost(req.user);
  const byRoot = new Map();
  for (const bom of all) {
    const key = String(bom.rootId);
    if (!byRoot.has(key)) byRoot.set(key, []);
    byRoot.get(key).push(bom);
  }
  const rows = [...byRoot.values()].map((versions) => {
    const active = versions.find((v) => v.status === 'active');
    const waiting = versions.find((v) => v.status === 'draft' || v.status === 'pending');
    const shown = active || waiting || versions[0];
    return {
      ...shapeBom(shown, showCost),
      waiting: waiting && waiting !== shown ? { _id: waiting._id, version: waiting.version, status: waiting.status } : null,
      versionCount: versions.length,
    };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));
  for (const r of rows) r.kind = r.kind || 'sfg';

  // Pouch sizes (SFG) no SFG recipe fills yet, so nothing is lost from view.
  // Box recipes name no product, so there is no such list for them.
  const filled = new Set(rows.filter((r) => r.kind === 'sfg').flatMap((r) => (r.outputs || []).map((o) => String(o.item?._id || o.item))));
  const products = await PmsItem.find({ type: 'sfg', isActive: true }).select('code name type unit').sort({ name: 1 }).lean();

  res.json({
    success: true,
    data: rows,
    meta: {
      canEdit: hasDesk(req.user, 'production', 'planning', 'management'),
      canApprove: hasDesk(req.user, 'management'),
      noRecipe: {
        sfg: products.filter((p) => p.type === 'sfg' && !filled.has(String(p._id))),
        fg: [],
      },
      showCost,
      pending: all.filter((b) => b.status === 'pending').length,
    },
  });
});

// GET /api/pms/boms/:id
const getBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id).populate(BOM_REFS);
  if (!bom) throw ApiError.notFound('Recipe not found');
  const versions = await PmsBom.find({ rootId: bom.rootId })
    .sort({ version: -1 })
    .select('version status approvedAt createdAt')
    .lean();
  const showCost = canSeeCost(req.user);
  // Ingredients another recipe in use makes, so the page can say so.
  const makers = await PmsBom.find({ status: 'active', kind: { $ne: 'fg' }, 'outputs.item': { $in: bom.ingredients.map((l) => l.item?._id).filter(Boolean) } }).select('outputs.item').lean();
  const madeHere = [...new Set(makers.flatMap((b) => b.outputs.map((o) => String(o.item))))];
  res.json({
    success: true,
    data: { ...shapeBom(bom, showCost), versions, madeHere },
    meta: {
      canEdit: hasDesk(req.user, 'production', 'planning', 'management'),
      canApprove: hasDesk(req.user, 'management'),
      showCost,
    },
  });
});

// POST /api/pms/boms — a new recipe starts as a draft, version 1.
const createBom = asyncHandler(async (req, res) => {
  await checkBomBody(req.body, null);
  const bom = new PmsBom({ ...req.body, version: 1, status: 'draft', createdBy: req.user._id });
  bom.rootId = bom._id;
  await bom.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_CREATED', entity: 'PmsBom', entityId: bom._id,
    details: `Drafted recipe "${bom.name}"`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: 'Recipe saved as a draft', data: bom });
});

// PUT /api/pms/boms/:id — drafts only; a recipe in use is revised, not edited.
const updateBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id);
  if (!bom) throw ApiError.notFound('Recipe not found');
  if (bom.status !== 'draft') throw ApiError.badRequest('Only a draft can be edited — revise the recipe to change it');
  if (req.body.kind !== (bom.kind || 'sfg')) throw ApiError.badRequest('An SFG recipe cannot become an FG recipe, or the other way — start a new recipe');
  await checkBomBody(req.body, bom.rootId);
  Object.assign(bom, req.body);
  await bom.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_UPDATED', entity: 'PmsBom', entityId: bom._id,
    details: `Changed draft recipe "${bom.name}" version ${bom.version}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Draft saved', data: bom });
});

// POST /api/pms/boms/:id/submit — send a draft for approval. Someone who can
// approve does both in one step.
const submitBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id);
  if (!bom) throw ApiError.notFound('Recipe not found');
  if (bom.status !== 'draft') throw ApiError.badRequest('This version has already been sent for approval');
  bom.status = 'pending';
  bom.submittedBy = req.user._id;
  bom.submittedAt = new Date();
  bom.returnNote = '';
  await bom.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_SUBMITTED', entity: 'PmsBom', entityId: bom._id,
    details: `Sent recipe "${bom.name}" version ${bom.version} for approval`, ip: req.ip,
  });
  res.json({ success: true, message: 'Sent for approval', data: bom });
});

// POST /api/pms/boms/:id/approve — the version goes into use and the one
// before it is archived (batches already made keep pointing at it).
const approveBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id);
  if (!bom) throw ApiError.notFound('Recipe not found');
  if (!['draft', 'pending'].includes(bom.status)) throw ApiError.badRequest('This version is not waiting for approval');
  // Another recipe may have been approved since this one was written.
  if (bom.kind !== 'fg') await assertNoRing(bom, bom.rootId);
  await PmsBom.updateMany({ rootId: bom.rootId, status: 'active' }, { $set: { status: 'archived' } });
  bom.status = 'active';
  bom.approvedBy = req.user._id;
  bom.approvedAt = new Date();
  await bom.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_APPROVED', entity: 'PmsBom', entityId: bom._id,
    details: `Approved recipe "${bom.name}" version ${bom.version}`, ip: req.ip,
  });
  res.json({ success: true, message: `${bom.name} version ${bom.version} is now in use`, data: bom });
});

// POST /api/pms/boms/:id/return — back to draft with a reason.
const returnBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id);
  if (!bom) throw ApiError.notFound('Recipe not found');
  if (bom.status !== 'pending') throw ApiError.badRequest('This version is not waiting for approval');
  bom.status = 'draft';
  bom.returnNote = req.body.note || '';
  await bom.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_RETURNED', entity: 'PmsBom', entityId: bom._id,
    details: `Sent recipe "${bom.name}" version ${bom.version} back for changes${bom.returnNote ? ` — ${bom.returnNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Sent back for changes', data: bom });
});

// POST /api/pms/boms/:id/revise — a new draft version copied from this one.
const reviseBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id);
  if (!bom) throw ApiError.notFound('Recipe not found');
  const waiting = await PmsBom.findOne({ rootId: bom.rootId, status: { $in: ['draft', 'pending'] } });
  if (waiting) return res.json({ success: true, message: `Version ${waiting.version} is already being worked on`, data: waiting });
  const latest = await PmsBom.findOne({ rootId: bom.rootId }).sort({ version: -1 }).select('version');
  const copy = await PmsBom.create({
    rootId: bom.rootId,
    version: latest.version + 1,
    status: 'draft',
    kind: bom.kind || 'sfg',
    product: bom.product || null,
    name: bom.name,
    batchPrefix: bom.batchPrefix,
    batchSizeKg: bom.batchSizeKg,
    expectedWastagePct: bom.expectedWastagePct,
    ingredients: bom.ingredients.map((l) => ({ item: l.item, qty: l.qty })),
    outputs: bom.outputs.map((o) => ({ item: o.item, pouchItem: o.pouchItem || null })),
    notes: bom.notes,
    createdBy: req.user._id,
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_REVISED', entity: 'PmsBom', entityId: copy._id,
    details: `Started version ${copy.version} of recipe "${copy.name}" as a draft`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `Version ${copy.version} started as a draft`, data: copy });
});

// DELETE /api/pms/boms/:id — a draft that was never used.
const deleteBom = asyncHandler(async (req, res) => {
  const bom = await PmsBom.findById(req.params.id);
  if (!bom) throw ApiError.notFound('Recipe not found');
  if (bom.status !== 'draft') throw ApiError.badRequest('Only a draft can be deleted');
  await bom.deleteOne();
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_DELETED', entity: 'PmsBom', entityId: bom._id,
    details: `Deleted draft recipe "${bom.name}" version ${bom.version}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Draft deleted' });
});

// DELETE /api/pms/boms/:id/all — admin only: the whole recipe, approved or
// not, every version. Only one nothing was made with or is planned from.
const deleteRecipe = asyncHandler(async (req, res) => {
  const { bom, versions } = await bomDelete.deleteRecipe(req.params.id);
  await logActivity({
    userId: req.user._id, action: 'PMS_BOM_DELETED', entity: 'PmsBom', entityId: bom._id,
    details: `Deleted recipe "${bom.name}"${versions > 1 ? ` with its ${versions} versions` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${bom.name} deleted` });
});

// ---------------------------------------------------------------------------
// Plant settings
// ---------------------------------------------------------------------------

// GET /api/pms/settings
const getPmsSettings = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  const pms = { ...(setting.toObject ? setting.toObject().pms : setting.pms) };
  // The making cost and the rupee limits are money: only for the desks that work with it.
  if (!canSeeCost(req.user)) {
    delete pms.makingCostPerKg;
    if (pms.approvals) {
      const { indentAbove, poAbove, wastageAbove, sampleAbove, ...rest } = pms.approvals;
      pms.approvals = rest;
    }
  }
  res.json({ success: true, data: pms, meta: { canEdit: hasDesk(req.user, 'management') } });
});

// PUT /api/pms/settings
const updatePmsSettings = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  const { approvals, ...rest } = req.body;
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) setting.pms[key] = value === null ? '' : value;
  }
  for (const [key, value] of Object.entries(approvals || {})) {
    if (value !== undefined) setting.pms.approvals[key] = value;
  }
  await setting.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_SETTINGS_UPDATED', entity: 'Setting', entityId: setting._id,
    details: 'Updated plant settings', ip: req.ip,
  });
  res.json({ success: true, message: 'Plant settings saved', data: setting.pms });
});

module.exports = {
  listItems, itemOptions, tallyItemCandidates, getItem, createItem, updateItem, deleteItem, bulkCreateItems,
  listVendors, tallyVendorCandidates, createVendor, updateVendor,
  listVendorRates, setVendorRate, deleteVendorRate,
  listBoms, getBom, createBom, updateBom, submitBom, approveBom, returnBom, reviseBom, deleteBom, deleteRecipe,
  listQcParameters, updateQcParameters,
  getPmsSettings, updatePmsSettings,
};
