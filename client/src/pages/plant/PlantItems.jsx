import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ITEM_TYPES, ITEM_TYPE_LABELS, ITEM_TYPE_SHORT, UNITS, fmtMoney, fmtQty } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import TableSkeleton from '@/components/shared/TableSkeleton';
import Pagination from '@/components/shared/Pagination';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Chip, Field, FilterChip, NumberField, Segmented, TypeChip } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import ItemCardDialog from '@/components/plant/ItemCardDialog';
import LoadError from '@/components/plant/LoadError';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import {
  CheckCircle2, ChevronDown, ChevronRight, ClipboardPaste, Loader2, Package, Pencil, Plus, Search, Trash2, TriangleAlert, X,
} from 'lucide-react';

const DEFAULT_UNIT = { rm: 'kg', pm: 'pcs', sfg: 'pouch', fg: 'box' };
const TYPE_OPTIONS = ITEM_TYPES.map((t) => ({ value: t, label: ITEM_TYPE_SHORT[t] }));
// New items are never FG (boxed) any more: boxes hold any pouches, mixed, so
// the FG store keeps packed pouches (SFG items). Old FG items still open and save.
const NEW_TYPE_OPTIONS = TYPE_OPTIONS.filter((o) => o.value !== 'fg');
const newItemType = (t) => (t && t !== 'fg' ? t : 'rm');

/** What the plant needs to know about an item beyond its name, in one line. */
function itemDetail(item) {
  if (item.type === 'sfg') {
    return item.packGrams > 0 ? `${fmtQty(item.packGrams)} g pouch` : <Chip tone="warn" icon={TriangleAlert}>Pouch weight not set</Chip>;
  }
  if (item.type === 'fg') {
    return item.madeFrom?.name && item.unitsPerPack > 0
      ? `Old boxed item · ${fmtQty(item.unitsPerPack)} × ${item.madeFrom.name}`
      : 'Old boxed item';
  }
  return item.trackExpiry ? 'Batch and expiry kept' : '—';
}

// ---------------------------------------------------------------------------
// Add / edit one item
// ---------------------------------------------------------------------------

const blankForm = (type = 'rm') => ({
  type, name: '', unit: DEFAULT_UNIT[type], category: '', minLevel: '', tallyName: '', trackExpiry: false, shelfLifeDays: '',
  packGrams: '', pouchItem: null, gstPercent: '', hsn: '', qcChecklist: '',
  code: '', isActive: true, primaryVendor: 'none', sellingPrice: '',
});

const formFrom = (item) => ({
  type: item.type,
  name: item.name,
  unit: item.unit,
  category: item.category || '',
  minLevel: item.minLevel || '',
  tallyName: item.tallyName || '',
  trackExpiry: Boolean(item.trackExpiry),
  shelfLifeDays: item.shelfLifeDays || '',
  packGrams: item.packGrams || '',
  pouchItem: item.pouchItem || null,
  gstPercent: item.gstPercent || '',
  sellingPrice: item.sellingPrice || '',
  hsn: item.hsn || '',
  qcChecklist: (item.qcChecklist || []).join('\n'),
  code: item.code || '',
  isActive: item.isActive !== false,
  primaryVendor: item.primaryVendor?._id || item.primaryVendor || 'none',
});

/**
 * Add or edit an item. `preset` fills a new item's form (the recipe master uses
 * it to add a pouch size). A new item cannot be FG (boxed); an old FG item
 * keeps its kind when edited. `onDeleted` (admin only) adds the delete button.
 */
