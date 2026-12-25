const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsBom = require('../models/PmsBom');
const PmsIndent = require('../models/PmsIndent');
const PmsIssue = require('../models/PmsIssue');
const PmsMove = require('../models/PmsMove');
const { istDateKey } = require('../utils/istDate');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const stock = require('../services/pmsStock.service');
const floorService = require('../services/pmsFloor.service');
const { hasDesk, canSeeCost, round2, round3, dayToDate } = require('../config/pms');

/**
 * Material between the RM store and the production floor: the floor asks
 * (material indent), the store issues oldest-expiry-first (issue slip), the
 * floor confirms it came, and hands back what it did not use (return slip).
 */

const EPS = 0.0005;
const FLOOR_ITEMS = ['rm', 'pm'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const floorMeta = (user) => ({
  canAsk: hasDesk(user, 'stores', 'management'),
  canReturn: hasDesk(user, 'production', 'stores', 'management'),
  onFloor: hasDesk(user, 'production', 'management'),
  showCost: canSeeCost(user),
});

/** Raw and packing material, in use, once per paper. Returns the items by id. */
async function checkFloorItems(lines, { unique = true } = {}) {
  const items = new Map(
    (await PmsItem.find({ _id: { $in: lines.map((l) => l.item) } }).select('name type unit isActive avgCost')).map((i) => [String(i._id), i])
  );
  const seen = new Set();
  for (const line of lines) {
    const item = items.get(line.item);
    if (!item) throw ApiError.badRequest('An item on this paper no longer exists');
    if (!FLOOR_ITEMS.includes(item.type)) throw ApiError.badRequest(`${item.name} is not raw or packing material — only those are issued to the Day Store`);
    if (unique) {
      const key = `${line.item}|${line.lot || ''}`;
      if (seen.has(key)) throw ApiError.badRequest(`${item.name} is on this paper twice — add the quantities into one line`);
      seen.add(key);
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Material indents
// ---------------------------------------------------------------------------

const MI_REFS = [
  { path: 'lines.item', select: 'code name unit type' },
  { path: 'raisedBy', select: 'name' },
  { path: 'closedBy', select: 'name' },
];

/** Recounts what the store has issued against each line of the indents. */
async function syncMaterialIndents(ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return;
  const slips = await PmsIssue.find({ kind: 'issue', indent: { $in: list }, status: { $ne: 'cancelled' } }).select('lines');
  const issued = new Map();
  for (const slip of slips) {
    for (const l of slip.lines) {
      if (l.indentLine) issued.set(String(l.indentLine), round3((issued.get(String(l.indentLine)) || 0) + l.qty));
    }
  }
  for (const indent of await PmsIndent.find({ _id: { $in: list }, kind: 'material' })) {
    for (const l of indent.lines) l.issuedQty = issued.get(String(l._id)) || 0;
    if (indent.status !== 'cancelled' && !indent.closedAt) {
      indent.status = indent.lines.every((l) => l.issuedQty + EPS >= l.qty) ? 'done' : 'open';
    }
    await indent.save();
  }
}

/** Adds what is still to issue, and what the store and the floor hold, to each line. */
async function presentMaterialIndents(docs) {
  const list = docs.map((d) => (d.toObject ? d.toObject() : d));
  const ids = [...new Set(list.flatMap((d) => d.lines.map((l) => String(l.item?._id || l.item))))];
  const held = ids.length ? await stock.balances({ items: ids, locations: ['rm_store', 'floor'], skipExpired: true }) : [];
  const at = (loc) => {
    const map = new Map();
    for (const b of held) if (b.location === loc) map.set(b.item, round3((map.get(b.item) || 0) + b.qty));
    return map;
  };
  const inStore = at('rm_store');
  const onFloor = at('floor');
  return list.map((d) => ({
    ...d,
    lines: d.lines.map((l) => {
      const id = String(l.item?._id || l.item);
      return { ...l, pendingQty: round3(Math.max(0, l.qty - l.issuedQty)), inStore: inStore.get(id) || 0, onFloor: onFloor.get(id) || 0 };
    }),
  }));
}

// GET /api/pms/material-indents?status=open|done|cancelled|all
const listMaterialIndents = asyncHandler(async (req, res) => {
  const filter = { kind: 'material' };
  const status = req.query.status || 'open';
  if (['open', 'done', 'cancelled'].includes(status)) filter.status = status;
  const [docs, openCount] = await Promise.all([
    PmsIndent.find(filter).sort(status === 'open' ? { neededBy: 1, createdAt: 1 } : { createdAt: -1 }).limit(200).populate(MI_REFS),
    PmsIndent.countDocuments({ kind: 'material', status: 'open' }),
  ]);
  res.json({ success: true, data: await presentMaterialIndents(docs), meta: { ...floorMeta(req.user), open: openCount } });
});

// GET /api/pms/material-indents/:id
const getMaterialIndent = asyncHandler(async (req, res) => {
  const doc = await PmsIndent.findOne({ _id: req.params.id, kind: 'material' }).populate(MI_REFS);
  if (!doc) throw ApiError.notFound('Indent not found');
  const [data] = await presentMaterialIndents([doc]);
  const slips = await PmsIssue.find({ kind: 'issue', indent: doc._id }).sort({ date: -1 }).select('number date status lines.qty').lean();
  res.json({
    success: true,
    data: { ...data, slips: slips.map((s) => ({ _id: s._id, number: s.number, date: s.date, status: s.status, lines: s.lines.length })) },
    meta: floorMeta(req.user),
  });
});

async function recipeOf(bomId) {
  if (!bomId) return null;
  const bom = await PmsBom.findById(bomId).select('name status');
  if (!bom) throw ApiError.badRequest('That recipe no longer exists');
  return bom;
}

// POST /api/pms/material-indents — production says what it needs, and the
// material moves from the RM store to the production floor there and then:
// no approval, no separate issue by the store, no confirming. The store sees
// it as "issued" on its stock table. If the store does not hold enough of an
// item, nothing moves and production is told what is short.
const createMaterialIndent = asyncHandler(async (req, res) => {
  const { neededBy, note, lines, bom: bomId, batches } = req.body;
  const items = await checkFloorItems(lines);
  const bom = await recipeOf(bomId);

  const { doc, slip } = await stock.postOnce(stock.submitKey(req, 'material-indent'), async () => {
    const { indent, issue } = await floorService.issueToFloor({ lines, items, user: req.user, note, bom, batches, neededBy });
    return { doc: await PmsIndent.findById(indent._id), slip: issue };
  });

  await logActivity({
    userId: req.user._id, action: 'PMS_MATERIAL_INDENT_RAISED', entity: 'PmsIndent', entityId: doc._id,
    details: `Material indent ${doc.number} (${slip.number}) — ${plural(doc.lines.length, 'item')} moved to the Day Store${bom ? ` for ${doc.batches} × ${bom.name}` : ''}`, ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: `${doc.number} done — the material is in the Day Store`,
    data: { ...doc.toObject(), slip: { _id: slip._id, number: slip.number } },
  });
});

// ---------------------------------------------------------------------------
// Issue and return slips
// ---------------------------------------------------------------------------

const SLIP_REFS = [
  { path: 'lines.item', select: 'code name unit type' },
  { path: 'indent', select: 'number status bomName batches' },
  { path: 'postedBy', select: 'name' },
  { path: 'receivedBy', select: 'name' },
  { path: 'cancelledBy', select: 'name' },
];

const presentSlip = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  if (canSeeCost(user)) return { ...o, value: round2(o.lines.reduce((s, l) => s + (l.value || 0), 0)) };
  return { ...o, lines: o.lines.map((l) => ({ ...l, value: undefined })) };
};

// GET /api/pms/slips?kind=issue|return&status=posted|received|cancelled&indent=&search=&page=&limit=
const listSlips = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '30' });
  const filter = {};
  if (['issue', 'return'].includes(req.query.kind)) filter.kind = req.query.kind;
  if (['posted', 'received', 'cancelled'].includes(req.query.status)) filter.status = req.query.status;
  if (req.query.indent) filter.indent = req.query.indent;
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ number: rx }, { indentNumber: rx }, { askedBy: rx }];
  }
  const [docs, total] = await Promise.all([
    PmsIssue.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).populate('lines.item', 'name unit').populate('postedBy', 'name').lean(),
    PmsIssue.countDocuments(filter),
  ]);
  res.json({
    success: true,
    data: docs.map((d) => ({
      _id: d._id, number: d.number, kind: d.kind, date: d.date, status: d.status, indentNumber: d.indentNumber, indent: d.indent,
      askedBy: d.askedBy, postedBy: d.postedBy,
      lines: d.lines.filter((l) => l.item).map((l) => ({ name: l.item.name, unit: l.item.unit, qty: l.qty })),
    })),
    meta: { ...buildMeta(total, page, limit), ...floorMeta(req.user) },
  });
});

