const PDFDocument = require('pdfkit');
const brand = require('../config/brand');

/**
 * The purchase order as it goes to the vendor: who it is to, what is ordered
 * at what rate, where and by when to deliver. Same palette and layout idiom
 * as the sales order PDF (salesOrderPdf.service.js).
 */

const MAROON = '#6F0E13';
const GOLD = '#F1C53E';
const SLATE = '#454343';
const INK = '#2a2220';
const LIGHT = '#f4f1ec';
const BORDER = '#e2ddd7';
const M = 40;

// PDFKit's built-in fonts have no ₹ glyph, so amounts use the "Rs." prefix.
const inr2 = (n) => 'Rs. ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) =>
  d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }) : '-';
const fmtInstant = (d) =>
  d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '-';
const qtyText = (n, unit) => `${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`;

const COLS = [
  { key: 'idx', label: '#', w: 22, align: 'left' },
  { key: 'name', label: 'ITEM', w: 213, align: 'left' },
  { key: 'qty', label: 'QTY', w: 80, align: 'right' },
  { key: 'rate', label: 'RATE', w: 72, align: 'right' },
  { key: 'gst', label: 'GST', w: 40, align: 'right' },
  { key: 'amount', label: 'AMOUNT', w: 88, align: 'right' },
];

function pageFooter(doc) {
  const W = doc.page.width;
  const y = doc.page.height - 40;
  const savedBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.moveTo(M, y).lineTo(W - M, y).stroke(BORDER);
  doc.font('Helvetica').fontSize(6.8).fill(SLATE)
    .text(`${brand.legalEntity}  ·  ${brand.address}  ·  FSSAI: ${brand.fssai}`, M, y + 6, { width: W - 2 * M, align: 'center', lineBreak: false });
  doc.font('Helvetica-Oblique').fontSize(6.5).fill(MAROON)
    .text('Please quote the purchase order number on your challan and bill.', M, y + 17, { width: W - 2 * M, align: 'center', lineBreak: false });
  doc.page.margins.bottom = savedBottom;
  doc.fillColor(INK);
}

function tableHeader(doc, y) {
  const W = doc.page.width;
  doc.rect(M, y, W - 2 * M, 18).fill(MAROON);
  doc.fill('#ffffff').font('Helvetica-Bold').fontSize(7.5);
  let x = M + 6;
  for (const c of COLS) {
    doc.text(c.label, x, y + 5.5, { width: c.w - 8, align: c.align });
    x += c.w;
  }
  doc.fillColor(INK);
  return y + 18;
}

function newPage(doc, number) {
  doc.addPage();
  const W = doc.page.width;
  doc.rect(0, 0, W, 30).fill(MAROON);
  doc.rect(0, 30, W, 2).fill(GOLD);
  doc.fill('#ffffff').font('Helvetica-Bold').fontSize(10).text(brand.brandName, M, 9);
  doc.font('Helvetica').fontSize(8).fill(GOLD).text(`Purchase order ${number}`, M, 10, { width: W - 2 * M, align: 'right' });
  doc.fillColor(INK);
  pageFooter(doc);
  return 44;
}

/**
 * Draws the order into a PDF stream (pipe it to the response).
 * `po` is a populated PmsPo: vendor, lines.item, approval.approvedBy.
 */
