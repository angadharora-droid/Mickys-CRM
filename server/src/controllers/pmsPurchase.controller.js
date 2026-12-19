const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsVendor = require('../models/PmsVendor');
const PmsVendorRate = require('../models/PmsVendorRate');
const PmsIndent = require('../models/PmsIndent');
const PmsPo = require('../models/PmsPo');
const PmsGrn = require('../models/PmsGrn');
const Setting = require('../models/Setting');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const stock = require('../services/pmsStock.service');
const { renderPoPdf } = require('../services/pmsPoPdf.service');
const { syncIndents } = require('../services/pmsPurchase.service');
const planner = require('../services/pmsPlan.service');
const { hasDesk, canSeeCost, round2, round3, dayToDate, isDayKey } = require('../config/pms');

/**
 * Buying: the purchase indent (a desk asking for material), and the purchase
 * order that answers it. Receiving against the order lives in
 * pmsReceiving.controller.js.
 */

const EPS = 0.0005;
const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const BUYABLE = ['rm', 'pm'];

// ---------------------------------------------------------------------------
// Purchase indents
// ---------------------------------------------------------------------------

const INDENT_REFS = [
  { path: 'lines.item', select: 'code name unit type minLevel gstPercent' },
  { path: 'raisedBy', select: 'name' },
  { path: 'closedBy', select: 'name' },
  { path: 'approval.by', select: 'name' },
];

/** Items that can be bought: raw and packing material, in use, once per indent. */
async function checkBuyable(lines, { unique = true } = {}) {
  const items = new Map(
    (await PmsItem.find({ _id: { $in: lines.map((l) => l.item) } }).select('name type unit isActive gstPercent avgCost lastCost')).map((i) => [String(i._id), i])
  );
  const seen = new Set();
  for (const line of lines) {
    const item = items.get(line.item);
    if (!item) throw ApiError.badRequest('An item on this paper no longer exists');
    if (!BUYABLE.includes(item.type)) throw ApiError.badRequest(`${item.name} is made here, not bought — only raw and packing material can be ordered`);
    if (!item.isActive) throw ApiError.badRequest(`${item.name} is not in use any more`);
    if (unique) {
      if (seen.has(line.item)) throw ApiError.badRequest(`${item.name} is on this paper twice — add the quantities into one line`);
      seen.add(line.item);
    }
  }
  return items;
}

const presentIndent = (doc, user, orders = []) => {
  const o = doc.toObject ? doc.toObject() : doc;
  return {
    ...o,
    // Money is for the desks that work with it.
    estValue: canSeeCost(user) ? o.estValue || 0 : undefined,
    lines: o.lines.map((l) => ({ ...l, pendingQty: round3(Math.max(0, l.qty - l.orderedQty)) })),
    orders,
  };
};

/** The indent as just saved — without its value for a desk that does not work with money. */
const savedIndent = (doc, user) => ({ ...doc.toObject(), estValue: canSeeCost(user) ? doc.estValue || 0 : undefined });

/** What an indent would cost at the last price paid for each item (0 for one never bought). */
const indentValue = (lines, items) => round2(lines.reduce((s, l) => s + Number(l.qty) * (items.get(l.item)?.lastCost || items.get(l.item)?.avgCost || 0), 0));


/** The purchase orders placed against each indent: { indentId: [{ _id, number, status }] }. */
async function ordersByIndent(indentIds) {
  const map = {};
  if (!indentIds.length) return map;
  const orders = await PmsPo.find({ 'lines.indent': { $in: indentIds }, status: { $ne: 'cancelled' } }).select('number status vendorName lines.indent').lean();
  for (const po of orders) {
    for (const id of new Set(po.lines.map((l) => String(l.indent || '')).filter(Boolean))) {
      (map[id] = map[id] || []).push({ _id: po._id, number: po.number, status: po.status, vendorName: po.vendorName });
    }
  }
  return map;
}

const indentMeta = (user) => ({
  canRaise: hasDesk(user, 'stores', 'production', 'planning', 'purchase', 'management'),
  canOrder: hasDesk(user, 'purchase', 'management'),
  canApprove: hasDesk(user, 'management'),
});

// GET /api/pms/indents?status=pending|open|done|cancelled|rejected|all
const listIndents = asyncHandler(async (req, res) => {
  const filter = { kind: 'purchase' };
  const status = req.query.status || 'open';
  if (['pending', 'open', 'done', 'cancelled', 'rejected'].includes(status)) filter.status = status;
  const [docs, openCount, pendingCount] = await Promise.all([
    PmsIndent.find(filter).sort({ createdAt: -1 }).limit(200).populate(INDENT_REFS),
    PmsIndent.countDocuments({ kind: 'purchase', status: 'open' }),
    PmsIndent.countDocuments({ kind: 'purchase', status: 'pending' }),
  ]);
  const orders = await ordersByIndent(docs.map((d) => d._id));
  res.json({
    success: true,
    data: docs.map((d) => presentIndent(d, req.user, orders[String(d._id)] || [])),
    meta: { ...indentMeta(req.user), open: openCount, pending: pendingCount },
  });
});