// GET /api/pms/slips/:id
const getSlip = asyncHandler(async (req, res) => {
  const doc = await PmsIssue.findById(req.params.id).populate(SLIP_REFS);
  if (!doc) throw ApiError.notFound('Slip not found');
  res.json({ success: true, data: presentSlip(doc, req.user), meta: floorMeta(req.user) });
});

// POST /api/pms/returns — the floor hands unused material back to the store.
const createReturn = asyncHandler(async (req, res) => {
  const { note, lines } = req.body;
  const slip = await stock.postOnce(stock.submitKey(req, 'return'), async () => {
    const items = await checkFloorItems(lines);
    const taken = new Map();
    const slipLines = [];
    const moves = [];
    for (const l of lines) {
      const item = items.get(l.item);
      // The return names the batch being handed back (null = material with no batch).
      // An expired batch may go back too: it waits in the store for a wastage note.
      const drawn = await stock.drawLines({ item, location: 'floor', qty: round3(l.qty), to: 'rm_store', lot: l.lot || null, taken, note: l.note, expired: true });
      moves.push(...drawn);
      slipLines.push({ item: item._id, qty: round3(l.qty), picks: stock.picksOf(drawn), value: round2(drawn.reduce((s, d) => s + d.value, 0)), note: l.note });
    }
    const number = await stock.nextNumber('RET');
    // Back in the store at once — nobody has to confirm it.
    const doc = new PmsIssue({
      number, kind: 'return', date: new Date(), note, lines: slipLines, postedBy: req.user._id,
      status: 'received', receivedBy: req.user._id, receivedAt: new Date(),
    });
    await doc.validate();
    await stock.postMoves(moves, { docType: 'return', docId: doc._id, docNo: number, date: doc.date, user: req.user });
    await doc.save();
    return doc;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_RETURN_POSTED', entity: 'PmsIssue', entityId: slip._id,
    details: `Returned ${slip.number} to the RM store — ${plural(slip.lines.length, 'item')}`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `${slip.number} saved — the material is back in the RM store`, data: presentSlip(slip, req.user) });
});

