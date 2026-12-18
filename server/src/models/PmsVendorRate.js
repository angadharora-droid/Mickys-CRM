const mongoose = require('mongoose');
const { istDayStart } = require('../utils/istDate');

/**
 * The agreed rate of one item from one vendor, for a span of dates. A rate is
 * never edited once it has been in force: a new rate is a new document and the
 * one before it gets its `validTo`, so the collection is also the rate
 * history. A purchase order picks the rate in force on its date.
 */
const pmsVendorRateSchema = new mongoose.Schema(
  {
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendor', required: true, index: true },
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true, index: true },
    rate: { type: Number, required: true, min: 0 }, // per item unit, before GST
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null }, // null = still in force
    moq: { type: Number, default: 0, min: 0 },
    leadDays: { type: Number, default: 0, min: 0 },
    note: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

pmsVendorRateSchema.index({ item: 1, vendor: 1, validFrom: -1 });

/**
 * Rates in force on a day: started on or before it, not ended before it.
 * Dates are stored as the IST day's own midnight (istDayStart), so the day is
 * judged in IST whatever hour it is.
 */
pmsVendorRateSchema.statics.inForce = function (at = new Date()) {
  const day = istDayStart(at);
  return { validFrom: { $lte: day }, $or: [{ validTo: null }, { validTo: { $gte: day } }] };
};

module.exports = mongoose.model('PmsVendorRate', pmsVendorRateSchema);