// GET /api/pms/indents/low-stock — raw and packing material under its minimum
// level, with what is already asked for or on its way, so the same shortage
// is not indented twice.
const lowStock = asyncHandler(async (req, res) => {
  const rows = (await stock.stockRows({ lowOnly: true })).filter((r) => BUYABLE.includes(r.item.type));
  const ids = rows.map((r) => r.item._id);
  const [openIndents, openOrders, inQc] = await Promise.all([
    // Asked for already — approved or still waiting for it.
    PmsIndent.find({ kind: 'purchase', status: { $in: ['open', 'pending'] }, 'lines.item': { $in: ids } }).select('lines').lean(),
    PmsPo.find({ status: { $in: ['draft', 'pending', 'approved'] }, 'lines.item': { $in: ids } }).select('lines').lean(),
    stock.balances({ items: ids, locations: ['qc_hold'] }),
  ]);
  const add = (map, key, qty) => map.set(String(key), round3((map.get(String(key)) || 0) + qty));
  const onIndent = new Map();
  for (const d of openIndents) for (const l of d.lines) add(onIndent, l.item, Math.max(0, l.qty - l.orderedQty));
  const onOrder = new Map();
  for (const d of openOrders) for (const l of d.lines) add(onOrder, l.item, Math.max(0, l.qty - l.receivedQty));
  for (const b of inQc) add(onOrder, b.item, b.qty);

  res.json({
    success: true,
    data: rows.map((r) => {
      const id = String(r.item._id);
      const coming = (onIndent.get(id) || 0) + (onOrder.get(id) || 0);
      return {
        item: { _id: r.item._id, code: r.item.code, name: r.item.name, unit: r.item.unit, type: r.item.type, minLevel: r.item.minLevel },
        qty: r.qty,
        onIndent: onIndent.get(id) || 0,
        onOrder: onOrder.get(id) || 0,
        // Enough to bring the store back to twice its minimum level.
        suggest: round3(Math.max(0, 2 * r.item.minLevel - r.qty - coming)),
      };
    }),
  });
});

// GET /api/pms/indents/:id
const getIndent = asyncHandler(async (req, res) => {
  const doc = await PmsIndent.findOne({ _id: req.params.id, kind: 'purchase' }).populate(INDENT_REFS);
  if (!doc) throw ApiError.notFound('Indent not found');
  const orders = await ordersByIndent([doc._id]);
  res.json({ success: true, data: presentIndent(doc, req.user, orders[String(doc._id)] || []), meta: indentMeta(req.user) });
});

// POST /api/pms/indents — the store's indent waits for management's approval
// and only then reaches purchase (user, 2026-12-15). Management's own indent
// opens at once. No vendor is picked here: purchase picks it on the order.
const createIndent = asyncHandler(async (req, res) => {
  const { neededBy, note, lines, source } = req.body;
  const items = await checkBuyable(lines);
  const estValue = indentValue(lines, items);
  const byManagement = hasDesk(req.user, 'management');
  // A double click would ask purchase for the same material twice.
  const doc = await stock.postOnce(stock.submitKey(req, 'indent'), async () =>
    PmsIndent.create({
      number: await stock.nextNumber('IND'),
      kind: 'purchase',
      neededBy: dayToDate(neededBy),
      note,
      source: source || 'manual',
      lines: lines.map((l) => ({ item: l.item, qty: round3(l.qty), note: l.note })),
      raisedBy: req.user._id,
      status: byManagement ? 'open' : 'pending',
      approval: byManagement ? { by: req.user._id, at: new Date(), note: 'Raised by management' } : undefined,
      estValue,
    })
  );
  await logActivity({
    userId: req.user._id, action: 'PMS_INDENT_RAISED', entity: 'PmsIndent', entityId: doc._id,
    details: `Raised purchase indent ${doc.number} — ${doc.lines.length} item${doc.lines.length === 1 ? '' : 's'}`, ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: byManagement ? `${doc.number} sent to purchase` : `${doc.number} sent to management for approval`,
    data: savedIndent(doc, req.user),
  });
});

// PUT /api/pms/indents/:id — while nothing on it has been ordered.
const updateIndent = asyncHandler(async (req, res) => {
  const doc = await PmsIndent.findOne({ _id: req.params.id, kind: 'purchase' });
  if (!doc) throw ApiError.notFound('Indent not found');
  if (!['open', 'pending'].includes(doc.status)) throw ApiError.badRequest('This indent is closed');
  if (doc.lines.some((l) => l.orderedQty > 0)) throw ApiError.badRequest('Part of this indent is already on a purchase order — raise a new indent for anything more');
  if (String(doc.raisedBy) !== String(req.user._id) && !hasDesk(req.user, 'purchase', 'management')) {
    throw ApiError.forbidden('Only the person who raised it, or purchase, can change an indent');
  }
  const { neededBy, note, lines } = req.body;
  const items = await checkBuyable(lines);
  doc.neededBy = dayToDate(neededBy);
  doc.note = note;
  doc.lines = lines.map((l) => ({ item: l.item, qty: round3(l.qty), note: l.note }));
  doc.estValue = indentValue(lines, items);
  // Changed after management approved it: it goes back to them, unless
  // management made the change.
  const backForApproval = doc.status === 'open' && !hasDesk(req.user, 'management');
  if (backForApproval) {
    doc.status = 'pending';
    doc.approval = { by: null, at: null, note: '' };
  }
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_INDENT_UPDATED', entity: 'PmsIndent', entityId: doc._id,
    details: `Changed purchase indent ${doc.number} — ${doc.lines.length} item${doc.lines.length === 1 ? '' : 's'}`, ip: req.ip,
  });
  res.json({
    success: true,
    message: backForApproval ? 'Indent saved — it goes back to management for approval' : 'Indent saved',
    data: savedIndent(doc, req.user),
  });
});

