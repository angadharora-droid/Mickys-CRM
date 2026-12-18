const express = require('express');

const { authenticate, authorize, requireModule, requireAnyModule } = require('../middleware/auth');
const { loginLimiter, authLimiter, generateLimiter, emailLimiter } = require('../middleware/security');
const validate = require('../middleware/validate');
const upload = require('../middleware/upload');
const v = require('../validators');

const auth = require('../controllers/auth.controller');
const sso = require('../controllers/sso.controller');
const { directoryGuard } = require('../lib/ssoClient');
const users = require('../controllers/user.controller');
const rateItems = require('../controllers/rateItem.controller');
const leads = require('../controllers/lead.controller');
const dashboard = require('../controllers/dashboard.controller');
const activity = require('../controllers/activity.controller');
const settings = require('../controllers/settings.controller');
const emailSettings = require('../controllers/emailSettings.controller');
const exportKit = require('../controllers/export.controller');
const cifRates = require('../controllers/cifRate.controller');
const pushCtrl = require('../controllers/push.controller');
const notifications = require('../controllers/notification.controller');
const reports = require('../controllers/report.controller');
const stock = require('../controllers/stock.controller');
const salesOrders = require('../controllers/salesOrder.controller');
const salesCustomers = require('../controllers/appointedCustomer.controller');
const salesReports = require('../controllers/salesReport.controller');
const invoicing = require('../controllers/invoicing.controller');
const dispatch = require('../controllers/dispatch.controller');
const tallyOrders = require('../controllers/tallyOrder.controller');
const dayEnd = require('../controllers/dayEnd.controller');

const router = express.Router();

const ADMIN = 'admin';
const EXEC = 'sales_exec';
const PR = 'pr_manager';

// ---------- Module assignments ----------
// Non-admin users only reach the app sections assigned on their account
// (User.modules). The Leads CRM groups are gated here by prefix; the sales
// module is gated per-route further down because /stock/sync and /stock/tdl
// must stay reachable with the Tally key (no JWT).
router.use(['/leads', '/follow-ups', '/reports', '/dashboard'], authenticate, requireModule('leads'));
const SALES_MODULE = requireModule('sales_orders');
// The order pipeline is read by three desks — sales, accounts (invoicing) and
// dispatch — each assigned its own module. Reads that every desk needs (the
// funnel, an order and its PDF) accept any of the three; writes stay with the
// desk that owns the step.
const PIPELINE_MODULES = requireAnyModule('sales_orders', 'invoicing', 'dispatch');
const INVOICING_MODULE = requireModule('invoicing');
const DISPATCH_MODULE = requireModule('dispatch');

// ---------- Auth ----------
router.post('/auth/login', loginLimiter, validate(v.loginSchema), auth.login);
// Central sign-on from the CPG portal (no-op until AUTH_SERVICE_URL is set).
router.post('/auth/sso', loginLimiter, auth.ssoLogin);
router.post('/auth/refresh', authLimiter, auth.refresh);
router.post('/auth/logout', auth.logout);
router.get('/auth/me', authenticate, auth.me);
router.post('/auth/change-password', authLimiter, authenticate, validate(v.changePasswordSchema), auth.changePassword);

// ---------- Central sign-on directory (shared secret, no user session) ----------
router.get('/sso/users', directoryGuard, sso.listUsers);

// ---------- Users (admin only, except exec picker list) ----------
router.get('/users', authenticate, users.listUsers); // role-filtered lists used by lead-assignment pickers
router.get('/users/:id', authenticate, authorize(ADMIN), users.getUser);
router.post('/users', authenticate, authorize(ADMIN), validate(v.createUserSchema), users.createUser);
router.put('/users/:id', authenticate, authorize(ADMIN), validate(v.updateUserSchema), users.updateUser);
router.delete('/users/:id', authenticate, authorize(ADMIN), users.deleteUser);

