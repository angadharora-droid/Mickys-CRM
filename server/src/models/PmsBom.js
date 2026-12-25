const mongoose = require('mongoose');

const STATUSES = ['draft', 'pending', 'active', 'archived'];

/**
 * A recipe (bill of material). Every recipe is tagged with what it makes:
 *
 *  - 'sfg': a cooked product — the raw material for a given number of kilos,
 *    and the pouch sizes (SKUs, SFG items) it is filled into. An ingredient
 *    can itself be made here: pouches of another SFG, or a raw material
 *    another recipe cooks and keeps loose (an output that is an RM item).
 *  - 'fg':  one box of a finished product (an FG item) — how many pouches of
 *    one SFG go in, plus any raw or packing material (carton, leaflet, tape),
 *    all per one box. Packing and the plan follow it once it is approved.
 *
 * A recipe is never changed in place once it is in use. Revising it makes a
 * new version (same `rootId`, next `version`) that waits for approval; when it
 * is approved the version before it is archived, and every batch keeps
 * pointing at the version it was made with.
 */
const pmsBomSchema = new mongoose.Schema(
  {
    // Shared by every version of the same recipe (the first version's _id).
    rootId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    version: { type: Number, required: true, default: 1 },
    status: { type: String, enum: STATUSES, default: 'draft', index: true },

    kind: { type: String, enum: ['sfg', 'fg'], default: 'sfg', index: true },
    // FG recipes: the box (FG item) this recipe makes, one box at a time.
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null, index: true },

    name: { type: String, required: true, trim: true },
    // SFG recipes: batch numbers are this prefix plus a running number: MG-0412.
    batchPrefix: { type: String, trim: true, uppercase: true, default: '' },
    // The kilos the ingredient quantities below are for. A batch can be any
    // size; its material is worked out from these.
    batchSizeKg: { type: Number, required: true, min: 0 },
    // Loss expected between cooking and good pouches, as % of the batch.
    expectedWastagePct: { type: Number, default: 0, min: 0, max: 100 },

    ingredients: {
      type: [
        {
          _id: false,
          item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
          qty: { type: Number, required: true, min: 0 }, // per batch (SFG) or per box (FG), in the item's unit
        },
      ],
      default: [],
    },
    // SFG recipes: the pouch sizes (SKUs) the batch is filled into, and any
    // raw material (RM item, in kg) it is kept as for other recipes. `pouchItem`
    // is the empty pouch (packing material) that size is filled into, picked on
    // the recipe (user, 2026-12-25); recipes from before go by the item card.
    outputs: {
      type: [{
        _id: false,
        item: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', required: true },
        pouchItem: { type: mongoose.Schema.Types.ObjectId, ref: 'PmsItem', default: null },
      }],
      default: [],
    },
    notes: { type: String, trim: true, default: '' },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date, default: null },
    // Why a version was sent back to draft.
    returnNote: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

pmsBomSchema.index({ rootId: 1, version: 1 }, { unique: true });

const PmsBom = mongoose.model('PmsBom', pmsBomSchema);
PmsBom.STATUSES = STATUSES;
module.exports = PmsBom;
