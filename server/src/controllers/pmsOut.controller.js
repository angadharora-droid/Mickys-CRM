const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsOut = require('../models/PmsOut');
const Lead = require('../models/Lead');
const SalesOrder = require('../models/SalesOrder');
const Setting = require('../models/Setting');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const stock = require('../services/pmsStock.service');
const dayClose = require('../services/pmsDayClose.service');
const { uploadBuffer, deleteFiles } = require('../services/fileStore.service');
const { streamFile } = require('./pmsReceiving.controller');
const { markLive } = require('../services/leadScore.service');
const { hasDesk, canSeeCost, round2, round3, nameKey, dayToDate } = require('../config/pms');

/**
 * Stock that leaves the plant for good: wastage notes, free-sample notes and
 * dispatches to customers. One paper, three kinds (models/PmsOut.js).
 */

const KINDS = {
  wastage: { prefix: 'WST', docType: 'wastage', to: 'wastage', label: 'Wastage note', limit: 'wastageAbove', desks: ['stores', 'production', 'qc', 'management'] },
  sample: { prefix: 'SMP', docType: 'sample', to: 'samples', label: 'Free sample note', limit: 'sampleAbove', desks: ['stores', 'production', 'qc', 'management'] },
  dispatch: { prefix: 'DSP', docType: 'dispatch', to: 'customer', label: 'Dispatch', limit: null, desks: ['stores', 'management'] },
};
const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (list, fn) => list.reduce((s, x) => s + (Number(fn(x)) || 0), 0);

const OUT_REFS = [
  { path: 'lines.item', select: 'code name unit type' },
  { path: 'lines.lot', select: 'lotNo expiryDate' },
  { path: 'raisedBy', select: 'name' },
  { path: 'decidedBy', select: 'name' },
  { path: 'lead', select: 'refNumber businessName city' },
  { path: 'salesOrder', select: 'number customerName status' },
  { path: 'files.uploadedBy', select: 'name' },
];

const outMeta = (user) => ({
  canRaise: hasDesk(user, 'stores', 'production', 'qc', 'management'),
  canDispatch: hasDesk(user, 'stores', 'management'),
  canApprove: hasDesk(user, 'management'),
  showCost: canSeeCost(user),
});

const presentOut = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  if (canSeeCost(user)) return o;
  return {
    ...o,
    value: undefined,
    approvalReason: o.approvalReason ? 'Above the limit — waits for management' : '',
    lines: o.lines.map((l) => ({ ...l, value: undefined })),
  };
};

/**
 * Draws every line of a paper from where it says the stock is. Used twice:
 * to value a note when it is raised (and prove the stock is there), and
 * again for the moves when it is posted.
 */
async function drawOut(doc, to) {
  const items = new Map((await PmsItem.find({ _id: { $in: doc.lines.map((l) => l.item) } })).map((i) => [String(i._id), i]));
  const taken = new Map();
  const moves = [];
  for (const l of doc.lines) {
    const item = items.get(String(l.item?._id || l.item));
    if (!item) throw ApiError.badRequest('An item on this paper no longer exists');
    // Only a wastage note may take an expired batch; samples and dispatches never send one out.
    const drawn = await stock.drawLines({
      item, location: l.location, qty: l.qty, to, lot: l.lot ? l.lot._id || l.lot : undefined, taken, reason: l.reason, expired: doc.kind === 'wastage',
    });
    l.picks = stock.picksOf(drawn);
    l.value = round2(sum(drawn, (d) => d.value));
    moves.push(...drawn);
  }
  return { moves, value: round2(sum(doc.lines, (l) => l.value)), items };
}

/** "Makhani Gravy 1 kg × 4 pouch (MG-0003)" — what a sample note gave, for the lead. */
function productsLine(doc, items) {
  return doc.lines
    .map((l) => {
      const item = items.get(String(l.item?._id || l.item));
      const lots = [...new Set(l.picks.map((p) => p.lotNo).filter(Boolean))].join(', ');
      return `${item?.name || 'Item'} × ${l.qty} ${item?.unit || ''}${lots ? ` (${lots})` : ''}`.trim();
    })
    .join('; ');
}