// ---------- Rate master (two masters: distributor & institutional) ----------
router.get('/rate-items', authenticate, rateItems.listRateItems);
router.get('/rate-items/categories', authenticate, rateItems.listCategories);
// Rate card SKU -> Tally stock item links (card and Tally names differ).
router.get('/rate-items/tally-links', authenticate, authorize(ADMIN), rateItems.listTallyLinks);
router.put('/rate-items/tally-links', authenticate, authorize(ADMIN), validate(v.tallyLinksSchema), rateItems.updateTallyLinks);
router.get('/rate-items/:id', authenticate, rateItems.getRateItem);
router.post('/rate-items', authenticate, authorize(ADMIN), validate(v.rateItemSchema), rateItems.createRateItem);
router.put('/rate-items/:id', authenticate, authorize(ADMIN), validate(v.rateItemSchema.partial()), rateItems.updateRateItem);
router.delete('/rate-items/:id', authenticate, authorize(ADMIN), rateItems.deleteRateItem);

// ---------- Leads + Kit pipeline ----------
router.get('/cities', authenticate, leads.listCities);
router.post('/cities', authenticate, requireModule('leads'), validate(v.citySchema), leads.addCity);
router.get('/states', authenticate, leads.listStates);
router.get('/follow-ups', authenticate, leads.listFollowUps);
router.get('/action-points', authenticate, leads.listActionPoints);
router.get('/instructions', authenticate, leads.listInstructions);
router.post('/leads', authenticate, authorize(EXEC, ADMIN, PR), validate(v.leadSchema), leads.createLead);
router.get('/leads', authenticate, leads.listLeads);
router.post('/leads/bulk-reassign', authenticate, authorize(ADMIN), validate(v.bulkReassignSchema), leads.bulkReassignLeads);
router.get('/leads/creators', authenticate, leads.listCreators);
router.get('/leads/pipeline', authenticate, leads.leadPipeline);
router.get('/leads/usage-options', authenticate, leads.listUsageOptions);
router.get('/leads/:id', authenticate, leads.getLead);
router.put('/leads/:id', authenticate, validate(v.updateLeadSchema), leads.updateLead);
router.delete('/leads/:id', authenticate, leads.deleteLead);
router.post('/leads/:id/kit-type', authenticate, validate(v.kitTypeSchema), leads.selectKitType);
router.put('/leads/:id/rates', authenticate, validate(v.ratesConfirmSchema), leads.confirmRates);
router.put('/leads/:id/export-config', authenticate, validate(v.exportConfirmSchema), leads.confirmExportConfig);
router.put('/leads/:id/export-draft', authenticate, validate(v.exportDraftSchema), leads.saveExportDraft);
router.post('/leads/:id/generate', authenticate, generateLimiter, validate(v.generateKitSchema), leads.generateLeadKit);
router.put('/leads/:id/terms', authenticate, validate(v.saveTermsSchema), leads.saveTerms);
router.post('/leads/:id/unlock', authenticate, leads.unlockLead);
// Lead status funnel + score-card milestones (samples given, feedback taken).
router.put('/leads/:id/stage', authenticate, validate(v.leadStageSchema), leads.setLeadStage);
router.post('/leads/:id/samples', authenticate, validate(v.sampleSchema), leads.addSample);
router.delete('/leads/:id/samples/:sampleId', authenticate, leads.deleteSample);
router.post('/leads/:id/feedbacks', authenticate, validate(v.leadFeedbackSchema), leads.addFeedback);
router.delete('/leads/:id/feedbacks/:feedbackId', authenticate, leads.deleteFeedback);
router.post('/leads/:id/notes', authenticate, validate(v.noteSchema), leads.addNote);
router.put('/leads/:id/notes/:noteId', authenticate, validate(v.noteSchema), leads.updateNote);
router.delete('/leads/:id/notes/:noteId', authenticate, leads.deleteNote);
router.post('/leads/:id/visit-reports', authenticate, validate(v.visitReportSchema), leads.addVisitReport);
router.put('/leads/:id/visit-reports/:visitId', authenticate, validate(v.updateVisitReportSchema), leads.updateVisitReport);
router.delete('/leads/:id/visit-reports/:visitId', authenticate, leads.deleteVisitReport);
router.post('/leads/:id/instructions', authenticate, authorize(ADMIN), validate(v.instructionSchema), leads.addInstruction);
router.post('/leads/:id/instructions/:instrId/done', authenticate, leads.closeInstruction);
router.delete('/leads/:id/instructions/:instrId', authenticate, authorize(ADMIN), leads.deleteInstruction);
router.put('/leads/:id/action-point', authenticate, validate(v.actionPointSchema), leads.setActionPoint);
router.put('/leads/:id/follow-up', authenticate, validate(v.followUpSchema), leads.updateFollowUp);
router.post('/leads/:id/follow-up/close', authenticate, validate(v.closeFollowUpSchema), leads.closeFollowUp);
router.post('/leads/:id/attachments', authenticate, upload.array('files', 10), leads.uploadAttachments);
router.get('/leads/:id/attachments/:attId', authenticate, leads.downloadAttachment);
router.patch('/leads/:id/attachments/:attId', authenticate, leads.renameAttachment);
router.delete('/leads/:id/attachments/:attId', authenticate, leads.deleteAttachment);
router.get('/leads/:id/kit.zip', authenticate, leads.downloadZip);
router.get('/leads/:id/documents/:idx', authenticate, leads.downloadDocument);
router.post('/leads/:id/email', authenticate, emailLimiter, validate(v.emailKitSchema), leads.emailKit);
router.post('/leads/:id/deliver-manual', authenticate, validate(v.manualDeliverySchema), leads.markDelivered);

