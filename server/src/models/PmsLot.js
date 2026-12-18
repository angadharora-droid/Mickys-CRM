const mongoose = require('mongoose');

/**
 * A batch of one item. Every production batch gets a number that follows its
 * pouches through SFG, FG and dispatch (the SFG lot and the FG lot packed from
 * it share the number); raw material gets a lot only where expiry matters.
 * The oldest expiry is issued first.
 */
const pmsLotSchema = new mongoose.Schema(
  {
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true, index: true },
    lotNo: { type: String, required: true, trim: true, uppercase: true },
    mfgDate: { type: Date, default: null },
    expiryDate: { type: Date, default: null, index: true },
    // Cost of one unit of this lot: the purchase rate for raw material, the
    // batch cost per pouch (or per box) for SFG and FG.
    unitCost: { type: Number, default: 0, min: 0 },
    // The paper that created it.
    sourceType: { type: String, default: '' },
    sourceNo: { type: String, default: '' },
    vendorName: { type: String, default: '' },
  },
  { timestamps: true }
);

pmsLotSchema.index({ item: 1, lotNo: 1 }, { unique: true });

module.exports = mongoose.model('PmsLot', pmsLotSchema);
