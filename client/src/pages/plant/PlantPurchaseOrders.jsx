import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate } from '@/lib/utils';
import { dayInput, fmtMoney, fmtQty, hasDesk, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import TableSkeleton from '@/components/shared/TableSkeleton';
import Pagination from '@/components/shared/Pagination';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import FilePreviewDialog from '@/components/shared/FilePreviewDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ActionBar, BackLink, Chip, Field, FilterChip, NumberField, PaperStatus } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import {
  Check, ChevronRight, ClipboardList, FileText, Info, Loader2, PackageCheck, Plus, Search, Send, ShoppingCart, Trash2,
  TriangleAlert, Undo2,
} from 'lucide-react';

const money = (n) => fmtMoney(n, { paise: true });
const TABS = ['open', 'draft', 'pending', 'approved', 'done'];

/** "2 of 3 items in" — how far an approved order has been delivered. */
const deliveryText = (r) =>
  r.status === 'approved'
    ? r.linesReceived > 0 || r.partly
      ? `${r.linesReceived} of ${r.lineCount} item${r.lineCount === 1 ? '' : 's'} in`
      : 'nothing received yet'
    : `${r.lineCount} item${r.lineCount === 1 ? '' : 's'}`;

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/**
 * Purchase orders. The tabs follow an order's life: a draft, waiting for
 * approval, approved and waiting for the vendor, finished. The overview's
 * "waiting on you" cards land on the matching tab (?tab=pending).
 */