// ---------- Export Kit ----------
router.get('/export/config', authenticate, exportKit.getExportConfig);
// Destination countries (CIR + part-load freight); management is admin-only.
router.get('/export/countries', authenticate, exportKit.listCountries);
router.post('/export/countries', authenticate, authorize(ADMIN), validate(v.exportCountrySchema), exportKit.createCountry);
router.put('/export/countries/:id', authenticate, authorize(ADMIN), validate(v.exportCountrySchema.partial()), exportKit.updateCountry);
router.delete('/export/countries/:id', authenticate, authorize(ADMIN), exportKit.deleteCountry);
// Daily-synced exchange rates; refresh/override is admin-only.
router.get('/export/fob-items', authenticate, exportKit.listFobItems);

router.get('/export/exchange-rates', authenticate, exportKit.getExchangeRates);
router.post('/export/exchange-rates/refresh', authenticate, authorize(ADMIN), exportKit.refreshExchangeRates);
router.put('/export/exchange-rates', authenticate, authorize(ADMIN), validate(v.exchangeRatesSchema), exportKit.updateExchangeRates);
// Live shipment preview used by the lead export step. Generation itself runs
// through the lead pipeline (PUT /leads/:id/export-config → generated kit).
router.post('/export/rate-card/preview', authenticate, validate(v.exportRateCardSchema), exportKit.previewRateCard);

// ---------- CIF rates (export freight + insurance) ----------
// A sales executive quoting CIF names the route and asks for its rate; only
// the CIF rate user enters one, and it stays usable for 48 hours. The lookup
// and the request belong to the Leads CRM (the export step); the queue is the
// rate desk's screen, readable by admins. Entering a rate is the one write an
// admin cannot do without the module ticked on their own account.
router.get('/cif-rates/lookup', authenticate, requireAnyModule('leads', 'cif_rates'), cifRates.lookupRate);
router.get('/cif-rates/ports', authenticate, requireAnyModule('leads', 'cif_rates'), cifRates.listPorts);
router.get('/cif-rates/desk', authenticate, requireAnyModule('leads', 'cif_rates'), cifRates.deskInfo);
router.post('/cif-rates/requests', authenticate, requireModule('leads'), validate(v.cifRateRequestSchema), cifRates.requestRate);
router.get('/cif-rates', authenticate, requireModule('cif_rates'), cifRates.listRates);
router.post('/cif-rates', authenticate, cifRates.requireRateUser, validate(v.cifRateEntrySchema), cifRates.enterRate);

