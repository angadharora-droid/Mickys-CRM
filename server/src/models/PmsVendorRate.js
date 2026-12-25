const mongoose = require('mongoose');
const { istDayStart } = require('../utils/istDate');

/**
 * The agreed rate of one item from one vendor, from one date to another, both
 * days included (user, 2026-12-25: a rate is set from and to). A new rate is a
 * new document; one it overlaps ends the day before it starts, so the
 * collection is also the rate history. A purchase order picks the rate in
 * force on its date; after the last day there is no agreed rate.
 */
const pmsVendorRateSchema = new mongoose.Schema(
  {
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendor', required: true, index: true },
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true, index: true },
    rate: { type: Number, required: true, min: 0 }, // per item unit, before GST
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null }, // last day; null = set before rates had an end
    // Ended before its own last day by a newer rate: what that day was, and
    // the newer rate, so removing that one gives the days back.
    endedEarly: {
      to: { type: Date, default: null },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendorRate', default: null },
    },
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

/**
 * How many vendor-and-item pairs need a new rate: the last one ends within
 * `ahead` days, or ended in the past month. Older ones are items no longer
 * bought, and are not brought up again.
 */
pmsVendorRateSchema.statics.countEnding = async function (ahead = 7) {
  const day = istDayStart(new Date()).getTime();
  const [row] = await this.aggregate([
    { $sort: { validFrom: 1 } },
    { $group: { _id: { vendor: '$vendor', item: '$item' }, validTo: { $last: '$validTo' } } },
    { $match: { validTo: { $gte: new Date(day - 30 * 86400000), $lte: new Date(day + ahead * 86400000) } } },
    { $count: 'n' },
  ]);
  return row?.n || 0;
};

module.exports = mongoose.model('PmsVendorRate', pmsVendorRateSchema);