// POST /api/pms/indents/:id/approve — purchase can order against it now.
const approveIndent = asyncHandler(async (req, res) => {
  const doc = await PmsIndent.findOne({ _id: req.params.id, kind: 'purchase' });
  if (!doc) throw ApiError.notFound('Indent not found');
  if (doc.status !== 'pending') throw ApiError.badRequest(`${doc.number} is not waiting for approval`);
  doc.status = 'open';
  doc.approval = { by: req.user._id, at: new Date(), note: req.body.note || '' };
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_INDENT_APPROVED', entity: 'PmsIndent', entityId: doc._id,
    details: `Approved purchase indent ${doc.number}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} approved — purchase can order it now`, data: doc });
});

// POST /api/pms/indents/:id/reject — it will not be ordered; the note says why.
const rejectIndent = asyncHandler(async (req, res) => {
  const doc = await PmsIndent.findOne({ _id: req.params.id, kind: 'purchase' });
  if (!doc) throw ApiError.notFound('Indent not found');
  if (doc.status !== 'pending') throw ApiError.badRequest(`${doc.number} is not waiting for approval`);
  if (!req.body.note) throw ApiError.badRequest('Say why, so the person who raised it knows');
  doc.status = 'rejected';
  doc.approval = { by: req.user._id, at: new Date(), note: req.body.note };
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_INDENT_REJECTED', entity: 'PmsIndent', entityId: doc._id,
    details: `Did not approve purchase indent ${doc.number} — ${req.body.note}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} not approved`, data: doc });
});

