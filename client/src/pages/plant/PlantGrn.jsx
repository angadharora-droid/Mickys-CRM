import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate, formatBytes } from '@/lib/utils';
import { HOME_STORE, dayInput, fmtMoney, fmtPaperDate, fmtQty, hasDesk, locationLabel, qcChecksFor, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import FilePreviewDialog from '@/components/shared/FilePreviewDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ActionBar, BackLink, Chip, ExpiryChip, Field, NumberField, PaperStatus, TypeChip } from '@/components/plant/PlantBits';
import { RecordError } from '@/components/plant/LoadError';
import NoteDialog from '@/components/plant/NoteDialog';
import {
  Camera, Check, CircleDashed, FileText, Image as ImageIcon, Info, Loader2, ReceiptText, Trash2, TriangleAlert, Undo2, X,
} from 'lucide-react';

const money = (n) => fmtMoney(n, { paise: true });
const REJECT_REASONS = ['Damaged in transit', 'Spoiled / rotten', 'Poor quality', 'Wrong item', 'Past expiry', 'Wet or torn packing'];
const EPS = 0.0005;

/** Where "back" leads when the page was opened directly: the queue of the user's own desk. */
const homeFor = (user) => {
  if (user?.role !== 'admin') {
    if (user?.modules?.includes('pms_qc')) return { to: '/plant/qc', label: 'QC' };
    if (user?.modules?.includes('pms_accounts')) return { to: '/plant/papers', label: 'Purchase Papers' };
  }
  return { to: '/plant/receiving', label: 'Receiving' };
};

/** Received → QC → Accounts: where this delivery stands, at a glance. */
function Steps({ doc }) {
  const cancelled = doc.status === 'cancelled';
  const checked = doc.status === 'qc_done';
  const booked = checked && doc.accounts?.status === 'booked';
  const nothingToBook = booked && !doc.accounts?.tallyVoucherNo;
  const steps = [
    {
      title: 'Received', state: cancelled ? 'off' : 'done',
      text: `${doc.receivedBy?.name || 'Store'} · ${fmtPaperDate(doc.date)}`,
    },
    {
      title: 'QC check', state: cancelled ? 'off' : checked ? 'done' : 'now',
      text: checked ? `${doc.qc?.by?.name || 'QC'} · ${fmtPaperDate(doc.qc?.at)}` : cancelled ? 'Not done' : 'Goods are in QC hold',
    },
    {
      title: 'Booked in Tally', state: cancelled ? 'off' : booked ? 'done' : checked ? 'now' : 'wait',
      text: nothingToBook
        ? 'Nothing accepted — no bill'
        : booked
          ? `${doc.accounts.tallyVoucherNo} · ${doc.accounts.bookedBy?.name || 'Accounts'}`
          : checked ? 'With accounts' : cancelled ? 'Not done' : 'After QC',
    },
  ];
  return (
    <ol className="mb-4 grid gap-2 sm:grid-cols-3">
      {steps.map((s, i) => (
        <li
          key={s.title}
          className={cn(
            'flex items-center gap-3 rounded-xl border p-3',
            s.state === 'now' ? 'border-primary/40 bg-primary/[0.04]' : 'border-border/80 bg-card',
            s.state === 'off' && 'opacity-60'
          )}
        >
          <span
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
              s.state === 'done' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : s.state === 'now' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
            )}
          >
            {s.state === 'done' ? <Check className="h-4 w-4" aria-label="Done" /> : s.state === 'off' ? <X className="h-4 w-4" /> : i + 1}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold leading-tight">{s.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{s.text}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * One delivery, from the gate to the books. The same paper serves three
 * desks, and each sees its own job on it: the store what it received, QC the
 * form to accept or reject, accounts the three-way check and where to note
 * the Tally voucher. Rates show only to the desks that work with money.
 */
export default function PlantGrn() {
  const { id } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const back = location.state?.from || homeFor(user);

  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [qc, setQc] = useState({});
  const [qcNote, setQcNote] = useState('');
  const [book, setBook] = useState({ billNo: '', billDate: '', billAmount: '', tallyVoucherNo: '', note: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState(null); // qc | cancel | unbook | { file }
  const [preview, setPreview] = useState(null);
  const fileInput = useRef(null);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    try {
      const res = await api.get(`/pms/grns/${id}`);
      const d = res.data.data;
      setDoc(d);
      setMeta(res.data.meta);
      // QC starts from "everything is fine": the checker changes only what is not.
      setQc(Object.fromEntries(d.lines.map((l) => [l._id, { accepted: l.qty, reason: '', checks: {} }])));
      setQcNote('');
      setBook({
        billNo: d.accounts?.billNo || d.billNo || '', billDate: dayInput(d.accounts?.billDate || d.billDate),
        billAmount: d.accounts?.billAmount || '', tallyVoucherNo: d.accounts?.tallyVoucherNo || '', note: d.accounts?.note || '',
      });
      setErrors({});
    } catch (err) {
      setRecordError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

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

  if (recordError) return <RecordError to={back.to} label={back.label} error={recordError} onRetry={load} />;
  if (loading || !doc) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const showCost = Boolean(meta.showCost);
  const lines = doc.lines.filter((l) => l.item);
  const waiting = doc.status === 'received';
  const checked = doc.status === 'qc_done';
  const doingQc = waiting && meta.canQc;
  const booked = doc.accounts?.status === 'booked';
  const canAttach = hasDesk(user, 'stores', 'qc', 'purchase', 'accounts', 'management') && doc.status !== 'cancelled';

  // ----- QC -----
  const setQcLine = (lineId, patch) => {
    setQc((s) => ({ ...s, [lineId]: { ...s[lineId], ...patch } }));
    setErrors((er) => (er[lineId] ? { ...er, [lineId]: undefined } : er));
  };
  const rejectedOf = (l) => Math.max(0, Math.round((l.qty - (Number(qc[l._id]?.accepted) || 0)) * 1000) / 1000);
  const acceptedLines = lines.filter((l) => Number(qc[l._id]?.accepted) > 0);
  const rejectedLines = lines.filter((l) => rejectedOf(l) > 0);
  // Every check must be ticked to accept anything (user, 2026-12-15).
  const untickedOf = (l) => qcChecksFor(l.item).filter((c) => !qc[l._id]?.checks?.[c]);

  const validateQc = () => {
    const found = {};
    for (const l of lines) {
      const t = qc[l._id];
      if (t.accepted === '' || Number(t.accepted) < 0) found[l._id] = 'Enter how much is accepted — 0 if none of it is';
      else if (Number(t.accepted) > l.qty + EPS) found[l._id] = `Only ${fmtQty(l.qty, l.item.unit)} was received`;
      else if (rejectedOf(l) > 0 && !t.reason.trim()) found[l._id] = 'Say why it is rejected — the vendor will ask';
      else if (Number(t.accepted) > 0 && untickedOf(l).length) found[l._id] = 'Tick every QC check to accept it — or reject what did not pass';
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      requestAnimationFrame(() => {
        const el = document.getElementById(found[first].startsWith('Say why') ? `qc-reason-${first}` : `qc-${first}`);
        el?.focus();
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      return false;
    }
    return true;
  };

  const postQc = () => run('qc', async () => {
    try {
      const res = await api.post(`/pms/grns/${id}/qc`, {
        note: qcNote.trim(),
        lines: lines.map((l) => ({
          line: l._id,
          acceptedQty: Number(qc[l._id].accepted),
          rejectReason: rejectedOf(l) > 0 ? qc[l._id].reason.trim() : '',
          checks: qcChecksFor(l.item).map((label) => ({ label, ok: Boolean(qc[l._id].checks?.[label]) })),
        })),
      });
      toast.success(res.data.message);
      await load();
    } finally {
      setDialog(null);
    }
  });

  const cancelGrn = (note) => run('cancel', async () => {
    const res = await api.post(`/pms/grns/${id}/cancel`, { note });
    toast.success(res.data.message);
    setDialog(null);
    await load();
  });

  // ----- Accounts -----
  const setBookField = (key) => (e) => {
    setBook((b) => ({ ...b, [key]: e.target.value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
  };
  const billDiff = showCost && doc.money && Number(book.billAmount) > 0 ? Number(book.billAmount) - doc.money.total : null;

  const bookIt = (e) => {
    e.preventDefault();
    const found = {};
    if (!book.billNo.trim()) found.billNo = 'Enter the vendor’s bill number';
    if (!book.billDate) found.billDate = 'Enter the bill date';
    else if (book.billDate > todayIst()) found.billDate = 'The bill date cannot be in the future';
    if (!(Number(book.billAmount) > 0)) found.billAmount = 'Enter the bill amount, with GST';
    if (!book.tallyVoucherNo.trim()) found.tallyVoucherNo = 'Enter the voucher number Tally gave the purchase';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`book-${first}`)?.focus();
      return;
    }
    run('book', async () => {
      const res = await api.post(`/pms/grns/${id}/book`, {
        billNo: book.billNo.trim(), billDate: book.billDate, billAmount: book.billAmount,
        tallyVoucherNo: book.tallyVoucherNo.trim(), note: book.note.trim(),
      });
      toast.success(res.data.message);
      await load();
    });
  };

  const unbook = () => run('unbook', async () => {
    try {
      const res = await api.post(`/pms/grns/${id}/unbook`);
      toast.success(res.data.message);
      await load();
    } finally {
      setDialog(null);
    }
  });

  // ----- Files -----
  const addFiles = (e) => {
    const chosen = [...(e.target.files || [])];
    e.target.value = '';
    const ok = chosen.filter((f) => {
      if (!/^image\/|^application\/pdf$/.test(f.type)) { toast.error(`${f.name}: attach a photo or a PDF`); return false; }
      if (f.size > 10 * 1024 * 1024) { toast.error(`${f.name} is larger than 10 MB`); return false; }
      return true;
    });
    if (!ok.length) return;
    run('upload', async () => {
      const form = new FormData();
      ok.forEach((f) => form.append('files', f));
      const res = await api.post(`/pms/grns/${id}/files`, form);
      toast.success(res.data.message);
      await load();
    });
  };
  const openFile = (f) => run(`file-${f._id}`, async () => {
    const res = await api.get(`/pms/grns/${id}/files/${f._id}`, { responseType: 'blob' });
    setPreview({ url: URL.createObjectURL(res.data), name: f.fileName, type: f.contentType });
  });
  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };
  const removeFile = () => run('remove', async () => {
    try {
      const res = await api.delete(`/pms/grns/${id}/files/${dialog.file._id}`);
      toast.success(res.data.message);
      await load();
    } finally {
      setDialog(null);
    }
  });

  const overReceived = lines.filter((l) => l.order && l.order.receivedQty > l.order.qty + EPS);

  return (
    <div className="mx-auto max-w-4xl">
      <BackLink to={back.to}>{back.label}</BackLink>
      <PageHeader showTitle
        title={`${doc.number} · ${doc.vendorName}`}
        description={
          <>
            Against{' '}
            {doc.po ? <Link to={`/plant/purchase-orders/${doc.po._id}`} className="font-mono text-primary hover:underline">{doc.poNumber}</Link> : <span className="font-mono">{doc.poNumber}</span>}
            {doc.billNo ? ` · challan/bill ${doc.billNo}` : ''}
            {doc.billDate ? ` of ${formatDate(doc.billDate)}` : ''}
            {doc.vehicleNo ? ` · vehicle ${doc.vehicleNo}` : ''}
          </>
        }
      >
        <PaperStatus kind="grn" status={doc.status} />
      </PageHeader>

      <Steps doc={doc} />

      {doc.status === 'cancelled' && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>
            Cancelled{doc.cancelledBy?.name ? ` by ${doc.cancelledBy.name}` : ''}{doc.cancelledAt ? ` on ${formatDate(doc.cancelledAt)}` : ''}
            {doc.cancelNote ? ` — ${doc.cancelNote}` : '.'} The goods were taken back out of QC hold and the order is open again.
          </AlertDescription>
        </Alert>
      )}
      {doc.note && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertTitle>Note from the store</AlertTitle>
          <AlertDescription>{doc.note}</AlertDescription>
        </Alert>
      )}
      {waiting && !meta.canQc && (
        <Alert className="mb-4">
          <CircleDashed className="h-4 w-4" />
          <AlertDescription>These goods are in QC hold. They come into the store, and can be issued, once QC has checked them.</AlertDescription>
        </Alert>
      )}

      <div className="space-y-4">
        {/* The goods: QC form while they wait, the result afterwards */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>{doingQc ? 'Check each item' : checked ? 'What was accepted' : 'What came'}</CardTitle>
            <CardDescription>
              {doingQc
                ? 'Everything is marked accepted to begin with. Lower the accepted quantity for anything that is not fit to use.'
                : checked
                  ? `${lines.filter((l) => l.rejectedQty > 0).length ? 'Rejected goods went back to the vendor and are due again on the order.' : 'Everything was accepted into the store.'}${doc.qc?.note ? ` QC note: ${doc.qc.note}` : ''}`
                  : `${lines.length} item${lines.length === 1 ? '' : 's'} received into QC hold`}
            </CardDescription>
          </CardHeader>
          <CardContent className={cn(!doingQc && 'p-0')}>
            {doingQc ? (
              <>
                <ul className="space-y-3">
                  {lines.map((l) => {
                    const t = qc[l._id];
                    const rejected = rejectedOf(l);
                    const checklist = qcChecksFor(l.item);
                    return (
                      <li key={l._id} className={cn('rounded-lg border p-3', rejected > 0 && 'border-red-300 dark:border-red-900')}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium leading-snug">{l.item.name}</p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                              <span>Received <span className="font-medium tabular-nums text-foreground">{fmtQty(l.qty, l.item.unit)}</span></span>
                              {l.lotNo && <span>Batch <span className="font-mono">{l.lotNo}</span></span>}
                              {l.expiryDate && <ExpiryChip date={l.expiryDate} />}
                            </p>
                          </div>
                          <TypeChip type={l.item.type} className="shrink-0" />
                        </div>

                        {checklist.length > 0 && (
                          <>
                          <p className="mt-3 text-xs font-medium text-muted-foreground">QC checks — tick every one to accept it</p>
                          <ul className="mt-1.5 grid gap-1 sm:grid-cols-2">
                            {checklist.map((c) => (
                              <li key={c}>
                                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm hover:bg-muted/40">
                                  <Checkbox
                                    className="h-5 w-5" checked={Boolean(t.checks?.[c])}
                                    onCheckedChange={(v) => setQcLine(l._id, { checks: { ...t.checks, [c]: Boolean(v) } })}
                                  />
                                  {c}
                                </label>
                              </li>
                            ))}
                          </ul>
                          </>
                        )}

                        <div className="mt-3 grid gap-2 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-end">
                          <div>
                            <label htmlFor={`qc-${l._id}`} className="mb-1 block text-xs text-muted-foreground">Accepted</label>
                            <NumberField
                              id={`qc-${l._id}`} aria-label={`Accepted quantity of ${l.item.name}`} unit={l.item.unit} max={l.qty} value={t.accepted}
                              onChange={(e) => setQcLine(l._id, { accepted: e.target.value })} aria-invalid={Boolean(errors[l._id])}
                            />
                          </div>
                          <div className="flex gap-2">
                            <Button type="button" variant={rejected === 0 ? 'secondary' : 'outline'} className="h-11 flex-1 sm:h-10 sm:flex-none" onClick={() => setQcLine(l._id, { accepted: l.qty, reason: '' })}>
                              <Check className="h-4 w-4" /> All good
                            </Button>
                            <Button type="button" variant="outline" className="h-11 flex-1 sm:h-10 sm:flex-none" onClick={() => setQcLine(l._id, { accepted: 0 })}>
                              <X className="h-4 w-4" /> Reject all
                            </Button>
                          </div>
                        </div>

                        {rejected > 0 && (
                          <div className="mt-3 rounded-lg bg-red-50 p-3 dark:bg-red-950/40">
                            <p className="text-sm font-medium text-red-800 dark:text-red-300">
                              {fmtQty(rejected, l.item.unit)} rejected — goes back to the vendor
                            </p>
                            <label htmlFor={`qc-reason-${l._id}`} className="mb-1 mt-2 block text-xs text-muted-foreground">Why</label>
                            <Input
                              id={`qc-reason-${l._id}`} className="h-11 bg-background sm:h-10" value={t.reason} maxLength={200} autoComplete="off"
                              placeholder="What is wrong with it" onChange={(e) => setQcLine(l._id, { reason: e.target.value })}
                            />
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {REJECT_REASONS.map((r) => (
                                <button
                                  key={r} type="button" onClick={() => setQcLine(l._id, { reason: r })}
                                  className={cn(
                                    'min-h-9 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                    t.reason === r ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  {r}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        {errors[l._id] && <p className="mt-1.5 text-xs text-destructive" role="alert">{errors[l._id]}</p>}
                      </li>
                    );
                  })}
                </ul>
                <Field className="mt-4" label="QC note" htmlFor="qc-note" hint="Anything about this delivery worth keeping. Optional.">
                  <Input id="qc-note" className="h-11 sm:h-10" value={qcNote} maxLength={300} autoComplete="off" onChange={(e) => setQcNote(e.target.value)} />
                </Field>
              </>
            ) : (
              <ul className="divide-y border-t">
                {lines.map((l) => (
                  <li key={l._id} className="px-4 py-3 sm:px-6">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium leading-snug">{l.item.name}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="font-mono">{l.item.code}</span>
                          {l.lotNo && <span>Batch <span className="font-mono">{l.lotNo}</span></span>}
                          {l.expiryDate && <ExpiryChip date={l.expiryDate} />}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold tabular-nums">{fmtQty(checked ? l.acceptedQty : l.qty, l.item.unit)}</p>
                        <p className="text-xs text-muted-foreground">
                          {checked ? `accepted into ${locationLabel(HOME_STORE[l.item.type])}` : 'in QC hold'}
                        </p>
                      </div>
                    </div>
                    {checked && l.rejectedQty > 0 && (
                      <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-300">
                        <span className="font-medium">{fmtQty(l.rejectedQty, l.item.unit)} rejected</span> of {fmtQty(l.qty, l.item.unit)} received — {l.rejectReason}
                      </p>
                    )}
                    {checked && l.checks?.length > 0 && (
                      <p className="mt-2 flex flex-wrap gap-1.5">
                        {l.checks.map((c) => (
                          <Chip key={c.label} tone={c.ok ? 'good' : 'warn'} icon={c.ok ? Check : TriangleAlert}>{c.label}{c.ok ? '' : ' — not ticked'}</Chip>
                        ))}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Accounts: the three-way check and the Tally voucher */}
        {checked && showCost && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>Order, receipt and bill</CardTitle>
              <CardDescription>What was ordered, what came, what QC accepted — and what the vendor&rsquo;s bill should therefore come to.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto border-t">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="px-4 py-2 font-medium sm:px-6">Item</th>
                      <th className="px-3 py-2 text-right font-medium">Ordered</th>
                      <th className="px-3 py-2 text-right font-medium">Received</th>
                      <th className="px-3 py-2 text-right font-medium">Accepted</th>
                      <th className="px-3 py-2 text-right font-medium">Rate</th>
                      <th className="px-4 py-2 text-right font-medium sm:px-6">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {lines.map((l) => (
                      <tr key={l._id}>
                        <td className="px-4 py-2.5 sm:px-6">
                          <span className="font-medium">{l.item.name}</span>
                          {l.order && l.order.receivedQty > l.order.qty + EPS && (
                            <span className="mt-0.5 block text-xs font-medium text-amber-700 dark:text-amber-400">
                              {fmtQty(l.order.receivedQty - l.order.qty, l.item.unit)} more than ordered has come in all
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{fmtQty(l.orderedQty, l.item.unit)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{fmtQty(l.qty, l.item.unit)}</td>
                        <td className={cn('whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums', l.rejectedQty > 0 && 'text-red-700 dark:text-red-400')}>
                          {fmtQty(l.acceptedQty, l.item.unit)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                          {money(l.rate)}{l.gstPercent > 0 ? ` + ${l.gstPercent}%` : ''}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-medium tabular-nums sm:px-6">{money(l.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <dl className="ml-auto grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 border-t px-4 py-3 text-sm sm:px-6">
                <dt className="text-muted-foreground">Accepted goods</dt>
                <dd className="text-right tabular-nums">{money(doc.money.basic)}</dd>
                <dt className="text-muted-foreground">GST</dt>
                <dd className="text-right tabular-nums">{money(doc.money.gst)}</dd>
                <dt className="border-t pt-1 font-semibold">Bill should come to</dt>
                <dd className="border-t pt-1 text-right text-base font-bold tabular-nums">{money(doc.money.total)}</dd>
              </dl>
              {overReceived.length > 0 && (
                <p className="border-t px-4 py-3 text-xs text-amber-700 dark:text-amber-400 sm:px-6">
                  More than the order quantity has been received on {overReceived.length} item{overReceived.length === 1 ? '' : 's'}. Check with purchase before paying for the excess.
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {checked && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2">
                <ReceiptText className="h-5 w-5 text-muted-foreground" /> In the books
              </CardTitle>
              <CardDescription>
                {booked
                  ? doc.accounts.tallyVoucherNo ? 'This purchase has been passed in Tally.' : doc.accounts.note
                  : meta.canBook
                    ? 'Pass the purchase voucher in Tally first, then note its number here. Nothing is sent to Tally from this screen.'
                    : 'Accounts match the vendor’s bill against this receipt and book it in Tally.'}
              </CardDescription>
            </CardHeader>
            {booked && doc.accounts.tallyVoucherNo ? (
              <CardContent className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
                <div><p className="text-xs text-muted-foreground">Tally voucher</p><p className="font-mono font-semibold">{doc.accounts.tallyVoucherNo}</p></div>
                <div><p className="text-xs text-muted-foreground">Vendor bill</p><p className="font-medium">{doc.accounts.billNo}{doc.accounts.billDate ? ` · ${formatDate(doc.accounts.billDate)}` : ''}</p></div>
                {showCost && (
                  <div>
                    <p className="text-xs text-muted-foreground">Bill amount</p>
                    <p className="font-medium tabular-nums">{money(doc.accounts.billAmount)}</p>
                    {Math.abs(doc.accounts.billAmount - doc.money.total) >= 1 && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {money(Math.abs(doc.accounts.billAmount - doc.money.total))} {doc.accounts.billAmount > doc.money.total ? 'more' : 'less'} than the receipt
                      </p>
                    )}
                  </div>
                )}
                <div><p className="text-xs text-muted-foreground">Booked by</p><p className="font-medium">{doc.accounts.bookedBy?.name || '—'}{doc.accounts.bookedAt ? ` · ${formatDate(doc.accounts.bookedAt)}` : ''}</p></div>
                {doc.accounts.note && <p className="text-sm sm:col-span-4"><span className="text-muted-foreground">Note: </span>{doc.accounts.note}</p>}
                {meta.canBook && (
                  <div className="sm:col-span-4">
                    <Button type="button" variant="outline" size="sm" className="h-10" disabled={Boolean(busy)} onClick={() => setDialog('unbook')}>
                      <Undo2 className="h-4 w-4" /> Booked by mistake
                    </Button>
                  </div>
                )}
              </CardContent>
            ) : !booked && meta.canBook ? (
              <CardContent>
                <form onSubmit={bookIt} noValidate className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Vendor’s bill no." htmlFor="book-billNo" required error={errors.billNo} hint={doc.billNo ? 'As the store noted it at the gate — correct it if the bill says otherwise.' : undefined}>
                      <Input id="book-billNo" className="h-11 sm:h-10" value={book.billNo} maxLength={60} autoComplete="off" onChange={setBookField('billNo')} aria-invalid={Boolean(errors.billNo)} />
                    </Field>
                    <Field label="Bill date" htmlFor="book-billDate" required error={errors.billDate}>
                      <Input id="book-billDate" type="date" className="h-11 sm:h-10" value={book.billDate} max={todayIst()} onChange={setBookField('billDate')} aria-invalid={Boolean(errors.billDate)} />
                    </Field>
                    <Field label="Bill amount, with GST" htmlFor="book-billAmount" required error={errors.billAmount}>
                      <NumberField id="book-billAmount" prefix="₹" value={book.billAmount} onChange={setBookField('billAmount')} placeholder="0.00" aria-invalid={Boolean(errors.billAmount)} />
                      {billDiff !== null && (
                        Math.abs(billDiff) < 1 ? (
                          <p className="flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400"><Check className="h-3 w-3" /> Matches the receipt</p>
                        ) : (
                          <p className="flex items-start gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                            {money(Math.abs(billDiff))} {billDiff > 0 ? 'more' : 'less'} than the receipt comes to ({money(doc.money.total)}). Check rate, quantity or freight, and say why in the note.
                          </p>
                        )
                      )}
                    </Field>
                    <Field label="Tally voucher no." htmlFor="book-tallyVoucherNo" required error={errors.tallyVoucherNo} hint="The number Tally gave the purchase voucher.">
                      <Input id="book-tallyVoucherNo" className="h-11 font-mono sm:h-10" value={book.tallyVoucherNo} maxLength={60} autoComplete="off" onChange={setBookField('tallyVoucherNo')} aria-invalid={Boolean(errors.tallyVoucherNo)} />
                    </Field>
                  </div>
                  <Field label="Note" htmlFor="book-note" hint="Freight on the bill, a debit note raised, a difference explained. Optional.">
                    <Input id="book-note" className="h-11 sm:h-10" value={book.note} maxLength={300} autoComplete="off" onChange={setBookField('note')} />
                  </Field>
                  <Button type="submit" className="h-11 w-full sm:h-10 sm:w-auto" disabled={Boolean(busy)}>
                    {busy === 'book' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Mark as booked in Tally
                  </Button>
                </form>
              </CardContent>
            ) : !booked ? (
              <CardContent><Chip tone="warn">Waiting for accounts</Chip></CardContent>
            ) : null}
          </Card>
        )}

        {/* The vendor's paper */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <CardTitle>Bill and challan</CardTitle>
                <CardDescription>Photos of the vendor&rsquo;s paper, kept with the receipt.</CardDescription>
              </div>
              {canAttach && (
                <>
                  <input ref={fileInput} type="file" accept="image/*,application/pdf" multiple className="sr-only" onChange={addFiles} aria-label="Add a photo of the bill or challan" />
                  <Button type="button" variant="outline" className="h-11 sm:h-10" disabled={busy === 'upload'} onClick={() => fileInput.current?.click()}>
                    {busy === 'upload' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />} Add a photo
                  </Button>
                </>
              )}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {doc.files.length === 0 ? (
              <p className="border-t px-6 py-6 text-center text-sm text-muted-foreground">
                No photo yet.{canAttach ? ' Take one of the bill or challan — accounts need it to book the purchase.' : ''}
              </p>
            ) : (
              <ul className="divide-y border-t">
                {doc.files.map((f) => {
                  const mine = String(f.uploadedBy?._id) === String(user._id);
                  const canRemove = !booked && doc.status !== 'cancelled' && (mine || hasDesk(user, 'management'));
                  return (
                    <li key={f._id} className="flex items-center gap-2 px-4 py-2 sm:px-6">
                      <button
                        type="button" onClick={() => openFile(f)} disabled={busy === `file-${f._id}`}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {busy === `file-${f._id}`
                          ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-muted-foreground" />
                          : f.contentType?.startsWith('image/') ? <ImageIcon className="h-5 w-5 shrink-0 text-muted-foreground" /> : <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />}
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{f.fileName}</span>
                          <span className="block text-xs text-muted-foreground">
                            {formatBytes(f.size)}{f.uploadedBy?.name ? ` · ${f.uploadedBy.name}` : ''} · {formatDate(f.uploadedAt)}
                          </span>
                        </span>
                      </button>
                      {canRemove && (
                        <Button type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive" aria-label={`Remove ${f.fileName}`} onClick={() => setDialog({ file: f })}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {waiting && (meta.canQc || meta.canReceive) && (
        <ActionBar note={meta.canQc ? 'Accepted goods go into the store and can be issued. A posted result cannot be changed.' : 'Entered against the wrong order, or a wrong quantity? Cancel it and receive again.'}>
          {meta.canReceive && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>
              Cancel this receipt
            </Button>
          )}
          {meta.canQc && (
            <Button type="button" disabled={Boolean(busy)} onClick={() => validateQc() && setDialog('qc')}>
              <Check className="h-4 w-4" /> Post QC result
            </Button>
          )}
        </ActionBar>
      )}

      <ConfirmDialog
        open={dialog === 'qc'}
        onOpenChange={(v) => !v && busy !== 'qc' && setDialog(null)}
        title={rejectedLines.length === 0 ? 'Accept everything into the store?' : acceptedLines.length === 0 ? 'Reject the whole delivery?' : 'Post this QC result?'}
        description={
          [
            acceptedLines.length > 0 && `Into the store: ${acceptedLines.map((l) => `${l.item.name} ${fmtQty(Number(qc[l._id].accepted), l.item.unit)}`).join(', ')}.`,
            rejectedLines.length > 0 && `Back to the vendor: ${rejectedLines.map((l) => `${l.item.name} ${fmtQty(rejectedOf(l), l.item.unit)}`).join(', ')}.`,
            'A posted result cannot be changed.',
          ].filter(Boolean).join(' ')
        }
        confirmLabel="Post QC result"
        variant={acceptedLines.length === 0 ? 'destructive' : 'default'}
        loading={busy === 'qc'}
        onConfirm={postQc}
      />
      <NoteDialog
        open={dialog === 'cancel'}
        onOpenChange={(v) => !v && setDialog(null)}
        title={`Cancel ${doc.number}?`}
        description="The goods are taken back out of QC hold and the order is open for receiving again. Use this for a receipt entered wrongly."
        label="Why"
        placeholder="For example: entered against the wrong order"
        required
        confirmLabel="Cancel receipt"
        variant="destructive"
        loading={busy === 'cancel'}
        onConfirm={cancelGrn}
      />
      <ConfirmDialog
        open={dialog === 'unbook'}
        onOpenChange={(v) => !v && busy !== 'unbook' && setDialog(null)}
        title="Put this back in the queue?"
        description={`${doc.number} goes back to “To book”. The bill details stay filled in so they can be corrected. Nothing changes in Tally — correct the voucher there yourself.`}
        confirmLabel="Back to the queue"
        variant="default"
        loading={busy === 'unbook'}
        onConfirm={unbook}
      />
      <ConfirmDialog
        open={Boolean(dialog?.file)}
        onOpenChange={(v) => !v && busy !== 'remove' && setDialog(null)}
        title="Remove this file?"
        description={dialog?.file ? `${dialog.file.fileName} is removed from ${doc.number} for good.` : ''}
        confirmLabel="Remove file"
        loading={busy === 'remove'}
        onConfirm={removeFile}
      />
      <FilePreviewDialog file={preview} onOpenChange={(v) => !v && closePreview()} />
    </div>
  );
}