function renderPoPdf(po) {
  const doc = new PDFDocument({ size: 'A4', margin: M });
  const W = doc.page.width;
  const CW = W - 2 * M;
  const bottom = () => doc.page.height - 60;

  // Brand header band
  doc.rect(0, 0, W, 80).fill(MAROON);
  doc.rect(0, 80, W, 3).fill(GOLD);
  doc.fill('#ffffff').font('Helvetica-Bold').fontSize(17).text(brand.brandName, M, 18);
  doc.font('Helvetica').fontSize(8).fill('#e7c4c6').text(brand.legalEntity, M, 42);
  doc.font('Helvetica-Bold').fontSize(13).fill('#ffffff').text('PURCHASE ORDER', M, 18, { width: CW, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(10).fill(GOLD).text(po.number, M, 37, { width: CW, align: 'right' });
  doc.font('Helvetica').fontSize(8).fill('#f1d4d6').text(`Date: ${fmtDate(po.date)}`, M, 53, { width: CW, align: 'right' });
  doc.fillColor(INK);
  pageFooter(doc);
  let y = 96;

  // Vendor and delivery, side by side. Heights are measured first so a long
  // address grows the card instead of running through it.
  const vendor = po.vendor || {};
  const half = CW / 2 - 16;
  const vendorLines = [
    vendor.address,
    vendor.gstin ? `GSTIN: ${vendor.gstin}` : null,
    [vendor.contactPerson, vendor.phone].filter(Boolean).join(' · ') || null,
    vendor.email || null,
  ].filter(Boolean);
  const shipLines = [
    brand.address,
    po.expectedDate ? `Deliver by: ${fmtDate(po.expectedDate)}` : null,
    po.paymentTerms ? `Payment: ${po.paymentTerms}` : null,
  ].filter(Boolean);
  doc.font('Helvetica-Bold').fontSize(11.5);
  const nameH = doc.heightOfString(po.vendorName, { width: half });
  const shipNameH = doc.heightOfString(brand.legalEntity, { width: half });
  doc.font('Helvetica').fontSize(8.5);
  const colH = (lines, head) => head + 4 + lines.reduce((s, l) => s + doc.heightOfString(l, { width: half }) + 2, 0);
  const cardH = Math.max(colH(vendorLines, nameH), colH(shipLines, shipNameH)) + 34;

  doc.roundedRect(M, y, CW, cardH, 6).fill(LIGHT);
  const column = (x, label, name, lines, h) => {
    doc.fill(SLATE).font('Helvetica-Bold').fontSize(7.5).text(label, x, y + 10);
    doc.font('Helvetica-Bold').fontSize(11.5).fill(MAROON).text(name, x, y + 21, { width: half });
    doc.font('Helvetica').fontSize(8.5).fill(SLATE);
    let cy = y + 21 + h + 4;
    for (const l of lines) {
      doc.text(l, x, cy, { width: half });
      cy += doc.heightOfString(l, { width: half }) + 2;
    }
  };
  column(M + 12, 'TO', po.vendorName, vendorLines, nameH);
  column(M + CW / 2 + 4, 'DELIVER TO', brand.legalEntity, shipLines, shipNameH);
  doc.fillColor(INK);
  y += cardH + 14;

  // Lines
  y = tableHeader(doc, y);
  // The vendor sees one line per item: the same item at the same rate, asked
  // for on different indents, is added together.
  const shown = [];
  for (const l of po.lines) {
    const key = `${l.item?._id || l.item}|${l.rate}|${l.gstPercent}`;
    const same = shown.find((x) => x.key === key);
    if (same) {
      same.qty += l.qty;
      if (l.note && !same.note.includes(l.note)) same.note = [same.note, l.note].filter(Boolean).join('; ');
    } else {
      shown.push({ key, item: l.item, qty: l.qty, rate: l.rate, gstPercent: l.gstPercent, note: l.note || '' });
    }
  }
  shown.forEach((l, i) => {
    const item = l.item || {};
    const name = item.name || 'Item';
    const sub = [item.code, item.hsn ? `HSN ${item.hsn}` : null, l.note || null].filter(Boolean).join('  ·  ');
    doc.font('Helvetica-Bold').fontSize(8.8);
    const nameW = COLS[1].w - 8;
    const rowH = Math.max(22, doc.heightOfString(name, { width: nameW }) + (sub ? 11 : 0) + 9);
    if (y + rowH > bottom()) y = tableHeader(doc, newPage(doc, po.number));
    if (i % 2 === 1) doc.rect(M, y, CW, rowH).fill('#faf8f5');
    doc.fillColor(INK);
    const amount = l.qty * l.rate;
    const cells = {
      idx: String(i + 1),
      qty: qtyText(l.qty, item.unit),
      rate: inr2(l.rate),
      gst: l.gstPercent ? `${l.gstPercent}%` : '-',
      amount: inr2(amount),
    };
    let x = M + 6;
    for (const c of COLS) {
      if (c.key === 'name') {
        doc.font('Helvetica-Bold').fontSize(8.8).fill(INK).text(name, x, y + 5, { width: nameW });
        if (sub) doc.font('Helvetica').fontSize(7.2).fill(SLATE).text(sub, x, y + 5 + doc.heightOfString(name, { width: nameW }) + 1, { width: nameW, lineBreak: false });
      } else {
        doc.font(c.key === 'amount' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fill(INK)
          .text(cells[c.key], x, y + 6, { width: c.w - 8, align: c.align, lineBreak: false });
      }
      x += c.w;
    }
    y += rowH;
    doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.5).stroke(BORDER);
  });

  // Totals
  if (y + 96 > bottom()) y = newPage(doc, po.number);
  y += 10;
  const tx = M + CW - 230;
  const totalRow = (label, value, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10.5 : 9).fill(bold ? MAROON : SLATE).text(label, tx, y, { width: 110 });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10.5 : 9).fill(bold ? MAROON : INK).text(value, tx + 110, y, { width: 120, align: 'right' });
    y += bold ? 18 : 14;
  };
  totalRow('Value of goods', inr2(po.subtotal));
  totalRow('GST', inr2(po.gstAmount));
  doc.moveTo(tx, y).lineTo(M + CW, y).lineWidth(0.8).stroke(MAROON);
  y += 5;
  totalRow('Order total', inr2(po.total), true);

  // Terms and sign-off
  const terms = [
    'Deliver with your challan or bill quoting this purchase order number.',
    'Goods are accepted after our quality check; rejected goods go back at your cost.',
    'Quantities and rates are as on this order — anything different needs our purchase desk’s consent before dispatch.',
  ];
  if (po.notes) terms.unshift(po.notes);
  doc.font('Helvetica').fontSize(8);
  const termsH = terms.reduce((s, t) => s + doc.heightOfString(`•  ${t}`, { width: CW }) + 3, 0);
  if (y + termsH + 80 > bottom()) y = newPage(doc, po.number);
  y += 10;
  doc.font('Helvetica-Bold').fontSize(8).fill(SLATE).text('TERMS', M, y);
  y += 12;
  doc.font('Helvetica').fontSize(8).fill(INK);
  for (const t of terms) {
    doc.text(`•  ${t}`, M, y, { width: CW });
    y += doc.heightOfString(`•  ${t}`, { width: CW }) + 3;
  }
  y += 26;
  const approver = po.approval?.approvedBy?.name;
  doc.moveTo(M + CW - 190, y).lineTo(M + CW, y).lineWidth(0.6).stroke(SLATE);
  doc.font('Helvetica-Bold').fontSize(8.5).fill(INK).text(`For ${brand.legalEntityShort}`, M + CW - 190, y + 4, { width: 190, align: 'right' });
  doc.font('Helvetica').fontSize(7.8).fill(SLATE).text(
    approver ? `Approved by ${approver} on ${fmtInstant(po.approval.approvedAt)}` : `Approved on ${fmtInstant(po.approval?.approvedAt)}`,
    M + CW - 190, y + 16, { width: 190, align: 'right' }
  );

  doc.end();
  return doc;
}

module.exports = { renderPoPdf };