// POST /api/pms/indents/:id/close — stop ordering against it.
const closeIndent = asyncHandler(async (req, res) => {
  const doc = await PmsIndent.findOne({ _id: req.params.id, kind: 'purchase' });
  if (!doc) throw ApiError.notFound('Indent not found');
  if (!['open', 'pending'].includes(doc.status)) throw ApiError.badRequest('This indent is already closed');
  const mine = String(doc.raisedBy) === String(req.user._id);
  if (!mine && !hasDesk(req.user, 'purchase', 'management')) throw ApiError.forbidden('Only the person who raised it, or purchase, can close an indent');
  const anyOrdered = doc.lines.some((l) => l.orderedQty > 0);
  doc.status = anyOrdered ? 'done' : 'cancelled';
  doc.closedBy = req.user._id;
  doc.closedAt = new Date();
  doc.closeNote = req.body.note || '';
  await doc.save();
  await logActivity({
    userId: req.user._id, action: anyOrdered ? 'PMS_INDENT_CLOSED' : 'PMS_INDENT_CANCELLED', entity: 'PmsIndent', entityId: doc._id,
    details: `${anyOrdered ? 'Closed' : 'Cancelled'} purchase indent ${doc.number}${doc.closeNote ? ` — ${doc.closeNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: anyOrdered ? `${doc.number} closed — the rest will not be ordered` : `${doc.number} cancelled`, data: savedIndent(doc, req.user) });
});

// ---------------------------------------------------------------------------
// The purchase desk's board: indents split vendor-wise
// ---------------------------------------------------------------------------

/** The agreed rates in force today, per item: [{ vendor, rate, leadDays, moq }] cheapest first. */
async function ratesInForce(itemIds) {
  const rows = await PmsVendorRate.find({ item: { $in: itemIds }, ...PmsVendorRate.inForce() })
    .sort({ validFrom: -1 })
    .populate('vendor', 'name isActive')
    .lean();
  const map = new Map();
  const seen = new Set();
  for (const r of rows) {
    if (!r.vendor?.isActive) continue;
    const key = `${r.item}|${r.vendor._id}`;
    if (seen.has(key)) continue; // the newest rate of a vendor for an item
    seen.add(key);
    const list = map.get(String(r.item)) || [];
    list.push({ vendor: { _id: r.vendor._id, name: r.vendor.name }, rate: r.rate, leadDays: r.leadDays || 0, moq: r.moq || 0 });
    map.set(String(r.item), list);
  }
  for (const list of map.values()) list.sort((a, b) => a.rate - b.rate);
  return map;
}

/** What has been ordered and not yet fully delivered, line by line. */
async function deliveryLines() {
  const orders = await PmsPo.find({ status: { $in: ['pending', 'approved'] } })
    .sort({ expectedDate: 1, date: 1 })
    .limit(300)
    .populate('lines.item', 'code name unit')
    .populate('lines.indent', 'number')
    .lean();
  const today = planner.today();
  const out = [];
  for (const po of orders) {
    // One row per item on each order, however many indents it answers.
    const rows = new Map();
    for (const l of po.lines) {
      if (!l.item) continue;
      const key = String(l.item._id);
      if (!rows.has(key)) rows.set(key, { item: l.item, qty: 0, receivedQty: 0, indents: [] });
      const r = rows.get(key);
      r.qty = round3(r.qty + l.qty);
      r.receivedQty = round3(r.receivedQty + l.receivedQty);
      if (l.indent && !r.indents.some((x) => String(x._id) === String(l.indent._id))) r.indents.push({ _id: l.indent._id, number: l.indent.number });
    }
    for (const r of rows.values()) {
      const pending = round3(Math.max(0, r.qty - r.receivedQty));
      if (pending <= EPS) continue;
      const due = po.expectedDate ? po.expectedDate.toISOString().slice(0, 10) : '';
      let state = 'ordered';
      if (po.status === 'pending') state = 'approval';
      else if (due && due < today) state = 'late';
      else if (r.receivedQty > 0) state = 'part';
      out.push({
        po: { _id: po._id, number: po.number, status: po.status, date: po.date },
        vendorName: po.vendorName,
        indents: r.indents,
        item: r.item,
        qty: r.qty,
        receivedQty: r.receivedQty,
        pendingQty: pending,
        expectedDate: po.expectedDate,
        state,
      });
    }
  }
  return out;
}

// GET /api/pms/indents/board — every indent line still to be ordered, put
// under the vendor it will be bought from (the one purchase picked, else the
// item's primary vendor) at that vendor's agreed rate; and below it, what is
// on order and when it is due.
const indentBoard = asyncHandler(async (req, res) => {
  const indents = await PmsIndent.find({ kind: 'purchase', status: 'open' })
    .sort({ neededBy: 1, createdAt: 1 })
    .populate([
      { path: 'lines.item', select: 'code name unit type gstPercent lastCost avgCost primaryVendor' },
      { path: 'raisedBy', select: 'name' },
    ])
    .lean();
  const pending = [];
  for (const d of indents) {
    for (const l of d.lines) {
      if (!l.item) continue;
      const qty = round3(l.qty - l.orderedQty);
      if (qty <= EPS) continue;
      pending.push({ d, l, qty });
    }
  }
  const itemIds = [...new Set(pending.map((p) => String(p.l.item._id)))];
  const [rates, vendors, delivery, limit] = await Promise.all([
    ratesInForce(itemIds),
    PmsVendor.find({ isActive: true }).select('name').sort({ name: 1 }).lean(),
    deliveryLines(),
    poLimit(),
  ]);
  const active = new Map(vendors.map((v) => [String(v._id), v]));

  // One row per item under each vendor; the indent lines it answers ride
  // along (`parts`, earliest needed first) so the order can point at them.
  const groups = new Map();
  const dayOf = (dt) => (dt ? new Date(dt).toISOString().slice(0, 10) : '');
  for (const { d, l, qty } of pending) {
    const item = l.item;
    const options = rates.get(String(item._id)) || [];
    const chosen = l.vendor && active.has(String(l.vendor)) ? String(l.vendor) : '';
    const primary = item.primaryVendor && active.has(String(item.primaryVendor)) ? String(item.primaryVendor) : '';
    const vendorId = chosen || primary;
    const key = vendorId || 'none';
    if (!groups.has(key)) groups.set(key, { vendor: vendorId ? { _id: vendorId, name: active.get(vendorId).name } : null, rows: new Map() });
    const rows = groups.get(key).rows;
    if (!rows.has(String(item._id))) {
      const agreed = options.find((o) => String(o.vendor._id) === vendorId);
      const lastPaid = item.lastCost || item.avgCost || 0;
      rows.set(String(item._id), {
        item: { _id: item._id, code: item.code, name: item.name, unit: item.unit, type: item.type, gstPercent: item.gstPercent || 0 },
        qty: 0,
        rate: round2(agreed ? agreed.rate : lastPaid),
        rateFrom: agreed ? 'agreed' : lastPaid > 0 ? 'last' : '',
        leadDays: agreed?.leadDays || 0,
        primary: Boolean(primary) && vendorId === primary,
        primaryName: primary ? active.get(primary).name : '',
        // Who else sells it, cheapest first — to switch when another is lower.
        options: options.map((o) => ({ vendor: o.vendor, rate: o.rate })),
        cheaper: Boolean(agreed) && options.length > 0 && options[0].rate < agreed.rate - 0.005,
        neededBy: '',
        parts: [],
      });
    }
    const row = rows.get(String(item._id));
    row.qty = round3(row.qty + qty);
    row.parts.push({ indent: { _id: d._id, number: d.number, source: d.source, raisedBy: d.raisedBy?.name || '', note: d.note }, indentLine: l._id, qty, neededBy: dayOf(d.neededBy) });
  }
  const list = [...groups.values()].map((g) => {
    const lines = [...g.rows.values()].map((r) => {
      r.parts.sort((x, y) => (x.neededBy || '9999').localeCompare(y.neededBy || '9999'));
      r.neededBy = r.parts.map((p) => p.neededBy).filter(Boolean).sort()[0] || '';
      return r;
    }).sort((x, y) => x.item.name.localeCompare(y.item.name));
    const subtotal = round2(lines.reduce((sum, r) => sum + r.qty * r.rate, 0));
    const neededBy = lines.map((r) => r.neededBy).filter(Boolean).sort()[0] || '';
    const leadDays = Math.max(0, ...lines.map((r) => r.leadDays));
    return { vendor: g.vendor, lines, subtotal, neededBy, leadDays, needsApproval: limit > 0 ? subtotal > limit : true };
  });
  // Vendors by name, the lines with no vendor yet last.
  list.sort((a, b) => (!a.vendor ? 1 : !b.vendor ? -1 : a.vendor.name.localeCompare(b.vendor.name)));

  res.json({
    success: true,
    data: { groups: list, vendors, delivery, limit },
    meta: { ...indentMeta(req.user), today: planner.today() },
  });
});

// GET /api/pms/indents/delivery — what is on order and when it is due, for
// every desk (quantities only).
const deliveryBoard = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await deliveryLines(), meta: { today: planner.today() } });
});