/** Moves the stock of a paper and marks it posted. Call inside the stock lock. */
async function postOut(doc, user) {
  const kind = KINDS[doc.kind];
  const { moves, value, items } = await drawOut(doc, kind.to);
  doc.value = value;
  doc.status = 'posted';
  doc.postedAt = new Date();
  await doc.validate();
  await stock.postMoves(moves, { docType: kind.docType, docId: doc._id, docNo: doc.number, user });

  // A sample given to a CRM lead shows on the lead as "samples given".
  if (doc.kind === 'sample' && doc.lead && !doc.leadSampleId) {
    try {
      const lead = await Lead.findById(doc.lead);
      if (lead) {
        lead.samples.push({
          givenOn: doc.date, products: productsLine(doc, items).slice(0, 500),
          note: `From the plant — sample note ${doc.number}${doc.takenBy ? `, taken by ${doc.takenBy}` : ''}`, createdBy: user._id,
        });
        doc.leadSampleId = lead.samples[lead.samples.length - 1]._id;
        markLive(lead, user, 'Samples given');
        lead.modifiedBy = user._id;
        await lead.save();
      }
    } catch (err) {
      // The stock paper stands even if the lead could not be written.
      doc.leadSampleId = null;
    }
  }
  await doc.save();
  return doc;
}

// GET /api/pms/outs?kind=wastage|sample|dispatch&status=pending|posted|closed&search=&page=&limit=
const listOuts = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '30' });
  const filter = {};
  const kinds = String(req.query.kind || '').split(',').filter((k) => KINDS[k]);
  if (kinds.length) filter.kind = { $in: kinds };
  const { status } = req.query;
  if (status === 'pending' || status === 'posted') filter.status = status;
  else if (status === 'closed') filter.status = { $in: ['rejected', 'cancelled', 'reversed'] };
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ number: rx }, { party: rx }, { orderNo: rx }, { invoiceNo: rx }, { leadRef: rx }];
  }
  const scope = kinds.length ? { kind: { $in: kinds } } : {};
  const [docs, total, pending] = await Promise.all([
    PmsOut.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).populate('lines.item', 'name unit').populate('raisedBy', 'name').lean(),
    PmsOut.countDocuments(filter),
    PmsOut.countDocuments({ ...scope, status: 'pending' }),
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: docs.map((d) => ({
      _id: d._id, number: d.number, kind: d.kind, date: d.date, status: d.status, party: d.party, leadRef: d.leadRef,
      orderNo: d.orderNo, invoiceNo: d.invoiceNo, raisedBy: d.raisedBy, takenBy: d.takenBy || '',
      photos: (d.files || []).length,
      value: showCost ? d.value : undefined,
      lines: d.lines.filter((l) => l.item).map((l) => ({ name: l.item.name, unit: l.item.unit, qty: l.qty, reason: l.reason })),
    })),
    meta: { ...buildMeta(total, page, limit), ...outMeta(req.user), pending },
  });
});

// GET /api/pms/outs/:id
const getOut = asyncHandler(async (req, res) => {
  const doc = await PmsOut.findById(req.params.id).populate(OUT_REFS);
  if (!doc) throw ApiError.notFound('Paper not found');
  res.json({ success: true, data: presentOut(doc, req.user), meta: outMeta(req.user) });
});

