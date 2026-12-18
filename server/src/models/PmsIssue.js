const mongoose = require('mongoose');

/**
 * A slip that moves raw or packing material between the RM store and the
 * production floor.
 *
 *  - kind 'issue'  (ISS-0001): the store hands material to the floor, oldest
 *    expiry first, usually against a material indent.
 *  - kind 'return' (RET-0001): the floor hands back what it did not use.
 *
 * The stock moves the moment the slip is posted. The other side then confirms
 * it got what the slip says (`received`) — a check on the slip, not a second
 * stock entry.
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
  qty: { type: Number, required: true, min: 0 },
  // The batches the quantity was drawn from.
  picks: { type: [pickSchema], default: [] },
  // The material indent line this answers.
  indentLine: { type: mongoose.Schema.Types.ObjectId, default: null },
  value: { type: Number, default: 0 },
  note: { type: String, trim: true, default: '' },
});

const pmsIssueSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['issue', 'return'], required: true, index: true },
    date: { type: Date, required: true },
    indent: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsIndent', default: null, index: true },
    indentNumber: { type: String, default: '' },
    // Who asked for it, when there is no indent behind the slip.
    askedBy: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    lines: { type: [lineSchema], default: [] },
    // posted = stock has moved, waiting for the other side to confirm.
    status: { type: String, enum: ['posted', 'received', 'cancelled'], default: 'posted', index: true },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    receivedAt: { type: Date, default: null },
    // Anything the receiving side found different from the slip.
    receiveNote: { type: String, trim: true, default: '' },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancelledAt: { type: Date, default: null },
    cancelNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsIssueSchema.index({ kind: 1, status: 1, date: -1 });

module.exports = mongoose.model('PmsIssue', pmsIssueSchema);
