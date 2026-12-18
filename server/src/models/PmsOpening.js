const mongoose = require('mongoose');
const { STORES } = require('../config/pms');

/**
 * Opening stock of one store, from the physical count on the go-live day. It
 * is the only paper that brings stock in from nowhere: posting it moves each
 * line from "Opening stock" into the store at the rate given, which also
 * starts the item's average cost. One document per store per count sheet;
 * several can be posted (a store counted in two sittings).
 */
const pmsOpeningSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true }, // OPN-0001
    store: { type: String, enum: STORES, required: true },
    date: { type: Date, required: true },
    status: { type: String, enum: ['draft', 'posted'], default: 'draft', index: true },
    lines: {
      type: [
        {
          item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
          qty: { type: Number, required: true, min: 0 },
          rate: { type: Number, default: 0, min: 0 },
          lotNo: { type: String, trim: true, uppercase: true, default: '' },
          expiryDate: { type: Date, default: null },
        },
      ],
      default: [],
    },
    note: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    postedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PmsOpening', pmsOpeningSchema);
