const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const PmsItem = require('../models/PmsItem');
const PmsPo = require('../models/PmsPo');
const PmsGrn = require('../models/PmsGrn');
const { getPagination, buildMeta } = require('../utils/pagination');
const { logActivity } = require('../services/activity.service');
const { searchRegex } = require('../utils/sanitize');
const stock = require('../services/pmsStock.service');
const { syncIndents, refreshPoStatus } = require('../services/pmsPurchase.service');
const { uploadBuffer, deleteFiles, openDownloadStream } = require('../services/fileStore.service');
const { HOME_STORE, locationLabel, hasDesk, canSeeCost, round2, round3, dayToDate, qcResult } = require('../config/pms');

/**
 * Receiving: the goods receipt note and the three things that happen to a
 * delivery — the store takes it in (into QC hold), QC accepts or rejects it,
 * accounts match it to the vendor's bill and book it in Tally.
 */

const EPS = 0.0005;
const DAY = 86400000;

const GRN_REFS = [
  { path: 'lines.item', select: 'code name unit type trackExpiry shelfLifeDays qcChecklist' },
  { path: 'po', select: 'number date status expectedDate lines._id lines.qty lines.receivedQty' },
  { path: 'receivedBy', select: 'name' },
  { path: 'qc.by', select: 'name' },
  { path: 'cancelledBy', select: 'name' },
  { path: 'accounts.bookedBy', select: 'name' },
  { path: 'files.uploadedBy', select: 'name' },
];

const grnMeta = (user) => ({
  canReceive: hasDesk(user, 'stores', 'management'),
  canQc: hasDesk(user, 'qc', 'management'),
  canBook: hasDesk(user, 'accounts', 'management'),
  showCost: canSeeCost(user),
});

/** What the delivery is worth at the order's rates: accepted goods once QC is done. */
function grnMoney(grn) {
  let basic = 0;
  let gst = 0;
  for (const l of grn.lines) {
    const qty = grn.status === 'qc_done' ? l.acceptedQty : l.qty;
    basic += qty * l.rate;
    gst += (qty * l.rate * (l.gstPercent || 0)) / 100;
  }
  return { basic: round2(basic), gst: round2(gst), total: round2(basic + gst) };
}

const presentGrn = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  const showCost = canSeeCost(user);
  const order = new Map((o.po?.lines || []).map((l) => [String(l._id), l]));
  const lines = o.lines.map((l) => {
    const onOrder = order.get(String(l.poLine));
    const line = {
      ...l,
      amount: round2((o.status === 'qc_done' ? l.acceptedQty : l.qty) * l.rate),
      // The order line as it stands now, for the three-way check.
      order: onOrder ? { qty: onOrder.qty, receivedQty: onOrder.receivedQty } : null,
    };
    if (!showCost) {
      delete line.rate;
      delete line.gstPercent;
      delete line.amount;
    }
    return line;
  });
  const out = { ...o, lines, po: o.po ? { _id: o.po._id, number: o.po.number, date: o.po.date, status: o.po.status } : null };
  if (showCost) out.money = grnMoney(o);
  else if (out.accounts) out.accounts = { ...out.accounts, billAmount: undefined };
  return out;
};

/** A receipt as just saved: the order's rates stay with the desks that work with money. */
const savedGrn = (doc, user) => {
  const o = doc.toObject ? doc.toObject() : doc;
  if (canSeeCost(user)) return o;
  return {
    ...o,
    lines: o.lines.map(({ rate, gstPercent, ...l }) => l),
    accounts: o.accounts ? { ...o.accounts, billAmount: undefined } : o.accounts,
  };
};

/**
 * Streams a stored file. A file missing from storage answers 404 instead of
 * an unhandled stream error, which would take the whole server down.
 */
