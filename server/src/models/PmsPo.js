const mongoose = require('mongoose');

/**
 * A purchase order to one vendor.
 *
 * draft → (submitted) → pending, when it needs management's approval, or
 * straight to approved when it is inside the limits (Setting.pms.approvals)
 * → received once every line has come in. The store receives only against an
 * approved order. `closed` is an order closed short of its quantities;
 * `cancelled` one that never received anything.
 *
 * Each line keeps the vendor's agreed rate on the order date (`listRate`, 0 =
 * no agreed rate) next to the rate ordered at, so "why did this need
 * approval" can always be answered from the order itself.
 */
const lineSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  qty: { type: Number, required: true, min: 0 },
  rate: { type: Number, required: true, min: 0 }, // per item unit, before GST
  listRate: { type: Number, default: 0, min: 0 },
  gstPercent: { type: Number, default: 0, min: 0, max: 100 },
  // Received less rejected: what has come in against this line so far.
  receivedQty: { type: Number, default: 0, min: 0 },
  // The purchase indent line this order line answers (if any).
  indent: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsIndent', default: null },
  indentLine: { type: mongoose.Schema.Types.ObjectId, default: null },
  note: { type: String, trim: true, default: '' },
});

const pmsPoSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendor', required: true, index: true },
    vendorName: { type: String, required: true },
    date: { type: Date, required: true },
    expectedDate: { type: Date, default: null },
    lines: { type: [lineSchema], default: [] },
    paymentTerms: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },

    status: {
      type: String,
      enum: ['draft', 'pending', 'approved', 'received', 'closed', 'cancelled'],
      default: 'draft',
      index: true,
    },
    approval: {
      // Why it needed approval, as sentences (empty = inside every limit).
      reasons: { type: [String], default: [] },
      approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      approvedAt: { type: Date, default: null },
      returnNote: { type: String, trim: true, default: '' },
    },

    subtotal: { type: Number, default: 0 },
    gstAmount: { type: Number, default: 0 },
    total: { type: Number, default: 0 },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date, default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    closedAt: { type: Date, default: null },
    closeNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsPoSchema.index({ status: 1, date: -1 });
pmsPoSchema.index({ 'lines.indent': 1 });

module.exports = mongoose.model('PmsPo', pmsPoSchema);