// PUT /api/pms/indents/line-vendor — purchase buys these indent lines from
// another vendor (blank = back to each item's primary vendor).
const setLineVendor = asyncHandler(async (req, res) => {
  const vendorId = req.body.vendor || null;
  let vendorName = '';
  if (vendorId) {
    const vendor = await PmsVendor.findById(vendorId).select('isActive name');
    if (!vendor || !vendor.isActive) throw ApiError.badRequest('Choose a vendor that is in use');
    vendorName = vendor.name;
  }
  const byIndent = new Map();
  for (const l of req.body.lines) byIndent.set(l.indent, [...(byIndent.get(l.indent) || []), l.line]);
  const docs = await PmsIndent.find({ _id: { $in: [...byIndent.keys()] }, kind: 'purchase' });
  if (docs.length !== byIndent.size) throw ApiError.badRequest('An indent on this list has changed — reload and try again');
  for (const doc of docs) {
    if (doc.status !== 'open') throw ApiError.badRequest(`${doc.number} is not open for ordering any more — reload the page`);
    for (const lineId of byIndent.get(String(doc._id))) {
      const line = doc.lines.id(lineId);
      if (!line) throw ApiError.badRequest(`A line of ${doc.number} has changed — reload and try again`);
      line.vendor = vendorId;
    }
  }
  await Promise.all(docs.map((d) => d.save()));
  await logActivity({
    userId: req.user._id, action: 'PMS_INDENT_VENDOR_SET', entity: 'PmsIndent',
    details: `${req.body.lines.length} indent line${req.body.lines.length === 1 ? '' : 's'} (${docs.map((d) => d.number).join(', ')}) to be bought from ${vendorName || 'their primary vendor'}`,
    meta: { vendor: vendorId }, ip: req.ip,
  });
  res.json({ success: true, message: 'Vendor changed' });
});