// POST /api/pms/outs — raise a wastage note, a free-sample note or a dispatch.
const createOut = asyncHandler(async (req, res) => {
  const b = req.body;
  const kind = KINDS[b.kind];
  if (!hasDesk(req.user, ...kind.desks)) throw ApiError.forbidden(`Your desk does not raise a ${kind.label.toLowerCase()}`);
  if (b.kind === 'wastage' && b.lines.some((l) => !l.reason)) throw ApiError.badRequest('Say why each item is being written off');
  if (b.kind === 'sample' && !b.party && !b.lead) throw ApiError.badRequest('Say who the samples are for');
  if (b.kind === 'sample' && !b.takenBy) throw ApiError.badRequest('Say who took the samples');
  await dayClose.assertDayOpen(b.date);
  const setting = await Setting.getGlobal();

  const result = await stock.postOnce(stock.submitKey(req, 'out'), async () => {
    const items = new Map((await PmsItem.find({ _id: { $in: b.lines.map((l) => l.item) } }).select('name type')).map((i) => [String(i._id), i]));
    for (const l of b.lines) {
      const item = items.get(l.item);
      if (!item) throw ApiError.badRequest('An item on this paper no longer exists');
      if (b.kind === 'dispatch' && !['fg', 'sfg'].includes(item.type)) throw ApiError.badRequest(`${item.name} is not a finished product — only pouches and boxes are dispatched`);
      // Pouches are packed into boxes first, so everything leaves from the FG store.
      if (b.kind === 'dispatch' && l.location !== 'fg_store') throw ApiError.badRequest(`${item.name} is dispatched from the FG Store — pack the pouches into boxes first`);
    }

    let lead = null;
    if (b.kind === 'sample' && b.lead) {
      lead = await Lead.findById(b.lead).select('refNumber businessName');
      if (!lead) throw ApiError.badRequest('That lead no longer exists');
    }
    let order = null;
    if (b.kind === 'dispatch' && b.salesOrder) {
      order = await SalesOrder.findById(b.salesOrder).select('number customerName invoices.voucherNumber');
      if (!order) throw ApiError.badRequest('That sales order no longer exists');
    }
    if (b.kind === 'dispatch' && !order && !b.party) throw ApiError.badRequest('Say which customer the goods are going to');

    const doc = new PmsOut({
      number: 'pending', kind: b.kind, date: dayToDate(b.date), note: b.note,
      lines: b.lines.map((l) => ({ item: l.item, location: l.location, lot: l.lot || null, qty: round3(l.qty), reason: l.reason })),
      party: order?.customerName || lead?.businessName || b.party,
      takenBy: b.kind === 'sample' ? b.takenBy : '',
      lead: lead?._id || null, leadRef: lead?.refNumber || '',
      salesOrder: order?._id || null, orderNo: order?.number || b.orderNo,
      invoiceNo: b.invoiceNo || order?.invoices?.map((i) => i.voucherNumber).filter(Boolean).join(', ') || '',
      vehicleNo: b.vehicleNo,
      raisedBy: req.user._id,
    });
    // Valued (and the stock proved to be there) before a number is taken.
    const { value } = await drawOut(doc, kind.to);
    doc.value = value;
    doc.number = await stock.nextNumber(kind.prefix);

    const limit = kind.limit ? setting.pms.approvals[kind.limit] || 0 : null;
    const waits = limit !== null && value > limit && !hasDesk(req.user, 'management');
    if (waits) {
      doc.status = 'pending';
      doc.approvalReason = `Worth ${rupees(value)} at cost — above the ${rupees(limit)} limit for a ${kind.label.toLowerCase()}`;
      for (const l of doc.lines) l.picks = [];
      await doc.save();
      return { doc, waits };
    }
    if (limit !== null && value > limit) {
      doc.decidedBy = req.user._id;
      doc.decidedAt = new Date();
    }
    await postOut(doc, req.user);
    return { doc, waits };
  });

  const { doc, waits } = result;
  await logActivity({
    userId: req.user._id, action: `PMS_${doc.kind.toUpperCase()}_${waits ? 'RAISED' : 'POSTED'}`, entity: 'PmsOut', entityId: doc._id,
    details: `${kind.label} ${doc.number} — ${plural(doc.lines.length, 'item')}${doc.party ? ` for ${doc.party}` : ''}${waits ? ' (waiting for approval)' : ''}`, ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: waits
      ? `${doc.number} saved — it is above the limit, so the stock moves once management approves it`
      : doc.kind === 'dispatch'
        ? `${doc.number} saved — the goods are out of the store`
        : doc.kind === 'sample'
          ? `${doc.number} posted — the samples are out of stock`
          : `${doc.number} posted — the stock is written off`,
    data: presentOut(doc, req.user),
  });
});

