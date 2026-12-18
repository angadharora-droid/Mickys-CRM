import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate, formatBytes } from '@/lib/utils';
import { dayInput, fmtMoney, fmtPaperDate, fmtQty, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import Pagination from '@/components/shared/Pagination';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ActionBar, BackLink, Chip, Field, NumberField, PaperStatus, Segmented, TypeChip } from '@/components/plant/PlantBits';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import {
  Camera, Check, ChevronRight, FileText, FlaskConical, Info, PackageCheck, Paperclip, ReceiptText, Search, Truck, X,
} from 'lucide-react';

const MAX_FILE_MB = 10;

/** An order's lines still to come, one per item (an item ordered on two lines is added up). */
function pendingByItem(lines) {
  const map = new Map();
  for (const l of lines) {
    if (!(l.pendingQty > 0)) continue;
    const id = String(l.item._id);
    const row = map.get(id) || { id, name: l.item.name, unit: l.item.unit, pending: 0, received: 0, qty: 0 };
    row.pending += l.pendingQty;
    row.received += l.receivedQty || 0;
    row.qty += l.qty || 0;
    map.set(id, row);
  }
  return [...map.values()];
}

// ---------------------------------------------------------------------------
// A list of GRNs (shared by receiving, QC and purchase papers)
// ---------------------------------------------------------------------------

/**
 * Rows of goods receipts. `from` tells the GRN page which screen to go back
 * to, so a QC checker returns to the QC queue and accounts to their papers.
 */
