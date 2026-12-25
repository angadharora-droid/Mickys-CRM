const express = require('express');

const { authenticate, authorize, requireAnyModule } = require('../middleware/auth');
const validate = require('../middleware/validate');
const pmsDevice = require('../middleware/pmsDevice');
const ApiError = require('../utils/ApiError');
const v = require('../validators/pms');
const { PMS_MODULES, isObjectId } = require('../config/pms');

const upload = require('../middleware/upload');
const master = require('../controllers/pmsMaster.controller');
const stock = require('../controllers/pmsStock.controller');
const purchase = require('../controllers/pmsPurchase.controller');
const receiving = require('../controllers/pmsReceiving.controller');
const floor = require('../controllers/pmsFloor.controller');
const production = require('../controllers/pmsProduction.controller');
const out = require('../controllers/pmsOut.controller');
const count = require('../controllers/pmsCount.controller');
const plan = require('../controllers/pmsPlan.controller');
const costing = require('../controllers/pmsCosting.controller');
const dayReport = require('../controllers/pmsDayReport.controller');
const dayClose = require('../controllers/pmsDayClose.controller');
const trial = require('../controllers/pmsTrialClear.controller');

/**
 * Plant (PMS) routes, mounted at /api/pms. Every route needs a signed-in user
 * who sits at a plant desk (User.modules pms_*); admins pass every desk check.
 * Reading is open to all plant desks — a store keeper needs the item list, QC
 * needs the stock — and each write names the desks that own it.
 */
const router = express.Router();
router.use(pmsDevice, authenticate, requireAnyModule(...PMS_MODULES));

// Every plant filter is one value. `?a=1&a=2` or `?a[b]=1` would reach the
// handlers as an array or an object, which none of them expects: drop it.
router.use((req, _res, next) => {
  for (const [key, value] of Object.entries(req.query || {})) {
    if (typeof value !== 'string') delete req.query[key];
  }
  next();
});

// A record id in the path that cannot be one is a bad link, not a server error.
const checkId = (req, _res, next, value) =>
  isObjectId(value) ? next() : next(ApiError.badRequest('That link is not valid — the record id is malformed'));
router.param('id', checkId);
router.param('fileId', checkId);

const desk = (...names) => requireAnyModule(...names.map((n) => `pms_${n}`));
const MASTERS = desk('purchase', 'planning', 'management');
const PURCHASE = desk('purchase', 'management');
const RECIPES = desk('production', 'planning', 'management');
const MANAGEMENT = desk('management');
// Rates are money: only the desks that work with it read the rate lists.
const COST_DESKS = desk('purchase', 'accounts', 'planning', 'management');

// ---------- Overview and stock ----------
router.get('/meta', stock.meta);
router.get('/overview', stock.overview);
router.get('/stock', stock.listStock);
router.get('/stock/status', stock.storeStatus);
router.get('/stock/ledger', validate(v.pmsLedgerQuery, 'query'), stock.listLedger);

// ---------- Items ----------
router.get('/items', master.listItems);
router.get('/items/options', master.itemOptions);
router.get('/items/tally', MASTERS, master.tallyItemCandidates);
router.post('/items/bulk', MASTERS, validate(v.pmsItemBulkSchema), master.bulkCreateItems);
router.get('/qc-parameters', master.listQcParameters);
router.put('/items/:id/qc', desk('qc', 'management'), validate(v.pmsQcParametersSchema), master.updateQcParameters);
router.get('/items/:id', master.getItem);
router.post('/items', MASTERS, validate(v.pmsItemSchema), master.createItem);
router.put('/items/:id', MASTERS, validate(v.pmsItemSchema), master.updateItem);
router.delete('/items/:id', authorize('admin'), master.deleteItem);

// ---------- Vendors and rate lists ----------
router.get('/vendors', master.listVendors);
router.get('/vendors/tally', PURCHASE, master.tallyVendorCandidates);
router.post('/vendors', PURCHASE, validate(v.pmsVendorSchema), master.createVendor);
router.put('/vendors/:id', PURCHASE, validate(v.pmsVendorSchema), master.updateVendor);
// The rate list is read by the money desks and kept up to date by purchase
// (user, 2026-12-15: vendor rates belong to purchase, not the RM store).
const RATES = desk('purchase', 'management');
router.get('/vendor-rates', desk('purchase', 'accounts', 'planning', 'management'), validate(v.pmsVendorRatesQuery, 'query'), master.listVendorRates);
router.post('/vendor-rates', RATES, validate(v.pmsVendorRateSchema), master.setVendorRate);
router.delete('/vendor-rates/:id', RATES, master.deleteVendorRate);