// GET /api/pms/indents/plan-need?from=&to= — the store's indent from the plan:
// what the approved plan's kilos on those days take, plus the minimum stock
// to keep, less what is in the store, on the floor or already coming. What a
// recipe cooks here (ginger garlic paste) is not bought, so it is left out.
const planNeed = asyncHandler(async (req, res) => {
  const today = planner.today();
  const from = isDayKey(req.query.from) ? req.query.from : today;
  const monthDays = planner.daysOf(from.slice(0, 7));
  const to = isDayKey(req.query.to) ? req.query.to : monthDays[monthDays.length - 1];
  if (to < from) throw ApiError.badRequest('The last day is before the first day');
  // The plan is read a month at a time; a year is the most one indent looks ahead.
  if ((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000 > 366) {
    throw ApiError.badRequest('Pick a period of a year or less');
  }
  const { need, madeHere, plans } = await planner.needForRange(from, to);
  const items = await PmsItem.find({
    _id: { $nin: [...madeHere] },
    type: { $in: BUYABLE },
    isActive: true,
    $or: [{ _id: { $in: [...need.keys()] } }, { minLevel: { $gt: 0 } }],
  })
    .select('code name unit type minLevel primaryVendor')
    .populate('primaryVendor', 'name')
    .sort({ name: 1 })
    .lean();
  const avail = await planner.availability(items.map((i) => i._id));
  const rows = items
    .map((i) => {
      const a = avail.get(String(i._id));
      const needQty = round3(need.get(String(i._id)) || 0);
      const coming = round3(a.inQc + a.onOrder + a.onIndent);
      return {
        item: { _id: i._id, code: i.code, name: i.name, unit: i.unit, type: i.type, minLevel: i.minLevel, primaryVendor: i.primaryVendor?.name || '' },
        need: needQty,
        par: i.minLevel || 0,
        inStore: a.inStore,
        onFloor: a.onFloor,
        inQc: a.inQc,
        onOrder: a.onOrder,
        onIndent: a.onIndent,
        coming,
        suggest: round3(Math.max(0, needQty + (i.minLevel || 0) - a.inStore - a.onFloor - coming)),
      };
    })
    .filter((r) => r.need > 0 || r.suggest > 0);
  res.json({ success: true, data: rows, meta: { from, to, today, plans } });
});

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

const PO_REFS = [
  { path: 'vendor', select: 'name contactPerson phone email gstin address paymentTerms tallyName' },
  { path: 'lines.item', select: 'code name unit type gstPercent hsn trackExpiry shelfLifeDays' },
  { path: 'lines.indent', select: 'number' },
  { path: 'createdBy', select: 'name' },
  { path: 'submittedBy', select: 'name' },
  { path: 'approval.approvedBy', select: 'name' },
  { path: 'closedBy', select: 'name' },
];

const poMeta = (user) => ({
  canEdit: hasDesk(user, 'purchase', 'management'),
  canApprove: hasDesk(user, 'management'),
  canReceive: hasDesk(user, 'stores', 'management'),
  showCost: canSeeCost(user),
});

/**
 * The order's lines as they are stored: each with the vendor's agreed rate on
 * the order date beside the rate ordered at, the item's GST, and the totals.
 */
async function buildPoLines(vendorId, date, lines) {
  const items = await checkBuyable(lines, { unique: false });
  const pairs = new Set();
  for (const l of lines) {
    const key = `${l.item}|${l.indentLine || ''}`;
    if (pairs.has(key)) throw ApiError.badRequest(`${items.get(l.item).name} is on this order twice — add the quantities into one line`);
    pairs.add(key);
  }

  // Indent links must point at a real, open line of the same item.
  const indentIds = [...new Set(lines.map((l) => l.indent).filter(Boolean))];
  const indents = new Map((await PmsIndent.find({ _id: { $in: indentIds }, kind: 'purchase' })).map((d) => [String(d._id), d]));
  for (const l of lines) {
    if (!l.indent) { l.indentLine = null; continue; }
    const indent = indents.get(l.indent);
    const line = indent?.lines.id(l.indentLine);
    if (!indent || !line || String(line.item) !== l.item) throw ApiError.badRequest('A line on this order points at an indent that has changed — reload and try again');
    if (indent.status === 'pending') throw ApiError.badRequest(`${indent.number} is still waiting for approval — it cannot be ordered yet`);
    if (indent.status === 'rejected') throw ApiError.badRequest(`${indent.number} was not approved — it cannot be ordered`);
  }

  const rates = await PmsVendorRate.find({ vendor: vendorId, item: { $in: [...items.keys()] }, ...PmsVendorRate.inForce(date) }).sort({ validFrom: 1 }).lean();
  const listRate = new Map(rates.map((r) => [String(r.item), r.rate]));

  let subtotal = 0;
  let gstAmount = 0;
  const built = lines.map((l) => {
    const item = items.get(l.item);
    const qty = round3(l.qty);
    const rate = round2(l.rate);
    const gstPercent = l.gstPercent ?? item.gstPercent ?? 0;
    subtotal += qty * rate;
    gstAmount += (qty * rate * gstPercent) / 100;
    return {
      item: l.item, qty, rate, listRate: listRate.get(l.item) || 0, gstPercent, receivedQty: 0,
      indent: l.indent || null, indentLine: l.indent ? l.indentLine : null, note: l.note || '',
    };
  });
  return { lines: built, subtotal: round2(subtotal), gstAmount: round2(gstAmount), total: round2(subtotal + gstAmount), items };
}

/** The value above which a purchase order waits for management (0 = every one does). */
const poLimit = async () => (await Setting.getGlobal()).pms.approvals.poAbove || 0;

/**
 * Why this order has to wait for management (empty = it goes to the vendor
 * straight away). The one rule: each order's value before GST against the
 * limit in Plant Settings (₹50,000 unless changed).
 */
async function approvalReasons(po) {
  const limit = await poLimit();
  if (!(limit > 0)) return ['Every purchase order is approved by management'];
  if (po.subtotal > limit) return [`The order is worth ${rupees(po.subtotal)}, above the ${rupees(limit)} limit`];
  return [];
}

const presentPo = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  const showCost = canSeeCost(user);
  const lines = o.lines.map((l) => {
    const line = { ...l, pendingQty: round3(Math.max(0, l.qty - l.receivedQty)), amount: round2(l.qty * l.rate) };
    if (!showCost) {
      delete line.rate;
      delete line.listRate;
      delete line.amount;
      delete line.gstPercent;
    }
    return line;
  });
  const out = { ...o, lines, partly: o.status === 'approved' && o.lines.some((l) => l.receivedQty > 0) };
  if (!showCost) {
    delete out.subtotal;
    delete out.gstAmount;
    delete out.total;
    if (out.approval) out.approval = { ...out.approval, reasons: [] };
  }
  return out;
};

// GET /api/pms/pos?status=&vendor=&search=&page=&limit=
const listPos = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '50' });
  const filter = {};
  const status = req.query.status || 'open';
  if (status === 'open') filter.status = { $in: ['draft', 'pending', 'approved'] };
  else if (status === 'done') filter.status = { $in: ['received', 'closed', 'cancelled'] };
  else if (['draft', 'pending', 'approved', 'received', 'closed', 'cancelled'].includes(status)) filter.status = status;
  if (req.query.vendor) filter.vendor = req.query.vendor;
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ number: rx }, { vendorName: rx }];
  }
  const [docs, total, counts] = await Promise.all([
    PmsPo.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).populate('createdBy', 'name').lean(),
    PmsPo.countDocuments(filter),
    PmsPo.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: docs.map((d) => ({
      _id: d._id, number: d.number, vendorName: d.vendorName, date: d.date, expectedDate: d.expectedDate, status: d.status,
      lineCount: d.lines.length,
      linesReceived: d.lines.filter((l) => l.receivedQty + EPS >= l.qty).length,
      partly: d.status === 'approved' && d.lines.some((l) => l.receivedQty > 0),
      total: showCost ? d.total : undefined,
      reasons: showCost ? d.approval?.reasons?.length || 0 : undefined,
      createdBy: d.createdBy,
    })),
    meta: { ...buildMeta(total, page, limit), ...poMeta(req.user), counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) },
  });
});

