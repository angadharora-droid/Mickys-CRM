const ApiError = require('../utils/ApiError');
const PmsBatch = require('../models/PmsBatch');
const PmsBom = require('../models/PmsBom');
const PmsCount = require('../models/PmsCount');
const PmsGrn = require('../models/PmsGrn');
const PmsIndent = require('../models/PmsIndent');
const PmsIssue = require('../models/PmsIssue');
const PmsItem = require('../models/PmsItem');
const PmsLot = require('../models/PmsLot');
const PmsMove = require('../models/PmsMove');
const PmsOpening = require('../models/PmsOpening');
const PmsOut = require('../models/PmsOut');
const PmsPacking = require('../models/PmsPacking');
const PmsPlan = require('../models/PmsPlan');
const PmsPo = require('../models/PmsPo');
const PmsVendorRate = require('../models/PmsVendorRate');
const stock = require('./pmsStock.service');

/**
 * Deleting an item for good (user, 2026-12-25: only for admin). It is for an
 * item made by mistake: anything that has stock entries, or that a paper,
 * another item or a recipe still names, is refused — such an item is marked
 * "not in use" instead. Old (archived) recipe versions do not hold it back:
 * production no longer cooks from them, and they simply show without it.
 */

// Where an item can be named, and what that is called on screen. Archived
// recipes are left out here and reported apart.
const HOLDERS = [
  [PmsBom, 'recipe', 'name', { status: { $ne: 'archived' } }],
  [PmsItem, 'item', 'name'],
  [PmsOpening, 'opening stock sheet', 'number'],
  [PmsPlan, 'monthly plan', 'number'],
  [PmsIndent, 'indent', 'number'],
  [PmsPo, 'purchase order', 'number'],
  [PmsGrn, 'goods received', 'number'],
  [PmsIssue, 'material slip', 'number'],
  [PmsBatch, 'production batch', 'number'],
  [PmsPacking, 'packing note', 'number'],
  [PmsOut, 'dispatch, wastage or sample note', 'number'],
  [PmsCount, 'stock count', 'number'],
];

/** Every path of a model that points at `ref`, read from its schema so a new field is never missed. */
function refPaths(schema, ref, prefix = '') {
  const out = [];
  schema.eachPath((path, type) => {
    if (type.schema) out.push(...refPaths(type.schema, ref, `${prefix}${path}.`));
    else if ((type.options?.ref || type.caster?.options?.ref) === ref) out.push(prefix + path);
  });
  return out;
}
const itemPaths = (schema) => refPaths(schema, 'PmsItem');
const naming = (Model, id, extra = {}) => ({ ...extra, $or: itemPaths(Model.schema).map((p) => ({ [p]: id })) });

/** Why the item cannot go, in words; '' when nothing holds it. */
async function heldBy(id) {
  if (await PmsMove.exists({ item: id })) return 'it has stock entries. Untick "In use" to hide it instead';
  if (await PmsLot.exists({ item: id })) return 'it has batches of stock. Untick "In use" to hide it instead';
  for (const [Model, label, field, extra] of HOLDERS) {
    const doc = await Model.findOne({ ...naming(Model, id, extra), ...(Model === PmsItem ? { _id: { $ne: id } } : {}) }).select(field).lean();
    if (doc) return `the ${label} "${doc[field]}" uses it. Take it out there first, or untick "In use" to hide it`;
  }
  if (await PmsVendorRate.exists({ item: id })) return 'it has a vendor rate. Remove the rate first, or untick "In use" to hide it';
  return '';
}

/** Deletes it and returns what it was, with the old recipe versions that named it. */
async function deleteItem(id) {
  // In the stock queue, so no entry can be posted for it in between.
  return stock.withStockLock(async () => {
    const item = await PmsItem.findById(id);
    if (!item) throw ApiError.notFound('Item not found');
    const why = await heldBy(item._id);
    if (why) throw ApiError.badRequest(`${item.name} cannot be deleted: ${why}`);
    const old = await PmsBom.find(naming(PmsBom, item._id, { status: 'archived' })).select('name version').lean();
    await item.deleteOne();
    return { item, oldRecipes: old.map((b) => `${b.name} version ${b.version}`) };
  });
}

module.exports = { deleteItem, itemPaths, refPaths, HOLDERS };