// ---------- Recipes ----------
router.get('/boms', master.listBoms);
router.get('/boms/:id', master.getBom);
router.post('/boms', RECIPES, validate(v.pmsBomSchema), master.createBom);
router.put('/boms/:id', RECIPES, validate(v.pmsBomSchema), master.updateBom);
router.post('/boms/:id/submit', RECIPES, master.submitBom);
router.post('/boms/:id/approve', MANAGEMENT, master.approveBom);
router.post('/boms/:id/return', MANAGEMENT, validate(v.pmsNoteSchema), master.returnBom);
router.post('/boms/:id/revise', RECIPES, master.reviseBom);
router.delete('/boms/:id', RECIPES, master.deleteBom);
router.delete('/boms/:id/all', authorize('admin'), master.deleteRecipe);

// ---------- Opening stock ----------
const OPENING = desk('stores', 'management');
router.get('/opening', stock.listOpenings);
router.get('/opening/:id', stock.getOpening);
router.post('/opening', OPENING, validate(v.pmsOpeningSchema), stock.createOpening);
router.put('/opening/:id', OPENING, validate(v.pmsOpeningSchema), stock.updateOpening);
router.post('/opening/:id/post', MANAGEMENT, stock.postOpening);
router.post('/opening/:id/reverse', MANAGEMENT, stock.reverseOpening);
router.delete('/opening/:id', OPENING, stock.deleteOpening);

// ---------- Purchase indents ----------
// Any desk that runs short can ask; purchase places the orders.
const INDENT = desk('stores', 'production', 'planning', 'purchase', 'management');
router.get('/indents', purchase.listIndents);
router.get('/indents/low-stock', INDENT, purchase.lowStock);
router.get('/indents/plan-need', INDENT, purchase.planNeed);
router.get('/indents/board', PURCHASE, purchase.indentBoard);
router.get('/indents/delivery', purchase.deliveryBoard);
router.put('/indents/line-vendor', PURCHASE, validate(v.pmsLineVendorSchema), purchase.setLineVendor);
router.get('/indents/:id', purchase.getIndent);
router.post('/indents', INDENT, validate(v.pmsIndentSchema), purchase.createIndent);
router.put('/indents/:id', INDENT, validate(v.pmsIndentSchema), purchase.updateIndent);
router.post('/indents/:id/approve', MANAGEMENT, validate(v.pmsNoteSchema), purchase.approveIndent);
router.post('/indents/:id/reject', MANAGEMENT, validate(v.pmsNoteSchema), purchase.rejectIndent);
router.post('/indents/:id/close', INDENT, validate(v.pmsNoteSchema), purchase.closeIndent);

// ---------- Purchase orders ----------
router.get('/pos', validate(v.pmsPosQuery, 'query'), purchase.listPos);
router.get('/pos/open', purchase.openPos);
router.get('/pos/:id', purchase.getPo);
router.get('/pos/:id/pdf', COST_DESKS, purchase.poPdf);
router.post('/pos', PURCHASE, validate(v.pmsPoSchema), purchase.createPo);
router.post('/pos/quick', PURCHASE, validate(v.pmsPoSchema), purchase.quickPo);
router.put('/pos/:id', PURCHASE, validate(v.pmsPoSchema), purchase.updatePo);
router.post('/pos/:id/submit', PURCHASE, purchase.submitPo);
router.post('/pos/:id/approve', MANAGEMENT, purchase.approvePo);
router.post('/pos/:id/return', MANAGEMENT, validate(v.pmsNoteSchema), purchase.returnPo);
router.post('/pos/:id/close', PURCHASE, validate(v.pmsNoteSchema), purchase.closePo);
router.post('/pos/:id/cancel', PURCHASE, validate(v.pmsNoteSchema), purchase.cancelPo);
router.delete('/pos/:id', PURCHASE, purchase.deletePo);

// ---------- Receiving (GRN), QC and the accounts queue ----------
const STORES_DESK = desk('stores', 'management');
const QC_DESK = desk('qc', 'management');
const ACCOUNTS_DESK = desk('accounts', 'management');
const PAPERS = desk('stores', 'qc', 'purchase', 'accounts', 'management');
router.get('/grns', validate(v.pmsGrnsQuery, 'query'), receiving.listGrns);
router.get('/grns/:id', receiving.getGrn);
router.post('/grns', STORES_DESK, validate(v.pmsGrnSchema), receiving.createGrn);
router.post('/grns/:id/cancel', STORES_DESK, validate(v.pmsNoteSchema), receiving.cancelGrn);
router.post('/grns/:id/qc', QC_DESK, validate(v.pmsQcSchema), receiving.qcGrn);
router.post('/grns/:id/book', ACCOUNTS_DESK, validate(v.pmsBookSchema), receiving.bookGrn);
router.post('/grns/:id/unbook', ACCOUNTS_DESK, receiving.unbookGrn);
router.post('/grns/:id/files', PAPERS, upload.array('files', 6), receiving.uploadGrnFiles);
router.get('/grns/:id/files/:fileId', receiving.downloadGrnFile);
router.delete('/grns/:id/files/:fileId', PAPERS, receiving.deleteGrnFile);