export function ItemDialog({ open, item, defaultType, preset, title, onClose, onSaved, onDeleted }) {
  const [form, setForm] = useState(blankForm());
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false); // delete for good?
  const [more, setMore] = useState(false);
  const [tallyNames, setTallyNames] = useState([]);
  const [vendors, setVendors] = useState([]);
  const editing = Boolean(item);

  useEffect(() => {
    if (!open) return;
    if (item) setForm(formFrom(item));
    else {
      const type = newItemType(preset?.type || defaultType);
      setForm({ ...blankForm(type), ...(preset || {}), type });
    }
    setErrors({});
    setMore(false);
    setAsking(false);
    api.get('/pms/items/tally').then((res) => setTallyNames(res.data.data.map((t) => t.name))).catch(() => setTallyNames([]));
    api.get('/pms/vendors', { params: { limit: 200 } })
      .then((res) => setVendors(res.data.data.filter((v) => v.isActive !== false)))
      .catch(() => setVendors([]));
  }, [open, item, defaultType, preset]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
  };
  const setType = (type) => setForm((f) => ({ ...f, type, unit: editing ? f.unit : DEFAULT_UNIT[type] }));

  const isMade = form.type === 'sfg' || form.type === 'fg';

  const submit = async (e) => {
    e.preventDefault();
    const found = {};
    if (form.name.trim().length < 2) found.name = 'Give the item a name';
    if (form.type === 'sfg' && !(Number(form.packGrams) > 0)) found.packGrams = 'Enter the weight of one filled pouch';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`item-${first}`)?.focus();
      return;
    }

    const body = {
      type: form.type,
      name: form.name.trim(),
      unit: form.unit,
      category: form.category.trim(),
      minLevel: Number(form.minLevel) || 0,
      tallyName: form.tallyName.trim(),
      trackExpiry: isMade ? true : form.trackExpiry,
      shelfLifeDays: Number(form.shelfLifeDays) || 0,
      packGrams: Number(form.packGrams) || 0,
      pouchItem: form.pouchItem?._id || null,
      gstPercent: Number(form.gstPercent) || 0,
      // Left out when this desk was not shown the price and typed none, so the saved price stays.
      sellingPrice: !isMade || (form.sellingPrice === '' && item && item.sellingPrice === undefined) ? undefined : Number(form.sellingPrice) || 0,
      hsn: form.hsn.trim(),
      qcChecklist: form.qcChecklist.split('\n').map((l) => l.trim()).filter(Boolean),
      code: form.code.trim(),
      isActive: form.isActive,
      primaryVendor: !isMade && form.primaryVendor !== 'none' ? form.primaryVendor : null,
    };
    setBusy(true);
    try {
      const res = editing ? await api.put(`/pms/items/${item._id}`, body) : await api.post('/pms/items', body);
      toast.success(res.data.message);
      onSaved(res.data.data);
      onClose();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const onDelete = async () => {
    setBusy(true);
    try {
      const res = await api.delete(`/pms/items/${item._id}`);
      toast.success(res.data.message);
      onDeleted();
      onClose();
    } catch (err) {
      toast.error(apiError(err), { duration: 10000 });
      setAsking(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title || (editing ? 'Edit item' : 'Add an item')}</DialogTitle>
          <DialogDescription>
            {editing ? `${item.code} · stock is kept against this name.` : 'Stock is kept against this name from the first entry onwards.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Kind of item" hint={ITEM_TYPE_LABELS[form.type]}>
            <Segmented aria-label="Kind of item" value={form.type} onChange={setType} options={item?.type === 'fg' ? TYPE_OPTIONS : NEW_TYPE_OPTIONS} />
          </Field>

          <Field label="Name" htmlFor="item-name" required error={errors.name}>
            <Input id="item-name" className="h-11 sm:h-10" value={form.name} onChange={set('name')} maxLength={120} autoComplete="off" aria-invalid={Boolean(errors.name)} placeholder={form.type === 'sfg' ? 'e.g. Mango Pickle 200 g pouch' : form.type === 'fg' ? 'e.g. Mango Pickle 200 g × 40 box' : 'e.g. Mustard oil'} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Unit" required hint="The unit stock is counted in.">
              <Select value={form.unit} onValueChange={set('unit')}>
                <SelectTrigger className="h-11 sm:h-10" aria-label="Unit"><SelectValue /></SelectTrigger>
                <SelectContent>{UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Minimum level" htmlFor="item-minLevel" hint="Shown as Low when the store falls below this.">
              <NumberField id="item-minLevel" unit={form.unit} value={form.minLevel} onChange={set('minLevel')} placeholder="0" />
            </Field>
          </div>

          <Field label="Category" htmlFor="item-category" hint="Optional — spices, oils, pouches, cartons…">
            <Input id="item-category" className="h-11 sm:h-10" value={form.category} onChange={set('category')} maxLength={60} autoComplete="off" />
          </Field>

          {!isMade && (
            <Field label="Primary vendor" hint="Who it is normally bought from. Purchase indents put it under this vendor; purchase can still pick another.">
              <Select value={form.primaryVendor} onValueChange={set('primaryVendor')}>
                <SelectTrigger className="h-11 sm:h-10" aria-label="Primary vendor"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not set</SelectItem>
                  {vendors.map((v) => <SelectItem key={v._id} value={v._id}>{v.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          )}

          {!isMade && (
            <div className="rounded-lg border p-3">
              <label className="flex min-h-11 cursor-pointer items-start gap-3">
                <Checkbox className="mt-0.5 h-5 w-5" checked={form.trackExpiry} onCheckedChange={(v) => set('trackExpiry')(Boolean(v))} />
                <span>
                  <span className="block text-sm font-medium">Keep batch no. and expiry for this item</span>
                  <span className="block text-xs text-muted-foreground">Tick for material that can go bad. The store then issues the oldest batch first.</span>
                </span>
              </label>
              {form.trackExpiry && (
                <Field className="mt-3" label="Shelf life" htmlFor="item-shelfLifeDays" hint="Fills in the expiry date on receipt. Leave blank to type it each time.">
                  <NumberField id="item-shelfLifeDays" unit="days" inputMode="numeric" value={form.shelfLifeDays} onChange={set('shelfLifeDays')} />
                </Field>
              )}
            </div>
          )}

          {form.type === 'sfg' && (
            <div className="space-y-4 rounded-lg border p-3">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Weight of one pouch" htmlFor="item-packGrams" required error={errors.packGrams} hint="Tells how many pouches a batch fills.">
                  <NumberField id="item-packGrams" unit="g" value={form.packGrams} onChange={set('packGrams')} aria-invalid={Boolean(errors.packGrams)} />
                </Field>
                <Field label="Shelf life" htmlFor="item-shelfLifeDays" hint="From the day it is made.">
                  <NumberField id="item-shelfLifeDays" unit="days" inputMode="numeric" value={form.shelfLifeDays} onChange={set('shelfLifeDays')} />
                </Field>
                <Field label="Selling price" htmlFor="item-sellingPrice" hint={`₹ for one ${form.type === 'sfg' ? 'pouch' : 'box'}, before GST. Values a stock count at selling price.`}>
                  <NumberField id="item-sellingPrice" prefix="₹" unit={form.type === 'sfg' ? '/pouch' : '/box'} value={form.sellingPrice} onChange={set('sellingPrice')} placeholder="0" />
                </Field>
              </div>
              <Field label="Empty pouch used" htmlFor="item-pouchItem" hint="The usual one. The recipe starts from it, and can use another.">
                <ItemPicker id="item-pouchItem" types={['pm']} value={form.pouchItem} onChange={set('pouchItem')} placeholder="Search packing material…" />
              </Field>
            </div>
          )}

          {form.type === 'fg' && (
            <div className="space-y-3 rounded-lg border p-3">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Shelf life" htmlFor="item-shelfLifeDays" hint="From the day it is made.">
                  <NumberField id="item-shelfLifeDays" unit="days" inputMode="numeric" value={form.shelfLifeDays} onChange={set('shelfLifeDays')} />
                </Field>
                <Field label="Selling price" htmlFor="item-sellingPrice" hint={`₹ for one ${form.type === 'sfg' ? 'pouch' : 'box'}, before GST. Values a stock count at selling price.`}>
                  <NumberField id="item-sellingPrice" prefix="₹" unit={form.type === 'sfg' ? '/pouch' : '/box'} value={form.sellingPrice} onChange={set('sellingPrice')} placeholder="0" />
                </Field>
              </div>
              <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
                Old boxed item. Boxes now hold any pouches, mixed — pack them on Packing into Boxes; FG recipes are in the Recipe Master.
              </p>
            </div>
          )}

          <div>
            <button
              type="button"
              aria-expanded={more}
              onClick={() => setMore((m) => !m)}
              className="flex min-h-11 w-full items-center justify-between rounded-lg px-1 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              More details (Tally name, GST, QC checks)
              <ChevronDown className={cn('h-4 w-4 transition-transform', more && 'rotate-180')} />
            </button>
            {more && (
              <div className="mt-2 space-y-4">
                <Field label="Name in Tally" htmlFor="item-tallyName" hint="Only if Tally calls it something else.">
                  <Input id="item-tallyName" className="h-11 sm:h-10" list="plant-tally-items" value={form.tallyName} onChange={set('tallyName')} maxLength={160} autoComplete="off" />
                  <datalist id="plant-tally-items">{tallyNames.map((n) => <option key={n} value={n} />)}</datalist>
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="GST" htmlFor="item-gstPercent">
                    <NumberField id="item-gstPercent" unit="%" value={form.gstPercent} onChange={set('gstPercent')} />
                  </Field>
                  <Field label="HSN code" htmlFor="item-hsn">
                    <Input id="item-hsn" className="h-11 sm:h-10" inputMode="numeric" value={form.hsn} onChange={set('hsn')} maxLength={20} autoComplete="off" />
                  </Field>
                </div>
                {!isMade && (
                  <Field label="QC checks on receipt" htmlFor="item-qcChecklist" hint="One check per line. QC ticks these when the material arrives.">
                    <Textarea id="item-qcChecklist" rows={3} value={form.qcChecklist} onChange={set('qcChecklist')} placeholder={'Colour and smell normal\nNo foreign matter\nMoisture within limit'} />
                  </Field>
                )}
                <Field label="Item code" htmlFor="item-code" hint={editing ? undefined : 'Leave blank and the next code is given automatically.'}>
                  <Input id="item-code" className="h-11 font-mono uppercase sm:h-10" value={form.code} onChange={set('code')} maxLength={30} autoComplete="off" placeholder={`${ITEM_TYPE_SHORT[form.type] === 'Packing' ? 'PM' : ITEM_TYPE_SHORT[form.type]}-0001`} />
                </Field>
                {editing && (
                  <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3">
                    <Checkbox className="mt-0.5 h-5 w-5" checked={form.isActive} onCheckedChange={(v) => set('isActive')(Boolean(v))} />
                    <span>
                      <span className="block text-sm font-medium">In use</span>
                      <span className="block text-xs text-muted-foreground">Untick to hide the item from new entries. Its stock and history stay.</span>
                    </span>
                  </label>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
            {editing && onDeleted && (
              <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto" onClick={() => setAsking(true)} disabled={busy}>
                <Trash2 className="h-4 w-4" /> Delete item
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy}>
              {busy && !asking && <Loader2 className="h-4 w-4 animate-spin" />}
              {editing ? 'Save item' : 'Add item'}
            </Button>
          </DialogFooter>
        </form>
        {editing && onDeleted && (
          <ConfirmDialog
            open={asking}
            onOpenChange={(v) => !busy && setAsking(v)}
            title={`Delete ${item.name}?`}
            description={`${item.code} is removed for good. It works only for an item with no stock entries that no recipe or paper uses; otherwise nothing is deleted and you are told what uses it.`}
            confirmLabel="Delete item"
            loading={busy}
            onConfirm={onDelete}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Paste a list from Excel
// ---------------------------------------------------------------------------

const UNIT_ALIASES = {
  kgs: 'kg', kilogram: 'kg', kilograms: 'kg', gm: 'g', gms: 'g', gram: 'g', grams: 'g',
  l: 'ltr', lt: 'ltr', ltrs: 'ltr', litre: 'ltr', litres: 'ltr', liter: 'ltr', liters: 'ltr',
  pc: 'pcs', piece: 'pcs', pieces: 'pcs', no: 'nos', 'no.': 'nos', number: 'nos', numbers: 'nos',
  pouches: 'pouch', boxes: 'box', packet: 'pkt', packets: 'pkt', pkts: 'pkt', rolls: 'roll', bags: 'bag', tins: 'tin',
};

/** Rows copied from Excel arrive tab-separated: Name, Unit, Category, Minimum, Tally name. */
function parsePaste(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const seen = new Set();
  const rows = [];
  lines.forEach((line, i) => {
    const [name = '', unitRaw = '', category = '', minRaw = '', tallyName = ''] = line.split('\t').map((c) => c.trim());
    if (i === 0 && /^(item|item name|name|particulars)$/i.test(name)) return; // a header row
    const row = { name, category, tallyName, unit: '', minLevel: 0, problem: '', note: '' };
    const unit = unitRaw.toLowerCase();
    if (UNITS.includes(unit)) row.unit = unit;
    else if (UNIT_ALIASES[unit]) row.unit = UNIT_ALIASES[unit];
    else if (unit) row.note = `Unit “${unitRaw}” is not on the list — the default unit is used`;
    const min = Number(String(minRaw).replace(/,/g, ''));
    if (minRaw && Number.isFinite(min) && min >= 0) row.minLevel = min;
    else if (minRaw) row.note = row.note || `Minimum “${minRaw}” is not a number — left at 0`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (name.length < 2) row.problem = 'No name';
    else if (name.length > 120) row.problem = 'Name is too long';
    else if (seen.has(key)) row.problem = 'Twice in this list';
    seen.add(key);
    rows.push(row);
  });
  return rows;
}

function BulkDialog({ open, defaultType, onClose, onSaved }) {
  const [type, setType] = useState('rm');
  const [unit, setUnit] = useState('kg');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open) return;
    const t = newItemType(defaultType);
    setType(t);
    setUnit(DEFAULT_UNIT[t]);
    setText('');
    setResult(null);
  }, [open, defaultType]);

  const rows = useMemo(() => parsePaste(text), [text]);
  const ready = rows.filter((r) => !r.problem);
  const skipped = rows.length - ready.length;

  const submit = async () => {
    setBusy(true);
    try {
      const res = await api.post('/pms/items/bulk', {
        type,
        unit,
        rows: ready.map((r) => ({ name: r.name, unit: r.unit || undefined, category: r.category.slice(0, 60), minLevel: r.minLevel, tallyName: r.tallyName.slice(0, 160) })),
      });
      setResult(res.data.data);
      onSaved();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Paste items from Excel</DialogTitle>
          <DialogDescription>
            Copy the rows in Excel and paste them below. Columns, left to right: <strong>Name</strong>, Unit, Category, Minimum level, Name in Tally. Only the name is needed.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <>
            <div className="flex items-start gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="min-w-0 text-sm">
                <p className="font-semibold">{result.added} item{result.added === 1 ? '' : 's'} added</p>
                {result.skipped.length > 0 && (
                  <>
                    <p className="mt-1">{result.skipped.length} already on the list, left as they are:</p>
                    <p className="mt-1 max-h-32 overflow-y-auto text-xs opacity-90">{result.skipped.join(' · ')}</p>
                  </>
                )}
              </div>
            </div>
            <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
              <Button variant="outline" onClick={() => { setText(''); setResult(null); }}>Paste another list</Button>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-[1fr_150px]">
              <Field label="These are all" hint={ITEM_TYPE_LABELS[type]}>
                <Segmented aria-label="Kind of item" value={type} onChange={(t) => { setType(t); setUnit(DEFAULT_UNIT[t]); }} options={NEW_TYPE_OPTIONS} />
              </Field>
              <Field label="Default unit" hint="Used where a row has none.">
                <Select value={unit} onValueChange={setUnit}>
                  <SelectTrigger className="h-11 sm:h-10" aria-label="Default unit"><SelectValue /></SelectTrigger>
                  <SelectContent>{UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
            </div>

            <Field label="Rows from Excel" htmlFor="bulk-text">
              <Textarea
                id="bulk-text"
                rows={6}
                className="font-mono text-xs"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={'Mustard oil\tkg\tOils\t200\nRed chilli powder\tkg\tSpices\t50\nSalt\tkg'}
                spellCheck={false}
              />
            </Field>

            {rows.length > 0 && (
              <div>
                <p className="mb-2 text-sm" aria-live="polite">
                  <span className="font-semibold">{ready.length}</span> row{ready.length === 1 ? '' : 's'} ready
                  {skipped > 0 && <span className="text-destructive"> · {skipped} will be left out</span>}
                </p>
                <div className="max-h-56 overflow-y-auto rounded-lg border">
                  <ul className="divide-y text-sm">
                    {rows.slice(0, 300).map((r, i) => (
                      <li key={i} className={cn('flex items-start justify-between gap-3 px-3 py-2', r.problem && 'bg-destructive/5')}>
                        <span className="min-w-0">
                          <span className={cn('block truncate font-medium', r.problem && 'text-muted-foreground line-through')}>{r.name || '(blank)'}</span>
                          <span className="block text-xs text-muted-foreground">
                            {[r.unit || unit, r.category, r.minLevel > 0 ? `min ${fmtQty(r.minLevel)}` : '', r.tallyName ? `Tally: ${r.tallyName}` : ''].filter(Boolean).join(' · ')}
                          </span>
                          {r.note && <span className="block text-xs text-amber-700 dark:text-amber-400">{r.note}</span>}
                        </span>
                        {r.problem && <Chip tone="bad" icon={X}>{r.problem}</Chip>}
                      </li>
                    ))}
                  </ul>
                </div>
                {rows.length > 300 && <p className="mt-1 text-xs text-muted-foreground">Showing the first 300 of {rows.length} rows.</p>}
              </div>
            )}

            <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={submit} disabled={busy || ready.length === 0 || ready.length > 1000}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardPaste className="h-4 w-4" />}
                {ready.length > 0 ? `Add ${ready.length} item${ready.length === 1 ? '' : 's'}` : 'Add items'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The item list
// ---------------------------------------------------------------------------

/**
 * Everything the plant buys, makes and sells: raw material, packing material
 * and pouches (SFG); old boxed items (FG) still show. Purchase, planning and
 * management keep the list; every desk can read it and open an item to see
 * where it is.
 */
export default function PlantItems() {
  const [type, setType] = useState('all');
  const [search, setSearch] = useState('');
  const [inactive, setInactive] = useState(false);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // null | { item: null | item }
  const [bulk, setBulk] = useState(false);
  const [cardItem, setCardItem] = useState(null);

  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    try {
      const params = { page, limit: 50 };
      if (type !== 'all') params.type = type;
      if (search.trim()) params.search = search.trim();
      if (inactive) params.active = 'false';
      const res = await api.get('/pms/items', { params });
      if (current !== request.current) return;
      setRows(res.data.data);
      setMeta(res.data.meta);
      setError('');
    } catch (err) {
      if (current === request.current) setError(apiError(err));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [type, search, inactive, page]);

  useEffect(() => {
    setLoading(true);
    const t = setTimeout(load, search ? 350 : 0);
    return () => { clearTimeout(t); request.current++; };
  }, [load, search]);

  const counts = meta?.counts || {};
  const totalActive = ITEM_TYPES.reduce((s, t) => s + (counts[t] || 0), 0);
  const canEdit = Boolean(meta?.canEdit);
  const showCost = Boolean(meta?.showCost);
  const newType = newItemType(type === 'all' ? 'rm' : type);
  const filtered = search.trim() || type !== 'all' || inactive;

  return (
    <div>
      <PageHeader title="Items" description="Everything the plant buys, makes and sells. Stock is kept against these names.">
        {canEdit && (
          <>
            <Button variant="outline" onClick={() => setBulk(true)}>
              <ClipboardPaste className="h-4 w-4" /> Paste from Excel
            </Button>
            <Button onClick={() => setDialog({ item: null })}>
              <Plus className="h-4 w-4" /> Add item
            </Button>
          </>
        )}
      </PageHeader>

      <Card className="pms-filter-box mb-4 space-y-3 p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search items"
            placeholder="Search name, code or category"
            className="h-11 pl-9 sm:h-10"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="group" aria-label="Kind of item">
          <span className="pms-filter-label">Item type</span>
          <FilterChip className="shrink-0" active={type === 'all'} onClick={() => { setType('all'); setPage(1); }} count={meta ? totalActive : undefined}>All</FilterChip>
          {ITEM_TYPES.map((t) => (
            <FilterChip key={t} className="shrink-0" active={type === t} onClick={() => { setType(type === t ? 'all' : t); setPage(1); }} count={meta ? counts[t] || 0 : undefined}>
              {ITEM_TYPE_LABELS[t]}
            </FilterChip>
          ))}
          <FilterChip className="shrink-0" active={inactive} onClick={() => { setInactive((v) => !v); setPage(1); }}>Not in use</FilterChip>
        </div>
      </Card>

      <Card>
        {loading ? (
          <TableSkeleton rows={6} />
        ) : error ? (
          <LoadError bare what="the items" error={error} onRetry={load} />
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState icon={Search} title="No item matches" description="Try another name, or clear the filters.">
              <Button variant="outline" onClick={() => { setSearch(''); setType('all'); setInactive(false); setPage(1); }}>Clear filters</Button>
            </EmptyState>
          ) : (
            <EmptyState
              icon={Package}
              title="No items yet"
              description={canEdit
                ? 'Start with the raw and packing material. The quickest way is to copy the list from Excel and paste it in.'
                : 'Purchase or planning adds the items. They show here as soon as they are on the list.'}
            >
              {canEdit && (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button onClick={() => setBulk(true)}><ClipboardPaste className="h-4 w-4" /> Paste from Excel</Button>
                  <Button variant="outline" onClick={() => setDialog({ item: null })}><Plus className="h-4 w-4" /> Add one item</Button>
                </div>
              )}
            </EmptyState>
          )
        ) : (
          <>
            <ul className="divide-y md:hidden">
              {rows.map((item) => (
                <li key={item._id} className="flex items-stretch">
                  <button
                    type="button"
                    onClick={() => setCardItem(item._id)}
                    className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/30 focus-visible:bg-accent/30 focus-visible:outline-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className={cn('block font-medium leading-snug', !item.isActive && 'text-muted-foreground')}>{item.name}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="font-mono">{item.code}</span>
                        <TypeChip type={item.type} />
                        <span>{item.unit}</span>
                        {!item.isActive && <Chip tone="bad">Not in use</Chip>}
                      </span>
                      {item.type !== 'rm' && item.type !== 'pm' && <span className="mt-1 block text-xs text-muted-foreground">{itemDetail(item)}</span>}
                      {(item.type === 'rm' || item.type === 'pm') && (
                        <span className="mt-1 block text-xs text-muted-foreground">{item.primaryVendor?.name ? `Buys from ${item.primaryVendor.name}` : 'No primary vendor yet'}</span>
                      )}
                    </span>
                    {!canEdit && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      aria-label={`Edit ${item.name}`}
                      onClick={() => setDialog({ item })}
                      className="flex w-14 shrink-0 items-center justify-center border-l text-muted-foreground transition-colors hover:bg-accent/30 hover:text-primary focus-visible:bg-accent/30 focus-visible:outline-none"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead>Kind</TableHead>
                    <TableHead>Unit</TableHead>
                    <TableHead className="text-right">Minimum</TableHead>
                    <TableHead>Details</TableHead>
                    {showCost && <TableHead className="text-right">Cost</TableHead>}
                    {showCost && <TableHead className="text-right">Selling price</TableHead>}
                    {canEdit && <TableHead className="text-right">Action</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((item) => (
                    <TableRow key={item._id} className="cursor-pointer" onClick={() => setCardItem(item._id)}>
                      <TableCell>
                        <button type="button" className={cn('text-left font-medium hover:text-primary focus-visible:underline focus-visible:outline-none', !item.isActive && 'text-muted-foreground')} onClick={(e) => { e.stopPropagation(); setCardItem(item._id); }}>
                          {item.name}
                        </button>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-mono">{item.code}</span>
                          {item.category && <span>{item.category}</span>}
                          {!item.isActive && <Chip tone="bad">Not in use</Chip>}
                        </div>
                      </TableCell>
                      <TableCell><TypeChip type={item.type} /></TableCell>
                      <TableCell>{item.unit}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{item.minLevel > 0 ? fmtQty(item.minLevel) : '—'}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{itemDetail(item)}</TableCell>
                      {showCost && (
                        <TableCell className="whitespace-nowrap text-right tabular-nums">
                          {item.avgCost > 0 ? `${fmtMoney(item.avgCost, { paise: true })}/${item.unit}` : '—'}
                        </TableCell>
                      )}
                      {showCost && (
                        <TableCell className="whitespace-nowrap text-right tabular-nums">
                          {item.type === 'sfg' || item.type === 'fg'
                            ? item.sellingPrice > 0 ? `${fmtMoney(item.sellingPrice, { paise: true })}/${item.unit}` : <span className="text-xs text-amber-700 dark:text-amber-400">Not set</span>
                            : <span className="text-muted-foreground">—</span>}
                        </TableCell>
                      )}
                      {canEdit && (
                        <TableCell className="text-right">
                          <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setDialog({ item }); }}>
                            <Pencil className="h-4 w-4" /> Edit
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>

      <ItemDialog
        open={Boolean(dialog)} item={dialog?.item || null} defaultType={newType} onClose={() => setDialog(null)} onSaved={load}
        onDeleted={meta?.canDelete ? () => (rows.length === 1 && page > 1 ? setPage(page - 1) : load()) : undefined}
      />
      <BulkDialog open={bulk} defaultType={newType} onClose={() => setBulk(false)} onSaved={load} />
      <ItemCardDialog itemId={cardItem} onClose={() => setCardItem(null)} />
    </div>
  );
}
