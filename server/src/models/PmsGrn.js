const mongoose = require('mongoose');

/**
 * A goods receipt note: what actually came in against a purchase order, and
 * everything that then happens to that delivery.
 *
 *  1. The store receives it — the goods sit in QC hold (status `received`).
 *  2. QC checks each line — accepted goes into the store at the order rate,
 *     rejected goes back to the vendor (status `qc_done`).
 *  3. Accounts match order, receipt and the vendor's bill and note the Tally
 *     voucher it was booked under (`accounts.status` pending → booked). Taken
 *     off the screens on 2026-12-25 (user); what was noted before is kept.
 *
 * One paper carries all three steps so the three-way check is a look at one
 * document, not a hunt across three.
 */
const lineSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  poLine: { type: mongoose.Schema.Types.ObjectId, required: true },
  orderedQty: { type: Number, default: 0 }, // the order line's quantity, as it stood
  qty: { type: Number, required: true, min: 0 }, // received at the gate
  rate: { type: Number, default: 0, min: 0 }, // the order's rate
  gstPercent: { type: Number, default: 0, min: 0, max: 100 },
  lotNo: { type: String, trim: true, uppercase: true, default: '' },
  mfgDate: { type: Date, default: null },
  expiryDate: { type: Date, default: null },
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },

  // QC
  acceptedQty: { type: Number, default: 0, min: 0 },
  rejectedQty: { type: Number, default: 0, min: 0 },
  rejectReason: { type: String, trim: true, default: '' },
  checks: { type: [{ label: String, ok: Boolean, _id: false }], default: [] },
});

const fileSchema = new mongoose.Schema({
  fileName: { type: String, required: true },
  fileId: { type: String, required: true },
  contentType: { type: String, default: '' },
  size: { type: Number, default: 0 },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  uploadedAt: { type: Date, default: Date.now },
});

const pmsGrnSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    po: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsPo', required: true, index: true },
    poNumber: { type: String, required: true },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendor', required: true, index: true },
    vendorName: { type: String, required: true },
    date: { type: Date, required: true },
    // As written on the vendor's challan or bill at the gate.
    billNo: { type: String, trim: true, default: '' },
    billDate: { type: Date, default: null },
    vehicleNo: { type: String, trim: true, uppercase: true, default: '' },
    note: { type: String, trim: true, default: '' },
    lines: { type: [lineSchema], default: [] },
    // Photos of the bill / challan.
    files: { type: [fileSchema], default: [] },

    status: { type: String, enum: ['received', 'qc_done', 'cancelled'], default: 'received', index: true },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    qc: {
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      at: { type: Date, default: null },
      note: { type: String, trim: true, default: '' },
    },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancelledAt: { type: Date, default: null },
    cancelNote: { type: String, trim: true, default: '' },

    accounts: {
      status: { type: String, enum: ['pending', 'booked'], default: 'pending', index: true },
      billNo: { type: String, trim: true, default: '' },
      billDate: { type: Date, default: null },
      billAmount: { type: Number, default: 0, min: 0 },
      tallyVoucherNo: { type: String, trim: true, default: '' },
      note: { type: String, trim: true, default: '' },
      bookedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      bookedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

pmsGrnSchema.index({ status: 1, date: -1 });

module.exports = mongoose.model('PmsGrn', pmsGrnSchema);