// ---------- Material to the floor and back ----------
// Production asks for material by starting a batch, and the RM store gives it
// (POST /batches/:id/give). A material indent typed here moves at once, so only
// the store (and management) may raise one — production cannot take material
// without the store's say. What is not used goes back on a return slip.
const FLOOR_ASK = desk('stores', 'management');
const FLOOR_SLIP = desk('stores', 'production', 'management');
router.get('/day-store', floor.dayStore);
router.get('/material-indents', floor.listMaterialIndents);
router.get('/material-indents/:id', floor.getMaterialIndent);
router.post('/material-indents', FLOOR_ASK, validate(v.pmsMaterialIndentSchema), floor.createMaterialIndent);
router.get('/slips', validate(v.pmsSlipsQuery, 'query'), floor.listSlips);
router.get('/slips/:id', floor.getSlip);
router.post('/returns', FLOOR_SLIP, validate(v.pmsReturnSchema), floor.createReturn);
router.post('/slips/:id/cancel', FLOOR_SLIP, validate(v.pmsNoteSchema), floor.cancelSlip);

// ---------- Production batches and packing ----------
const PRODUCTION = desk('production', 'management');
// Daily production report: a record of the day, kept by production.
const DPR_VIEW = desk('production', 'planning', 'management', 'accounts');
const DPR_EDIT = desk('production', 'planning', 'management');
// Closing the plant for the day: every desk sees whether the day is closed;
// management closes it and reopens it.
router.get('/day-close', dayClose.getDayClose);
router.post('/day-close', MANAGEMENT, validate(v.pmsDayCloseSchema), dayClose.closeDay);
router.post('/day-close/reopen', MANAGEMENT, validate(v.pmsDayReopenSchema), dayClose.reopenDay);
router.get('/day-reports', DPR_VIEW, dayReport.listDayReports);
router.get('/day-reports/:date', DPR_VIEW, dayReport.getDayReport);
router.put('/day-reports/:date', DPR_EDIT, validate(v.pmsDayReportSchema), dayReport.saveDayReport);
router.get('/batches', production.listBatches);
router.get('/batches/recipes', production.batchRecipes);
router.get('/batches/:id', production.getBatch);
router.post('/batches', PRODUCTION, validate(v.pmsBatchStartSchema), production.startBatch);
router.put('/batches/:id', PRODUCTION, validate(v.pmsBatchSchema), production.updateBatch);
router.post('/batches/:id/post', PRODUCTION, validate(v.pmsBatchSchema), production.postBatch);
// The batch report, once posted — it feeds the Daily Production Report.
router.put('/batches/:id/report', PRODUCTION, validate(v.pmsBatchReportSchema), production.saveBatchReport);
// The production head (planning desk) signs off what the supervisor posted.
// The RM store answers a batch's material request: gives it (the batch starts) or refuses.
const STORE = desk('stores', 'management');
router.get('/material-requests', desk('stores', 'production', 'planning', 'management'), production.materialRequests);
router.post('/batches/:id/give', STORE, production.giveMaterial);
router.post('/batches/:id/refuse', STORE, validate(v.pmsNoteSchema), production.refuseMaterial);
router.post('/batches/:id/approve', desk('planning', 'management'), validate(v.pmsNoteSchema), production.approveBatch);
router.post('/batches/:id/cancel', PRODUCTION, validate(v.pmsNoteSchema), production.cancelBatch);
router.post('/batches/:id/reverse', MANAGEMENT, validate(v.pmsNoteSchema), production.reverseBatch);
router.get('/packing', production.listPacking);
router.get('/packing/options', production.packingOptions);
router.get('/packing/:id', production.getPacking);
router.post('/packing', PRODUCTION, validate(v.pmsPackingSchema), production.createPacking);
router.post('/packing/:id/reverse', PRODUCTION, validate(v.pmsNoteSchema), production.reversePacking);

