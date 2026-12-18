const mongoose = require('mongoose');
const Counter = require('./Counter');
const { ITEM_TYPES, HOME_STORE, nameKey } = require('../config/pms');

/**
 * One line of the plant's item list: raw material, packing material, a loose
 * pouch (SFG) or a box of pouches (FG). Unlike StockItem (the read-only Tally
 * mirror) this list is kept in the app; `tallyName` ties an item to its Tally
 * stock item so both systems mean the same thing.
 *
 * Valuation: raw and packing material carry a moving weighted average of what
 * was paid (`avgCost`, updated when goods are accepted into stock). SFG and FG
 * are valued per batch on their lot (PmsLot.unitCost); `avgCost` on those is
 * only the latest batch cost, used when a lot has none.
 */
const pmsItemSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, unique: true },
    type: { type: String, enum: ITEM_TYPES, required: true, index: true },
    unit: { type: String, required: true, trim: true },
    category: { type: String, trim: true, default: '' },
    // Below this quantity in its store the item shows as low and (stage 2) can
    // raise a purchase indent by itself.
    minLevel: { type: Number, default: 0, min: 0 },
    tallyName: { type: String, trim: true, default: '' },

    // Batches are kept only where expiry matters for raw material; SFG and FG
    // always carry their production batch.
    trackExpiry: { type: Boolean, default: false },
    shelfLifeDays: { type: Number, default: 0, min: 0 },

    // SFG: net weight of one pouch, and the empty pouch it is filled into.
    packGrams: { type: Number, default: 0, min: 0 },
    pouchItem: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
    // FG: the small packing recipe — so many loose pouches plus one box.
    madeFrom: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
    unitsPerPack: { type: Number, default: 0, min: 0 },
    boxItem: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
    // FG: anything else one box takes besides the pouches and the carton —
    // tape, a label, a leaflet (raw or packing material, per box).
    packExtras: {
      type: [{ _id: false, item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true }, qty: { type: Number, required: true, min: 0 } }],
      default: [],
    },

    // Raw and packing material: the vendor it is normally bought from. Purchase
    // indents split vendor-wise on this; purchase can pick another one.
    primaryVendor: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsVendor', default: null },

    gstPercent: { type: Number, default: 0, min: 0, max: 100 },
    hsn: { type: String, trim: true, default: '' },
    // What QC looks at when a lot of this item arrives.
    qcChecklist: { type: [String], default: [] },

    avgCost: { type: Number, default: 0, min: 0 },
    lastCost: { type: Number, default: 0, min: 0 },
    // Pouches (SFG) and boxes (FG): what one unit sells for, before GST, set
    // by hand in the item list. Values a stock count at selling price.
    sellingPrice: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

pmsItemSchema.pre('validate', function (next) {
  this.nameKey = nameKey(this.name);
  next();
});

pmsItemSchema.virtual('store').get(function () {
  return HOME_STORE[this.type];
});
pmsItemSchema.set('toJSON', { virtuals: true });
pmsItemSchema.set('toObject', { virtuals: true });

/** RM-0001, PM-0001, SFG-0001, FG-0001 — used when no code is typed. */
pmsItemSchema.statics.nextCode = async function (type) {
  const prefix = type.toUpperCase();
  // Skip numbers somebody already typed by hand.
  for (;;) {
    const seq = await Counter.next(`PMS-ITEM-${prefix}`);
    const code = `${prefix}-${String(seq).padStart(4, '0')}`;
    if (!(await this.exists({ code }))) return code;
  }
};

module.exports = mongoose.model('PmsItem', pmsItemSchema);