// ---------- Sales Order module: Tally stock mirror ----------
// Sync accepts the Mickys Stock Export XML either from a signed-in admin
// (manual upload) or from the Tally-side agent presenting X-Tally-Key.
// Reads are open to sales execs too — they build orders from this data.
router.post('/stock/sync', stock.tallyKeyOrAdmin, stock.syncStock);
// TallyPrime loads its TDL from this URL (key-gated, key injected on serve).
router.get('/stock/tdl', stock.tallyKeyOrAdmin, stock.serveTdl);
// Confirmed orders into Tally as Sales Order vouchers: the order part of the
// stock TDL is fed and reported to here, key-gated like the stock sync. Only
// its own feed request (claim=1) hands orders out.
router.get('/stock/tally-orders', stock.tallyKeyOrAdmin, tallyOrders.orderFeed);
router.post('/stock/tally-orders/seen', stock.tallyKeyOrAdmin, tallyOrders.ordersSeen);
// Each beat of the stock TDL's 10-minute timer (v8+), recorded only.
router.post('/stock/tick', stock.tallyKeyOrAdmin, tallyOrders.timerTick);
// The day-end add-on TDL (receipts, debtors, production, batches) pushes to
// its own endpoint and is served the same way, key-gated like the stock sync.
router.post('/stock/dayend', stock.tallyKeyOrAdmin, dayEnd.syncDayEnd);
router.get('/stock/dayend/tdl', stock.tallyKeyOrAdmin, dayEnd.serveDayEndTdl);
router.get('/tally-orders/overview', authenticate, authorize(ADMIN), tallyOrders.tallyOrdersOverview);
router.get('/tally-orders/import-file', authenticate, authorize(ADMIN), tallyOrders.tallyImportFile);
router.get('/stock', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.listStock);
router.get('/stock/daily', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.dailyStock);
router.get('/stock/vendors', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.listVendors);
router.get('/stock/customers', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.listCustomers);
router.get('/stock/groups', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.listGroups);
router.get('/stock/summary', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.stockSummary);
// Open sales orders hold stock back: these expose who is holding what, and
// what is left to sell. POSTed batch lookup — a frozen customer's item list is
// far too long for a query string.
router.get('/stock/reservations', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.listReservations);
router.get('/stock/orphan-reservations', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, stock.listOrphanReservations);
router.post('/stock/availability', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.stockAvailabilitySchema), stock.batchAvailability);

// ---------- Sales Order module: orders ----------
// Admins manage all orders; execs create orders and manage their own.
// Deleting is admin-only. Emailing an order to its customer is a manual send
// of the same PDF, so it shares the email rate limit.
router.post('/sales-orders', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.salesOrderSchema), salesOrders.createSalesOrder);
// The funnel and the order reads are shared with the accounts and dispatch
// desks; /funnel is declared before /:id so it is not read as an order id.
router.get('/sales-orders/gst-defaults', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, salesOrders.gstDefaults);
router.get('/sales-orders/funnel', authenticate, PIPELINE_MODULES, salesOrders.orderFunnel);
router.get('/sales-orders', authenticate, PIPELINE_MODULES, salesOrders.listSalesOrders);
router.get('/sales-orders/:id', authenticate, PIPELINE_MODULES, salesOrders.getSalesOrder);
router.get('/sales-orders/:id/pdf', authenticate, PIPELINE_MODULES, salesOrders.salesOrderPdf);
router.put('/sales-orders/:id', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.salesOrderSchema), salesOrders.updateSalesOrder);
router.put('/sales-orders/:id/status', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.salesOrderStatusSchema), salesOrders.updateStatus);
// The booking exec closes the loop: the customer has the goods, and what
// they thought of them.
router.post('/sales-orders/:id/deliver', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.salesOrderDeliverySchema), salesOrders.deliverOrder);
router.post('/sales-orders/:id/feedback', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.salesOrderFeedbackSchema), salesOrders.submitFeedback);
router.post('/sales-orders/:id/email', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, emailLimiter, validate(v.salesOrderEmailSchema), salesOrders.emailSalesOrder);
router.delete('/sales-orders/:id', authenticate, authorize(ADMIN), salesOrders.deleteSalesOrder);
// An order that went to Tally but never arrived (or was deleted there) is
// offered to the add-on again — an admin's call, after checking Tally.
router.post('/sales-orders/:id/tally-resend', authenticate, authorize(ADMIN), tallyOrders.resendToTally);

