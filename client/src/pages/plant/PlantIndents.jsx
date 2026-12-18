import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { formatDate } from '@/lib/utils';
import { PAPER_STATUS, dayInput, fmtMoney, fmtPaperDate, fmtQty, hasDesk, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ActionBar, BackLink, Chip, Field, FilterChip, NumberField, PaperStatus, TypeChip } from '@/components/plant/PlantBits';
import { DeliveryList, IndentBoard } from '@/pages/plant/PlantIndentBoard';
import ItemPicker from '@/components/plant/ItemPicker';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import { CalendarRange, Check, ChevronRight, ClipboardList, Loader2, Plus, ShoppingCart, Trash2, TriangleAlert } from 'lucide-react';

/** A closed indent reads "Closed" when someone shut it by hand, "Ordered" when it was fully ordered. */
const indentLabel = (d) => (d.status === 'done' && d.closedAt ? 'Closed' : PAPER_STATUS.indent[d.status]?.[1]);

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/**
 * Purchase indents. The store asks for material; management approves it and
 * only then does it reach purchase (user, 2026-12-15 — management's own
 * indents and the monthly plan's open at once). The store picks no vendor:
 * purchase does, on the order. Purchase's page IS the vendor-wise list
 * (no switch to pick it — user, 2026-12-10: "This should not be an option"):
 * one purchase order per vendor from here, with what is already on order
 * underneath. The stores and production desks see their indents instead.
 * Every indent, old ones included, is one quiet link away ("All indents").
 */
export default function PlantIndents() {
  const { user } = useAuth();
  const canOrder = hasDesk(user, 'purchase', 'management');
  const canRaise = hasDesk(user, 'stores', 'production', 'planning', 'purchase', 'management');
  const [params] = useSearchParams();
  const allIndents = canOrder && params.get('view') === 'list';
  // Management: how many store indents wait for approval, shown above the board.
  const canApprove = hasDesk(user, 'management');
  const [toApprove, setToApprove] = useState(0);
  useEffect(() => {
    if (!canApprove || allIndents) return undefined;
    let live = true;
    api.get('/pms/indents', { params: { status: 'pending' } })
      .then((res) => { if (live) setToApprove(res.data.meta?.pending || 0); })
      .catch(() => {});
    return () => { live = false; };
  }, [canApprove, allIndents]);

  return (
    <div>
      <PageHeader
        title={allIndents ? 'All indents' : 'Purchase Indents'}
        back={allIndents ? { to: '/plant/indents', label: 'Purchase Indents' } : null}
      >
        {canOrder && !allIndents && (
          <Button asChild variant="ghost">
            <Link to="/plant/indents?view=list"><ClipboardList className="h-4 w-4" /> All indents</Link>
          </Button>
        )}
        {canRaise && (
          <Button asChild variant="outline">
            <Link to="/plant/indents/new"><Plus className="h-4 w-4" /> Raise an indent</Link>
          </Button>
        )}
        {canRaise && (
          <Button asChild variant={canOrder ? 'outline' : 'default'}>
            <Link to="/plant/indents/plan"><CalendarRange className="h-4 w-4" /> Indent from the plan</Link>
          </Button>
        )}
      </PageHeader>
      {allIndents ? (
        <IndentList />
      ) : (
        <div className="space-y-8">
          {canOrder && canApprove && toApprove > 0 && (
            <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{toApprove} store indent{toApprove === 1 ? ' is' : 's are'} waiting for your approval. Purchase sees {toApprove === 1 ? 'it' : 'them'} here once approved.</span>
                <Button asChild size="sm"><Link to="/plant/indents?view=list&tab=pending"><Check className="h-4 w-4" /> Review</Link></Button>
              </AlertDescription>
            </Alert>
          )}
          {canOrder ? <IndentBoard /> : <IndentList />}
          <section aria-labelledby="on-order">
            <h2 id="on-order" className="eyebrow mb-3">On order — still to come</h2>
            <DeliveryList />
          </section>
        </div>
      )}
    </div>
  );
}