// POST /api/pms/outs/:id/approve — management agrees; the stock moves now.
const approveOut = asyncHandler(async (req, res) => {
  const doc = await stock.withStockLock(async () => {
    const out = await PmsOut.findById(req.params.id);
    if (!out) throw ApiError.notFound('Paper not found');
    if (out.status !== 'pending') throw ApiError.badRequest('This note is not waiting for approval');
    out.decidedBy = req.user._id;
    out.decidedAt = new Date();
    out.decisionNote = req.body.note || '';
    return postOut(out, req.user);
  });
  await logActivity({
    userId: req.user._id, action: `PMS_${doc.kind.toUpperCase()}_APPROVED`, entity: 'PmsOut', entityId: doc._id,
    details: `Approved ${doc.number} (${rupees(doc.value)})`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} approved — ${doc.kind === 'sample' ? 'the samples are out of stock' : 'the stock is written off'}`, data: presentOut(doc, req.user) });
});

// POST /api/pms/outs/:id/reject — management says no; nothing moves.
const rejectOut = asyncHandler(async (req, res) => {
  const doc = await PmsOut.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Paper not found');
  if (doc.status !== 'pending') throw ApiError.badRequest('This note is not waiting for approval');
  if (!req.body.note) throw ApiError.badRequest('Say why, so the person who raised it knows what to do');
  doc.status = 'rejected';
  doc.decidedBy = req.user._id;
  doc.decidedAt = new Date();
  doc.decisionNote = req.body.note;
  await doc.save();
  await logActivity({
    userId: req.user._id, action: `PMS_${doc.kind.toUpperCase()}_REJECTED`, entity: 'PmsOut', entityId: doc._id,
    details: `Did not approve ${doc.number} — ${doc.decisionNote}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} rejected — no stock has moved`, data: doc });
});

// POST /api/pms/outs/:id/cancel — the person who raised it takes it back
// before management has decided.
const cancelOut = asyncHandler(async (req, res) => {
  const doc = await PmsOut.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Paper not found');
  if (doc.status !== 'pending') throw ApiError.badRequest('Only a note that is still waiting can be taken back');
  if (String(doc.raisedBy) !== String(req.user._id) && !hasDesk(req.user, 'management')) {
    throw ApiError.forbidden('Only the person who raised it can take a note back');
  }
  doc.status = 'cancelled';
  doc.decisionNote = req.body.note || '';
  await doc.save();
  await logActivity({
    userId: req.user._id, action: `PMS_${doc.kind.toUpperCase()}_CANCELLED`, entity: 'PmsOut', entityId: doc._id,
    details: `Took back ${doc.number} before it was decided${doc.decisionNote ? ` — ${doc.decisionNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} cancelled`, data: presentOut(doc, req.user) });
});

// POST /api/pms/outs/:id/reverse — a posted paper made by mistake: the stock
// comes back to where it was taken from.
const reverseOut = asyncHandler(async (req, res) => {
  const doc = await stock.withStockLock(async () => {
    const out = await PmsOut.findById(req.params.id);
    if (!out) throw ApiError.notFound('Paper not found');
    if (out.status !== 'posted') throw ApiError.badRequest('Only a posted paper can be reversed');
    const kind = KINDS[out.kind];
    // The store can undo its own dispatch the same day; everything else is management's.
    const ownDispatch = out.kind === 'dispatch' && String(out.raisedBy) === String(req.user._id) && Date.now() - out.postedAt.getTime() < 86400000;
    if (!ownDispatch && !hasDesk(req.user, 'management')) throw ApiError.forbidden('Only management can reverse this paper');
    await stock.reverseDoc({ docType: kind.docType, docId: out._id, docNo: out.number, user: req.user, note: req.body.note || '' });
    if (out.lead && out.leadSampleId) {
      await Lead.updateOne({ _id: out.lead }, { $pull: { samples: { _id: out.leadSampleId } } });
      out.leadSampleId = null;
    }
    out.status = 'reversed';
    out.decidedBy = req.user._id;
    out.decidedAt = new Date();
    out.decisionNote = req.body.note || '';
    await out.save();
    return out;
  });
  await logActivity({
    userId: req.user._id, action: `PMS_${doc.kind.toUpperCase()}_REVERSED`, entity: 'PmsOut', entityId: doc._id,
    details: `Reversed ${doc.number}${doc.decisionNote ? ` — ${doc.decisionNote}` : ''}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} reversed — the stock is back in the store`, data: presentOut(doc, req.user) });
});