// ---------- Invoicing module (accounts) ----------
// Read-only: a queue of confirmed orders waiting for their Tally invoice, and
// the ones matched back. The invoice itself is keyed in Tally and the push
// (POST /stock/sync) moves the order to invoiced — there is no manual step.
router.get('/invoicing/queue', authenticate, INVOICING_MODULE, invoicing.listQueue);
// The Tally sales register (every mirrored invoice, as Tally's register reads
// it) is read by sales as well as accounts; export is the same rows as Excel.
const REGISTER_MODULES = requireAnyModule('sales_orders', 'invoicing');
router.get('/invoicing/register', authenticate, REGISTER_MODULES, invoicing.listRegister);
router.get('/invoicing/register/export', authenticate, REGISTER_MODULES, invoicing.exportRegister);

// ---------- Dispatch module ----------
// Invoiced orders waiting to go, and the dispatch form that sends them.
router.get('/dispatch/queue', authenticate, DISPATCH_MODULE, dispatch.listQueue);
router.post('/dispatch/:id', authenticate, DISPATCH_MODULE, validate(v.dispatchFormSchema), dispatch.recordDispatch);

// ---------- Sales Order module: appointed customers (rate freeze) ----------
// A delivered lead can be appointed as a customer with the kit's emailed
// rates frozen; their sales orders then only contain those items/rates.
router.post('/sales-customers', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.appointedCustomerCreateSchema), salesCustomers.createCustomer);
router.get('/sales-customers', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, salesCustomers.listCustomers);
// Appointed customer -> Tally ledger links (CRM and Tally spell names differently).
router.get('/sales-customers/tally-links', authenticate, authorize(ADMIN), SALES_MODULE, salesCustomers.listTallyLinks);
router.put('/sales-customers/tally-links', authenticate, authorize(ADMIN), SALES_MODULE, validate(v.customerTallyLinksSchema), salesCustomers.updateTallyLinks);
router.get('/sales-customers/:id', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, salesCustomers.getCustomer);
router.put('/sales-customers/:id', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, validate(v.appointedCustomerSchema), salesCustomers.updateCustomer);
router.delete('/sales-customers/:id', authenticate, authorize(ADMIN), salesCustomers.deleteCustomer);

// ---------- Sales Order module: reports ----------
// Role-scoped the way orders are: an exec's reports cover only the orders they
// booked, an admin sees the whole book and may narrow to one exec. The catalog
// hides Executive Performance from execs, and export/all is declared before
// /:type so it is not swallowed as a report name.
router.get('/sales-reports', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, salesReports.listReports);
router.get('/sales-reports/export/all', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, salesReports.exportAll);
router.get('/sales-reports/:type', authenticate, authorize(ADMIN, EXEC), SALES_MODULE, salesReports.getReport);