// POST /api/pms/slips/:id/cancel — a slip entered wrongly: the material moves
// back, as long as it has not been used. The person who made it, the desk
// that holds the goods, or management can do it.
const cancelSlip = asyncHandler(async (req, res) => {
  const slip = await stock.withStockLock(async () => {
    const doc = await PmsIssue.findById(req.params.id);
    if (!doc) throw ApiError.notFound('Slip not found');
    if (doc.status === 'cancelled') throw ApiError.badRequest('This slip is already cancelled');
    const management = hasDesk(req.user, 'management');
    const mine = String(doc.postedBy) === String(req.user._id);
    if (!mine && !management && !hasDesk(req.user, doc.kind === 'issue' ? 'stores' : 'production')) {
      throw ApiError.forbidden('Only the desk that made this slip, or management, can cancel it');
    }
    try {
      await stock.reverseDoc({ docType: doc.kind, docId: doc._id, docNo: doc.number, user: req.user, note: req.body.note || '' });
    } catch (err) {
      if (err.statusCode !== 400) throw err;
      throw ApiError.badRequest(
        doc.kind === 'issue'
          ? `Some of this material has already been used in production, so ${doc.number} cannot be cancelled — return what is left with a return slip`
          : `Some of this material has already left the RM store again, so ${doc.number} cannot be cancelled`
      );
    }
    doc.status = 'cancelled';
    doc.cancelledBy = req.user._id;
    doc.cancelledAt = new Date();
    doc.cancelNote = req.body.note || '';
    await doc.save();
    if (doc.indent) {
      await syncMaterialIndents([doc.indent]);
      // A material indent moves its material at once; taking that back cancels the indent.
      await PmsIndent.updateOne({ _id: doc.indent, kind: 'material', 'lines.issuedQty': { $not: { $gt: 0 } } }, { $set: { status: 'cancelled', closedBy: req.user._id, closedAt: new Date(), closeNote: req.body.note || '' } });
    }
    return doc;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_SLIP_CANCELLED', entity: 'PmsIssue', entityId: slip._id,
    details: `Cancelled ${slip.number}`, ip: req.ip,
  });
  res.json({ success: true, message: `${slip.number} cancelled — the stock is back where it was`, data: presentSlip(slip, req.user) });
});

// GET /api/pms/day-store — production's own store: each raw and packing
// material in it, what came in and was used today, the batches it is kept for
// and what no batch needs.
const dayStore = asyncHandler(async (req, res) => {
  const today = istDateKey(new Date());
  const live = { dayKey: today, reversal: false, reversedBy: null };
  const perItem = (match) => PmsMove.aggregate([{ $match: { ...live, ...match } }, { $group: { _id: '$item', qty: { $sum: '$qty' } } }]);
  const [held, kept, cameIn, used] = await Promise.all([
    stock.balances({ locations: ['floor'] }),
    floorService.keptForBatches(),
    perItem({ from: 'rm_store', to: 'floor' }),
    perItem({ from: 'floor', docType: { $in: ['production', 'packing'] } }),
  ]);
  const qtyIn = new Map(cameIn.map((r) => [String(r._id), round3(r.qty)]));
  const qtyUsed = new Map(used.map((r) => [String(r._id), round3(r.qty)]));
  const here = new Map();
  for (const b of held) if (b.qty > EPS) here.set(String(b.item), round3((here.get(String(b.item)) || 0) + b.qty));
  const items = await PmsItem.find({ _id: { $in: [...new Set([...here.keys(), ...qtyIn.keys(), ...qtyUsed.keys()])] }, type: { $in: FLOOR_ITEMS } })
    .select('code name unit type').sort({ name: 1 }).lean();
  res.json({
    success: true,
    data: items.map((item) => {
      const id = String(item._id);
      const qty = here.get(id) || 0;
      const batches = kept.get(id) || [];
      const forBatches = floorService.keptQty(kept, id);
      return {
        item, qty, cameIn: qtyIn.get(id) || 0, used: qtyUsed.get(id) || 0,
        batches, free: round3(Math.max(0, qty - forBatches)), short: round3(Math.max(0, forBatches - qty)),
      };
    }),
    meta: { ...floorMeta(req.user), date: today },
  });
});

module.exports = {
  dayStore,
  listMaterialIndents, getMaterialIndent, createMaterialIndent,
  listSlips, getSlip, createReturn, cancelSlip,
};