export function GrnRows({ rows, showCost, from, papers = false }) {
  return (
    <ul className="divide-y">
      {rows.map((g) => {
        const checked = g.status === 'qc_done';
        const nothingAccepted = checked && g.lines.every((l) => !(l.acceptedQty > 0));
        return (
        <li key={g._id}>
          <Link
            to={`/plant/grn/${g._id}`} state={{ from }}
            className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
          >
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="font-mono font-semibold">{g.number}</span>
                <span className="truncate font-medium">{g.vendorName}</span>
                {papers && g.status === 'qc_done' ? (
                  g.accounts?.status === 'booked'
                    ? <Chip tone="good" icon={Check}>Booked{g.accounts.tallyVoucherNo ? ` · ${g.accounts.tallyVoucherNo}` : ''}</Chip>
                    : <Chip tone="warn">To be booked</Chip>
                ) : (
                  <PaperStatus kind="grn" status={g.status} />
                )}
                {g.rejected && <Chip tone="bad">{nothingAccepted ? 'All rejected' : 'Part rejected'}</Chip>}
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span className="truncate">{g.lines.map((l) => `${l.name} ${fmtQty(checked && !nothingAccepted ? l.acceptedQty : l.qty, l.unit)}`).join(' · ')}</span>
                <span aria-hidden="true">·</span>
                <span>{fmtPaperDate(g.date)}</span>
                <span>against <span className="font-mono">{g.poNumber}</span></span>
                {g.billNo && <span>bill {g.billNo}</span>}
                {g.fileCount > 0 && <span className="inline-flex items-center gap-0.5"><Paperclip className="h-3 w-3" />{g.fileCount}</span>}
              </p>
            </div>
            {showCost && g.money && g.status !== 'cancelled' && !nothingAccepted && (
              <p className="shrink-0 text-right text-sm font-semibold tabular-nums">{fmtMoney(g.money.total)}</p>
            )}
            <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
          </Link>
        </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Receiving: what is expected, what has come
// ---------------------------------------------------------------------------

/**
 * The store's gate. On top, the approved orders the vendors have yet to
 * bring — a delivery is received against one of them. Below, the receipts
 * already made and where each stands.
 */
export default function PlantReceiving() {
  const [open, setOpen] = useState([]);
  const [grns, setGrns] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [find, setFind] = useState('');

  useEffect(() => {
    setLoading(true);
    Promise.all([api.get('/pms/pos/open'), api.get('/pms/grns', { params: { limit: 15 } })])
      .then(([o, g]) => { setOpen(o.data.data); setGrns(g.data.data); setMeta(g.data.meta); setError(''); })
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const q = find.trim().toLowerCase();
  const shown = open.filter((p) => !q || `${p.number} ${p.vendorName} ${p.lines.map((l) => l.item.name).join(' ')}`.toLowerCase().includes(q));
  const from = { to: '/plant/receiving', label: 'Receiving' };

  return (
    <div>
      <PageHeader title="Receiving (GRN)" description="Take a delivery in against its purchase order. The goods wait in QC hold until QC has checked them." />

      {loading ? (
        <div className="space-y-4">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : error ? (
        <LoadError what="the deliveries and receipts" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : (
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
              <div>
                <CardTitle id="grn-expected">Deliveries expected{open.length ? <span className="ml-2 text-sm font-normal text-muted-foreground">{open.length}</span> : null}</CardTitle>
                <CardDescription>Orders the vendors have yet to bring. Receive a delivery against its order.</CardDescription>
              </div>
              {open.length > 5 && (
                <div className="relative w-full sm:w-72">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input type="search" aria-label="Find an order" placeholder="Find vendor, order no. or item" className="h-10 pl-9" value={find} onChange={(e) => setFind(e.target.value)} />
                </div>
              )}
            </CardHeader>

            {open.length === 0 ? (
              <div className="border-t">
                <EmptyState
                  icon={Truck}
                  title="No delivery is expected"
                  description="A delivery can be received once purchase has an approved order for it. If a vehicle is at the gate without one, ask the purchase desk."
                />
              </div>
            ) : shown.length === 0 ? (
              <div className="border-t"><EmptyState icon={Search} title="No order matches" description="Try the vendor's name or the order number on the challan." /></div>
            ) : (
              <Table aria-labelledby="grn-expected">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Vendor</TableHead>
                    <TableHead>Still to come</TableHead>
                    <TableHead>Due</TableHead>
                    <TableHead className="pr-6"><span className="sr-only">Receive</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((p) => {
                    const due = pendingByItem(p.lines);
                    const late = p.expectedDate && dayInput(p.expectedDate) < todayIst();
                    return (
                      <TableRow key={p._id} className="align-top">
                        <TableCell className="pl-6">
                          <p className="font-medium">{p.vendorName}</p>
                          <p className="text-xs text-muted-foreground">
                            <Link to={`/plant/purchase-orders/${p._id}`} className="font-mono hover:underline">{p.number}</Link> · ordered {formatDate(p.date)}
                          </p>
                        </TableCell>
                        <TableCell>
                          <ul className="space-y-0.5 text-sm">
                            {due.map((l) => (
                              <li key={l.id}>
                                {l.name} <span className="tabular-nums text-muted-foreground">{fmtQty(l.pending, l.unit)}</span>
                                {l.received > 0 && <span className="text-xs text-muted-foreground"> (of {fmtQty(l.qty, l.unit)})</span>}
                              </li>
                            ))}
                          </ul>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {p.expectedDate ? (
                            late ? <Chip tone="bad">Was due {formatDate(p.expectedDate)}</Chip> : formatDate(p.expectedDate)
                          ) : <span className="text-muted-foreground">—</span>}
                        </TableCell>
                        <TableCell className="pr-6 text-right">
                          {meta?.canReceive && (
                            <Button asChild variant="outline" size="sm">
                              <Link to={`/plant/receiving/new?po=${p._id}`}><PackageCheck className="h-4 w-4" /> Receive</Link>
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Latest receipts</CardTitle>
              <CardDescription>Each one shows where the delivery stands: waiting for QC, or checked.</CardDescription>
            </CardHeader>
            <CardContent className="border-t p-0">
              {grns.length === 0 ? (
                <p className="px-6 py-8 text-center text-sm text-muted-foreground">Nothing has been received yet. The first GRN shows here.</p>
              ) : (
                <GrnRows rows={grns} showCost={meta?.showCost} from={from} />
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Receiving one delivery
// ---------------------------------------------------------------------------

/**
 * The form at the gate, made for a phone: the order's lines are already
 * there, the store keeper types what actually came. Items whose batches are
 * tracked ask for the dates printed on the pack. A photo of the vendor's
 * bill goes with it, so accounts never have to chase the paper.
 */
export function GrnNew() {
  const [params] = useSearchParams();
  const poId = params.get('po');
  const navigate = useNavigate();

  const [po, setPo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState([]);
  const [files, setFiles] = useState([]);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const fileInput = useRef(null);

  const [recordError, setRecordError] = useState('');
  const [reloadOrder, setReloadOrder] = useState(0);
  useEffect(() => {
    if (!poId) return;
    setLoading(true);
    setRecordError('');
    api.get(`/pms/pos/${poId}`)
      .then((res) => {
        const d = res.data.data;
        setPo(d);
        setLines(
          d.lines.filter((l) => l.item && l.pendingQty > 0).map((l) => ({
            key: String(l._id), poLine: String(l._id), item: l.item, ordered: l.qty, received: l.receivedQty, due: l.pendingQty,
            qty: '', lotNo: '', mfgDate: '', expiryDate: '',
          }))
        );
      })
      .catch((err) => setRecordError(apiError(err)))
      .finally(() => setLoading(false));
  }, [poId, reloadOrder]);

  const setLine = (key, patch) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => (er[key] || er.lines ? { ...er, [key]: undefined, lines: undefined } : er));
  };
  const came = lines.filter((l) => Number(l.qty) > 0);
  const fillAll = () => { setLines((ls) => ls.map((l) => ({ ...l, qty: l.due }))); setErrors({}); };

  const pickFiles = (e) => {
    const chosen = [...(e.target.files || [])];
    e.target.value = '';
    const ok = [];
    for (const f of chosen) {
      if (!/^image\/|^application\/pdf$/.test(f.type)) toast.error(`${f.name}: attach a photo or a PDF`);
      else if (f.size > MAX_FILE_MB * 1024 * 1024) toast.error(`${f.name} is larger than ${MAX_FILE_MB} MB`);
      else ok.push(f);
    }
    setFiles((fs) => [...fs, ...ok].slice(0, 6));
  };

  const validate = () => {
    const found = {};
    if (came.length === 0) found.lines = 'Enter the quantity received for at least one item';
    if (billDate && billDate > todayIst()) found.billDate = 'The bill date cannot be in the future';
    for (const l of lines) {
      if (l.qty !== '' && !(Number(l.qty) > 0)) found[l.key] = 'Enter a quantity above zero, or leave it blank if it did not come';
      if (!(Number(l.qty) > 0) || !l.item.trackExpiry) continue;
      if (l.mfgDate && l.mfgDate > todayIst()) found[l.key] = 'The date it was made cannot be in the future';
      else if (!l.expiryDate && !(l.mfgDate && l.item.shelfLifeDays > 0)) {
        found[l.key] = l.item.shelfLifeDays > 0
          ? 'Enter the expiry date, or the date it was made — whichever is printed on the pack'
          : 'Enter the expiry date printed on the pack';
      }
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      requestAnimationFrame(() => {
        const el = document.getElementById(`grn-${first}`);
        el?.focus();
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      toast.error(found.lines || 'Some lines need a look — check the fields marked in red.');
      return false;
    }
    return true;
  };

  const onPost = async () => {
    setBusy(true);
    let grnId = null;
    try {
      const res = await api.post('/pms/grns', {
        po: po._id, billNo: billNo.trim(), billDate, vehicleNo: vehicleNo.trim(), note: note.trim(),
        lines: came.map((l) => ({
          poLine: l.poLine, qty: l.qty,
          ...(l.item.trackExpiry ? { lotNo: l.lotNo.trim(), mfgDate: l.mfgDate, expiryDate: l.expiryDate } : {}),
        })),
      });
      grnId = res.data.data._id;
      toast.success(res.data.message);
      if (files.length) {
        const form = new FormData();
        files.forEach((f) => form.append('files', f));
        try {
          await api.post(`/pms/grns/${grnId}/files`, form);
        } catch (err) {
          toast.error(`The receipt is saved, but the photo did not upload: ${apiError(err)}. Attach it again on the next screen.`);
        }
      }
      navigate(`/plant/grn/${grnId}`, { replace: true, state: { from: { to: '/plant/receiving', label: 'Receiving' } } });
    } catch (err) {
      toast.error(apiError(err));
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  if (recordError) return <RecordError to="/plant/receiving" label="Receiving" error={recordError} onRetry={() => setReloadOrder((n) => n + 1)} />;
  if (!poId) return <Navigate to="/plant/receiving" replace />;
  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!po) return null;

  const receivable = po.status === 'approved' && lines.length > 0;
  const anyTracked = lines.some((l) => l.item.trackExpiry);

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/receiving">Receiving</BackLink>
      <PageHeader showTitle
        title={`Receive from ${po.vendorName}`}
        description={`Against ${po.number}, ordered on ${formatDate(po.date)}${po.expectedDate ? ` · due ${formatDate(po.expectedDate)}` : ''}`}
      />

      {!receivable ? (
        <Card>
          <EmptyState
            icon={Info}
            title={po.status === 'approved' ? 'Everything on this order has been received' : 'This order cannot be received against'}
            description={
              po.status === 'approved'
                ? 'Nothing more is due on it. If more has come than was ordered, ask purchase for a fresh order.'
                : 'The store receives only against an approved, open order. Ask the purchase desk about this one.'
            }
          >
            <Button asChild variant="outline"><Link to="/plant/receiving">Back to Receiving</Link></Button>
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <CardTitle>What came</CardTitle>
                    <CardDescription>Type what you counted or weighed. Leave an item blank if it did not come.</CardDescription>
                  </div>
                  <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={fillAll}>
                    <Check className="h-4 w-4" /> All of it came
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-3">
                  {lines.map((l) => {
                    const qty = Number(l.qty) || 0;
                    const over = qty > l.due + 0.0005;
                    const short = qty > 0 && qty < l.due - 0.0005;
                    return (
                      <li key={l.key} className={cn('rounded-lg border p-3', qty > 0 && 'border-primary/40 bg-primary/[0.03]')}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium leading-snug">{l.item.name}</p>
                            <p className="text-xs text-muted-foreground">
                              <span className="font-medium text-foreground">{fmtQty(l.due, l.item.unit)}</span> due
                              {l.received > 0 ? ` · ${fmtQty(l.received, l.item.unit)} of ${fmtQty(l.ordered, l.item.unit)} already in` : ''}
                            </p>
                          </div>
                          <TypeChip type={l.item.type} className="shrink-0" />
                        </div>

                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <div>
                            <label htmlFor={`grn-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Received now</label>
                            <NumberField
                              id={`grn-${l.key}`} aria-label={`Quantity of ${l.item.name} received`} unit={l.item.unit} value={l.qty} placeholder="0"
                              onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-invalid={Boolean(errors[l.key])}
                            />
                          </div>
                          {l.item.trackExpiry && (
                            <div>
                              <label htmlFor={`grn-lot-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Batch no. on the pack</label>
                              <Input
                                id={`grn-lot-${l.key}`} className="h-11 font-mono uppercase sm:h-10" value={l.lotNo} maxLength={40} autoComplete="off"
                                placeholder="Leave blank if none" onChange={(e) => setLine(l.key, { lotNo: e.target.value })}
                              />
                            </div>
                          )}
                        </div>

                        {l.item.trackExpiry && (
                          <div className="mt-2 grid grid-cols-2 gap-2">
                            <div>
                              <label htmlFor={`grn-mfg-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Made on</label>
                              <Input id={`grn-mfg-${l.key}`} type="date" className="h-11 sm:h-10" value={l.mfgDate} max={todayIst()} onChange={(e) => setLine(l.key, { mfgDate: e.target.value })} />
                            </div>
                            <div>
                              <label htmlFor={`grn-exp-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Expiry</label>
                              <Input id={`grn-exp-${l.key}`} type="date" className="h-11 sm:h-10" value={l.expiryDate} onChange={(e) => setLine(l.key, { expiryDate: e.target.value })} />
                            </div>
                            <p className="col-span-2 text-xs text-muted-foreground">
                              {l.item.shelfLifeDays > 0
                                ? `Either date will do — its shelf life is ${l.item.shelfLifeDays} days, so the expiry is worked out from the day it was made.`
                                : 'Enter the expiry date printed on the pack.'}
                            </p>
                          </div>
                        )}

                        {l.expiryDate && l.expiryDate < todayIst() && (
                          <p className="mt-1.5 text-xs font-medium text-red-700 dark:text-red-400">This expiry date has already passed — QC will see it.</p>
                        )}
                        {over && (
                          <p className="mt-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                            {fmtQty(qty - l.due, l.item.unit)} more than is due on the order — accounts will see this against the bill.
                          </p>
                        )}
                        {short && <p className="mt-1.5 text-xs text-muted-foreground">{fmtQty(l.due - qty, l.item.unit)} stays due on the order.</p>}
                        {errors[l.key] && <p className="mt-1.5 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                      </li>
                    );
                  })}
                </ul>
                {errors.lines && <p id="grn-lines" tabIndex={-1} className="mt-3 text-xs text-destructive" role="alert">{errors.lines}</p>}
                {anyTracked && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Items with a batch and expiry are issued oldest-expiry first, so these dates decide what production uses next.
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle>The vendor&rsquo;s paper</CardTitle>
                <CardDescription>From the challan or bill that came with the goods. Accounts match the bill against this receipt.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Bill / challan no." htmlFor="grn-billNo">
                    <Input id="grn-billNo" className="h-11 sm:h-10" value={billNo} maxLength={60} autoComplete="off" onChange={(e) => setBillNo(e.target.value)} />
                  </Field>
                  <Field label="Bill date" htmlFor="grn-billDate" error={errors.billDate}>
                    <Input
                      id="grn-billDate" type="date" className="h-11 sm:h-10" value={billDate} max={todayIst()}
                      onChange={(e) => { setBillDate(e.target.value); setErrors((er) => ({ ...er, billDate: undefined })); }}
                    />
                  </Field>
                  <Field label="Vehicle no." htmlFor="grn-vehicleNo">
                    <Input id="grn-vehicleNo" className="h-11 uppercase sm:h-10" value={vehicleNo} maxLength={20} autoComplete="off" onChange={(e) => setVehicleNo(e.target.value)} />
                  </Field>
                </div>

                <div>
                  <input ref={fileInput} type="file" accept="image/*,application/pdf" multiple className="sr-only" onChange={pickFiles} aria-label="Photo of the bill or challan" />
                  <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" disabled={files.length >= 6} onClick={() => fileInput.current?.click()}>
                    <Camera className="h-4 w-4" /> {files.length ? 'Add another photo' : 'Photo of the bill or challan'}
                  </Button>
                  {files.length > 0 && (
                    <ul className="mt-2 space-y-1.5">
                      {files.map((f, i) => (
                        <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm">
                          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{f.name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(f.size)}</span>
                          <Button type="button" variant="ghost" className="h-9 w-9 shrink-0 px-0" aria-label={`Remove ${f.name}`} onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}>
                            <X className="h-4 w-4" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <Field label="Note" htmlFor="grn-note" hint="Torn bags, wet cartons, a short count — anything QC or purchase should know. Optional.">
                  <Input id="grn-note" className="h-11 sm:h-10" value={note} maxLength={300} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
                </Field>
              </CardContent>
            </Card>
          </div>

          <ActionBar note="The goods go into QC hold. They are not in the store until QC accepts them.">
            <Button type="button" disabled={busy} onClick={() => validate() && setConfirm(true)}>
              <PackageCheck className="h-4 w-4" /> Save receipt
            </Button>
          </ActionBar>

          <ConfirmDialog
            open={confirm}
            onOpenChange={(v) => !v && !busy && setConfirm(false)}
            title={`Receive ${came.length} item${came.length === 1 ? '' : 's'} from ${po.vendorName}?`}
            description={`${came.map((l) => `${l.item.name} ${fmtQty(Number(l.qty), l.item.unit)}`).join(', ')}. They go into QC hold against ${po.number}.${files.length === 0 ? ' No photo of the bill is attached — it can be added afterwards.' : ''}`}
            confirmLabel="Save receipt"
            variant="default"
            loading={busy}
            onConfirm={onPost}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The QC queue and the accounts queue
// ---------------------------------------------------------------------------

function GrnQueue({ title, description, tabs, from, papers, searchable, emptyIcon }) {
  const [params, setParams] = useSearchParams();
  const tab = tabs.some((t) => t.value === params.get('tab')) ? params.get('tab') : tabs[0].value;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  const load = useCallback(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api.get('/pms/grns', { params: { queue: tab, search: search.trim() || undefined, page } })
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
  }, [tab, search, page]);
  useEffect(() => load(), [load, reload]);

  const current = tabs.find((t) => t.value === tab);
  const options = useMemo(
    () => tabs.map((t) => ({ value: t.value, label: `${t.label}${meta && t.count ? ` (${meta[t.count] ?? 0})` : ''}` })),
    [tabs, meta]
  );

  return (
    <div>
      <PageHeader title={title} description={description} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented
          aria-label="Which receipts" className="sm:w-80" value={tab} options={options}
          onChange={(v) => { setPage(1); setParams(v === tabs[0].value ? {} : { tab: v }, { replace: true }); }}
        />
        {searchable && (
          <div className="relative sm:w-80">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search" aria-label="Search receipts" placeholder="Search vendor, GRN, order, bill or voucher no." className="h-11 pl-9 sm:h-10"
              value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
        )}
      </div>

      <Card>
        {loading ? (
          <div className="space-y-3 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : error ? (
          <LoadError bare what="the receipts" error={error} onRetry={() => setReload((n) => n + 1)} />
        ) : rows.length === 0 ? (
          search.trim()
            ? <EmptyState icon={Search} title="No receipt matches" description="Try another number or name."><Button variant="outline" onClick={() => { setSearch(''); setPage(1); }}>Clear search</Button></EmptyState>
            : <EmptyState icon={emptyIcon} title={current.emptyTitle} description={current.emptyText} />
        ) : (
          <>
            <GrnRows rows={rows} showCost={meta?.showCost} from={from} papers={papers} />
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

const QC_TABS = [
  {
    value: 'qc', label: 'To check', count: 'waitingQc',
    emptyTitle: 'Nothing is waiting in QC hold', emptyText: 'When the store receives a delivery it shows here to be checked.',
  },
  { value: 'checked', label: 'Checked', emptyTitle: 'Nothing has been checked yet', emptyText: 'Deliveries you have checked are listed here.' },
];

/** QC: deliveries sitting in QC hold, to be accepted into the store or sent back. */
export function PlantQc() {
  return (
    <GrnQueue
      title="QC — Incoming Goods"
      description="Deliveries wait in QC hold. Check each one: what you accept goes into the store, what you reject goes back to the vendor."
      tabs={QC_TABS} from={{ to: '/plant/qc', label: 'QC' }} emptyIcon={FlaskConical}
    />
  );
}

const PAPER_TABS = [
  {
    value: 'papers', label: 'To book', count: 'toBook',
    emptyTitle: 'Nothing is waiting to be booked', emptyText: 'A delivery comes here once QC has checked it — with the order, the receipt and the bill photo together.',
  },
  { value: 'booked', label: 'Booked', emptyTitle: 'Nothing has been booked yet', emptyText: 'Purchases booked in Tally are listed here with their voucher numbers.' },
];

/** Accounts: checked deliveries to be matched with the vendor's bill and passed in Tally. */
export function PlantPapers() {
  return (
    <GrnQueue
      title="Purchase Papers"
      description="Deliveries QC has checked. Match order, receipt and bill, pass the purchase in Tally, then note the voucher number here."
      tabs={PAPER_TABS} from={{ to: '/plant/papers', label: 'Purchase Papers' }} papers searchable emptyIcon={ReceiptText}
    />
  );
}
