const mongoose = require('mongoose');
const { STOCK_LOCATIONS } = require('../config/pms');

/**
 * A paper that takes stock out of the plant for good:
 *
 *  - kind 'wastage'  (WST-0001): spoiled, expired, spilt, damaged — with a reason.
 *  - kind 'sample'   (SMP-0001): given away free, to a named party or a CRM lead.
 *  - kind 'dispatch' (DSP-0001): finished goods sent to a customer, against a
 *    sales order and invoice where there is one.
 *
 * Wastage and sample notes worth more than the limit in the plant settings
 * wait for management (`pending`); the stock moves only when the note is
 * posted. Dispatches post at once.
 */
const pickSchema = new mongoose.Schema(
  {
    lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
    lotNo: { type: String, default: '' },
    expiryDate: { type: Date, default: null },
    qty: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const lineSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  location: { type: String, enum: STOCK_LOCATIONS, required: true },
  // A particular batch when the paper names one; otherwise oldest expiry first.
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
  qty: { type: Number, required: true, min: 0 },
  reason: { type: String, trim: true, default: '' },
  picks: { type: [pickSchema], default: [] },
  value: { type: Number, default: 0 },
});

// A photo of what was written off: the spoiled drum, the burst pouches.
const fileSchema = new mongoose.Schema({
  fileName: { type: String, required: true },
  fileId: { type: String, required: true },
  contentType: { type: String, default: '' },
  size: { type: Number, default: 0 },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  uploadedAt: { type: Date, default: Date.now },
});

const pmsOutSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['wastage', 'sample', 'dispatch'], required: true, index: true },
    date: { type: Date, required: true, index: true },
    lines: { type: [lineSchema], default: [] },
    note: { type: String, trim: true, default: '' },
    value: { type: Number, default: 0 }, // at cost

    // Wastage notes: photos of what was written off.
    files: { type: [fileSchema], default: [] },

    // Samples and dispatches: who the goods went to.
    party: { type: String, trim: true, default: '' },
    // Samples: who carried them out of the plant (a sales executive, a driver).
    takenBy: { type: String, trim: true, default: '' },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null },
    leadRef: { type: String, default: '' },
    // The "samples given" entry this note wrote on the lead, so a reversal can take it off.
    leadSampleId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Dispatches.
    salesOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'SalesOrder', default: null, index: true },
    orderNo: { type: String, trim: true, default: '' },
    invoiceNo: { type: String, trim: true, default: '' },
    vehicleNo: { type: String, trim: true, uppercase: true, default: '' },

    status: { type: String, enum: ['pending', 'posted', 'rejected', 'cancelled', 'reversed'], default: 'pending', index: true },
    // Why it had to wait for management, in words.
    approvalReason: { type: String, default: '' },
    raisedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // approved, rejected or reversed it
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, trim: true, default: '' },
    postedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

pmsOutSchema.index({ kind: 1, status: 1, date: -1 });

module.exports = mongoose.model('PmsOut', pmsOutSchema);