// ---------- Wastage, free samples and dispatch ----------
// Each kind names its own desks inside the handler (a dispatch is the store's).
const OUT_DESKS = desk('stores', 'production', 'qc', 'management');
router.get('/outs', out.listOuts);
router.get('/outs/leads', OUT_DESKS, out.sampleLeads);
router.get('/outs/orders', STORES_DESK, out.dispatchOrders);
router.get('/outs/:id', out.getOut);
router.post('/outs', OUT_DESKS, validate(v.pmsOutSchema), out.createOut);
router.post('/outs/:id/approve', MANAGEMENT, validate(v.pmsNoteSchema), out.approveOut);
router.post('/outs/:id/reject', MANAGEMENT, validate(v.pmsNoteSchema), out.rejectOut);
router.post('/outs/:id/cancel', OUT_DESKS, validate(v.pmsNoteSchema), out.cancelOut);
router.post('/outs/:id/reverse', OUT_DESKS, validate(v.pmsNoteSchema), out.reverseOut);
router.post('/outs/:id/files', OUT_DESKS, upload.array('files', 6), out.uploadOutFiles);
router.get('/outs/:id/files/:fileId', out.downloadOutFile);
router.delete('/outs/:id/files/:fileId', OUT_DESKS, out.deleteOutFile);

// ---------- Stock counts ----------
// Stores count the stores, the floor is counted by whoever works it (the
// handler checks the place); the differences are management's to approve.
const COUNTERS = desk('stores', 'production', 'management');
router.get('/counts', count.listCounts);
router.get('/counts/variance', count.variance);
router.get('/counts/:id', count.getCount);
router.post('/counts', COUNTERS, validate(v.pmsCountStartSchema), count.startCount);
router.put('/counts/:id', COUNTERS, validate(v.pmsCountSaveSchema), count.saveCount);
router.post('/counts/:id/submit', COUNTERS, validate(v.pmsCountSaveSchema), count.submitCount);
router.post('/counts/:id/cancel', COUNTERS, validate(v.pmsNoteSchema), count.cancelCount);
router.post('/counts/:id/recount', MANAGEMENT, validate(v.pmsCountRecountSchema), count.recountCount);
router.post('/counts/:id/approve', MANAGEMENT, validate(v.pmsNoteSchema), count.approveCount);
router.post('/counts/:id/reverse', MANAGEMENT, validate(v.pmsNoteSchema), count.reverseCount);

// ---------- Monthly plan ----------
// Planning prepares it, management approves it; every plant desk can read it
// (the floor needs its day targets, the store what is coming).
const PLANNERS = desk('planning', 'management');
router.get('/plans', plan.listPlans);
router.get('/plans/today', plan.todayTargets);
router.get('/plans/:id', plan.getPlan);
router.post('/plans', PLANNERS, validate(v.pmsPlanStartSchema), plan.startPlan);
router.put('/plans/:id', PLANNERS, validate(v.pmsPlanSaveSchema), plan.savePlan);
router.post('/plans/:id/spread', PLANNERS, plan.spreadPlan);
router.put('/plans/:id/days/:date', PLANNERS, validate(v.pmsPlanDaySchema), plan.saveDay);
router.post('/plans/:id/days/approve', MANAGEMENT, validate(v.pmsPlanDaysApproveSchema), plan.approveDays);
router.post('/plans/:id/days/:date/return', MANAGEMENT, validate(v.pmsPlanDayReturnSchema), plan.returnDay);
router.get('/plans/:id/material', plan.planMaterial);
router.post('/plans/:id/submit', PLANNERS, validate(v.pmsPlanSaveSchema), plan.submitPlan);
router.post('/plans/:id/approve', MANAGEMENT, validate(v.pmsNoteSchema), plan.approvePlan);
router.post('/plans/:id/return', MANAGEMENT, validate(v.pmsNoteSchema), plan.returnPlan);
router.post('/plans/:id/cancel', PLANNERS, validate(v.pmsNoteSchema), plan.cancelPlan);

// ---------- Costing reports ----------
// Cost beside selling price: management and accounts only.
router.get('/costing', desk('management', 'accounts'), costing.getCosting);
router.get('/costing/cop', desk('management', 'accounts'), costing.getCop);
router.get('/costing/cogs', desk('management', 'accounts'), costing.getCogs);

// ---------- Settings ----------
router.get('/settings', master.getPmsSettings);
router.put('/settings', MANAGEMENT, validate(v.pmsSettingsSchema), master.updatePmsSettings);

// ---------- Clearing the trial entries before real work starts ----------
// Admin only; again only by naming the last clearing. Run from the owner's own window, not a screen.
router.get('/trial-entries', authorize('admin'), trial.getTrialEntries);
router.post('/trial-entries/clear', authorize('admin'), validate(v.pmsTrialClearSchema), trial.clearTrialEntries);

module.exports = router;
