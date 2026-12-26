/**
 * The empty pouch of a size is set only on the recipe (user, 2026-12-26); the
 * item used to have one too, and recipes from before 2026-12-25 went by it.
 * This writes the item's pouch onto every recipe size that names none, so
 * those recipes go on as they were.
 *
 * Idempotent (a size with a pouch is left alone, and a recipe can no longer be
 * saved without one), so it runs at server boot (see server.js). The items'
 * own old value stays in the database, unread by anything else.
 */
const PmsBom = require('../models/PmsBom');
const PmsItem = require('../models/PmsItem');

async function backfillRecipePouches() {
  const boms = await PmsBom.find({ kind: { $ne: 'fg' }, outputs: { $elemMatch: { pouchItem: null } } }).select('outputs').lean();
  if (!boms.length) return 0;
  const ids = boms.flatMap((b) => b.outputs.filter((o) => !o.pouchItem).map((o) => o.item));
  // Straight from the collection: the item model no longer knows the field.
  const cards = await PmsItem.collection.find({ _id: { $in: ids }, type: 'sfg', pouchItem: { $type: 'objectId' } }, { projection: { pouchItem: 1 } }).toArray();
  const pouchOf = new Map(cards.map((i) => [String(i._id), i.pouchItem]));
  let touched = 0;
  for (const b of boms) {
    let changed = false;
    for (const o of b.outputs) {
      const pouch = pouchOf.get(String(o.item));
      if (o.pouchItem || !pouch) continue;
      await PmsBom.updateOne({ _id: b._id }, { $set: { 'outputs.$[o].pouchItem': pouch } }, { arrayFilters: [{ 'o.item': o.item, 'o.pouchItem': null }] });
      changed = true;
    }
    if (changed) touched += 1;
  }
  return touched;
}

module.exports = { backfillRecipePouches };