/** Every indent, by its state. */
function IndentList() {
  const [params, setParams] = useSearchParams();
  const status = ['pending', 'done', 'all'].includes(params.get('tab')) ? params.get('tab') : 'open';
  const setStatus = (v) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (v === 'open') next.delete('tab');
    else next.set('tab', v);
    return next;
  }, { replace: true });
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get('/pms/indents', { params: { status } })
      .then((res) => { if (!live) return; setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => { if (!live) return; const message = apiError(err); setError(message); toast.error(message); })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [status, reload]);

  return (
    <div>
      <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 sm:pb-0">
        {(meta?.pending > 0 || status === 'pending') && (
          <FilterChip active={status === 'pending'} onClick={() => setStatus('pending')} count={meta ? meta.pending : undefined} className="shrink-0">Waiting for approval</FilterChip>
        )}
        <FilterChip active={status === 'open'} onClick={() => setStatus('open')} count={meta ? meta.open : undefined} className="shrink-0">To be ordered</FilterChip>
        <FilterChip active={status === 'done'} onClick={() => setStatus('done')} className="shrink-0">Ordered</FilterChip>
        <FilterChip active={status === 'all'} onClick={() => setStatus('all')} className="shrink-0">All</FilterChip>
      </div>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the indents" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={ClipboardList}
            title={status === 'pending' ? 'No indent is waiting for approval' : status === 'open' ? 'Nothing is waiting to be ordered' : 'No indents here yet'}
            description={
              status === 'pending'
                ? 'Indents the store raises wait here until management approves them.'
                : meta?.canRaise
                  ? 'Use "Indent from the plan" to ask for what the plan needs, or raise one by hand.'
                  : 'Indents raised by the stores and production desks show here.'
            }
          >
            {meta?.canRaise && (
              <Button asChild><Link to="/plant/indents/plan"><CalendarRange className="h-4 w-4" /> Indent from the plan</Link></Button>
            )}
          </EmptyState>
        </Card>
      ) : (
        <ul className="space-y-3">
          {rows.map((d) => {
            const pending = d.lines.filter((l) => l.pendingQty > 0);
            return (
              <li key={d._id} className="rounded-xl border border-border/80 bg-card shadow-card">
                <Link
                  to={`/plant/indents/${d._id}`}
                  className="group flex items-start gap-3 rounded-t-xl px-4 pt-4 pb-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold">{d.number}</span>
                      <PaperStatus kind="indent" status={d.status} label={indentLabel(d)} />
                      {d.neededBy && (d.status === 'open' || d.status === 'pending') && (
                        <Chip tone={dayInput(d.neededBy) < todayIst() ? 'bad' : 'neutral'}>Needed by {formatDate(d.neededBy)}</Chip>
                      )}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Raised by {d.raisedBy?.name || 'someone'} on {formatDate(d.createdAt)}
                      {d.estValue > 0 ? ` · about ${fmtMoney(d.estValue)}` : ''}
                      {d.note ? ` · ${d.note}` : ''}
                    </p>
                  </div>
                  <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </Link>
                <ul className="divide-y border-t text-sm">
                  {d.lines.filter((l) => l.item).map((l) => (
                    <li key={l._id} className="flex items-center justify-between gap-3 px-4 py-2 sm:px-5">
                      <span className="min-w-0 truncate">{l.item.name}</span>
                      <span className="shrink-0 text-right tabular-nums">
                        <span className="font-semibold">{fmtQty(l.qty, l.item.unit)}</span>
                        {d.status === 'open' && l.orderedQty > 0 && (
                          <span className="block text-xs text-muted-foreground">
                            {l.pendingQty > 0 ? `${fmtQty(l.pendingQty, l.item.unit)} still to order` : 'on order'}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                {d.status === 'pending' && meta?.canApprove && (
                  <div className="flex justify-end border-t px-4 py-3 sm:px-5">
                    <Button asChild size="sm" className="h-10">
                      <Link to={`/plant/indents/${d._id}`}><Check className="h-4 w-4" /> Review and approve</Link>
                    </Button>
                  </div>
                )}
                {(d.orders.length > 0 || (meta?.canOrder && d.status === 'open' && pending.length > 0)) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap gap-2">
                      {d.orders.map((o) => (
                        <Link key={o._id} to={`/plant/purchase-orders/${o._id}`} className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <Chip tone="info" className="hover:underline">{o.number} · {o.vendorName}</Chip>
                        </Link>
                      ))}
                    </div>
                    {meta?.canOrder && d.status === 'open' && pending.length > 0 && (
                      <Button asChild size="sm" variant="outline">
                        <Link to="/plant/indents"><ShoppingCart className="h-4 w-4" /> Order it</Link>
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One indent
// ---------------------------------------------------------------------------

/**
 * Raising an indent: say what is needed and how much. "Add what is running
 * low" fills the sheet with every item under its minimum level, less what is
 * already asked for or on its way — so the same shortage is not asked twice.
 */
export function IndentForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isNew = !id;

  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(!isNew);
  const [neededBy, setNeededBy] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState([]);
  const [source, setSource] = useState('manual');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState('');
  const [closing, setClosing] = useState(false);
  const [deciding, setDeciding] = useState('');
  const keys = useRef(0);
  const newKey = () => `l${++keys.current}`;

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    if (isNew) return;
    setLoading(true);
    try {
      const res = await api.get(`/pms/indents/${id}`);
      const d = res.data.data;
      setDoc(d);
      setMeta(res.data.meta);
      setNeededBy(dayInput(d.neededBy));
      setNote(d.note || '');
      setLines(d.lines.filter((l) => l.item).map((l) => ({ key: newKey(), item: l.item, qty: l.qty })));
      setErrors({});
    } catch (err) {
      setRecordError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [id, isNew, navigate]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (isNew && lines.length === 0) setLines([{ key: newKey(), item: null, qty: '' }]); }, [isNew]); // eslint-disable-line react-hooks/exhaustive-deps

  const mine = doc && String(doc.raisedBy?._id) === String(user._id);
  const canOrder = Boolean(meta?.canOrder);
  const untouched = !doc || doc.lines.every((l) => !(l.orderedQty > 0));
  const live = Boolean(doc) && (doc.status === 'open' || doc.status === 'pending');
  const waiting = doc?.status === 'pending';
  const canApprove = waiting && Boolean(meta?.canApprove);
  const editable = isNew || (live && untouched && (mine || canOrder));
  const canClose = !isNew && live && (mine || canOrder);
  const pendingLines = doc ? doc.lines.filter((l) => l.pendingQty > 0).length : 0;

  const setLine = (key, patch) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((er) => (er[key] || er.lines ? { ...er, [key]: undefined, lines: undefined } : er));
  };

  /** Everything under its minimum level, at the quantity that brings it back to twice the minimum. */
  const addLow = async () => {
    setBusy('low');
    try {
      const res = await api.get('/pms/indents/low-stock');
      const have = new Set(lines.map((l) => l.item?._id).filter(Boolean));
      const fresh = res.data.data.filter((r) => r.suggest > 0 && !have.has(r.item._id));
      if (fresh.length === 0) {
        toast.info(
          res.data.data.length
            ? 'Everything that is low is already on this indent, asked for, or on its way.'
            : 'Nothing is below its minimum level right now.'
        );
      } else {
        setLines((ls) => [
          ...ls.filter((l) => l.item),
          ...fresh.map((r) => ({ key: newKey(), item: { ...r.item, stock: r.qty }, qty: r.suggest, coming: r.onIndent + r.onOrder })),
        ]);
        setSource('low_stock');
        setErrors({});
        toast.success(`${fresh.length} item${fresh.length === 1 ? '' : 's'} added — change any quantity before sending.`);
      }
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const filled = lines.filter((l) => l.item);

  const validate = () => {
    const found = {};
    if (filled.length === 0) found.lines = 'Add at least one item';
    for (const l of filled) if (!(Number(l.qty) > 0)) found[l.key] = 'Enter how much is needed';
    if (neededBy && isNew && neededBy < todayIst()) found.neededBy = 'This date has already passed';
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      requestAnimationFrame(() => {
        const el = document.getElementById(`indent-${first}`);
        el?.focus();
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      return false;
    }
    return true;
  };

  const onSave = async () => {
    if (!validate()) return;
    setBusy('save');
    try {
      const body = { neededBy, note: note.trim(), source, lines: filled.map((l) => ({ item: l.item._id, qty: l.qty })) };
      const res = isNew ? await api.post('/pms/indents', body) : await api.put(`/pms/indents/${id}`, body);
      toast.success(res.data.message);
      // Waiting for management: open the list where it now sits.
      const sentForApproval = res.data.data?.status === 'pending';
      navigate(sentForApproval ? (hasDesk(user, 'purchase', 'management') ? '/plant/indents?view=list&tab=pending' : '/plant/indents?tab=pending') : '/plant/indents', { replace: true });
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const onClose = async (closeNote) => {
    setBusy('close');
    try {
      const res = await api.post(`/pms/indents/${id}/close`, { note: closeNote });
      toast.success(res.data.message);
      setClosing(false);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  /** Management's answer: 'approve' or 'reject', with a line of why. */
  const onDecide = async (why) => {
    setBusy(deciding);
    try {
      const res = await api.post(`/pms/indents/${id}/${deciding}`, { note: why });
      toast.success(res.data.message);
      setDeciding('');
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  if (recordError) return <RecordError to="/plant/indents" label="Purchase indents" error={recordError} onRetry={load} />;
  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  const used = filled.map((l) => l.item._id);

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/indents">Purchase Indents</BackLink>
      <PageHeader showTitle
        title={isNew ? 'Raise an indent' : doc.number}
        description={
          isNew
            ? hasDesk(user, 'management')
              ? 'Say what the plant needs. It goes straight to the purchase desk, who pick the vendor and order it.'
              : 'Say what the plant needs — no vendor needed. Management approves it, then the purchase desk picks the vendor and orders it.'
            : `Raised by ${doc.raisedBy?.name || 'someone'} on ${formatDate(doc.createdAt)}${doc.closedBy?.name ? ` · closed by ${doc.closedBy.name} on ${formatDate(doc.closedAt)}` : ''}`
        }
      >
        {!isNew && <PaperStatus kind="indent" status={doc.status} label={indentLabel(doc)} />}
      </PageHeader>

      <div className="space-y-4">
        {waiting && (
          <Alert>
            <AlertDescription>
              {canApprove ? 'This indent is waiting for your approval.' : 'Waiting for management to approve it.'} Purchase can order against it only once it is approved.
              {doc.estValue > 0 && <> It comes to about <span className="font-semibold">{fmtMoney(doc.estValue)}</span> at the last price paid.</>}
            </AlertDescription>
          </Alert>
        )}
        {doc?.status === 'rejected' && (
          <Alert variant="destructive">
            <AlertDescription>
              Not approved by {doc.approval?.by?.name || 'management'} on {fmtPaperDate(doc.approval?.at)}{doc.approval?.note ? ` — ${doc.approval.note}` : ''}. It will not be ordered; raise a new indent if the material is still needed.
            </AlertDescription>
          </Alert>
        )}
        {doc && !waiting && doc.status !== 'rejected' && doc.approval?.by && (
          <p className="text-sm text-muted-foreground">
            Approved by <span className="font-medium text-foreground">{doc.approval.by.name}</span> on {fmtPaperDate(doc.approval.at)}
            {doc.approval.note ? <> — {doc.approval.note}</> : null}
          </p>
        )}
        {editable ? (
          <Card>
            <CardContent className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
              <Field label="Needed by" htmlFor="indent-neededBy" error={errors.neededBy} hint="The day it must be in the store. Leave blank if there is no hurry.">
                <Input
                  id="indent-neededBy" type="date" className="h-11 sm:h-10" value={neededBy} min={todayIst()}
                  onChange={(e) => { setNeededBy(e.target.value); setErrors((er) => ({ ...er, neededBy: undefined })); }}
                />
              </Field>
              <Field label="Note for purchase" htmlFor="indent-note" hint="A brand, a grade, why it is urgent. Optional.">
                <Input id="indent-note" className="h-11 sm:h-10" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
              </Field>
            </CardContent>
          </Card>
        ) : (
          (doc.neededBy || doc.note || doc.closeNote) && (
            <Card>
              <CardContent className="space-y-1 p-4 text-sm sm:px-6">
                {doc.neededBy && <p><span className="text-muted-foreground">Needed by: </span>{formatDate(doc.neededBy)}</p>}
                {doc.note && <p><span className="text-muted-foreground">Note: </span>{doc.note}</p>}
                {doc.closeNote && <p><span className="text-muted-foreground">Why it was closed: </span>{doc.closeNote}</p>}
              </CardContent>
            </Card>
          )
        )}

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <CardTitle>{editable ? 'What is needed' : 'Items asked for'}</CardTitle>
                <CardDescription>
                  {editable
                    ? 'Raw material and packing material only — pouches and boxes of product are made here, not bought.'
                    : doc.status === 'open'
                      ? `${pendingLines} of ${doc.lines.length} item${doc.lines.length === 1 ? '' : 's'} still to be ordered`
                      : `${doc.lines.length} item${doc.lines.length === 1 ? '' : 's'}`}
                </CardDescription>
              </div>
              {editable && (
                <Button type="button" variant="outline" className="h-11 sm:h-10" disabled={Boolean(busy)} onClick={addLow}>
                  {busy === 'low' ? <Loader2 className="h-4 w-4 animate-spin" /> : <TriangleAlert className="h-4 w-4" />}
                  Add what is running low
                </Button>
              )}
            </div>
          </CardHeader>

          <CardContent className={editable ? undefined : 'p-0'}>
            {editable ? (
              <>
                <ul className="space-y-2">
                  {lines.map((l) => (
                    <li key={l.key} className="rounded-lg border p-3">
                      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_170px_44px] sm:items-start">
                        <div className="min-w-0">
                          <label htmlFor={`indent-item-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Item</label>
                          <ItemPicker
                            id={`indent-item-${l.key}`} types={['rm', 'pm']} stockAt="rm_store" value={l.item} exclude={used}
                            onChange={(item) => setLine(l.key, { item, coming: undefined })} placeholder="Search raw or packing material…"
                          />
                        </div>
                        <div>
                          <label htmlFor={`indent-${l.key}`} className="mb-1 block text-xs text-muted-foreground">Quantity needed</label>
                          <NumberField
                            id={`indent-${l.key}`} unit={l.item?.unit} value={l.qty} disabled={!l.item} placeholder="0"
                            onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-invalid={Boolean(errors[l.key])}
                          />
                        </div>
                        <div className="flex justify-end sm:pt-5">
                          <Button
                            type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                            aria-label={`Remove ${l.item?.name || 'this line'}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                      {l.item && (l.item.stock !== undefined || l.item.minLevel > 0) && (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {l.item.stock !== undefined && <>In the store now: <span className="font-medium tabular-nums text-foreground">{fmtQty(l.item.stock, l.item.unit)}</span></>}
                          {l.item.minLevel > 0 && <>{l.item.stock !== undefined ? ' · ' : ''}minimum level {fmtQty(l.item.minLevel, l.item.unit)}</>}
                          {l.coming > 0 && <> · {fmtQty(l.coming, l.item.unit)} already asked for or on its way</>}
                        </p>
                      )}
                      {errors[l.key] && <p className="mt-1 text-xs text-destructive" role="alert">{errors[l.key]}</p>}
                    </li>
                  ))}
                </ul>
                {errors.lines && <p id="indent-lines" tabIndex={-1} className="mt-3 text-xs text-destructive" role="alert">{errors.lines}</p>}
                <Button
                  type="button" variant="outline" className="mt-3 h-11 w-full sm:h-10 sm:w-auto"
                  onClick={() => { setLines((ls) => [...ls, { key: newKey(), item: null, qty: '' }]); setErrors((er) => ({ ...er, lines: undefined })); }}
                >
                  <Plus className="h-4 w-4" /> Add another item
                </Button>
              </>
            ) : (
              <ul className="divide-y border-t">
                {doc.lines.filter((l) => l.item).map((l) => (
                  <li key={l._id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-6">
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{l.item.name}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-mono">{l.item.code}</span>
                        <TypeChip type={l.item.type} />
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-semibold tabular-nums">{fmtQty(l.qty, l.item.unit)}</p>
                      <p className="text-xs tabular-nums text-muted-foreground">
                        {l.orderedQty > 0 ? `${fmtQty(l.orderedQty, l.item.unit)} ordered` : ['rejected', 'cancelled'].includes(doc.status) ? 'not ordered' : 'not ordered yet'}
                        {l.orderedQty > 0 && l.pendingQty > 0 && doc.status === 'open' ? ` · ${fmtQty(l.pendingQty, l.item.unit)} to go` : ''}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {!isNew && doc.orders.length > 0 && (
          <Card>
            <CardHeader className="pb-3"><CardTitle>Purchase orders for this indent</CardTitle></CardHeader>
            <CardContent className="p-0">
              <ul className="divide-y border-t">
                {doc.orders.map((o) => (
                  <li key={o._id}>
                    <Link
                      to={`/plant/purchase-orders/${o._id}`}
                      className="group flex min-h-12 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                    >
                      <span className="font-mono text-sm font-semibold">{o.number}</span>
                      <span className="min-w-0 flex-1 truncate text-sm">{o.vendorName}</span>
                      <PaperStatus kind="po" status={o.status} />
                      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                    </Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </div>

      {(editable || canClose || canApprove || (canOrder && pendingLines > 0 && doc?.status === 'open')) && (
        <ActionBar note={isNew ? (hasDesk(user, 'management') ? 'It goes straight to purchase.' : 'Management approves it first, then it goes to purchase.') : editable ? (doc?.status === 'open' && !hasDesk(user, 'management') ? 'Changing it sends it back to management for approval.' : 'It can be changed until purchase puts it on an order.') : undefined}>
          {canClose && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setClosing(true)}>
              {untouched ? 'Cancel indent' : 'Close indent'}
            </Button>
          )}
          {editable && (
            <Button type="button" variant={isNew || !canOrder ? 'default' : 'outline'} disabled={Boolean(busy)} onClick={onSave}>
              {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}
              {isNew ? 'Send indent' : 'Save changes'}
            </Button>
          )}
          {canApprove && (
            <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setDeciding('reject')}>Do not approve</Button>
          )}
          {canApprove && (
            <Button type="button" disabled={Boolean(busy)} onClick={() => setDeciding('approve')}><Check className="h-4 w-4" /> Approve</Button>
          )}
          {!isNew && canOrder && doc.status === 'open' && pendingLines > 0 && (
            <Button asChild className="h-11 sm:h-10">
              <Link to="/plant/indents"><ShoppingCart className="h-4 w-4" /> Order it</Link>
            </Button>
          )}
        </ActionBar>
      )}

      <NoteDialog
        open={deciding === 'approve'}
        onOpenChange={(v) => !v && setDeciding('')}
        title={`Approve ${doc?.number}?`}
        description="It goes to the purchase desk, who can now make purchase orders against it."
        label="Remark"
        confirmLabel="Approve"
        loading={busy === 'approve'}
        onConfirm={onDecide}
      />
      <NoteDialog
        open={deciding === 'reject'}
        onOpenChange={(v) => !v && setDeciding('')}
        title={`Do not approve ${doc?.number}?`}
        description="It will not be ordered. The person who raised it sees your reason."
        label="Why"
        required
        confirmLabel="Do not approve"
        variant="destructive"
        loading={busy === 'reject'}
        onConfirm={onDecide}
      />
      <NoteDialog
        open={closing}
        onOpenChange={setClosing}
        title={untouched ? `Cancel ${doc?.number}?` : `Close ${doc?.number}?`}
        description={
          untouched
            ? 'Nothing on it has been ordered. Purchase will no longer see it.'
            : 'What is already on a purchase order still comes. The rest will not be ordered.'
        }
        label="Why"
        confirmLabel={untouched ? 'Cancel indent' : 'Close indent'}
        variant="destructive"
        loading={busy === 'close'}
        onConfirm={onClose}
      />
    </div>
  );
}
