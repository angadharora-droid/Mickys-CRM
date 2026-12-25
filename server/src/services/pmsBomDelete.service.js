const ApiError = require('../utils/ApiError');
const PmsBatch = require('../models/PmsBatch');
const PmsBom = require('../models/PmsBom');
const PmsIndent = require('../models/PmsIndent');
const PmsPacking = require('../models/PmsPacking');
const PmsPlan = require('../models/PmsPlan');
const stock = require('./pmsStock.service');
const { refPaths } = require('./pmsItemDelete.service');

/**
 * Deleting an approved recipe for good, every version of it (user,
 * 2026-12-25). Admin only, like an item. It is for a recipe nothing was made
 * with: batches, boxes and indents read their recipe back, so one they name
 * stays.
 */

// Papers that name the recipe version they used, and what each is called on screen.
const HOLDERS = [
  [PmsBatch, 'production batch'],
  [PmsPacking, 'packing note'],
  [PmsIndent, 'indent'],
];

/** Why the recipe cannot go, in words; '' when nothing holds it. */
async function heldBy(rootId, versions) {
  const ids = versions.map((v) => v._id);
  for (const [Model, label] of HOLDERS) {
    const doc = await Model.findOne({ $or: refPaths(Model.schema, 'PmsBom').map((p) => ({ [p]: { $in: ids } })) }).select('number').lean();
    if (doc) return `${label} ${doc.number} was made with it, and that record needs its recipe`;
  }
  // Every recipe in use is a line on every plan, mostly at 0 kg: only a plan that cooks it holds it.
  const plan = await PmsPlan.findOne({
    status: { $ne: 'cancelled' },
    $or: [
      { recipes: { $elemMatch: { bomRoot: rootId, $or: [{ kg: { $gt: 0 } }, { makeKg: { $gt: 0 } }, { batches: { $gt: 0 } }] } } },
      { 'days.bomRoot': rootId },
    ],
  }).select('number').lean();
  if (plan) return `the monthly plan ${plan.number} has kilos of it`;
  // What it makes may go into other recipes; without a maker they would wait for material nobody cooks.
  const active = versions.find((v) => v.status === 'active');
  for (const { item } of active?.outputs || []) {
    const user = await PmsBom.findOne({ rootId: { $ne: rootId }, status: 'active', 'ingredients.item': item }).select('name').lean();
    if (user && !(await PmsBom.exists({ rootId: { $ne: rootId }, status: 'active', 'outputs.item': item }))) {
      return `the recipe "${user.name}" uses what it makes. Change that recipe first`;
    }
  }
  return '';
}

/** Deletes every version of the recipe `id` belongs to; returns it and how many versions went. */
async function deleteRecipe(id) {
  // In the stock queue, so no batch, box or plan can take it up in between.
  return stock.withStockLock(async () => {
    const bom = await PmsBom.findById(id);
    if (!bom) throw ApiError.notFound('Recipe not found');
    const versions = await PmsBom.find({ rootId: bom.rootId }).select('version status outputs').lean();
    const why = await heldBy(bom.rootId, versions);
    if (why) throw ApiError.badRequest(`${bom.name} cannot be deleted: ${why}`);
    await PmsBom.deleteMany({ rootId: bom.rootId });
    return { bom, versions: versions.length };
  });
}

module.exports = { deleteRecipe, HOLDERS };
