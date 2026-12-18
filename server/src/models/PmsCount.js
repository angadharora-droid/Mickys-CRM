const mongoose = require('mongoose');
const { ITEM_TYPES } = require('../config/pms');

/**
 * A physical stock count of one place (CNT-0001) — the check that the book
 * and the shelf agree.
 *
 *  counting  the sheet is open; the counter types what is on the shelf. The
 *            sheet never shows what the book says (a blind count).
 *  recount   the count was handed in and some lines were far from the book;
 *            those lines are counted once more before anyone decides.
 *  review    the differences are waiting for management.
 *  posted    management agreed (or the count matched the book): each
 *            difference moved to or from "Count difference".
 *  cancelled given up before posting — nothing moved.
 *  reversed  posted by mistake and taken back.
 *
 * The book figure of a line is read at the moment its count is handed in, so
 * the difference is "what was counted" against "what the book said just
 * then". A line left blank was not counted and is never adjusted.
 */
const COUNT_PLACES = ['rm_store', 'sfg_store', 'fg_store', 'floor'];

const lineSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
  lot: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsLot', default: null },
  lotNo: { type: String, trim: true, uppercase: true, default: '' },
  expiryDate: { type: Date, default: null },
  // Found on the shelf but not on the book when the sheet was made.
  added: { type: Boolean, default: false },

  countQty: { type: Number, default: null, min: 0 }, // null = not counted
  firstQty: { type: Number, default: null }, // the first count, when a recount replaced it
  bookQty: { type: Number, default: null }, // the book when the count was handed in
  diff: { type: Number, default: 0 }, // counted - book
  unitCost: { type: Number, default: 0 },
  value: { type: Number, default: 0 }, // diff at cost
  // Pouches and boxes: the item's selling price when the count was handed in
  // (and again when approved). 0 = none set then; the item's price now is used.
  unitPrice: { type: Number, default: 0 },

  recount: { type: Boolean, default: false }, // waiting to be counted again
  recounted: { type: Boolean, default: false },
  // Stock of this item moved in or out of the place while the sheet was open,
  // so a difference may be a matter of timing.
  moved: { type: Boolean, default: false },
});

const pmsCountSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    location: { type: String, enum: COUNT_PLACES, required: true, index: true },
    date: { type: Date, required: true, index: true },
    // Which item types the sheet covers ([] = everything in the place).
    types: { type: [{ type: String, enum: ITEM_TYPES }], default: [] },
    // A count of a few hand-picked items (the weekly check): only these are on
    // the sheet. [] = not limited to particular items.
    items: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem' }], default: [] },
    note: { type: String, trim: true, default: '' },
    status: {
      type: String, enum: ['counting', 'recount', 'review', 'posted', 'cancelled', 'reversed'], default: 'counting', index: true,
    },
    round: { type: Number, default: 1 },
    lines: { type: [lineSchema], default: [] },

    totals: {
      counted: { type: Number, default: 0 }, // lines with a count
      matched: { type: Number, default: 0 },
      short: { type: Number, default: 0 }, // lines counted under the book
      over: { type: Number, default: 0 },
      lossValue: { type: Number, default: 0 }, // at cost, a positive figure
      gainValue: { type: Number, default: 0 },
      netValue: { type: Number, default: 0 }, // gain - loss
    },

    startedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date, default: null },
    // Why management asked for another count.
    recountNote: { type: String, trim: true, default: '' },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // approved, cancelled or reversed it
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, trim: true, default: '' },
    postedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

pmsCountSchema.index({ status: 1, date: -1 });

module.exports = mongoose.model('PmsCount', pmsCountSchema);
module.exports.COUNT_PLACES = COUNT_PLACES;
