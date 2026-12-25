import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate, todayInput } from '@/lib/utils';
import { fmtMoney, fmtQty, hasDesk } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import TableSkeleton from '@/components/shared/TableSkeleton';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Chip, Field, FilterChip, NumberField, Segmented } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import LoadError from '@/components/plant/LoadError';
import { BadgeIndianRupee, CheckCircle2, Loader2, Pencil, Phone, Plus, Search, Store, Trash2, X } from 'lucide-react';

const money = (n) => fmtMoney(n, { paise: true });

const DAY_MS = 86400000;
const dayOf = (d) => String(d || '').slice(0, 10);
/** Where a rate stands: its last days are said out loud, so a new one is agreed in time. */
function RateChip({ rate }) {
  if (rate.status === 'next') return <Chip tone="info">Starts {formatDate(rate.validFrom)}</Chip>;
  if (rate.status === 'ended') return rate.latest ? <Chip tone="bad">Ended — set a new rate</Chip> : <Chip>Ended</Chip>;
  if (!rate.validTo || !rate.latest) return null;
  const left = Math.round((new Date(dayOf(rate.validTo)) - new Date(todayInput())) / DAY_MS);
  if (left > 7) return null;
  return <Chip tone="warn">{left === 0 ? 'Ends today' : left === 1 ? 'Ends tomorrow' : `Ends in ${left} days`}</Chip>;
}

// ---------------------------------------------------------------------------
// Add / edit a vendor
// ---------------------------------------------------------------------------

const BLANK_VENDOR = {
  name: '', tallyName: '', contactPerson: '', phone: '', email: '', gstin: '', address: '', paymentTerms: '', notes: '', isActive: true,
};