function streamFile(res, next, file, missing) {
  res.setHeader('Content-Type', file.contentType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${String(file.fileName).replace(/["\r\n]/g, '')}"`);
  const stream = openDownloadStream(file.fileId);
  stream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.removeHeader('Content-Disposition');
    res.removeHeader('Content-Type');
    return next(ApiError.notFound(missing));
  });
  return stream.pipe(res);
}

// GET /api/pms/grns?queue=qc|papers|booked&status=&po=&search=&page=&limit=
const listGrns = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination({ ...req.query, limit: req.query.limit || '50' });
  const filter = {};
  const { queue } = req.query;
  if (queue === 'qc') filter.status = 'received';
  else if (queue === 'papers') Object.assign(filter, { status: 'qc_done', 'accounts.status': 'pending' });
  else if (queue === 'booked') Object.assign(filter, { status: 'qc_done', 'accounts.status': 'booked' });
  else if (queue === 'checked') filter.status = 'qc_done';
  else if (['received', 'qc_done', 'cancelled'].includes(req.query.status)) filter.status = req.query.status;
  if (req.query.po) filter.po = req.query.po;
  if (req.query.search) {
    const rx = searchRegex(req.query.search);
    filter.$or = [{ number: rx }, { vendorName: rx }, { poNumber: rx }, { billNo: rx }, { 'accounts.tallyVoucherNo': rx }];
  }
  const [docs, total, waitingQc, toBook] = await Promise.all([
    PmsGrn.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit)
      .populate('lines.item', 'name unit').populate('receivedBy', 'name').lean(),
    PmsGrn.countDocuments(filter),
    PmsGrn.countDocuments({ status: 'received' }),
    PmsGrn.countDocuments({ status: 'qc_done', 'accounts.status': 'pending' }),
  ]);
  const showCost = canSeeCost(req.user);
  res.json({
    success: true,
    data: docs.map((d) => ({
      _id: d._id, number: d.number, date: d.date, vendorName: d.vendorName, poNumber: d.poNumber, po: d.po,
      status: d.status, billNo: d.accounts?.billNo || d.billNo, vehicleNo: d.vehicleNo,
      accounts: { status: d.accounts?.status, tallyVoucherNo: d.accounts?.tallyVoucherNo, bookedAt: d.accounts?.bookedAt, billAmount: showCost ? d.accounts?.billAmount : undefined },
      lines: d.lines.filter((l) => l.item).map((l) => ({ name: l.item.name, unit: l.item.unit, qty: l.qty, acceptedQty: l.acceptedQty, rejectedQty: l.rejectedQty })),
      rejected: d.lines.some((l) => l.rejectedQty > 0),
      fileCount: d.files?.length || 0,
      money: showCost ? grnMoney(d) : undefined,
      receivedBy: d.receivedBy,
      qcAt: d.qc?.at,
    })),
    meta: { ...buildMeta(total, page, limit), ...grnMeta(req.user), waitingQc, toBook },
  });
});

// GET /api/pms/grns/:id
const getGrn = asyncHandler(async (req, res) => {
  const doc = await PmsGrn.findById(req.params.id).populate(GRN_REFS);
  if (!doc) throw ApiError.notFound('GRN not found');
  res.json({ success: true, data: presentGrn(doc, req.user), meta: grnMeta(req.user) });
});

// POST /api/pms/grns — the store takes a delivery in against an approved
// order. The goods wait in QC hold; nothing is in the store yet.
const createGrn = asyncHandler(async (req, res) => {
  const { po: poId, billNo, billDate, vehicleNo, note, lines } = req.body;
  const grn = await stock.postOnce(stock.submitKey(req, 'grn'), async () => {
    const po = await PmsPo.findById(poId);
    if (!po) throw ApiError.notFound('Purchase order not found');
    if (po.status !== 'approved') {
      throw ApiError.badRequest(
        po.status === 'received' ? `Everything on ${po.number} has already been received` : `${po.number} is not an approved, open order — the store receives only against one`
      );
    }
    const items = new Map((await PmsItem.find({ _id: { $in: po.lines.map((l) => l.item) } })).map((i) => [String(i._id), i]));

    // Check every line before a number is taken, so a refused entry leaves no gap.
    const checked = lines.map((l) => {
      const ordered = po.lines.id(l.poLine);
      if (!ordered) throw ApiError.badRequest('A line of this receipt is not on the order — reload and try again');
      const item = items.get(String(ordered.item));
      if (!item) throw ApiError.badRequest('An item on this order no longer exists');
      const mfgDate = dayToDate(l.mfgDate);
      let expiryDate = dayToDate(l.expiryDate);
      if (item.trackExpiry && !expiryDate && mfgDate && item.shelfLifeDays > 0) expiryDate = new Date(mfgDate.getTime() + item.shelfLifeDays * DAY);
      if (item.trackExpiry && !expiryDate) {
        throw ApiError.badRequest(`${item.name}: enter the expiry date printed on the pack (or the date it was made) — its batches are tracked`);
      }
      return { ordered, item, qty: round3(l.qty), lotNo: String(l.lotNo || '').trim(), mfgDate, expiryDate };
    });

    const number = await stock.nextNumber('GRN');
    const grnLines = [];
    for (const c of checked) {
      // A tracked item with no batch number printed on it takes the GRN's own.
      const lotNo = c.lotNo || (c.item.trackExpiry ? number : '');
      const lot = lotNo
        ? await stock.ensureLot({
            item: c.item._id, lotNo, expiryDate: c.expiryDate, mfgDate: c.mfgDate, unitCost: c.ordered.rate,
            sourceType: 'grn', sourceNo: number, vendorName: po.vendorName,
          })
        : null;
      grnLines.push({
        item: c.item._id, poLine: c.ordered._id, orderedQty: c.ordered.qty, qty: c.qty, rate: c.ordered.rate, gstPercent: c.ordered.gstPercent,
        lotNo: lot?.lotNo || '', mfgDate: c.mfgDate, expiryDate: c.expiryDate, lot: lot?._id || null,
      });
    }

    const doc = new PmsGrn({
      number, po: po._id, poNumber: po.number, vendor: po.vendor, vendorName: po.vendorName, date: new Date(),
      billNo, billDate: dayToDate(billDate), vehicleNo, note, lines: grnLines, receivedBy: req.user._id,
    });
    await doc.validate();
    await stock.postMoves(
      grnLines.map((l) => ({ item: l.item, qty: l.qty, from: 'vendor', to: 'qc_hold', lot: l.lot, unitCost: l.rate })),
      { docType: 'grn', docId: doc._id, docNo: number, date: doc.date, user: req.user }
    );
    await doc.save();

    for (const l of grnLines) {
      const ordered = po.lines.id(l.poLine);
      ordered.receivedQty = round3(ordered.receivedQty + l.qty);
    }
    refreshPoStatus(po);
    await po.save();
    return doc;
  });

  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_POSTED', entity: 'PmsGrn', entityId: grn._id,
    details: `Received ${grn.number} from ${grn.vendorName} against ${grn.poNumber} — ${grn.lines.length} line${grn.lines.length === 1 ? '' : 's'} into QC hold`, ip: req.ip,
  });
  res.status(201).json({
    success: true,
    message: `${grn.number} saved — the goods are in QC hold until they are checked`,
    data: savedGrn(grn, req.user),
  });
});

// POST /api/pms/grns/:id/cancel — a receipt entered wrongly, before QC has
// touched it: the goods go back out of QC hold and the order is open again.
const cancelGrn = asyncHandler(async (req, res) => {
  const grn = await stock.withStockLock(async () => {
    const doc = await PmsGrn.findById(req.params.id);
    if (!doc) throw ApiError.notFound('GRN not found');
    if (doc.status !== 'received') throw ApiError.badRequest('Only a receipt that QC has not checked yet can be cancelled');
    await stock.reverseDoc({ docType: 'grn', docId: doc._id, docNo: doc.number, user: req.user, note: req.body.note || '' });
    const po = await PmsPo.findById(doc.po);
    if (po) {
      for (const l of doc.lines) {
        const ordered = po.lines.id(l.poLine);
        if (ordered) ordered.receivedQty = round3(Math.max(0, ordered.receivedQty - l.qty));
      }
      refreshPoStatus(po);
      await po.save();
    }
    doc.status = 'cancelled';
    doc.cancelledBy = req.user._id;
    doc.cancelledAt = new Date();
    doc.cancelNote = req.body.note || '';
    await doc.save();
    return doc;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_CANCELLED', entity: 'PmsGrn', entityId: grn._id,
    details: `Cancelled ${grn.number} (${grn.vendorName})`, ip: req.ip,
  });
  res.json({ success: true, message: `${grn.number} cancelled — the order is open for receiving again`, data: savedGrn(grn, req.user) });
});

// POST /api/pms/grns/:id/qc — accepted goods go into their store at the
// order's rate (and into the item's average cost); rejected goods go back to
// the vendor and are due again on the order.
const qcGrn = asyncHandler(async (req, res) => {
  const { lines, note } = req.body;
  const result = await stock.withStockLock(async () => {
    const doc = await PmsGrn.findById(req.params.id);
    if (!doc) throw ApiError.notFound('GRN not found');
    if (doc.status !== 'received') throw ApiError.badRequest(doc.status === 'qc_done' ? 'This receipt has already been checked' : 'This receipt was cancelled');
    const items = new Map((await PmsItem.find({ _id: { $in: doc.lines.map((l) => l.item) } })).map((i) => [String(i._id), i]));
    const typed = new Map(lines.map((l) => [l.line, l]));

    for (const l of doc.lines) {
      const t = typed.get(String(l._id));
      const item = items.get(String(l.item));
      if (!t) throw ApiError.badRequest(`Say how much of ${item?.name || 'each line'} is accepted`);
      const accepted = round3(t.acceptedQty);
      if (accepted > l.qty + EPS) throw ApiError.badRequest(`${item.name}: ${accepted} ${item.unit} accepted, but only ${l.qty} ${item.unit} was received`);
      l.acceptedQty = Math.min(accepted, l.qty);
      l.rejectedQty = round3(l.qty - l.acceptedQty);
      l.rejectReason = l.rejectedQty > 0 ? String(t.rejectReason || '').trim() : '';
      if (l.rejectedQty > 0 && !l.rejectReason) throw ApiError.badRequest(`${item.name}: say why ${l.rejectedQty} ${item.unit} is rejected`);
      // Every QC check is ticked before anything is accepted; what did not
      // pass is rejected, not let in unticked.
      const { checks, missing } = qcResult(item, t.checks);
      if (l.acceptedQty > 0 && missing.length) {
        throw ApiError.badRequest(`${item.name}: tick every QC check (${missing.join(', ')}) — or reject what did not pass`);
      }
      l.checks = checks;
    }

    // One weighted rate per item joins its average cost, before the goods move in.
    const perItem = new Map();
    for (const l of doc.lines) {
      if (!(l.acceptedQty > 0)) continue;
      const t = perItem.get(String(l.item)) || { qty: 0, value: 0 };
      t.qty += l.acceptedQty;
      t.value += l.acceptedQty * l.rate;
      perItem.set(String(l.item), t);
    }
    for (const [itemId, t] of perItem) {
      if (t.value > 0) await stock.applyReceiptCost(itemId, t.qty, t.value / t.qty);
    }

    const moves = [];
    for (const l of doc.lines) {
      const item = items.get(String(l.item));
      if (l.acceptedQty > 0) moves.push({ item: l.item, qty: l.acceptedQty, from: 'qc_hold', to: HOME_STORE[item.type], lot: l.lot, unitCost: l.rate });
      if (l.rejectedQty > 0) moves.push({ item: l.item, qty: l.rejectedQty, from: 'qc_hold', to: 'vendor_return', lot: l.lot, unitCost: l.rate, reason: l.rejectReason });
    }
    await stock.postMoves(moves, { docType: 'qc', docId: doc._id, docNo: doc.number, user: req.user });

    const acceptedAny = doc.lines.some((l) => l.acceptedQty > 0);
    doc.status = 'qc_done';
    doc.qc = { by: req.user._id, at: new Date(), note: note || '' };
    if (!acceptedAny) {
      // Nothing came into stock, so there is no bill for accounts to book.
      doc.accounts.status = 'booked';
      doc.accounts.note = 'Nothing was accepted — no bill to book';
      doc.accounts.bookedAt = new Date();
    }
    await doc.save();

    // Rejected goods are due again on the order.
    const po = await PmsPo.findById(doc.po);
    if (po) {
      for (const l of doc.lines) {
        const ordered = po.lines.id(l.poLine);
        if (ordered && l.rejectedQty > 0) ordered.receivedQty = round3(Math.max(0, ordered.receivedQty - l.rejectedQty));
      }
      refreshPoStatus(po);
      await po.save();
      await syncIndents(po.lines.map((l) => l.indent));
    }
    const stores = [...new Set(doc.lines.filter((l) => l.acceptedQty > 0).map((l) => locationLabel(HOME_STORE[items.get(String(l.item)).type])))];
    return { doc, stores, rejected: doc.lines.filter((l) => l.rejectedQty > 0).length };
  });

  const { doc, stores, rejected } = result;
  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_QC', entity: 'PmsGrn', entityId: doc._id,
    details: `QC on ${doc.number} (${doc.vendorName}) — ${doc.lines.length - rejected} line${doc.lines.length - rejected === 1 ? '' : 's'} fully accepted, ${rejected} with rejection`, ip: req.ip,
  });
  res.json({
    success: true,
    message: stores.length
      ? `${doc.number} checked — accepted goods are now in ${stores.join(' and ')}${rejected ? '; rejected goods go back to the vendor' : ''}`
      : `${doc.number} checked — everything was rejected and goes back to the vendor`,
    data: savedGrn(doc, req.user),
  });
});

// POST /api/pms/grns/:id/book — accounts have matched order, receipt and bill
// and passed the purchase in Tally; the voucher number ties the two together.
const bookGrn = asyncHandler(async (req, res) => {
  const { billNo, billDate, billAmount, tallyVoucherNo, note } = req.body;
  // Check and book in one queue, so a double click books (and logs) once.
  const doc = await stock.withStockLock(async () => {
    const d = await PmsGrn.findById(req.params.id);
    if (!d) throw ApiError.notFound('GRN not found');
    if (d.status !== 'qc_done') throw ApiError.badRequest('This receipt is booked after QC has checked it');
    if (d.accounts.status === 'booked') throw ApiError.badRequest('This receipt is already booked');
    Object.assign(d.accounts, {
      status: 'booked', billNo, billDate: dayToDate(billDate), billAmount: round2(billAmount), tallyVoucherNo, note: note || '',
      bookedBy: req.user._id, bookedAt: new Date(),
    });
    await d.save();
    return d;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_BOOKED', entity: 'PmsGrn', entityId: doc._id,
    details: `Booked ${doc.number} (${doc.vendorName}) — bill ${billNo}, Tally voucher ${tallyVoucherNo}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} marked as booked in Tally (${tallyVoucherNo})`, data: doc });
});

// POST /api/pms/grns/:id/unbook — booked by mistake: back to the queue.
const unbookGrn = asyncHandler(async (req, res) => {
  const doc = await stock.withStockLock(async () => {
    const d = await PmsGrn.findById(req.params.id);
    if (!d) throw ApiError.notFound('GRN not found');
    if (d.accounts.status !== 'booked' || !d.accounts.tallyVoucherNo) throw ApiError.badRequest('This receipt is not booked');
    d.accounts.status = 'pending';
    d.accounts.bookedBy = undefined;
    d.accounts.bookedAt = null;
    await d.save();
    return d;
  });
  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_UNBOOKED', entity: 'PmsGrn', entityId: doc._id,
    details: `Took ${doc.number} (${doc.vendorName}) back to the queue to be booked — it had Tally voucher ${doc.accounts.tallyVoucherNo}`, ip: req.ip,
  });
  res.json({ success: true, message: `${doc.number} is back in the queue to be booked`, data: doc });
});

// ---------------------------------------------------------------------------
// Bill and challan photos
// ---------------------------------------------------------------------------

// POST /api/pms/grns/:id/files  (multipart, field "files")
const uploadGrnFiles = asyncHandler(async (req, res) => {
  const doc = await PmsGrn.findById(req.params.id);
  if (!doc) throw ApiError.notFound('GRN not found');
  const files = req.files || [];
  if (!files.length) throw ApiError.badRequest('No file was uploaded');
  if (doc.files.length + files.length > 12) throw ApiError.badRequest('A receipt holds at most 12 files');
  for (const f of files) {
    if (!/^image\/|^application\/pdf$/.test(f.mimetype)) throw ApiError.badRequest('Attach a photo or a PDF of the bill');
  }
  for (const f of files) {
    const fileId = await uploadBuffer({
      buffer: f.buffer, filename: f.originalname, contentType: f.mimetype,
      metadata: { grnId: String(doc._id), number: doc.number, docType: 'GRN bill' },
    });
    doc.files.push({ fileName: f.originalname, fileId: String(fileId), contentType: f.mimetype, size: f.size, uploadedBy: req.user._id });
  }
  await doc.save();
  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_FILES_ADDED', entity: 'PmsGrn', entityId: doc._id,
    details: `Attached ${files.length} file${files.length === 1 ? '' : 's'} to ${doc.number}`, ip: req.ip,
  });
  res.status(201).json({ success: true, message: `${files.length} file${files.length === 1 ? '' : 's'} attached to ${doc.number}`, data: doc.files });
});

// GET /api/pms/grns/:id/files/:fileId
const downloadGrnFile = asyncHandler(async (req, res, next) => {
  const doc = await PmsGrn.findById(req.params.id).select('files');
  const file = doc?.files.id(req.params.fileId);
  if (!file) throw ApiError.notFound('File not found');
  return streamFile(res, next, file, 'File not found');
});

// DELETE /api/pms/grns/:id/files/:fileId — while the receipt is not booked.
const deleteGrnFile = asyncHandler(async (req, res) => {
  const doc = await PmsGrn.findById(req.params.id);
  const file = doc?.files.id(req.params.fileId);
  if (!file) throw ApiError.notFound('File not found');
  if (doc.accounts.status === 'booked') throw ApiError.badRequest('This receipt is booked — its papers are kept as they are');
  if (String(file.uploadedBy) !== String(req.user._id) && !hasDesk(req.user, 'management')) {
    throw ApiError.forbidden('Only the person who attached it, or management, can remove a file');
  }
  const { fileId, fileName } = file;
  file.deleteOne();
  await doc.save();
  await deleteFiles([fileId]);
  await logActivity({
    userId: req.user._id, action: 'PMS_GRN_FILE_REMOVED', entity: 'PmsGrn', entityId: doc._id,
    details: `Removed "${fileName}" from ${doc.number}`, ip: req.ip,
  });
  res.json({ success: true, message: 'File removed', data: doc.files });
});

module.exports = {
  listGrns, getGrn, createGrn, cancelGrn, qcGrn, bookGrn, unbookGrn,
  uploadGrnFiles, downloadGrnFile, deleteGrnFile, streamFile,
};