// GET /api/pms/pos/open — approved orders the vendor has yet to deliver in
// full, for the receiving desk. Quantities only: the store does not see rates.
const openPos = asyncHandler(async (req, res) => {
  const docs = await PmsPo.find({ status: 'approved' })
    .sort({ expectedDate: 1, date: 1 })
    .limit(300)
    .populate('lines.item', 'code name unit type trackExpiry shelfLifeDays')
    .lean();
  res.json({
    success: true,
    data: docs
      .map((d) => ({
        _id: d._id, number: d.number, vendorName: d.vendorName, date: d.date, expectedDate: d.expectedDate,
        lines: d.lines
          .filter((l) => l.item)
          .map((l) => ({ _id: l._id, item: l.item, qty: l.qty, receivedQty: l.receivedQty, pendingQty: round3(Math.max(0, l.qty - l.receivedQty)) })),
      }))
      .filter((d) => d.lines.some((l) => l.pendingQty > 0)),
    meta: poMeta(req.user),
  });
});

// GET /api/pms/pos/:id
const getPo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id).populate(PO_REFS);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  const grns = await PmsGrn.find({ po: doc._id }).sort({ date: 1 }).select('number date status accounts.status lines.poLine lines.qty lines.acceptedQty lines.rejectedQty').lean();
  res.json({ success: true, data: { ...presentPo(doc, req.user), grns }, meta: poMeta(req.user) });
});

/** Vendor in use, order date and lines → the fields an order stores. */
async function poFields(body) {
  const vendor = await PmsVendor.findById(body.vendor);
  if (!vendor) throw ApiError.badRequest('Choose a vendor');
  if (!vendor.isActive) throw ApiError.badRequest(`${vendor.name} is not in use any more`);
  const date = dayToDate(body.date);
  const built = await buildPoLines(vendor._id, date, body.lines);
  return {
    vendor: vendor._id,
    vendorName: vendor.name,
    date,
    expectedDate: dayToDate(body.expectedDate),
    paymentTerms: body.paymentTerms || vendor.paymentTerms || '',
    notes: body.notes || '',
    lines: built.lines,
    subtotal: built.subtotal,
    gstAmount: built.gstAmount,
    total: built.total,
  };
}

// POST /api/pms/pos
const createPo = asyncHandler(async (req, res) => {
  const doc = await stock.postOnce(stock.submitKey(req, 'po'), async () => {
    const fields = await poFields(req.body);
    const po = await PmsPo.create({ ...fields, number: await stock.nextNumber('PO'), createdBy: req.user._id });
    await syncIndents(po.lines.map((l) => l.indent));
    return po;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_CREATED', entity: 'PmsPo', entityId: doc._id,
    details: `Drafted ${doc.number} to ${doc.vendorName} — ${rupees(doc.total)}`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `${doc.number} saved as a draft`, data: doc });
});