function VendorDialog({ open, vendor, onClose, onSaved }) {
  const [form, setForm] = useState(BLANK_VENDOR);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState([]);
  const editing = Boolean(vendor);

  useEffect(() => {
    if (!open) return;
    setForm(vendor ? { ...BLANK_VENDOR, ...Object.fromEntries(Object.keys(BLANK_VENDOR).map((k) => [k, vendor[k] ?? BLANK_VENDOR[k]])) } : BLANK_VENDOR);
    setErrors({});
    setTally([]);
  }, [open, vendor]);

  // Vendor ledgers already in Tally, offered as the name is typed.
  useEffect(() => {
    if (!open || editing) return undefined;
    const t = setTimeout(() => {
      api.get('/pms/vendors/tally', { params: { search: form.name.trim() || undefined } })
        .then((res) => setTally(res.data.data.map((v) => v.name)))
        .catch(() => setTally([]));
    }, 250);
    return () => clearTimeout(t);
  }, [open, editing, form.name]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
  };
  const inTally = !editing && tally.some((n) => n.toLowerCase() === form.name.trim().toLowerCase());

  const submit = async (e) => {
    e.preventDefault();
    const found = {};
    if (form.name.trim().length < 2) found.name = 'Give the vendor a name';
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) found.email = 'Enter a valid email, like name@firm.com';
    if (form.gstin.trim() && !/^[0-9A-Za-z]{15}$/.test(form.gstin.trim())) found.gstin = 'GSTIN is 15 letters and digits';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`vendor-${first}`)?.focus();
      return;
    }
    const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
    if (!body.tallyName && inTally) body.tallyName = body.name;
    setBusy(true);
    try {
      const res = editing ? await api.put(`/pms/vendors/${vendor._id}`, body) : await api.post('/pms/vendors', body);
      toast.success(res.data.message);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit vendor' : 'Add a vendor'}</DialogTitle>
          <DialogDescription>These details print on the purchase order.</DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field
            label="Vendor name" htmlFor="vendor-name" required error={errors.name}
            hint={editing ? undefined : inTally ? undefined : 'Start typing — vendors already in Tally are suggested.'}
          >
            <Input id="vendor-name" className="h-11 sm:h-10" list="plant-tally-vendors" value={form.name} onChange={set('name')} maxLength={160} autoComplete="off" aria-invalid={Boolean(errors.name)} />
            <datalist id="plant-tally-vendors">{tally.map((n) => <option key={n} value={n} />)}</datalist>
            {inTally && <Chip tone="good" icon={CheckCircle2}>Found in Tally — linked to that ledger</Chip>}
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Contact person" htmlFor="vendor-contactPerson">
              <Input id="vendor-contactPerson" className="h-11 sm:h-10" value={form.contactPerson} onChange={set('contactPerson')} maxLength={80} autoComplete="off" />
            </Field>
            <Field label="Phone" htmlFor="vendor-phone">
              <Input id="vendor-phone" type="tel" inputMode="tel" className="h-11 sm:h-10" value={form.phone} onChange={set('phone')} maxLength={30} autoComplete="off" />
            </Field>
            <Field label="Email" htmlFor="vendor-email" error={errors.email} hint="Purchase orders can be sent here.">
              <Input id="vendor-email" type="email" inputMode="email" className="h-11 sm:h-10" value={form.email} onChange={set('email')} autoComplete="off" aria-invalid={Boolean(errors.email)} />
            </Field>
            <Field label="GSTIN" htmlFor="vendor-gstin" error={errors.gstin}>
              <Input id="vendor-gstin" className="h-11 font-mono uppercase sm:h-10" value={form.gstin} onChange={set('gstin')} maxLength={15} autoComplete="off" aria-invalid={Boolean(errors.gstin)} />
            </Field>
          </div>

          <Field label="Payment terms" htmlFor="vendor-paymentTerms" hint="As agreed — for example “30 days from bill date”.">
            <Input id="vendor-paymentTerms" className="h-11 sm:h-10" value={form.paymentTerms} onChange={set('paymentTerms')} maxLength={160} autoComplete="off" />
          </Field>
          <Field label="Address" htmlFor="vendor-address">
            <Textarea id="vendor-address" rows={2} value={form.address} onChange={set('address')} maxLength={400} />
          </Field>
          <Field label="Name in Tally" htmlFor="vendor-tallyName" hint="Only if the Tally ledger is named differently. Accounts books the bill against it.">
            <Input id="vendor-tallyName" className="h-11 sm:h-10" value={form.tallyName} onChange={set('tallyName')} maxLength={160} autoComplete="off" />
          </Field>
          <Field label="Notes" htmlFor="vendor-notes">
            <Textarea id="vendor-notes" rows={2} value={form.notes} onChange={set('notes')} maxLength={400} />
          </Field>

          {editing && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3">
              <Checkbox className="mt-0.5 h-5 w-5" checked={form.isActive} onCheckedChange={(v) => set('isActive')(Boolean(v))} />
              <span>
                <span className="block text-sm font-medium">In use</span>
                <span className="block text-xs text-muted-foreground">Untick to stop new purchase orders to this vendor. Past papers stay.</span>
              </span>
            </label>
          )}

          <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {editing ? 'Save vendor' : 'Add vendor'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Set a rate
// ---------------------------------------------------------------------------

/**
 * A new rate for one vendor and one item. `seed` fixes what is already known:
 * { vendor } from a vendor's row, { vendor, item } when changing a rate.
 */
function RateDialog({ open, seed, vendors, rates, onClose, onSaved }) {
  const [vendorId, setVendorId] = useState('');
  const [item, setItem] = useState(null);
  const [form, setForm] = useState({ rate: '', validFrom: todayInput(), validTo: '', moq: '', leadDays: '', note: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setVendorId(seed?.vendor?._id || '');
    setItem(seed?.item || null);
    setForm({ rate: '', validFrom: todayInput(), validTo: '', moq: seed?.moq || '', leadDays: seed?.leadDays || '', note: '' });
    setErrors({});
  }, [open, seed]);

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
  };
  const current = rates.find((r) => r.status === 'now' && r.vendor._id === vendorId && r.item._id === item?._id);
  const others = item ? rates.filter((r) => r.status === 'now' && r.item._id === item._id && r.vendor._id !== vendorId) : [];
  const unit = item?.unit || 'unit';
  // A rate still running when this one starts ends the day before it.
  const cuts = current && form.validFrom > dayOf(current.validFrom) && (!current.validTo || form.validFrom <= dayOf(current.validTo));
  const corrects = current && form.validFrom === dayOf(current.validFrom);

  const submit = async (e) => {
    e.preventDefault();
    const found = {};
    if (!vendorId) found.vendor = 'Choose the vendor';
    if (!item) found.item = 'Choose the item';
    if (!(Number(form.rate) > 0)) found.rate = 'Enter the rate';
    if (!form.validFrom) found.validFrom = 'Choose the first day of this rate';
    if (!form.validTo) found.validTo = 'Choose the last day of this rate';
    else if (form.validFrom && form.validTo < form.validFrom) found.validTo = 'This is before the From date';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`rate-${first}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const res = await api.post('/pms/vendor-rates', {
        vendor: vendorId, item: item._id, rate: form.rate, validFrom: form.validFrom, validTo: form.validTo,
        moq: Number(form.moq) || 0, leadDays: Number(form.leadDays) || 0, note: form.note.trim(),
      });
      toast.success(res.data.message);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{seed?.item ? 'New rate' : 'Set a rate'}</DialogTitle>
          <DialogDescription>
            The purchase order uses this rate from the From date to the To date. Old rates are kept as history.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Vendor" htmlFor="rate-vendor" required error={errors.vendor}>
            <Select value={vendorId} onValueChange={(v) => { setVendorId(v); setErrors((er) => ({ ...er, vendor: undefined })); }} disabled={Boolean(seed?.vendor)}>
              <SelectTrigger id="rate-vendor" className="h-11 sm:h-10" aria-invalid={Boolean(errors.vendor)}>
                <SelectValue placeholder="Choose a vendor" />
              </SelectTrigger>
              <SelectContent>
                {vendors.map((v) => <SelectItem key={v._id} value={v._id}>{v.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Item" htmlFor="rate-item" required error={errors.item} hint="Raw material or packing material.">
            <ItemPicker
              id="rate-item" types={['rm', 'pm']} value={item} disabled={Boolean(seed?.item)}
              onChange={(v) => { setItem(v); setErrors((er) => ({ ...er, item: undefined })); }}
            />
          </Field>

          {(current || others.length > 0) && (
            <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-sm">
              {current && (
                <p>
                  This vendor&rsquo;s rate now: <span className="font-semibold tabular-nums">{money(current.rate)}/{unit}</span>
                  <span className="text-muted-foreground"> from {formatDate(current.validFrom)}{current.validTo ? ` to ${formatDate(current.validTo)}` : ', no end date'}</span>
                </p>
              )}
              {cuts && <p className="font-medium text-amber-700 dark:text-amber-400">It will end on {formatDate(new Date(new Date(form.validFrom).getTime() - DAY_MS))}, the day before the new rate starts.</p>}
              {corrects && <p className="font-medium text-amber-700 dark:text-amber-400">It starts on the same day, so it will be replaced by what you enter here.</p>}
              {others.length > 0 && (
                <p className="text-muted-foreground">
                  Other vendors: {others.slice(0, 3).map((r) => `${r.vendor.name} ${money(r.rate)}`).join(' · ')}
                </p>
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Rate" htmlFor="rate-rate" required error={errors.rate} hint="Before GST." className="sm:col-span-2">
              <NumberField id="rate-rate" prefix="₹" unit={`/${unit}`} value={form.rate} onChange={set('rate')} aria-invalid={Boolean(errors.rate)} />
            </Field>
            <Field label="From" htmlFor="rate-validFrom" required error={errors.validFrom} hint="First day of this rate.">
              <Input id="rate-validFrom" type="date" className="h-11 sm:h-10" value={form.validFrom} onChange={set('validFrom')} aria-invalid={Boolean(errors.validFrom)} />
            </Field>
            <Field label="To" htmlFor="rate-validTo" required error={errors.validTo} hint="Last day of this rate.">
              <Input id="rate-validTo" type="date" className="h-11 sm:h-10" value={form.validTo} min={form.validFrom || undefined} onChange={set('validTo')} aria-invalid={Boolean(errors.validTo)} />
            </Field>
            <Field label="Smallest order" htmlFor="rate-moq" hint="Optional.">
              <NumberField id="rate-moq" unit={unit} value={form.moq} onChange={set('moq')} />
            </Field>
            <Field label="Delivery time" htmlFor="rate-leadDays" hint="Days from order to delivery.">
              <NumberField id="rate-leadDays" unit="days" inputMode="numeric" value={form.leadDays} onChange={set('leadDays')} />
            </Field>
          </div>

          <Field label="Note" htmlFor="rate-note">
            <Input id="rate-note" className="h-11 sm:h-10" value={form.note} onChange={set('note')} maxLength={200} autoComplete="off" placeholder="Quotation no., terms… (optional)" />
          </Field>

          <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Save rate
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

/**
 * Who the plant buys from, and at what rate. A rate is set per vendor and
 * item, from one date to another, and the purchase order reads it.
 */
export default function PlantVendors() {
  const { user } = useAuth();
  const seesRates = hasDesk(user, 'purchase', 'accounts', 'planning', 'management');
  const [params] = useSearchParams();
  const [tab, setTab] = useState(seesRates && params.get('tab') === 'rates' ? 'rates' : 'vendors');
  const [search, setSearch] = useState('');
  const [inactive, setInactive] = useState(false);
  const [vendors, setVendors] = useState([]);
  const [canEdit, setCanEdit] = useState(false);
  // Rates are kept up to date by purchase (not the RM store, user 2026-12-15).
  const [canRate, setCanRate] = useState(false);
  const [rates, setRates] = useState([]);
  const [history, setHistory] = useState(false);
  const [onlyVendor, setOnlyVendor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [vendorDialog, setVendorDialog] = useState(null); // null | { vendor }
  const [rateDialog, setRateDialog] = useState(null); // null | { seed }
  const [removing, setRemoving] = useState(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const loadVendors = useCallback(async () => {
    const res = await api.get('/pms/vendors', { params: { active: 'all' } });
    setVendors(res.data.data);
    setCanEdit(Boolean(res.data.meta.canEdit));
  }, []);
  const loadRates = useCallback(async () => {
    if (!seesRates) return;
    const res = await api.get('/pms/vendor-rates', { params: { history: 1 } });
    setRates(res.data.data);
    setCanRate(Boolean(res.data.meta?.canEdit));
  }, [seesRates]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([loadVendors(), loadRates()]);
      setError('');
    } catch (err) {
      const message = apiError(err);
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [loadVendors, loadRates]);
  useEffect(() => { load(); }, [load]);

  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const match = (hay) => terms.every((t) => hay.toLowerCase().includes(t));

  const shownVendors = useMemo(
    () => vendors.filter((v) => (inactive ? !v.isActive : v.isActive) && match(`${v.name} ${v.contactPerson} ${v.phone} ${v.gstin}`)),
    [vendors, inactive, search] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const shownRates = useMemo(
    // Old rates are hidden, but one that ended with nothing after it is not: it needs a new rate.
    () => rates.filter((r) => (history || r.status !== 'ended' || r.latest) && (!onlyVendor || r.vendor._id === onlyVendor._id) && match(`${r.item.name} ${r.item.code} ${r.vendor.name}`)),
    [rates, history, onlyVendor, search] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // "Lowest" only means something where more than one vendor quotes the item.
  const quoted = useMemo(() => {
    const n = {};
    for (const r of rates) if (r.status === 'now') n[r.item._id] = (n[r.item._id] || 0) + 1;
    return n;
  }, [rates]);
  const activeVendors = vendors.filter((v) => v.isActive);

  const removeRate = async () => {
    setRemoveBusy(true);
    try {
      const res = await api.delete(`/pms/vendor-rates/${removing._id}`);
      toast.success(res.data.message);
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setRemoveBusy(false);
    }
  };

  const openRates = (vendor) => {
    setOnlyVendor(vendor);
    setSearch('');
    setTab('rates');
  };

  return (
    <div>
      <PageHeader title="Vendors & Rates" description="Who the plant buys from and the agreed rate of every item. Purchase orders read their rates from here.">
        {tab === 'vendors' ? canEdit && (
          <Button onClick={() => setVendorDialog({ vendor: null })}><Plus className="h-4 w-4" /> Add vendor</Button>
        ) : canRate && (
          <Button onClick={() => setRateDialog({ seed: onlyVendor ? { vendor: onlyVendor } : null })} disabled={activeVendors.length === 0}>
            <Plus className="h-4 w-4" /> Set a rate
          </Button>
        )}
      </PageHeader>

      {seesRates && (
        <Segmented
          aria-label="View"
          className="mb-4 sm:max-w-xs"
          value={tab}
          onChange={(v) => { setTab(v); setSearch(''); }}
          options={[{ value: 'vendors', label: `Vendors${vendors.length ? ` (${activeVendors.length})` : ''}` }, { value: 'rates', label: 'Rate list' }]}
        />
      )}

      <Card className="pms-filter-box mb-4 space-y-3 p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label={tab === 'vendors' ? 'Search vendors' : 'Search rates'}
            placeholder={tab === 'vendors' ? 'Search vendor, contact or phone' : 'Search item or vendor'}
            className="h-11 pl-9 sm:h-10"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="pms-filter-label">Show</span>
          {tab === 'vendors' ? (
            <FilterChip active={inactive} onClick={() => setInactive((v) => !v)}>Not in use</FilterChip>
          ) : (
            <>
              <FilterChip active={history} onClick={() => setHistory((v) => !v)}>Show old rates too</FilterChip>
              {onlyVendor && (
                <FilterChip active onClick={() => setOnlyVendor(null)}>
                  {onlyVendor.name} <X className="h-3.5 w-3.5" aria-label="Show all vendors" />
                </FilterChip>
              )}
            </>
          )}
        </div>
      </Card>

      <Card>
        {loading ? (
          <TableSkeleton rows={5} />
        ) : error ? (
          <LoadError bare what={tab === 'vendors' ? 'the vendors' : 'the rate list'} error={error} onRetry={load} />
        ) : tab === 'vendors' ? (
          shownVendors.length === 0 ? (
            vendors.length === 0 ? (
              <EmptyState
                icon={Store}
                title="No vendors yet"
                description={canEdit ? 'Add the vendors the plant buys from. Names already in Tally are suggested as you type.' : 'Purchase adds the vendors. They show here once they are on the list.'}
              >
                {canEdit && <Button onClick={() => setVendorDialog({ vendor: null })}><Plus className="h-4 w-4" /> Add vendor</Button>}
              </EmptyState>
            ) : (
              <EmptyState icon={Search} title="No vendor matches" description={inactive && !search ? 'No vendor is marked as not in use.' : 'Try another name or phone number.'}>
                <Button variant="outline" onClick={() => { setSearch(''); setInactive(false); }}>Clear filters</Button>
              </EmptyState>
            )
          ) : (
            <>
              <ul className="divide-y md:hidden">
                {shownVendors.map((v) => (
                  <li key={v._id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className={cn('font-medium leading-snug', !v.isActive && 'text-muted-foreground')}>{v.name}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {[v.contactPerson, v.paymentTerms].filter(Boolean).join(' · ') || 'No contact details yet'}
                        </p>
                        {v.phone && (
                          <a href={`tel:${v.phone}`} className="mt-1 inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-primary">
                            <Phone className="h-3.5 w-3.5" /> {v.phone}
                          </a>
                        )}
                      </div>
                      {!v.tallyName && <Chip tone="warn">Not linked to Tally</Chip>}
                    </div>
                    <div className="mt-2 flex gap-2">
                      {seesRates && (
                        <Button size="sm" variant="outline" className="h-10 flex-1" onClick={() => openRates(v)}>
                          <BadgeIndianRupee className="h-4 w-4" /> {v.rateCount} rate{v.rateCount === 1 ? '' : 's'}
                        </Button>
                      )}
                      {canEdit && (
                        <Button size="sm" variant="outline" className="h-10 flex-1" onClick={() => setVendorDialog({ vendor: v })}>
                          <Pencil className="h-4 w-4" /> Edit
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>

              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Vendor</TableHead>
                      <TableHead>Contact</TableHead>
                      <TableHead className="hidden lg:table-cell">GSTIN</TableHead>
                      <TableHead className="hidden xl:table-cell">Payment terms</TableHead>
                      {seesRates && <TableHead className="text-right">Rates in force</TableHead>}
                      {canEdit && <TableHead className="text-right">Action</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shownVendors.map((v) => (
                      <TableRow key={v._id}>
                        <TableCell>
                          <p className={cn('font-medium', !v.isActive && 'text-muted-foreground')}>{v.name}</p>
                          <div className="mt-0.5 flex flex-wrap gap-2">
                            {!v.tallyName && <Chip tone="warn">Not linked to Tally</Chip>}
                            {!v.isActive && <Chip tone="bad">Not in use</Chip>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <p className="text-sm">{v.contactPerson || (v.phone ? <span className="tabular-nums">{v.phone}</span> : '—')}</p>
                          {v.contactPerson && v.phone && <p className="text-xs tabular-nums text-muted-foreground">{v.phone}</p>}
                        </TableCell>
                        <TableCell className="hidden font-mono text-xs lg:table-cell">{v.gstin || '—'}</TableCell>
                        <TableCell className="hidden text-sm text-muted-foreground xl:table-cell">{v.paymentTerms || '—'}</TableCell>
                        {seesRates && (
                          <TableCell className="text-right">
                            <Button size="sm" variant="ghost" onClick={() => openRates(v)}>
                              {v.rateCount} rate{v.rateCount === 1 ? '' : 's'}
                            </Button>
                          </TableCell>
                        )}
                        {canEdit && (
                          <TableCell className="text-right">
                            <Button size="sm" variant="outline" onClick={() => setVendorDialog({ vendor: v })}><Pencil className="h-4 w-4" /> Edit</Button>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )
        ) : shownRates.length === 0 ? (
          rates.length === 0 ? (
            <EmptyState
              icon={BadgeIndianRupee}
              title="No rates yet"
              description={
                activeVendors.length === 0
                  ? 'Add a vendor first, then set the rate of each item they supply.'
                  : canRate
                    ? 'Set the agreed rate of each item, vendor by vendor. A purchase order can only be raised at a rate from this list.'
                    : 'Purchase sets the rates. They show here once entered.'
              }
            >
              {canRate && activeVendors.length > 0 && <Button onClick={() => setRateDialog({ seed: null })}><Plus className="h-4 w-4" /> Set a rate</Button>}
            </EmptyState>
          ) : (
            <EmptyState icon={Search} title="No rate matches" description={onlyVendor ? `${onlyVendor.name} has no rate here yet.` : 'Try another item or vendor.'}>
              {(search || onlyVendor) && <Button variant="outline" onClick={() => { setSearch(''); setOnlyVendor(null); }}>Clear filters</Button>}
              {canRate && onlyVendor && <Button onClick={() => setRateDialog({ seed: { vendor: onlyVendor } })}><Plus className="h-4 w-4" /> Set a rate for {onlyVendor.name}</Button>}
            </EmptyState>
          )
        ) : (
          <>
            <ul className="divide-y md:hidden">
              {shownRates.map((r) => (
                <li key={r._id} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{r.item.name}</p>
                      <p className="mt-0.5 text-sm text-muted-foreground">{r.vendor.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatDate(r.validFrom)} to {r.validTo ? formatDate(r.validTo) : 'no end date'}
                        {r.leadDays > 0 ? ` · ${r.leadDays} days` : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={cn('font-semibold tabular-nums', r.status === 'ended' && 'text-muted-foreground')}>{money(r.rate)}<span className="text-xs font-normal text-muted-foreground">/{r.item.unit}</span></p>
                      <div className="mt-1 flex flex-wrap justify-end gap-1">
                        <RateChip rate={r} />
                        {r.best && quoted[r.item._id] > 1 && <Chip tone="good">Lowest</Chip>}
                      </div>
                    </div>
                  </div>
                  {canRate && (r.status !== 'ended' || r.latest) && (
                    <div className="mt-2 flex gap-2">
                      <Button size="sm" variant="outline" className="h-10 flex-1" onClick={() => setRateDialog({ seed: r })}>New rate</Button>
                      {r.status !== 'ended' && <Button size="sm" variant="outline" className="h-10 w-12 px-0" aria-label={`Remove the rate of ${r.item.name} from ${r.vendor.name}`} onClick={() => setRemoving(r)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>}
                    </div>
                  )}
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead>Vendor</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead>From</TableHead>
                    <TableHead>To</TableHead>
                    <TableHead className="hidden text-right lg:table-cell">Smallest order</TableHead>
                    <TableHead className="hidden text-right lg:table-cell">Delivery</TableHead>
                    {canRate && <TableHead className="text-right">Action</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shownRates.map((r) => (
                    <TableRow key={r._id} className={cn(r.status === 'ended' && 'text-muted-foreground')}>
                      <TableCell>
                        <p className="font-medium">{r.item.name}</p>
                        <p className="font-mono text-xs text-muted-foreground">{r.item.code}</p>
                      </TableCell>
                      <TableCell>
                        {r.vendor.name}
                        {r.note && <span className="block max-w-[220px] truncate text-xs text-muted-foreground" title={r.note}>{r.note}</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <span className="font-semibold tabular-nums">{money(r.rate)}</span>
                        <span className="text-xs text-muted-foreground">/{r.item.unit}</span>
                        {r.best && quoted[r.item._id] > 1 && <Chip tone="good" className="ml-2">Lowest</Chip>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {formatDate(r.validFrom)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {r.validTo ? formatDate(r.validTo) : <span className="text-muted-foreground">No end date</span>}
                        <span className="mt-1 block empty:hidden"><RateChip rate={r} /></span>
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums lg:table-cell">{r.moq > 0 ? fmtQty(r.moq, r.item.unit) : '—'}</TableCell>
                      <TableCell className="hidden text-right tabular-nums lg:table-cell">{r.leadDays > 0 ? `${r.leadDays} days` : '—'}</TableCell>
                      {canRate && (
                        <TableCell className="text-right">
                          {(r.status !== 'ended' || r.latest) && (
                            <div className="flex justify-end gap-2">
                              <Button size="sm" variant="outline" onClick={() => setRateDialog({ seed: r })}>New rate</Button>
                              {r.status !== 'ended' && <Button size="sm" variant="ghost" className="w-9 px-0 text-muted-foreground hover:text-destructive" aria-label={`Remove the rate of ${r.item.name} from ${r.vendor.name}`} onClick={() => setRemoving(r)}>
                                <Trash2 className="h-4 w-4" />
                              </Button>}
                            </div>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </Card>

      <VendorDialog open={Boolean(vendorDialog)} vendor={vendorDialog?.vendor || null} onClose={() => setVendorDialog(null)} onSaved={load} />
      <RateDialog
        open={Boolean(rateDialog)} seed={rateDialog?.seed || null} vendors={activeVendors} rates={rates}
        onClose={() => setRateDialog(null)} onSaved={load}
      />
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(v) => !v && setRemoving(null)}
        title="Remove this rate?"
        description={removing ? `${removing.item.name} from ${removing.vendor.name} at ${money(removing.rate)}/${removing.item.unit}. If it ended an earlier rate, that one applies again.` : ''}
        confirmLabel="Remove rate"
        loading={removeBusy}
        onConfirm={removeRate}
      />
    </div>
  );
}