// ---------------------------------------------------------------------------
// Photos on a wastage note
// ---------------------------------------------------------------------------

const MAX_PHOTOS = 6;

// POST /api/pms/outs/:id/files  (multipart, field "files")
const uploadOutFiles = asyncHandler(async (req, res) => {
  const doc = await PmsOut.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Paper not found');
  if (doc.kind !== 'wastage') throw ApiError.badRequest('Photos go on wastage notes');
  if (!['pending', 'posted'].includes(doc.status)) throw ApiError.badRequest(`${doc.number} is closed — nothing more can be attached to it`);
  const files = req.files || [];
  if (!files.length) throw ApiError.badRequest('No photo was uploaded');
  if (doc.files.length + files.length > MAX_PHOTOS) throw ApiError.badRequest(`A wastage note holds at most ${MAX_PHOTOS} photos`);
  for (const f of files) {
    if (!/^image\//.test(f.mimetype)) throw ApiError.badRequest('Attach a photo of what is being written off');
  }
  for (const f of files) {
    const fileId = await uploadBuffer({
      buffer: f.buffer, filename: f.originalname, contentType: f.mimetype,
      metadata: { outId: String(doc._id), number: doc.number, docType: 'Wastage photo' },
    });
    doc.files.push({ fileName: f.originalname, fileId: String(fileId), contentType: f.mimetype, size: f.size, uploadedBy: req.user._id });
  }
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_OUT_PHOTOS_ADDED', entity: 'PmsOut', entityId: doc._id,
    details: `Attached ${plural(files.length, 'photo')} to ${doc.number}`, ip: req.ip,
  });
  await doc.populate('files.uploadedBy', 'name');
  res.status(201).json({ success: true, message: `${plural(files.length, 'photo')} attached to ${doc.number}`, data: doc.files });
});

// GET /api/pms/outs/:id/files/:fileId
const downloadOutFile = asyncHandler(async (req, res, next) => {
  const doc = await PmsOut.findById(req.params.id).select('files');
  const file = doc?.files.id(req.params.fileId);
  if (!file) throw ApiError.notFound('Photo not found');
  return streamFile(res, next, file, 'Photo not found');
});

// DELETE /api/pms/outs/:id/files/:fileId — while the note is still waiting;
// once it is decided the photos are part of the record.
const deleteOutFile = asyncHandler(async (req, res) => {
  const doc = await PmsOut.findById(req.params.id);
  const file = doc?.files.id(req.params.fileId);
  if (!file) throw ApiError.notFound('Photo not found');
  if (doc.status !== 'pending' && !hasDesk(req.user, 'management')) throw ApiError.badRequest('This note is decided — its photos are kept as they are');
  if (String(file.uploadedBy) !== String(req.user._id) && !hasDesk(req.user, 'management')) {
    throw ApiError.forbidden('Only the person who attached it, or management, can remove a photo');
  }
  const { fileId, fileName } = file;
  file.deleteOne();
  await doc.save();
  await deleteFiles([fileId]);
  await logActivity({
    userId: req.user._id, action: 'PMS_OUT_PHOTO_REMOVED', entity: 'PmsOut', entityId: doc._id,
    details: `Removed photo "${fileName}" from ${doc.number}`, ip: req.ip,
  });
  await doc.populate('files.uploadedBy', 'name');
  res.json({ success: true, message: 'Photo removed', data: doc.files });
});

// GET /api/pms/outs/leads?search= — the few lead details a sample note needs.
const sampleLeads = asyncHandler(async (req, res) => {
  const search = String(req.query.search || '').trim();
  if (search.length < 2) return res.json({ success: true, data: [] });
  const rx = searchRegex(search);
  const leads = await Lead.find({ $or: [{ businessName: rx }, { refNumber: rx }] }).sort({ updatedAt: -1 }).limit(12).select('refNumber businessName city').lean();
  return res.json({ success: true, data: leads });
});