// ---------- Day End Report (admin only) ----------
// Sales, executive KPI, dues, production and closing stock for one IST day;
// the plan and the dues follow-up notes are the two things typed in here.
router.get('/day-end', authenticate, authorize(ADMIN), dayEnd.getDayEndReport);
router.put('/day-end/plan', authenticate, authorize(ADMIN), validate(v.dayEndPlanSchema), dayEnd.saveProductionPlan);
router.put('/day-end/follow-up', authenticate, authorize(ADMIN), validate(v.dayEndFollowUpSchema), dayEnd.saveFollowUp);

// ---------- Plant (PMS) ----------
// Purchase, receiving and QC, stores, production, stock count and costing —
// its own router, gated by the plant desks (User.modules pms_*).
router.use('/pms', require('./pms.routes'));

// ---------- In-app notifications (the header bell) ----------
router.get('/notifications', authenticate, notifications.listNotifications);
router.post('/notifications/read-all', authenticate, notifications.markAllRead);
router.post('/notifications/:id/read', authenticate, notifications.markRead);

// ---------- Web push notifications ----------
router.get('/push/public-key', authenticate, pushCtrl.publicKey);
router.post('/push/subscribe', authenticate, validate(v.pushSubscribeSchema), pushCtrl.subscribe);
router.post('/push/unsubscribe', authenticate, validate(v.pushUnsubscribeSchema), pushCtrl.unsubscribe);

// ---------- Reports (role-scoped: execs see their own leads, admin sees all) ----------
router.get('/reports', authenticate, reports.listReports);
router.get('/reports/export/all', authenticate, reports.exportAll);
// Manual "send now" for the automated daily digest (scheduled sends run
// in-process — see dailyReport.service).
router.post('/reports/daily-email', authenticate, authorize(ADMIN), emailLimiter, validate(v.dailyReportEmailSchema), reports.sendDailyEmail);
router.get('/reports/:type', authenticate, reports.getReport);

// ---------- Dashboards ----------
router.get('/dashboard/admin', authenticate, authorize(ADMIN), dashboard.adminAnalytics);
router.get('/dashboard/lead-tracker', authenticate, authorize(ADMIN), dashboard.leadTracker);
router.get('/dashboard/exec', authenticate, authorize(EXEC, PR), dashboard.execAnalytics);

// ---------- Activity Logs ----------
router.get('/activity-logs', authenticate, authorize(ADMIN), activity.listLogs);

// ---------- Per-user linked mailbox (Email settings; any signed-in user, own
// account only). PUT verifies the SMTP login live, so it shares the email
// rate limit.
router.get('/email-settings', authenticate, emailSettings.getEmailSettings);
router.put('/email-settings', authenticate, emailLimiter, validate(v.emailSettingsSchema), emailSettings.updateEmailSettings);
router.delete('/email-settings', authenticate, emailSettings.deleteEmailSettings);

// ---------- Settings ----------
router.get('/settings', authenticate, authorize(ADMIN), settings.getSettings);
router.put('/settings', authenticate, authorize(ADMIN), validate(v.settingsSchema), settings.updateSettings);
router.post('/settings/test-email', authenticate, authorize(ADMIN), emailLimiter, settings.testEmail);
// Meta Ads lead-form sheets (services/metaSync.service.js polls whichever are
// enabled here). Sync-now lets an admin confirm a newly-added sheet immediately.
router.get('/settings/meta-sheets', authenticate, authorize(ADMIN), settings.listMetaSheets);
router.post('/settings/meta-sheets', authenticate, authorize(ADMIN), validate(v.metaSheetSchema), settings.createMetaSheet);
router.put('/settings/meta-sheets/:id', authenticate, authorize(ADMIN), validate(v.metaSheetSchema.partial()), settings.updateMetaSheet);
router.delete('/settings/meta-sheets/:id', authenticate, authorize(ADMIN), settings.deleteMetaSheet);
router.post('/settings/meta-sheets/sync-now', authenticate, authorize(ADMIN), settings.syncMetaSheetsNow);

module.exports = router;
