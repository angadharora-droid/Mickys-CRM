const mongoose = require('mongoose');

/**
 * A packing entry (PCK-0001): loose pouches go into boxes.
 *
 * A box can hold any SFG pouches, mixed (user, 2026-12-10). So an entry is
 * the pouches packed — each product and batch moves from the SFG store to the
 * FG store under the SAME batch number, at its own cost — and the boxes used,
 * by box recipe: each box takes its carton, tape, leaflet… off the floor
 * (then the RM store). That box material is a packing cost of the period; it
 * is not added to the pouches' value.
 *
 * `lines` is the old shape (one FG product = so many pouches of one SFG in a
 * box), kept so entries made before the change still show and reverse.
 */
const pouchSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true }, // the SFG pouch
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', required: true },
  lotNo: { type: String, default: '' },
  qty: { type: Number, required: true, min: 0 },
  unitCost: { type: Number, default: 0 },
  value: { type: Number, default: 0 },
});

const boxSchema = new mongoose.Schema({
  bom: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsBom', required: true }, // the box recipe version used
  name: { type: String, default: '' },
  boxes: { type: Number, required: true, min: 0 },
  spoiled: { type: Number, default: 0 }, // empty cartons torn or wet, thrown away
  // What the boxes took: carton, tape, leaflet…
  materials: {
    type: [{ _id: false, item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem' }, qty: Number, value: Number }],
    default: [],
  },
  value: { type: Number, default: 0 },
});

const lineSchema = new mongoose.Schema({
  fg: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  sfg: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', required: true }, // the SFG batch packed
  lotNo: { type: String, default: '' },
  boxes: { type: Number, required: true, min: 0 },
  unitsPerPack: { type: Number, default: 0 },
  pouches: { type: Number, default: 0 }, // boxes × pouches per box
  boxItem: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
  boxQty: { type: Number, default: 0 }, // empty boxes used, including spoiled ones
  fgLot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
  unitCost: { type: Number, default: 0 }, // cost of one packed box
  value: { type: Number, default: 0 },
});

const pmsPackingSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    date: { type: Date, required: true, index: true },
    pouches: { type: [pouchSchema], default: [] },
    boxes: { type: [boxSchema], default: [] },
    lines: { type: [lineSchema], default: [] }, // entries from before mixed boxes
    note: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['posted', 'reversed'], default: 'posted', index: true },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reversedAt: { type: Date, default: null },
    reverseNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PmsPacking', pmsPackingSchema);