/**
 * CRM orders waiting for the FG store: invoiced, or dispatched in the last
 * fortnight, with something still to send. An order can go in parts: each
 * line shows what was ordered, what the plant has sent against it and what is
 * left, and the order stays on the list until every line is sent. Lines are
 * matched to a plant item by its Tally name, else its own name; a line that
 * matches nothing cannot be tracked, so it does not hold the order back.
 */
async function ordersToSend() {
  const orders = await SalesOrder.find({
    $or: [{ status: 'invoiced' }, { status: 'dispatched', dispatchedAt: { $gte: new Date(Date.now() - 14 * 86400000) } }],
  }).sort({ invoicedAt: 1 }).limit(150).select('number customerName status invoicedAt items.name items.nameKey items.tallyItem items.qty items.packSize invoices.voucherNumber').lean();
  if (!orders.length) return [];

  const [products, outs] = await Promise.all([
    PmsItem.find({ type: { $in: ['fg', 'sfg'] }, isActive: true }).select('name unit type tallyName').lean(),
    PmsOut.find({ kind: 'dispatch', status: 'posted', salesOrder: { $in: orders.map((o) => o._id) } })
      .select('salesOrder number date lines.item lines.qty').sort({ date: 1 }).lean(),
  ]);
  const byKey = new Map();
  for (const p of products) {
    if (p.tallyName) byKey.set(nameKey(p.tallyName), p);
    if (!byKey.has(nameKey(p.name))) byKey.set(nameKey(p.name), p);
  }
  // What the plant has sent against each order, item by item.
  const sentOf = new Map();
  for (const d of outs) {
    const key = String(d.salesOrder);
    if (!sentOf.has(key)) sentOf.set(key, { papers: [], items: new Map() });
    const s = sentOf.get(key);
    s.papers.push(d.number);
    for (const l of d.lines) s.items.set(String(l.item), (s.items.get(String(l.item)) || 0) + l.qty);
  }

  const result = [];
  for (const o of orders) {
    const sent = sentOf.get(String(o._id)) || { papers: [], items: new Map() };
    const pool = new Map(sent.items);
    const lines = (o.items || []).map((it) => {
      const p = byKey.get(it.nameKey) || byKey.get(nameKey(it.tallyItem)) || byKey.get(nameKey(it.name));
      // Two lines of one item share what was sent, first line first.
      const went = p ? Math.min(it.qty, pool.get(String(p._id)) || 0) : 0;
      if (p) pool.set(String(p._id), round3((pool.get(String(p._id)) || 0) - went));
      return {
        name: it.name, qty: it.qty, packSize: it.packSize,
        item: p ? { _id: p._id, name: p.name, unit: p.unit, type: p.type } : null,
        sent: round3(went), left: p ? round3(Math.max(0, it.qty - went)) : it.qty,
      };
    });
    const matched = lines.filter((l) => l.item);
    const done = sent.papers.length > 0 && matched.every((l) => l.left <= 0);
    if (done) continue;
    result.push({ ...o, lines, dispatches: sent.papers });
    if (result.length >= 60) break;
  }
  return result;
}

// GET /api/pms/outs/orders — sales orders the FG store can dispatch against
// (only when the link to the CRM is switched on in the plant settings).
const dispatchOrders = asyncHandler(async (req, res) => {
  const setting = await Setting.getGlobal();
  if (!setting.pms.dispatchLink) return res.json({ success: true, data: [], meta: { linked: false } });
  const orders = await ordersToSend();
  return res.json({
    success: true,
    data: orders.map((o) => ({
      _id: o._id, number: o.number, customerName: o.customerName, status: o.status, invoicedAt: o.invoicedAt,
      invoiceNo: (o.invoices || []).map((i) => i.voucherNumber).filter(Boolean).join(', '),
      lines: o.lines,
      // Earlier plant dispatches against this order (part sent).
      dispatches: o.dispatches,
    })),
    meta: { linked: true },
  });
});

module.exports = {
  listOuts, getOut, createOut, approveOut, rejectOut, cancelOut, reverseOut, sampleLeads, dispatchOrders, ordersToSend,
  uploadOutFiles, downloadOutFile, deleteOutFile,
};