// PUT /api/pms/pos/:id — a draft only.
const updatePo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (doc.status !== 'draft') throw ApiError.badRequest('Only a draft order can be changed');
  const before = doc.lines.map((l) => l.indent);
  Object.assign(doc, await poFields(req.body));
  await doc.save();
  await syncIndents([...before, ...doc.lines.map((l) => l.indent)]);
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_UPDATED', entity: 'PmsPo', entityId: doc._id,
    details: `Changed draft ${doc.number} to ${doc.vendorName} — ${rupees(doc.total)}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Draft saved', data: doc });
});

/**
 * The board shows only indent lines still to order. A line already fully on
 * an order means this tap was made twice (or on a stale board): refuse it
 * rather than order the material again.
 */
async function assertStillToOrder(lines) {
  const ids = [...new Set(lines.filter((l) => l.indent).map((l) => String(l.indent)))];
  const indents = new Map((await PmsIndent.find({ _id: { $in: ids }, kind: 'purchase' }).select('number lines')).map((d) => [String(d._id), d]));
  for (const l of lines) {
    const indent = indents.get(String(l.indent));
    const line = indent?.lines.id(l.indentLine);
    if (line && line.orderedQty + EPS >= line.qty) {
      throw ApiError.conflict(`${indent.number} is already on a purchase order for that item — reload the board`);
    }
  }
}

/**
 * Sends a draft order: up to the limit it is approved on the spot; above it
 * it waits for management (who approve their own as they send it).
 */
async function sendPo(doc, user, ip) {
  const reasons = await approvalReasons(doc);
  const byManagement = hasDesk(user, 'management');
  doc.submittedBy = user._id;
  doc.submittedAt = new Date();
  doc.approval.reasons = reasons;
  doc.approval.returnNote = '';
  if (!reasons.length || byManagement) {
    doc.status = 'approved';
    doc.approval.approvedBy = byManagement ? user._id : undefined;
    doc.approval.approvedAt = new Date();
  } else {
    doc.status = 'pending';
  }
  await doc.save();
  await logActivity({
    userId: user._id, action: doc.status === 'approved' ? 'PMS_PO_APPROVED' : 'PMS_PO_SUBMITTED', entity: 'PmsPo', entityId: doc._id,
    details: `${doc.number} to ${doc.vendorName} ${doc.status === 'approved' ? 'approved' : 'sent for approval'} — ${rupees(doc.total)}`, ip,
  });
  return doc.status === 'approved'
    ? `${doc.number} is ordered — the store can receive against it`
    : `${doc.number} is above the limit — sent to management for approval`;
}

// POST /api/pms/pos/:id/submit
const submitPo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (doc.status !== 'draft') throw ApiError.badRequest('This order has already been sent');
  const message = await sendPo(doc, req.user, req.ip);
  res.json({ success: true, message, data: doc });
});

// POST /api/pms/pos/quick — one tap on the vendor-wise indent board: the
// order is made and sent in one go.
const quickPo = asyncHandler(async (req, res) => {
  if (req.body.lines.some((l) => !l.indent)) throw ApiError.badRequest('Every line must come from an indent');
  const { doc, message } = await stock.postOnce(stock.submitKey(req, 'po-quick'), async () => {
    const fields = await poFields(req.body);
    await assertStillToOrder(fields.lines);
    const po = await PmsPo.create({ ...fields, number: await stock.nextNumber('PO'), createdBy: req.user._id });
    const said = await sendPo(po, req.user, req.ip);
    await syncIndents(po.lines.map((l) => l.indent));
    return { doc: po, message: said };
  });
  res.status(201).json({ success: true, message, data: { _id: doc._id, number: doc.number, status: doc.status } });
});

// POST /api/pms/pos/:id/approve
const approvePo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (doc.status !== 'pending') throw ApiError.badRequest('This order is not waiting for approval');
  doc.status = 'approved';
  doc.approval.approvedBy = req.user._id;
  doc.approval.approvedAt = new Date();
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_APPROVED', entity: 'PmsPo', entityId: doc._id,
    details: `Approved ${doc.number} to ${doc.vendorName} — ${rupees(doc.total)}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} approved`, data: doc });
});

// POST /api/pms/pos/:id/return — back to purchase with a reason.
const returnPo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (doc.status !== 'pending') throw ApiError.badRequest('This order is not waiting for approval');
  doc.status = 'draft';
  doc.approval.returnNote = req.body.note || 'Sent back for changes';
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_RETURNED', entity: 'PmsPo', entityId: doc._id,
    details: `Sent ${doc.number} (${doc.vendorName}) back to purchase — ${doc.approval.returnNote}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} sent back to purchase`, data: doc });
});

// POST /api/pms/pos/:id/close — the rest is not coming: close it short.
const closePo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (doc.status !== 'approved') throw ApiError.badRequest('Only an approved order that is still open can be closed');
  if (!doc.lines.some((l) => l.receivedQty > 0)) throw ApiError.badRequest('Nothing has been received on this order — cancel it instead');
  doc.status = 'closed';
  doc.closedBy = req.user._id;
  doc.closedAt = new Date();
  doc.closeNote = req.body.note || '';
  await doc.save();
  await syncIndents(doc.lines.map((l) => l.indent));
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_CLOSED', entity: 'PmsPo', entityId: doc._id,
    details: `Closed ${doc.number} (${doc.vendorName}) short${doc.closeNote ? ` — ${doc.closeNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} closed — what was not delivered goes back to its indent`, data: doc });
});

// POST /api/pms/pos/:id/cancel — before anything has been received.
const cancelPo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (!['pending', 'approved'].includes(doc.status)) throw ApiError.badRequest('This order cannot be cancelled');
  if (doc.lines.some((l) => l.receivedQty > 0) || (await PmsGrn.exists({ po: doc._id, status: { $ne: 'cancelled' } }))) {
    throw ApiError.badRequest('Goods have been received on this order — close it instead of cancelling');
  }
  doc.status = 'cancelled';
  doc.closedBy = req.user._id;
  doc.closedAt = new Date();
  doc.closeNote = req.body.note || '';
  await doc.save();
  await syncIndents(doc.lines.map((l) => l.indent));
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_CANCELLED', entity: 'PmsPo', entityId: doc._id,
    details: `Cancelled ${doc.number} to ${doc.vendorName}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} cancelled`, data: doc });
});

// DELETE /api/pms/pos/:id — a draft that was never sent.
const deletePo = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (doc.status !== 'draft') throw ApiError.badRequest('Only a draft order can be deleted');
  const indents = doc.lines.map((l) => l.indent);
  await doc.deleteOne();
  await syncIndents(indents);
  await logActivity({
    userId: req.user._id, action: 'PMS_PO_DELETED', entity: 'PmsPo', entityId: doc._id,
    details: `Deleted draft ${doc.number} to ${doc.vendorName}`, ip: req.ip,
  });
  res.json({ success: true, message: 'Draft deleted' });
});

// GET /api/pms/pos/:id/pdf — the order as sent to the vendor.
const poPdf = asyncHandler(async (req, res) => {
  const doc = await PmsPo.findById(req.params.id).populate(PO_REFS);
  if (!doc) throw ApiError.notFound('Purchase order not found');
  if (!['approved', 'received', 'closed'].includes(doc.status)) throw ApiError.badRequest('The order can be printed once it is approved');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${doc.number}.pdf"`);
  renderPoPdf(doc).pipe(res);
});

module.exports = {
  listIndents, lowStock, getIndent, createIndent, updateIndent, approveIndent, rejectIndent, closeIndent,
  indentBoard, deliveryBoard, setLineVendor, planNeed,
  listPos, openPos, getPo, createPo, updatePo, submitPo, quickPo, approvePo, returnPo, closePo, cancelPo, deletePo, poPdf,
};
