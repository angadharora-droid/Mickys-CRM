const mongoose = require('mongoose');

/**
 * Singleton settings document (key = "global").
 * Email settings configured here override .env SMTP values.
 */
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    email: {
      host: { type: String, default: '' },
      port: { type: Number, default: 587 },
      secure: { type: Boolean, default: false },
      user: { type: String, default: '' },
      pass: { type: String, default: '' },
      from: { type: String, default: '' },
      enabled: { type: Boolean, default: true },
      // Central mailbox BCC'd on every generated sales kit
      kitInbox: { type: String, default: '' },
    },
    company: {
      name: { type: String, default: "Micky's" },
      address: { type: String, default: '' },
      phone: { type: String, default: '' },
      email: { type: String, default: '' },
      gstNumber: { type: String, default: '' },
    },
    // Export Kit inputs that are commercial policy rather than per-country data:
    // the container options a full-load shipment can book, each with its rated
    // capacity band and the fixed factory-to-port transportation cost.
    export: {
      containers: {
        ft20: {
          label: { type: String, default: '20 ft Container' },
          capacityTonsMin: { type: Number, default: 15 },
          capacityTonsMax: { type: Number, default: 16 },
          portTransportInr: { type: Number, default: 75000 },
        },
        ft40: {
          label: { type: String, default: '40 ft Container' },
          capacityTonsMin: { type: Number, default: 20 },
          capacityTonsMax: { type: Number, default: 21 },
          portTransportInr: { type: Number, default: 95000 },
        },
      },
      // Standard Mixed-Load FOB assumptions (from the official FOB price list
      // workbook): one shared payload/overhead plus per-load commercials. The
      // FOB selling price is computed from these + the FobItem cost master:
      //   logistics ₹/kg = commonCostInr / payloadKg × (1 + bufferPercent%)
      //   price = (COGS × (1 + overheadPercent%) + logistics × net wt) / (1 − marginPercent%)
      fob: {
        payloadKg: { type: Number, default: 18000 },
        overheadPercent: { type: Number, default: 25 },
        variants: {
          ft20: {
            label: { type: String, default: '20 ft FCL' },
            commonCostInr: { type: Number, default: 75000 },
            bufferPercent: { type: Number, default: 10 },
            marginPercent: { type: Number, default: 25 },
          },
          ft40: {
            label: { type: String, default: '40 ft FCL' },
            commonCostInr: { type: Number, default: 90000 },
            bufferPercent: { type: Number, default: 15 },
            marginPercent: { type: Number, default: 20 },
          },
          ton5: {
            label: { type: String, default: '5 Ton Mixed Load' },
            commonCostInr: { type: Number, default: 76060 },
            bufferPercent: { type: Number, default: 15 },
            marginPercent: { type: Number, default: 25 },
          },
        },
      },
      // Boilerplate printed under the FOB price list card, one clause per line
      // (the workbook's "Standard Quotation Conditions").
      fobRateCardTerms: {
        type: String,
        default: [
          'Prices are FOB Nhava Sheva, Incoterms® 2020 — ocean freight and insurance are quoted separately based on destination port and booking date.',
          'Rates are based on one standard mixed-load consignment with approximately 18 MT saleable payload per FCL.',
          'Minimum commercial order: one mixed-load FCL, subject to minimum SKU quantities.',
          'Rates are valid for 48 hours from the card date only.',
          'The final proforma invoice may be adjusted if actual container utilisation is materially below the standard payload.',
          'Exports are zero-rated under GST (supply under LUT); prices exclude destination-country duties, taxes and clearance charges.',
          'Subject to Nagpur jurisdiction.',
        ].join('\n'),
      },
      // Boilerplate printed under the export rate card table, one clause per line.
      rateCardTerms: {
        type: String,
        default: [
          "Rates are quoted per pack and include the shipment's apportioned logistics as itemised on this card.",
          'Exports are zero-rated under GST (supply under LUT); prices exclude destination-country duties, taxes and clearance charges.',
          'Rates are indicative until confirmed by proforma invoice and are valid for 48 hours from the card date.',
          'Subject to Nagpur jurisdiction.',
        ].join('\n'),
      },
    },
    // Sales order module. Accounts have to see an order the moment it is
    // agreed, not when someone remembers to forward it, so confirming an order
    // can mail its PDF straight to the accounts desk. Off until an admin turns
    // it on and lists the addresses.
    salesOrder: {
      accountsEmails: { type: [String], default: [] },
      emailAccountsOnConfirm: { type: Boolean, default: false },
      // Monthly invoiced-revenue target (Rs., as billed in Tally). The daily
      // report compares month-to-date invoicing against the pro-rated target
      // and calls it on track or behind; 0 means no target, no verdict.
      monthlyRevenueTarget: { type: Number, default: 0 },
      // GST defaults for orders booked against plain Tally ledgers (an
      // appointed customer's frozen list carries its own): the rate (%) a new
      // line starts with, and whether typed rates are exclusive or inclusive
      // of GST. 5% is the rate on most of the range.
      defaultGst: { type: Number, default: 5, min: 0, max: 100 },
      gstBasis: { type: String, enum: ['exclusive', 'inclusive'], default: 'exclusive' },
    },
    // Confirmed orders go into Tally as Sales Order vouchers: the stock TDL
    // (mickys-stock.tdl) collects them from the CRM and creates them (see
    // services/tallyOrder.service.js). Test mode books every order against
    // one dummy ledger with a TEST/ order number so nobody invoices it; live
    // mode books it against the customer's own ledger. Names must match Tally
    // exactly; {rate} in a GST ledger name is the rate on that ledger (2.5 for
    // CGST on a 5% item, 5 for IGST).
    tallyOrders: {
      enabled: { type: Boolean, default: false },
      mode: { type: String, enum: ['test', 'live'], default: 'test' },
      testLedger: { type: String, trim: true, default: 'TEST' },
      // The one Tally company whose pushes the CRM takes (exact name as Tally
      // shows it); '' = any CENTRE POINT company. services/tallyCompany.service.js
      // No default: locking to the name as shown on Tally's company list
      // refused every push (2026-10-06) — the name Tally sends differs. Pick
      // it on the Tally card from the names pushes actually carried.
      company: { type: String, trim: true, default: '' },
      voucherType: { type: String, trim: true, default: 'Sales Order' },
      godown: { type: String, trim: true, default: 'PRIMARY PACKAGING SFG' },
      salesLedger: { type: String, trim: true, default: 'Sales A/c' },
      cgstLedger: { type: String, trim: true, default: 'OUTPUT CGST @ {rate}%' },
      sgstLedger: { type: String, trim: true, default: 'OUTPUT SGST @ {rate}%' },
      igstLedger: { type: String, trim: true, default: 'OUTPUT IGST @ {rate}%' },
      // Blank = no rounding; otherwise the total is rounded to the rupee
      // through this ledger, as accounts do on their own orders.
      roundOffLedger: { type: String, trim: true, default: 'Round Off' },
      // Orders confirmed before this moment are never sent — they predate the
      // switch-on and accounts may already have keyed them by hand. Stamped
      // the first time the feature is switched on.
      sendFrom: { type: Date, default: null },
      // Bookkeeping from the Tally side, shown on the settings screen.
      lastPullAt: { type: Date, default: null }, // add-on last collected orders
      lastPullCount: { type: Number, default: 0 },
      lastSeenAt: { type: Date, default: null }, // add-on last reported Tally's sales orders
      lastSeenCount: { type: Number, default: 0 },
      lastTdlVersion: { type: String, default: '' },
    },
    // Daily email digest. lastSentDay is bookkeeping — the last IST day
    // (YYYY-MM-DD) whose report was emailed, so restarts/redeploys never send
    // a day twice. The rest is the schedule an admin sets in the app; a null
    // hour/minute or an empty recipient list falls back to the environment
    // (DAILY_REPORT_HOUR_IST / _MINUTE_IST / _TO), see dailyReport.service.
    dailyReport: {
      lastSentDay: { type: String, default: '' },
      enabled: { type: Boolean, default: true },
      to: { type: [String], default: [] },
      hourIst: { type: Number, default: null, min: 0, max: 23 },
      minuteIst: { type: Number, default: null, min: 0, max: 59 },
    },
    // Admin Day End Report (services/dayEndReport.service.js). Daily targets
    // per sales executive; how many days before expiry a batch turns a SKU
    // CRITICAL; how far today's production cost per kg may rise above the
    // historical average before it is flagged; and the SKU families the
    // closing-stock table lists by name — an item belongs to the first family
    // whose keywords appear in its Tally name, everything else is "Other SKU".
    dayEnd: {
      targets: {
        visits: { type: Number, default: 2, min: 0 },
        calls: { type: Number, default: 5, min: 0 },
        leads: { type: Number, default: 3, min: 0 },
      },
      expiryWarnDays: { type: Number, default: 30, min: 0, max: 730 },
      costTolerancePct: { type: Number, default: 5, min: 0, max: 100 },
      families: {
        type: [
          {
            _id: false,
            label: { type: String, trim: true, required: true },
            keywords: { type: [String], default: [] },
          },
        ],
        default: () => [
          { label: 'Yellow Gravy', keywords: ['YELLOW GRAVY'] },
          { label: 'Makhani Gravy', keywords: ['MAKHANI GRAVY', 'MAKHNI GRAVY'] },
          { label: 'Malabari Gravy', keywords: ['MALABAR', 'MALABHAR'] },
        ],
      },
    },
    // Meta (Facebook/Instagram) lead-form sheets the sync job pulls from (see
    // services/metaSync.service.js). Ad accounts land leads in whichever sheet
    // that form's Meta connector is wired to, so more than one may need
    // watching at once — an admin adds/edits/removes them here instead of
    // editing environment variables and redeploying.
    metaSheets: {
      type: [
        {
          label: { type: String, default: '', trim: true },
          // The URL as pasted, kept verbatim so the admin can recognise it later.
          url: { type: String, default: '', trim: true },
          sheetId: { type: String, required: true },
          gid: { type: String, default: '0' },
          enabled: { type: Boolean, default: true },
          // Bookkeeping from the most recent sync attempt, shown in the UI.
          lastSyncAt: { type: Date, default: null },
          lastResult: { type: String, default: '' },
          lastError: { type: String, default: '' },
        },
      ],
      default: [],
    },
    // Lead score card — points per milestone (services/leadScore.service.js
    // holds the rule list; these are the weights an admin can tune). Changing
    // them recomputes every lead's stored score.
    leadScore: {
      points: {
        newLead: { type: Number, default: 0 },
        kitGenerated: { type: Number, default: 10 },
        kitDelivered: { type: Number, default: 10 },
        sampleGiven: { type: Number, default: 10 },
        visitDone: { type: Number, default: 20 },
        feedbackTaken: { type: Number, default: 5 },
        callsDone: { type: Number, default: 10 },
        clientMade: { type: Number, default: 20 },
        sampleOrder: { type: Number, default: 10 },
        repeatOrder: { type: Number, default: 5 },
      },
      // How many logged calls earn the "calls done" points.
      callsRequired: { type: Number, default: 2, min: 1 },
    },
    // Plant (PMS). Approval limits decide what waits for management: 0 on a
    // "…Above" limit means every such paper needs approval. makingCostPerKg
    // adds labour, gas and power to a batch's cost once there is a figure to
    // trust (0 = material cost only).
    pms: {
      goLiveDate: { type: String, default: '' }, // IST 'YYYY-MM-DD'; '' until opening stock is posted
      // When the plant entries were last cleared (pmsTrialClear.service).
      trialClearedAt: { type: Date, default: null },
      approvals: {
        indentAbove: { type: Number, default: 0, min: 0 }, // purchase indent value at the last price paid (Rs.)
        poAbove: { type: Number, default: 50000, min: 0 }, // PO value before GST (Rs.) — above it management approves; 0 = every PO
        rateTolerancePct: { type: Number, default: 0, min: 0, max: 100 }, // rate over the vendor rate list
        wastageAbove: { type: Number, default: 1000, min: 0 }, // wastage note value (Rs.)
        sampleAbove: { type: Number, default: 1000, min: 0 }, // free sample note value (Rs.)
        recountPct: { type: Number, default: 5, min: 0, max: 100 }, // count difference that asks for a recount
      },
      makingCostPerKg: { type: Number, default: 0, min: 0 },
      expiryWarnDays: { type: Number, default: 30, min: 0, max: 730 },
      // What the production form offers for "shift" and "line". An empty
      // list takes that question off the form.
      shifts: { type: [String], default: () => ['Day', 'Night'] },
      lines: { type: [String], default: () => ['Line 1', 'Line 2'] },
      // The retorts a batch can go into (user, 2026-12-19: picked while the
      // batch is being made). An empty list takes it off the form.
      retorts: { type: [String], default: () => ['Retort 1', 'Retort 2'] },
      // FG dispatch screen offers the CRM's invoiced sales orders to send
      // against. Off until the FG items are tied to their Tally names.
      dispatchLink: { type: Boolean, default: false },
      // The most kilos of one product cooked in a day: above it the monthly
      // plan puts a product on several days. 0 = no limit, the whole quantity
      // is cooked in one go — the user's choice, 2026-12-19.
      maxCookKg: { type: Number, default: 0, min: 0 },
      // An approved monthly plan writes its day targets (pouches, by the
      // item's Tally name) as the Day End Report's planned production. Off
      // until the pouch items carry their Tally names.
      planFeedsDayEnd: { type: Boolean, default: false },
    },
    // Defaults merged into every generated kit's term sheet / quotation.
    kit: {
      defaultPaymentTerms: { type: String, default: '100% advance against proforma invoice.' },
      defaultCreditPeriod: { type: String, default: 'Nil' },
      termsAndConditions: {
        type: String,
        default:
          'Rates are exclusive of GST unless stated. Prices valid for 15 days from quotation date. ' +
          'Goods once sold will not be taken back. Subject to Nagpur jurisdiction.',
      },
    },
  },
  { timestamps: true }
);

settingSchema.statics.getGlobal = async function () {
  let doc = await this.findOne({ key: 'global' });
  if (!doc) doc = await this.create({ key: 'global' });
  return doc;
};

module.exports = mongoose.model('Setting', settingSchema);
