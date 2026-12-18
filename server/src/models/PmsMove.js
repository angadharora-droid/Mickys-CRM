const mongoose = require('mongoose');
const { LOCATION_KEYS, DOC_TYPES } = require('../config/pms');

/**
 * The stock ledger: one line per quantity of one item moving from one place
 * to another, written by a paper (GRN, issue slip, production form…). Stock is
 * never stored anywhere else — the stock of a place is the sum of what moved
 * in less what moved out (services/pmsStock.service.js).
 *
 * Lines are never edited or deleted. A mistake is corrected by a reversal:
 * the same quantity moved back, marked `reversal` and pointing at the line it
 * undoes, so the trail stays.
 */
const pmsMoveSchema = new mongoose.Schema(
  {
    date: { type: Date, required: true, index: true },
    dayKey: { type: String, required: true, index: true }, // IST 'YYYY-MM-DD'
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true, index: true },
    itemName: { type: String, required: true },
    unit: { type: String, default: '' },
    qty: { type: Number, required: true, min: 0 },
    from: { type: String, enum: LOCATION_KEYS, required: true },
    to: { type: String, enum: LOCATION_KEYS, required: true },
    lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
    lotNo: { type: String, default: '' },
    // What one unit was worth when it moved; costing reads these.
    unitCost: { type: Number, default: 0 },
    value: { type: Number, default: 0 },

    docType: { type: String, enum: DOC_TYPES, required: true },
    docId: { type: mongoose.Schema.Types.ObjectId, required: true },
    docNo: { type: String, required: true },
    note: { type: String, default: '' },
    // Free tag a paper can put on a line (e.g. the wastage reason).
    reason: { type: String, default: '' },

    reversal: { type: Boolean, default: false },
    reversalOf: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsMove', default: null },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsMove', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

pmsMoveSchema.index({ item: 1, to: 1 });
pmsMoveSchema.index({ item: 1, from: 1 });
pmsMoveSchema.index({ docType: 1, docId: 1 });
pmsMoveSchema.index({ date: -1, _id: -1 });

module.exports = mongoose.model('PmsMove', pmsMoveSchema);