export default function PlantPurchaseOrders() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'open';
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api.get('/pms/pos', { params: { status: tab, search: search.trim() || undefined, page } })
        .then((res) => { if (live) { setRows(res.data.data); setMeta(res.data.meta); setError(''); } })
        .catch((err) => {
          if (!live) return;
          const message = apiError(err);
          setError(message);
          toast.error(message);
        })
        .finally(() => live && setLoading(false));
    }, search ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [tab, search, page, reload]);

  const setTab = (next) => {
    setPage(1);
    setParams(next === 'open' ? {} : { tab: next }, { replace: true });
  };
  const counts = meta?.counts || {};
  const openCount = (counts.draft || 0) + (counts.pending || 0) + (counts.approved || 0);
  const showCost = Boolean(meta?.showCost);

  return (
    <div>
      <PageHeader title="Purchase Orders" description="One order per vendor. The store receives only against an approved order.">
        {meta?.canEdit && (
          <Button asChild>
            <Link to="/plant/purchase-orders/new"><Plus className="h-4 w-4" /> New purchase order</Link>
          </Button>
        )}
      </PageHeader>

      <Card className="pms-filter-box mb-4 space-y-3 p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search" aria-label="Search purchase orders" placeholder="Search order no. or vendor" className="h-11 pl-9 sm:h-10"
            value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible">
          <span className="pms-filter-label">Status</span>
          <FilterChip active={tab === 'open'} onClick={() => setTab('open')} count={meta ? openCount : undefined} className="shrink-0">All open</FilterChip>
          <FilterChip active={tab === 'draft'} onClick={() => setTab('draft')} count={meta ? counts.draft || 0 : undefined} className="shrink-0">Drafts</FilterChip>
          <FilterChip active={tab === 'pending'} onClick={() => setTab('pending')} count={meta ? counts.pending || 0 : undefined} className="shrink-0">Waiting for approval</FilterChip>
          <FilterChip active={tab === 'approved'} onClick={() => setTab('approved')} count={meta ? counts.approved || 0 : undefined} className="shrink-0">To receive</FilterChip>
          <FilterChip active={tab === 'done'} onClick={() => setTab('done')} className="shrink-0">Finished</FilterChip>
        </div>
      </Card>

      <Card>
        {loading ? (
          <TableSkeleton rows={5} />
        ) : error ? (
          <LoadError bare what="the purchase orders" error={error} onRetry={() => setReload((n) => n + 1)} />
        ) : rows.length === 0 ? (
          search.trim() ? (
            <EmptyState icon={Search} title="No order matches" description="Try the order number or part of the vendor's name.">
              <Button variant="outline" onClick={() => { setSearch(''); setPage(1); }}>Clear search</Button>
            </EmptyState>
          ) : (
            <EmptyState
              icon={ShoppingCart}
              title={{ open: 'No open purchase orders', draft: 'No drafts', pending: 'Nothing is waiting for approval', approved: 'Nothing is waiting to be delivered', done: 'No finished orders yet' }[tab]}
              description={meta?.canEdit ? 'Choose an indent or use New purchase order above.' : 'Orders raised by the purchase desk show here.'}
            >
              {meta?.canEdit && (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button asChild variant="outline"><Link to="/plant/indents"><ClipboardList className="h-4 w-4" /> See indents</Link></Button>
                </div>
              )}
            </EmptyState>
          )
        ) : (
          <>
            <ul className="divide-y md:hidden">
              {rows.map((r) => (
                <li key={r._id}>
                  <Link to={`/plant/purchase-orders/${r._id}`} className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{r.number}</span>
                        <PaperStatus kind="po" status={r.status} />
                      </p>
                      <p className="mt-1 truncate font-medium">{r.vendorName}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatDate(r.date)} · {deliveryText(r)}
                        {r.expectedDate && r.status === 'approved' ? ` · due ${formatDate(r.expectedDate)}` : ''}
                      </p>
                    </div>
                    {showCost && <p className="shrink-0 text-right text-sm font-semibold tabular-nums">{fmtMoney(r.total)}</p>}
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead>Vendor</TableHead>
                    <TableHead>Dated</TableHead>
                    <TableHead className="hidden lg:table-cell">Expected</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Delivery</TableHead>
                    {showCost && <TableHead className="text-right">Order total</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow
                      key={r._id} className="cursor-pointer" tabIndex={0}
                      onClick={() => navigate(`/plant/purchase-orders/${r._id}`)}
                      onKeyDown={(e) => e.key === 'Enter' && navigate(`/plant/purchase-orders/${r._id}`)}
                    >
                      <TableCell className="font-mono text-sm font-semibold">{r.number}</TableCell>
                      <TableCell>
                        <p className="font-medium">{r.vendorName}</p>
                        {r.createdBy?.name && <p className="text-xs text-muted-foreground">by {r.createdBy.name}</p>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{formatDate(r.date)}</TableCell>
                      <TableCell className="hidden whitespace-nowrap text-sm lg:table-cell">
                        {r.expectedDate ? (
                          <span className={cn(r.status === 'approved' && dayInput(r.expectedDate) < todayIst() && 'font-medium text-red-700 dark:text-red-400')}>
                            {formatDate(r.expectedDate)}
                          </span>
                        ) : '—'}
                      </TableCell>
                      <TableCell><PaperStatus kind="po" status={r.status} /></TableCell>
                      <TableCell className="text-sm text-muted-foreground">{deliveryText(r)}</TableCell>
                      {showCost && <TableCell className="text-right font-semibold tabular-nums">{fmtMoney(r.total)}</TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Adding lines from open indents
// ---------------------------------------------------------------------------

function IndentLinesDialog({ open, onOpenChange, taken, onAdd }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [picked, setPicked] = useState(() => new Set());

  useEffect(() => {
    if (!open) return;
    setPicked(new Set());
    setLoading(true);
    api.get('/pms/indents', { params: { status: 'open' } })
      .then((res) => { setRows(res.data.data); setError(''); })
      .catch((err) => { const message = apiError(err); setError(message); toast.error(message); })
      .finally(() => setLoading(false));
  }, [open, reload]);

  const options = rows.flatMap((d) =>
    d.lines
      .filter((l) => l.item && l.pendingQty > 0 && !taken.includes(String(l._id)))
      .map((l) => ({ id: String(l._id), indent: { _id: d._id, number: d.number }, neededBy: d.neededBy, line: l }))
  );
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add from indents</DialogTitle>
          <DialogDescription>Tick what this vendor will supply. Each line stays tied to its indent, so the indent closes by itself.</DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : error ? (
          <LoadError bare what="the open indents" error={error} onRetry={() => setReload((n) => n + 1)} />
        ) : options.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            Every open indent line is already on an order, or on this one.
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {options.map((o) => (
              <li key={o.id}>
                <label className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/40">
                  <Checkbox className="h-5 w-5" checked={picked.has(o.id)} onCheckedChange={() => toggle(o.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{o.line.item.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {o.indent.number}{o.neededBy ? ` · needed by ${formatDate(o.neededBy)}` : ''}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums">{fmtQty(o.line.pendingQty, o.line.item.unit)}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Back</Button>
          <Button type="button" disabled={picked.size === 0} onClick={() => { onAdd(options.filter((o) => picked.has(o.id))); onOpenChange(false); }}>
            Add {picked.size || ''} line{picked.size === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// One purchase order
// ---------------------------------------------------------------------------

/**
 * A purchase order, from draft to delivered. While it is a draft the purchase
 * desk fills it: choosing the vendor brings that vendor's agreed rates onto
 * the lines, and the page says up front whether the order will need
 * management's approval and why. Once sent it is read-only — what changes
 * after that is what has been received against it.
 */
export function PoForm() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isNew = !id;
  const isManagement = hasDesk(user, 'management');

  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [vendors, setVendors] = useState([]);
  const [limits, setLimits] = useState(null);
  const [rateList, setRateList] = useState({});
  const [vendorId, setVendorId] = useState('');
  const [date, setDate] = useState(todayIst());
  const [expectedDate, setExpectedDate] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([]);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState(null); // send | delete | approve | return | cancel | close | indents
  const [preview, setPreview] = useState(null);
  const keys = useRef(0);
  const newKey = () => `l${++keys.current}`;

  const canEdit = isNew ? true : Boolean(meta?.canEdit);
  const showCost = isNew ? true : Boolean(meta?.showCost);
  const status = isNew ? 'draft' : doc?.status;
  const editable = status === 'draft' && canEdit;

  /** The vendor's agreed rates on the day of the order. */
  const loadRates = useCallback(async (vendor, on) => {
    if (!vendor) return {};
    const res = await api.get('/pms/vendor-rates', { params: { vendor, on } });
    const map = {};
    for (const r of res.data.data) map[r.item._id] = r.rate;
    setRateList(map);
    return map;
  }, []);

  /** Vendor list and approval limits: what the draft form needs beside the order itself. */
  const loadFormData = useCallback(async () => {
    const [v, s] = await Promise.all([api.get('/pms/vendors'), api.get('/pms/settings')]);
    setVendors(v.data.data);
    setLimits(s.data.data.approvals);
  }, []);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    setLoading(true);
    try {
      if (isNew) {
        await loadFormData();
        const indentId = params.get('indent');
        if (indentId) {
          const res = await api.get(`/pms/indents/${indentId}`);
          const d = res.data.data;
          const fromIndent = d.lines.filter((l) => l.item && l.pendingQty > 0).map((l) => ({
            key: newKey(), item: l.item, qty: l.pendingQty, rate: '', gstPercent: l.item.gstPercent ?? 0,
            indent: { _id: d._id, number: d.number }, indentLine: String(l._id),
          }));
          setLines(fromIndent.length ? fromIndent : [{ key: newKey(), item: null, qty: '', rate: '', gstPercent: 0 }]);
          if (d.neededBy && dayInput(d.neededBy) >= todayIst()) setExpectedDate(dayInput(d.neededBy));
          if (!fromIndent.length) toast.info(`Everything on ${d.number} is already on an order.`);
        } else {
          setLines([{ key: newKey(), item: null, qty: '', rate: '', gstPercent: 0 }]);
        }
        return;
      }
      const res = await api.get(`/pms/pos/${id}`);
      const d = res.data.data;
      setDoc(d);
      setMeta(res.data.meta);
      if (d.status === 'draft' && res.data.meta.canEdit) {
        setVendorId(d.vendor?._id || '');
        setDate(dayInput(d.date));
        setExpectedDate(dayInput(d.expectedDate));
        setPaymentTerms(d.paymentTerms || '');
        setNotes(d.notes || '');
        setLines(d.lines.filter((l) => l.item).map((l) => ({
          key: newKey(), item: l.item, qty: l.qty, rate: l.rate, gstPercent: l.gstPercent ?? 0,
          indent: l.indent || null, indentLine: l.indentLine ? String(l.indentLine) : '',
        })));
        setErrors({});
        await Promise.all([loadFormData(), loadRates(d.vendor?._id, dayInput(d.date))]);
      }
    } catch (err) {
      setRecordError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [id, isNew]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  /** The PO as a PDF, in the preview with its Download button. */
  const showPdf = async (poId, number) => {
    const res = await api.get(`/pms/pos/${poId}/pdf`, { responseType: 'blob' });
    setPreview((old) => {
      if (old?.url) URL.revokeObjectURL(old.url);
      return { url: URL.createObjectURL(res.data), name: `${number}.pdf`, type: 'application/pdf' };
    });
  };
  // Just made and approved (?pdf=1): the PDF opens at once, ready to download.
  useEffect(() => {
    if (params.get('pdf') !== '1' || !doc || !['approved', 'received', 'closed'].includes(doc.status)) return;
    setParams((p) => { const next = new URLSearchParams(p); next.delete('pdf'); return next; }, { replace: true });
    showPdf(doc._id, doc.number).catch((err) => toast.error(apiError(err)));
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const vendorOptions = useMemo(() => {
    const list = [...vendors];
    if (doc?.vendor && !list.some((v) => v._id === doc.vendor._id)) list.push(doc.vendor);
    return list;
  }, [vendors, doc]);
  const vendor = vendorOptions.find((v) => v._id === vendorId) || null;

  /** Another vendor means other rates: the lines take that vendor's agreed rate. */
  const chooseVendor = async (next) => {
    const before = vendor;
    setVendorId(next);
    setErrors((er) => ({ ...er, vendor: undefined }));
    const chosen = vendorOptions.find((v) => v._id === next);
    if (!paymentTerms.trim() || paymentTerms === (before?.paymentTerms || '')) setPaymentTerms(chosen?.paymentTerms || '');
    try {
      const map = await loadRates(next, date);
      setLines((ls) => ls.map((l) => (l.item ? { ...l, rate: map[l.item._id] ?? '' } : l)));
    } catch (err) {
      toast.error(apiError(err));
    }
  };

  /** Another day can mean another agreed rate. A rate typed by hand stays. */
  const chooseDate = async (next) => {
    setDate(next);
    setErrors((er) => ({ ...er, date: undefined }));
    if (!vendorId || !/^20\d\d-\d\d-\d\d$/.test(next)) return;
    const was = rateList;
    try {
      const map = await loadRates(vendorId, next);
      setLines((ls) => ls.map((l) => (l.item && (l.rate === '' || Number(l.rate) === was[l.item._id]) ? { ...l, rate: map[l.item._id] ?? '' } : l)));
    } catch (err) {
      toast.error(apiError(err));
    }
  };

  const setLine = (key, patch) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => (er[key] || er.lines ? { ...er, [key]: undefined, lines: undefined } : er));
  };
  const removeLine = (key) => () => setLines((ls) => ls.filter((x) => x.key !== key));
  const addIndentLines = (picked) => {
    setLines((ls) => [
      ...ls.filter((l) => l.item),
      ...picked.map((o) => ({
        key: newKey(), item: o.line.item, qty: o.line.pendingQty, rate: rateList[o.line.item._id] ?? '', gstPercent: o.line.item.gstPercent ?? 0,
        indent: o.indent, indentLine: o.id,
      })),
    ]);
    setErrors((er) => ({ ...er, lines: undefined }));
  };

  const filled = lines.filter((l) => l.item);
  const amountOf = (l) => (Number(l.qty) || 0) * (Number(l.rate) || 0);
  const subtotal = filled.reduce((s, l) => s + amountOf(l), 0);
  const gstAmount = filled.reduce((s, l) => s + (amountOf(l) * (Number(l.gstPercent) || 0)) / 100, 0);

  /** How a line's rate stands against the vendor's agreed rate. */
  const rateNote = (l) => {
    if (!vendorId || !l.item) return null;
    const list = rateList[l.item._id];
    const unit = l.item.unit;
    if (!(list > 0)) return { warn: true, text: 'No agreed rate with this vendor on the order date' };
    const rate = Number(l.rate);
    if (!(rate > 0)) return { text: `Agreed rate ${money(list)}/${unit}` };
    const tolerance = (limits?.rateTolerancePct || 0) / 100;
    if (rate > list * (1 + tolerance) + 0.005) return { warn: true, text: `Above the agreed ${money(list)}/${unit}` };
    if (rate < list - 0.005) return { text: `Below the agreed ${money(list)}/${unit}` };
    return { text: 'At the agreed rate' };
  };

  /** Why this draft would wait for management — the same rules the server applies on sending. */
  const reasons = useMemo(() => {
    if (!limits || !vendorId || filled.length === 0) return [];
    const out = [];
    if (!(limits.poAbove > 0)) out.push('Every purchase order is approved by management');
    else if (subtotal > limits.poAbove) out.push(`The order is worth more than the ${fmtMoney(limits.poAbove)} limit`);
    return out;
  }, [limits, vendorId, filled.length, subtotal]);

  const validate = () => {
    const found = {};
    if (!vendorId) found.vendor = 'Choose the vendor';
    if (!date) found.date = 'Enter the order date';
    if (expectedDate && date && expectedDate < date) found.expectedDate = 'Delivery cannot be before the order date';
    if (filled.length === 0) found.lines = 'Add at least one item';
    for (const l of filled) {
      if (!(Number(l.qty) > 0)) found[l.key] = 'Enter the quantity';
      else if (!(Number(l.rate) > 0)) found[l.key] = 'Enter the rate';
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      requestAnimationFrame(() => {
        const el = document.getElementById(`po-${first}`);
        el?.focus();
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      toast.error(found.lines || 'Some fields need a look — they are marked in red.');
      return false;
    }
    return true;
  };

  const saveDraft = async () => {
    const body = {
      vendor: vendorId, date, expectedDate, paymentTerms: paymentTerms.trim(), notes: notes.trim(),
      lines: filled.map((l) => ({
        item: l.item._id, qty: l.qty, rate: l.rate, gstPercent: Number(l.gstPercent) || 0,
        ...(l.indent ? { indent: l.indent._id, indentLine: l.indentLine } : {}),
      })),
    };
    const res = isNew ? await api.post('/pms/pos', body) : await api.put(`/pms/pos/${id}`, body);
    return { savedId: res.data.data._id, message: res.data.message };
  };

  const run = async (name, fn) => {
    setBusy(name);
    try {
      await fn();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const onSave = () => validate() && run('save', async () => {
    const { savedId, message } = await saveDraft();
    toast.success(message);
    if (isNew) navigate(`/plant/purchase-orders/${savedId}`, { replace: true });
    else load();
  });

  const onSend = () => run('send', async () => {
    const { savedId } = await saveDraft();
    let approved = null;
    try {
      const res = await api.post(`/pms/pos/${savedId}/submit`);
      toast.success(res.data.message);
      if (res.data.data?.status === 'approved') approved = res.data.data;
    } finally {
      setDialog(null);
      // Saved either way: show the order as the server now has it — and, when
      // it is approved at once, its PDF to download (user, 2026-12-15).
      if (isNew) navigate(`/plant/purchase-orders/${savedId}${approved ? '?pdf=1' : ''}`, { replace: true });
      else {
        load();
        if (approved) showPdf(savedId, approved.number).catch((err) => toast.error(apiError(err)));
      }
    }
  });

  /** approve / return / cancel / close: one call each, then show the order afresh. */
  const act = (name, body) => run(name, async () => {
    const res = await api.post(`/pms/pos/${id}/${name}`, body || {});
    toast.success(res.data.message);
    setDialog(null);
    load();
  });

  const onDelete = () => run('delete', async () => {
    const res = await api.delete(`/pms/pos/${id}`);
    toast.success(res.data.message);
    setDialog(null);
    navigate('/plant/purchase-orders?tab=draft', { replace: true });
  });

  const openPdf = () => run('pdf', () => showPdf(id, doc.number));
  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };

  if (recordError) return <RecordError to="/plant/purchase-orders" label="Purchase orders" error={recordError} onRetry={load} />;
  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  const usedFree = filled.filter((l) => !l.indent).map((l) => l.item._id);
  const takenIndentLines = filled.filter((l) => l.indent).map((l) => l.indentLine);
  const cols = 'minmax(0,1fr) 140px 140px 96px 120px 44px';
  const anyReceived = doc?.lines.some((l) => l.receivedQty > 0);
  const printable = ['approved', 'received', 'closed'].includes(status);

  return (
    <div className="mx-auto max-w-5xl">
      <BackLink to="/plant/purchase-orders">Purchase Orders</BackLink>
      <PageHeader showTitle
        title={isNew ? 'New purchase order' : `${doc.number} · ${doc.vendorName}`}
        description={
          isNew
            ? 'One vendor per order. Choose the vendor first — the agreed rates come in by themselves.'
            : `Dated ${formatDate(doc.date)}${doc.createdBy?.name ? ` · raised by ${doc.createdBy.name}` : ''}${doc.approval?.approvedAt ? ` · approved${doc.approval.approvedBy?.name ? ` by ${doc.approval.approvedBy.name}` : ''} on ${formatDate(doc.approval.approvedAt)}` : ''}`
        }
      >
        {!isNew && <PaperStatus kind="po" status={doc.status} />}
        {!isNew && printable && showCost && (
          <Button variant="outline" onClick={openPdf} disabled={busy === 'pdf'}>
            {busy === 'pdf' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Order PDF
          </Button>
        )}
      </PageHeader>

      {/* What stands in the way, said first */}
      {!isNew && status === 'draft' && doc.approval?.returnNote && (
        <Alert className="mb-4 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <Undo2 className="h-4 w-4" />
          <AlertTitle>Sent back by management</AlertTitle>
          <AlertDescription>{doc.approval.returnNote}</AlertDescription>
        </Alert>
      )}
      {!isNew && status === 'draft' && !canEdit && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>This order is still a draft with the purchase desk. It cannot be received against yet.</AlertDescription>
        </Alert>
      )}
      {status === 'pending' && (
        <Alert className="mb-4 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>Waiting for management&rsquo;s approval</AlertTitle>
          <AlertDescription>
            {doc.approval?.reasons?.length > 0 ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{doc.approval.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            ) : (
              'The store cannot receive against it until it is approved.'
            )}
          </AlertDescription>
        </Alert>
      )}
      {['closed', 'cancelled'].includes(status) && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>
            {status === 'closed' ? 'Closed short' : 'Cancelled'}
            {doc.closedBy?.name ? ` by ${doc.closedBy.name}` : ''}{doc.closedAt ? ` on ${formatDate(doc.closedAt)}` : ''}
            {doc.closeNote ? ` — ${doc.closeNote}` : '.'}
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-4">
        {editable ? (
          <Card>
            <CardHeader className="pb-3"><CardTitle>The order</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  className="sm:col-span-2" label="Vendor" htmlFor="po-vendor" required error={errors.vendor}
                  hint={vendor ? [vendor.contactPerson, vendor.phone, vendor.gstin && `GSTIN ${vendor.gstin}`].filter(Boolean).join(' · ') || 'No contact details on this vendor yet.' : vendorOptions.length === 0 ? 'No vendors yet — add them under Vendors & Rates.' : undefined}
                >
                  <Select value={vendorId} onValueChange={chooseVendor}>
                    <SelectTrigger id="po-vendor" className="h-11 sm:h-10" aria-invalid={Boolean(errors.vendor)}>
                      <SelectValue placeholder="Choose a vendor" />
                    </SelectTrigger>
                    <SelectContent>
                      {vendorOptions.map((v) => <SelectItem key={v._id} value={v._id}>{v.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Order date" htmlFor="po-date" required error={errors.date}>
                  <Input
                    id="po-date" type="date" className="h-11 sm:h-10" value={date}
                    onChange={(e) => chooseDate(e.target.value)} aria-invalid={Boolean(errors.date)}
                  />
                </Field>
                <Field label="Deliver by" htmlFor="po-expectedDate" error={errors.expectedDate} hint="Prints on the order. The store sees it as the day to expect the delivery.">
                  <Input
                    id="po-expectedDate" type="date" className="h-11 sm:h-10" value={expectedDate} min={date || undefined}
                    onChange={(e) => { setExpectedDate(e.target.value); setErrors((er) => ({ ...er, expectedDate: undefined })); }} aria-invalid={Boolean(errors.expectedDate)}
                  />
                </Field>
                <Field label="Payment terms" htmlFor="po-paymentTerms" hint="Comes from the vendor; change it for this order if agreed otherwise.">
                  <Input id="po-paymentTerms" className="h-11 sm:h-10" value={paymentTerms} maxLength={160} onChange={(e) => setPaymentTerms(e.target.value)} autoComplete="off" />
                </Field>
                <Field label="Note to the vendor" htmlFor="po-notes" hint="Prints on the order. Optional.">
                  <Textarea id="po-notes" rows={2} value={notes} maxLength={600} onChange={(e) => setNotes(e.target.value)} />
                </Field>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="grid gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-2 sm:p-6 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <p className="text-xs text-muted-foreground">Vendor</p>
                <p className="font-medium">{doc.vendorName}</p>
                <p className="text-xs text-muted-foreground">
                  {[doc.vendor?.contactPerson, doc.vendor?.phone].filter(Boolean).join(' · ') || 'No contact details'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Deliver by</p>
                <p className={cn('font-medium', status === 'approved' && doc.expectedDate && dayInput(doc.expectedDate) < todayIst() && 'text-red-700 dark:text-red-400')}>
                  {doc.expectedDate ? formatDate(doc.expectedDate) : 'Not said'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Payment terms</p>
                <p className="font-medium">{doc.paymentTerms || '—'}</p>
              </div>
              {doc.notes && (
                <div className="sm:col-span-2 lg:col-span-4">
                  <p className="text-xs text-muted-foreground">Note to the vendor</p>
                  <p>{doc.notes}</p>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <CardTitle>Items</CardTitle>
                <CardDescription>
                  {editable
                    ? 'Rates are per unit, before GST.'
                    : `${doc.lines.length} item${doc.lines.length === 1 ? '' : 's'}${['approved', 'received', 'closed'].includes(status) ? ' — ordered, received and still due' : ''}`}
                </CardDescription>
              </div>
              {editable && (
                <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={() => setDialog('indents')}>
                  <ClipboardList className="h-4 w-4" /> Add from indents
                </Button>
              )}
            </div>
          </CardHeader>

          <CardContent className={cn(!editable && 'p-0')}>
            {editable ? (
              <>
                <div className="hidden gap-2 px-1 pb-2 text-xs font-medium text-muted-foreground md:grid md:[grid-template-columns:var(--cols)]" style={{ '--cols': cols }} aria-hidden="true">
                  <span>Item</span>
                  <span className="text-right">Quantity</span>
                  <span className="text-right">Rate</span>
                  <span className="text-right">GST %</span>
                  <span className="text-right">Amount</span>
                  <span />
                </div>
                <ul className="space-y-2 md:space-y-1.5">
                  {lines.map((l) => {
                    const note = rateNote(l);
                    const name = l.item?.name || 'item';
                    return (
                      <li key={l.key} className="rounded-lg border p-3 md:border-0 md:p-0">
                        <div className="grid grid-cols-2 gap-2 md:items-start md:[grid-template-columns:var(--cols)]" style={{ '--cols': cols }}>
                          <div className="col-span-2 min-w-0 md:col-span-1">
                            {l.indent ? (
                              <div className="flex min-h-10 flex-col justify-center">
                                <p className="truncate font-medium leading-snug">{l.item.name}</p>
                                <p className="text-xs text-muted-foreground">for indent <span className="font-mono">{l.indent.number}</span></p>
                              </div>
                            ) : (
                              <ItemPicker
                                id={`po-item-${l.key}`} types={['rm', 'pm']} value={l.item} exclude={usedFree}
                                onChange={(item) => setLine(l.key, { item, rate: item ? rateList[item._id] ?? '' : '', gstPercent: item?.gstPercent ?? 0 })}
                                placeholder="Search raw or packing material…"
                              />
                            )}
                          </div>
                          <div>
                            <label htmlFor={`po-${l.key}`} className="mb-1 block text-xs text-muted-foreground md:sr-only">Quantity</label>
                            <NumberField
                              id={`po-${l.key}`} aria-label={`Quantity of ${name}`} unit={l.item?.unit} value={l.qty} disabled={!l.item} placeholder="0"
                              onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-invalid={Boolean(errors[l.key])}
                            />
                          </div>
                          <div>
                            <label htmlFor={`po-rate-${l.key}`} className="mb-1 block text-xs text-muted-foreground md:sr-only">Rate per {l.item?.unit || 'unit'}</label>
                            <NumberField
                              id={`po-rate-${l.key}`} aria-label={`Rate of ${name}`} prefix="₹" value={l.rate} disabled={!l.item} placeholder="0.00"
                              onChange={(e) => setLine(l.key, { rate: e.target.value })}
                            />
                          </div>
                          <div>
                            <label htmlFor={`po-gst-${l.key}`} className="mb-1 block text-xs text-muted-foreground md:sr-only">GST %</label>
                            <NumberField
                              id={`po-gst-${l.key}`} aria-label={`GST percent on ${name}`} unit="%" max="100" value={l.gstPercent} disabled={!l.item}
                              onChange={(e) => setLine(l.key, { gstPercent: e.target.value })}
                            />
                          </div>
                          <div className="flex items-end justify-end gap-1 md:min-h-10 md:items-center">
                            <div className="flex min-h-11 flex-col justify-center text-right md:min-h-0">
                              <span className="text-xs text-muted-foreground md:hidden">Amount</span>
                              <span className="font-semibold tabular-nums">{l.item && amountOf(l) > 0 ? money(amountOf(l)) : '—'}</span>
                            </div>
                            {/* On a phone the bin sits beside the amount instead of taking a row of its own. */}
                            <Button
                              type="button" variant="ghost" className="h-11 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive md:hidden"
                              aria-label={`Remove ${name} from the order`} onClick={removeLine(l.key)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                          <div className="hidden justify-end md:flex">
                            <Button
                              type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                              aria-label={`Remove ${name} from the order`} onClick={removeLine(l.key)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                        {note && (
                          <p className={cn('mt-1 flex items-center gap-1 text-xs', note.warn ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
                            {note.warn && <TriangleAlert className="h-3 w-3 shrink-0" aria-hidden="true" />}
                            {note.text}
                          </p>
                        )}
                        {errors[l.key] && <p className="mt-1 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                      </li>
                    );
                  })}
                </ul>
                {errors.lines && <p id="po-lines" tabIndex={-1} className="mt-3 text-xs text-destructive" role="alert">{errors.lines}</p>}
                <Button
                  type="button" variant="outline" className="mt-3 h-11 w-full sm:h-10 sm:w-auto"
                  onClick={() => { setLines((ls) => [...ls, { key: newKey(), item: null, qty: '', rate: '', gstPercent: 0 }]); setErrors((er) => ({ ...er, lines: undefined })); }}
                >
                  <Plus className="h-4 w-4" /> Add an item
                </Button>
              </>
            ) : (
              <ul className="divide-y border-t">
                {doc.lines.filter((l) => l.item).map((l) => {
                  const shows = ['approved', 'received', 'closed'].includes(status);
                  return (
                    <li key={l._id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-6">
                      <div className="min-w-0">
                        <p className="font-medium leading-snug">{l.item.name}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="font-mono">{l.item.code}</span>
                          {l.indent?.number && <Link to={`/plant/indents/${l.indent._id}`} className="font-mono text-primary hover:underline">{l.indent.number}</Link>}
                          {showCost && l.listRate > 0 && l.rate > l.listRate + 0.005 && <Chip tone="warn">Above the agreed {money(l.listRate)}</Chip>}
                          {showCost && !(l.listRate > 0) && <Chip tone="warn">No agreed rate</Chip>}
                        </p>
                        {shows && (
                          <p className="mt-1 text-xs">
                            {l.pendingQty > 0 ? (
                              <span className={status === 'approved' ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}>
                                {fmtQty(l.receivedQty, l.item.unit)} received · {fmtQty(l.pendingQty, l.item.unit)} {status === 'approved' ? 'still due' : 'not delivered'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Check className="h-3 w-3" /> {fmtQty(l.receivedQty, l.item.unit)} received</span>
                            )}
                          </p>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold tabular-nums">{fmtQty(l.qty, l.item.unit)}</p>
                        {showCost && (
                          <p className="text-xs tabular-nums text-muted-foreground">
                            {money(l.rate)}/{l.item.unit}{l.gstPercent > 0 ? ` + ${l.gstPercent}%` : ''} · {fmtMoney(l.amount)}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {showCost && (editable ? filled.length > 0 : true) && (
          <Card>
            <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-6">
              <div className="min-w-0 flex-1 text-sm">
                {editable && vendorId && filled.length > 0 && (
                  reasons.length > 0 ? (
                    <>
                      <p className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                        <TriangleAlert className="h-4 w-4 shrink-0" />
                        {isManagement ? 'Outside the limits — you approve it as you send it' : 'Will wait for management’s approval'}
                      </p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-6 text-muted-foreground">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                    </>
                  ) : (
                    <p className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                      <Check className="h-4 w-4 shrink-0" /> Inside every limit — approved as soon as it is sent
                    </p>
                  )
                )}
              </div>
              <dl className="grid shrink-0 grid-cols-[auto_auto] gap-x-8 gap-y-1 text-sm sm:text-right">
                <dt className="text-muted-foreground sm:text-left">Value of goods</dt>
                <dd className="text-right tabular-nums">{money(editable ? subtotal : doc.subtotal)}</dd>
                <dt className="text-muted-foreground sm:text-left">GST</dt>
                <dd className="text-right tabular-nums">{money(editable ? gstAmount : doc.gstAmount)}</dd>
                <dt className="border-t pt-1 font-semibold sm:text-left">Order total</dt>
                <dd className="border-t pt-1 text-right text-base font-bold tabular-nums">{money(editable ? subtotal + gstAmount : doc.total)}</dd>
              </dl>
            </CardContent>
          </Card>
        )}

        {!isNew && doc.grns?.length > 0 && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Deliveries against this order</CardTitle>
              <CardDescription>Each delivery is one GRN: received by the store, checked by QC, booked by accounts.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <ul className="divide-y border-t">
                {doc.grns.map((g) => (
                  <li key={g._id}>
                    <Link
                      to={`/plant/grn/${g._id}`}
                      className="group flex min-h-12 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                    >
                      <span className="font-mono text-sm font-semibold">{g.number}</span>
                      <span className="min-w-0 flex-1 text-sm text-muted-foreground">{formatDate(g.date)}</span>
                      {g.lines.some((x) => x.rejectedQty > 0) && (
                        <Chip tone="bad">{g.status === 'qc_done' && g.lines.every((x) => !(x.acceptedQty > 0)) ? 'All rejected' : 'Part rejected'}</Chip>
                      )}
                      <PaperStatus kind="grn" status={g.status} />
                      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                    </Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Actions, by where the order stands */}
      {editable && (
        <ActionBar note={isManagement ? 'Sending approves the order — the store can receive against it at once.' : 'Save as you go. Sending locks the order.'}>
          {!isNew && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('delete')}>
              <Trash2 className="h-4 w-4" /> Delete draft
            </Button>
          )}
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={onSave}>
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save draft
          </Button>
          <Button type="button" disabled={Boolean(busy)} onClick={() => validate() && setDialog('send')}>
            <Send className="h-4 w-4" /> {reasons.length > 0 && !isManagement ? 'Send for approval' : 'Send order'}
          </Button>
        </ActionBar>
      )}

      {status === 'pending' && (meta?.canApprove || canEdit) && (
        <ActionBar note={meta?.canApprove ? 'Approving lets the store receive against this order.' : 'Management has been asked to approve it.'}>
          {canEdit && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>
              Cancel order
            </Button>
          )}
          {meta?.canApprove && (
            <>
              <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setDialog('return')}>
                <Undo2 className="h-4 w-4" /> Send back
              </Button>
              <Button type="button" disabled={Boolean(busy)} onClick={() => setDialog('approve')}>
                <Check className="h-4 w-4" /> Approve
              </Button>
            </>
          )}
        </ActionBar>
      )}

      {status === 'approved' && (canEdit || meta?.canReceive) && (
        <ActionBar note={anyReceived ? 'If the vendor will not bring the rest, close the order short.' : undefined}>
          {canEdit && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog(anyReceived ? 'close' : 'cancel')}>
              {anyReceived ? 'Close short' : 'Cancel order'}
            </Button>
          )}
          {meta?.canReceive && (
            <Button asChild className="h-11 sm:h-10">
              <Link to={`/plant/receiving/new?po=${doc._id}`}><PackageCheck className="h-4 w-4" /> Receive goods</Link>
            </Button>
          )}
        </ActionBar>
      )}

      <IndentLinesDialog open={dialog === 'indents'} onOpenChange={(v) => !v && setDialog(null)} taken={takenIndentLines} onAdd={addIndentLines} />
      <ConfirmDialog
        open={dialog === 'send'}
        onOpenChange={(v) => !v && busy !== 'send' && setDialog(null)}
        title={`Send this order to ${vendor?.name || 'the vendor'}?`}
        description={
          `${filled.length} item${filled.length === 1 ? '' : 's'} worth ${money(subtotal + gstAmount)} with GST. ` +
          (reasons.length === 0 || isManagement
            ? 'It is approved at once and the store can receive against it. An approved order cannot be edited.'
            : 'It goes to management for approval. Until then it cannot be edited or received against.')
        }
        confirmLabel={reasons.length > 0 && !isManagement ? 'Send for approval' : 'Send order'}
        variant="default"
        loading={busy === 'send'}
        onConfirm={onSend}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(v) => !v && busy !== 'delete' && setDialog(null)}
        title="Delete this draft?"
        description="The draft is removed for good. Any indent lines on it go back to being unordered."
        confirmLabel="Delete draft"
        loading={busy === 'delete'}
        onConfirm={onDelete}
      />
      <ConfirmDialog
        open={dialog === 'approve'}
        onOpenChange={(v) => !v && busy !== 'approve' && setDialog(null)}
        title={`Approve ${doc?.number}?`}
        description={`${doc?.vendorName} — ${money(doc?.total)} with GST. The store can receive against it as soon as it is approved.`}
        confirmLabel="Approve order"
        variant="default"
        loading={busy === 'approve'}
        onConfirm={() => act('approve')}
      />
      <NoteDialog
        open={dialog === 'return'}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Send ${doc?.number} back to purchase?`}
        description="It becomes a draft again. Say what should change so it can be corrected and sent once more."
        label="What should change"
        placeholder="For example: get the chilli rate under ₹390"
        required
        confirmLabel="Send back"
        loading={busy === 'return'}
        onConfirm={(note) => act('return', { note })}
      />
      <NoteDialog
        open={dialog === 'cancel'}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Cancel ${doc?.number}?`}
        description="Nothing has been received on it. Indent lines on this order go back to being unordered."
        label="Why"
        confirmLabel="Cancel order"
        variant="destructive"
        loading={busy === 'cancel'}
        onConfirm={(note) => act('cancel', { note })}
      />
      <NoteDialog
        open={dialog === 'close'}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Close ${doc?.number} short?`}
        description="What has been received stays. What was not delivered is no longer expected, and goes back to its indent to be ordered elsewhere."
        label="Why"
        placeholder="For example: vendor cannot supply the rest"
        confirmLabel="Close order"
        variant="destructive"
        loading={busy === 'close'}
        onConfirm={(note) => act('close', { note })}
      />
      <FilePreviewDialog file={preview} onOpenChange={(v) => !v && closePreview()} />
    </div>
  );
}
