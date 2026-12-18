const mongoose = require('mongoose');
const { nameKey } = require('../config/pms');

/**
 * A supplier the plant buys from. The name normally comes from the Tally
 * vendor list (Vendor, the Sundry Creditors mirror) so a purchase books
 * against the right ledger; the contact details a purchase order needs are
 * kept here because Tally's mirror carries only the name.
 */
const pmsVendorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, unique: true },
    // The Tally ledger this vendor is ('' = not in Tally yet).
    tallyName: { type: String, trim: true, default: '' },
    contactPerson: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true, default: '' },
    gstin: { type: String, trim: true, uppercase: true, default: '' },
    address: { type: String, trim: true, default: '' },
    paymentTerms: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

pmsVendorSchema.pre('validate', function (next) {
  this.nameKey = nameKey(this.name);
  next();
});

module.exports = mongoose.model('PmsVendor', pmsVendorSchema);
