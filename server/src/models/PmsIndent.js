const mongoose = require('mongoose');

/**
 * An indent: a desk asking for material.
 *
 *  - kind 'purchase' asks the purchase desk to buy (raised by stores from the
 *    plan or when an item runs low, by planning from the monthly plan). It
 *    waits for management's approval (`pending`) and only then reaches
 *    purchase (`open`) — user, 2026-12-15. Management's own indents, and the
 *    ones an approved monthly plan raises, open at once. Its lines fill up as
 *    purchase orders are placed against them (`orderedQty`).
 *  - kind 'material' asks the RM store to issue to the production floor. A
 *    batch's request waits (`pending`) until the store gives the material;
 *    its lines fill up as the store issues (`issuedQty`).
 *
 * An indent is never deleted once somebody has acted on it; it is closed.
 */
const lineSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  qty: { type: Number, required: true, min: 0 },
  // How much of the line is on purchase orders (worked out from the orders).
  orderedQty: { type: Number, default: 0, min: 0 },
  // How much of the line the store has issued (material indents).
  issuedQty: { type: Number, default: 0, min: 0 },
  // Purchase indents: the vendor purchase picked for this line instead of the
  // item's primary vendor (null = the primary vendor).
  vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendor', default: null },
  note: { type: String, trim: true, default: '' },
});

const pmsIndentSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['purchase', 'material'], required: true, index: true },
    neededBy: { type: Date, default: null },
    note: { type: String, trim: true, default: '' },
    lines: { type: [lineSchema], default: [] },
    // pending = waiting for management; open = approved, still something to
    // order or issue; done = all of it is; cancelled = closed before anything
    // was; rejected = management said no.
    status: { type: String, enum: ['pending', 'open', 'done', 'cancelled', 'rejected'], default: 'open', index: true },
    // Purchase indents: what it would cost at the last price paid, and who
    // approved or turned it down.
    estValue: { type: Number, default: 0 },
    approval: {
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      at: { type: Date, default: null },
      note: { type: String, trim: true, default: '' },
    },
    // Where it came from: typed by hand, the low-stock list, the monthly plan.
    source: { type: String, enum: ['manual', 'low_stock', 'plan'], default: 'manual' },
    // Material indents worked out from a recipe: which one, and how many batches.
    bom: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsBom', default: null },
    bomName: { type: String, default: '' },
    batches: { type: Number, default: 0 },
    raisedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Set when somebody closes it by hand (short of its quantities).
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    closedAt: { type: Date, default: null },
    closeNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsIndentSchema.index({ kind: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('PmsIndent', pmsIndentSchema);
