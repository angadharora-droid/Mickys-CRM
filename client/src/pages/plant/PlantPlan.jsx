import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { fmtMoney, fmtQty } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ActionBar, BackLink, Chip, Field, FilterChip, NumberField, PaperStatus, TypeChip } from '@/components/plant/PlantBits';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import {
  ArrowRight, CalendarRange, Check, ChevronRight, Info, Loader2, Plus, RefreshCw, Search, Send, TriangleAlert, Undo2, Wand2,
} from 'lucide-react';

const batchWord = (n) => `${fmtQty(n)} ${Number(n) === 1 ? 'batch' : 'batches'}`;
const plural = (n, word) => `${fmtQty(n)} ${word}${Number(n) === 1 ? '' : 's'}`;
const WARN_ALERT = 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 [&>svg]:text-amber-700 dark:[&>svg]:text-amber-300';
const GOOD_ALERT = 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 [&>svg]:text-emerald-700 dark:[&>svg]:text-emerald-300';
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const weekday = (day) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];

// ---------------------------------------------------------------------------
// Starting a plan
// ---------------------------------------------------------------------------

/** Pick the month; the system fills in its suggestion and the planner takes it from there. */
function StartPlanDialog({ open, onOpenChange, months, preset }) {
  const navigate = useNavigate();
  const [month, setMonth] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const free = months.filter((m) => !m.plan);
    // Next month is the usual one; this month only when next is already planned.
    setMonth(preset || (months[1] && !months[1].plan ? months[1].month : free[0]?.month || ''));
    setNote(''); setError('');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e) => {
    e.preventDefault();
    if (!month) return setError('Choose the month to plan');
    setBusy(true);
    try {
      const res = await api.post('/pms/plans', { month, note: note.trim() });
      toast.success(res.data.message);
      onOpenChange(false);
      return navigate(`/plant/plan/${res.data.data._id}`);
    } catch (err) {
      return setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Plan a month</DialogTitle>
          <DialogDescription>
            The plan opens filled in: demand from the last three months of sales plus the open orders, less what is in the stores. You correct the demand, the rest is worked out.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div role="radiogroup" aria-label="Month to plan" className="grid gap-2">
            {months.map((m, i) => {
              const active = month === m.month;
              return (
                <button
                  key={m.month} type="button" role="radio" aria-checked={active} disabled={Boolean(m.plan)}
                  onClick={() => { setMonth(m.month); setError(''); }}
                  className={cn(
                    'flex min-h-14 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary bg-primary/5' : 'border-input bg-card hover:border-primary/40',
                    m.plan && 'cursor-not-allowed opacity-60 hover:border-input'
                  )}
                >
                  <span>
                    <span className="block text-sm font-semibold">{m.label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {m.plan ? `${m.plan.number} is already its plan` : i === 0 ? 'This month — for the days that are left' : i === 1 ? 'Next month' : 'Further ahead'}
                    </span>
                  </span>
                  <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border', active ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                    {active && <Check className="h-3 w-3" />}
                  </span>
                </button>
              );
            })}
          </div>
          <Field label="Note" htmlFor="plan-start-note" hint="Optional.">
            <Input id="plan-start-note" className="h-11 sm:h-10" value={note} maxLength={300} autoComplete="off" placeholder="e.g. Wedding season — stock up" onChange={(e) => setNote(e.target.value)} />
          </Field>
          {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={() => onOpenChange(false)}>Not now</Button>
            <Button type="submit" className="h-11 sm:h-10" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Start the plan</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** Monthly plans, newest month first. */
export default function PlantPlans() {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [starting, setStarting] = useState(false);
  const [preset, setPreset] = useState('');

  useEffect(() => {
    setLoading(true);
    api.get('/pms/plans')
      .then((res) => { setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const open = (month = '') => { setPreset(month); setStarting(true); };
  const canStart = meta?.canPlan && meta.months.some((m) => !m.plan);
  const start = canStart && <Button onClick={() => open()}><Plus className="h-4 w-4" /> Plan a month</Button>;

  return (
    <div>
      <PageHeader title="Monthly Plan" description="Made around the 25th: what to make next month, and what to buy for it.">
        {start}
      </PageHeader>

      {meta?.due && meta.canPlan && (
        <Alert className={cn('mb-4', WARN_ALERT)}>
          <CalendarRange className="h-4 w-4" />
          <AlertTitle>The plan for {meta.due.label} is due</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>Purchase needs the indent in time to have the material in by the 1st.</span>
            <Button size="sm" onClick={() => open(meta.due.month)}>Start it</Button>
          </AlertDescription>
        </Alert>
      )}

      {loading ? (
        <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the monthly plans" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState icon={CalendarRange} title="No plan yet"
            description="A plan turns sales and stock into batches to cook and material to buy. Start with next month.">
            {start}
          </EmptyState>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y">
              {rows.map((p) => (
                <li key={p._id}>
                  <Link to={`/plant/plan/${p._id}`} className="group flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-semibold">{p.monthLabel}</span>
                        <span className="font-mono text-xs text-muted-foreground">{p.number}</span>
                        <PaperStatus kind="plan" status={p.status} label={p.status === 'draft' && p.returnNote ? 'Sent back — to change' : undefined} />
                        {p.warnings > 0 && p.status === 'draft' && <Chip tone="warn" icon={TriangleAlert}>{plural(p.warnings, 'thing')} to check</Chip>}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {batchWord(p.totals.batches)} · {fmtQty(p.totals.kg, 'kg')}
                        {p.totals.toBuyLines ? ` · ${plural(p.totals.toBuyLines, 'item')} to buy` : ' · nothing to buy'}
                        {p.purchaseIndent ? ` · ${p.purchaseIndent.number}` : ''}
                        {p.createdBy?.name ? ` · ${p.createdBy.name}` : ''}{p.note ? ` · ${p.note}` : ''}
                      </p>
                    </div>
                    {p.totals.toBuyValue !== undefined && p.totals.toBuyValue > 0 && (
                      <p className="shrink-0 text-right text-sm tabular-nums">
                        <span className="font-semibold">{fmtMoney(p.totals.toBuyValue)}</span>
                        <span className="block text-xs text-muted-foreground">to buy</span>
                      </p>
                    )}
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <StartPlanDialog open={starting} onOpenChange={setStarting} months={meta?.months || []} preset={preset} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One plan
// ---------------------------------------------------------------------------

const Stat = ({ label, value, sub }) => (
  <div className="rounded-lg border bg-card px-3 py-2.5">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className="mt-0.5 text-lg font-semibold leading-tight tabular-nums">{value}</p>
    {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
  </div>
);

/** The heading of one of the plan's steps: a number, what it answers, how it is worked out. */
function StepHead({ n, title, children, aside }) {
  return (
    <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
      <div className="flex min-w-0 gap-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">{n}</span>
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          <CardDescription className="mt-1">{children}</CardDescription>
        </div>
      </div>
      {aside}
    </CardHeader>
  );
}

/** A small whole-number box for the tables (demand, stock to keep, batches). */
const QtyBox = ({ className, ...props }) => (
  <Input
    type="number" inputMode="numeric" min="0" step="1" onWheel={(e) => e.currentTarget.blur()}
    className={cn('h-10 w-24 text-right tabular-nums', className)} {...props}
  />
);

/** What an item must end up as: "892 pouch", with what pulls it underneath. */
function ToMake({ p, stale }) {
  const unit = p.item?.unit;
  return (
    <div className={cn('whitespace-nowrap text-right', stale && 'opacity-40')}>
      <p className={cn('font-semibold tabular-nums', !p.toMake && 'font-normal text-muted-foreground')}>{p.toMake ? fmtQty(p.toMake, unit) : '—'}</p>
      {p.type === 'sfg' && p.forPacking > 0 && <p className="text-xs text-muted-foreground">incl. {fmtQty(p.forPacking)} for boxes</p>}
      {p.type === 'sfg' && p.planned > p.toMake && <p className="text-xs text-muted-foreground">batches give {fmtQty(p.planned)}</p>}
      {p.type === 'fg' && p.toMake > 0 && p.unitsPerPack > 0 && <p className="text-xs text-muted-foreground">= {fmtQty(p.toMake * p.unitsPerPack)} pouches</p>}
    </div>
  );
}

/** The monthly plan: demand, batches, material, day targets — and its approval. */
export function PlanView() {
  const { id } = useParams();
  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [demand, setDemand] = useState({});
  const [safety, setSafety] = useState({});
  const [batches, setBatches] = useState({});
  const [cells, setCells] = useState({});
  const [dirty, setDirty] = useState(false);
  const [daysDirty, setDaysDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState('');
  const [show, setShow] = useState('live');
  const [search, setSearch] = useState('');
  const [allRecipes, setAllRecipes] = useState(false);

  /** Takes the server's copy of the plan as the screen's. */
  const apply = useCallback((payload) => {
    const d = payload.data;
    setDoc(d);
    setMeta(payload.meta);
    setDemand(Object.fromEntries(d.products.map((p) => [p.item?._id, String(p.demand)])));
    setSafety(Object.fromEntries(d.products.map((p) => [p.item?._id, String(p.safety)])));
    setBatches(Object.fromEntries(d.recipes.map((r) => [r.bomRoot, String(r.batches)])));
    setCells(Object.fromEntries(d.days.map((x) => [`${x.date}|${x.bomRoot}`, String(x.batches)])));
    setDirty(false);
    setDaysDirty(false);
  }, []);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(() => {
    setRecordError('');
    setLoading(true);
    api.get(`/pms/plans/${id}`)
      .then((res) => apply(res.data))
      .catch((err) => setRecordError(apiError(err)))
      .finally(() => setLoading(false));
  }, [id, apply]);
  useEffect(load, [load]);

  const status = doc?.status;
  const editable = status === 'draft' && Boolean(meta?.canPlan);
  const daysEditable = ['draft', 'approved'].includes(status) && Boolean(meta?.canPlan);
  const showCost = Boolean(meta?.showCost);

  const body = () => ({
    products: doc.products.filter((p) => p.item).map((p) => ({ item: p.item._id, demand: demand[p.item._id], safety: safety[p.item._id] })),
    recipes: doc.recipes.map((r) => ({ bom: r.bomRoot, batches: batches[r.bomRoot] })),
  });
  const dayList = () =>
    Object.entries(cells)
      .filter(([, v]) => Number(v) > 0)
      .map(([key, v]) => ({ date: key.slice(0, 10), bom: key.slice(11), batches: Number(v) }));

  const run = async (key, call) => {
    setBusy(key);
    try {
      const res = await call();
      apply(res.data);
      toast.success(res.data.message);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
      setDialog('');
    }
  };
  // Day targets typed but not saved go in first, so working the plan out does not drop them.
  const withDays = async (call) => {
    if (daysDirty) await api.put(`/pms/plans/${id}/days`, { days: dayList() });
    return call();
  };
  const onSave = () => run('save', () => withDays(() => api.put(`/pms/plans/${id}`, body())));
  const onSubmit = () => run('submit', () => withDays(() => api.post(`/pms/plans/${id}/submit`, body())));
  const onSaveDays = () => run('days', () => api.put(`/pms/plans/${id}/days`, { days: dayList() }));
  const onSpread = () => run('auto', () => api.put(`/pms/plans/${id}/days`, { auto: true }));

  const products = doc?.products || [];
  const inPlay = (p) => p.toMake > 0 || p.demand > 0 || p.openQty > 0 || p.stock > 0 || p.safety > 0 || p.history.some((q) => q > 0);
  const liveCount = useMemo(() => products.filter(inPlay).length, [products]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => p.item && (show === 'all' || inPlay(p)))
      .filter((p) => !q || p.item.name.toLowerCase().includes(q) || (p.item.code || '').toLowerCase().includes(q));
  }, [products, show, search]); // eslint-disable-line react-hooks/exhaustive-deps

  if (recordError) return <RecordError to="/plant/plan" label="Monthly plan" error={recordError} onRetry={load} />;
  if (loading || !doc) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  const recipes = doc.recipes.filter((r) => allRecipes || r.batches > 0 || r.kgNeeded > 0 || r.batchesSet);
  const hiddenRecipes = doc.recipes.length - recipes.length;
  const planned = doc.recipes.filter((r) => r.batches > 0);
  const toBuy = doc.materials.filter((m) => m.toBuy > 0);
  const boxes = products.filter((p) => p.type === 'fg').reduce((s, p) => s + p.toMake, 0);
  const pouches = products.filter((p) => p.type === 'sfg').reduce((s, p) => s + Math.max(p.planned, 0), 0);
  const progress = doc.progress || { recipes: {}, products: {} };
  const showMade = status === 'approved' && (Object.keys(progress.recipes).length > 0 || Object.keys(progress.products).length > 0);
  const anyQc = doc.materials.some((m) => m.inQc > 0);
  const today = meta?.today;
  const placed = (root) => doc.calendar.reduce((s, c) => s + (Number(cells[`${c.date}|${root}`]) || 0), 0);
  const dayTotal = (date) => planned.reduce((s, r) => s + (Number(cells[`${date}|${r.bomRoot}`]) || 0), 0);
  const unplaced = planned.filter((r) => placed(r.bomRoot) !== r.batches).length;
  // The days that have a batch on them — what a phone shows in place of the month grid.
  const busyDays = doc.calendar
    .map((c) => ({ ...c, batches: planned.map((r) => ({ name: r.name, root: r.bomRoot, n: Number(cells[`${c.date}|${r.bomRoot}`]) || 0 })).filter((x) => x.n > 0) }))
    .filter((c) => c.batches.length > 0);

  const setQty = (setter) => (key) => (e) => {
    setter((m) => ({ ...m, [key]: e.target.value }));
    setDirty(true);
  };

  return (
    <div>
      <BackLink to="/plant/plan">Monthly Plan</BackLink>
      <PageHeader showTitle
        title={`Plan for ${doc.monthLabel}`}
        description={`${doc.number}${doc.createdBy?.name ? ` · prepared by ${doc.createdBy.name}` : ''}${doc.computedAt ? ` · worked out ${formatDate(doc.computedAt)}` : ''}${doc.note ? ` · ${doc.note}` : ''}`}
      >
        <PaperStatus kind="plan" status={status} />
      </PageHeader>

      {status === 'draft' && doc.returnNote && (
        <Alert className={cn('mb-4', WARN_ALERT)}>
          <Undo2 className="h-4 w-4" />
          <AlertTitle>Management sent this plan back</AlertTitle>
          <AlertDescription>{doc.returnNote}</AlertDescription>
        </Alert>
      )}
      {status === 'pending' && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertTitle>Waiting for management</AlertTitle>
          <AlertDescription>
            Sent{doc.submittedBy?.name ? ` by ${doc.submittedBy.name}` : ''}{doc.submittedAt ? ` on ${formatDate(doc.submittedAt)}` : ''}. The figures are frozen as they were sent. Approving it raises the indent to purchase.
          </AlertDescription>
        </Alert>
      )}
      {status === 'approved' && (
        <Alert className={cn('mb-4', GOOD_ALERT)}>
          <Check className="h-4 w-4" />
          <AlertTitle>Approved{doc.decidedBy?.name ? ` by ${doc.decidedBy.name}` : ''}{doc.decidedAt ? ` on ${formatDate(doc.decidedAt)}` : ''}</AlertTitle>
          <AlertDescription>
            {doc.purchaseIndent ? (
              <>
                <Link to={`/plant/indents/${doc.purchaseIndent._id}`} className="font-semibold underline underline-offset-2">{doc.purchaseIndent.number}</Link>
                {' '}went to purchase for {plural(doc.purchaseIndent.lines, 'item')}
                {doc.purchaseIndent.status === 'open' ? ` — ${fmtQty(doc.purchaseIndent.ordered)} ordered so far.` : doc.purchaseIndent.status === 'done' ? ' — all of it is ordered.' : ' — it was closed there.'}
              </>
            ) : 'Everything the batches need is already in the plant or on its way — nothing went to purchase.'}
            {doc.decisionNote ? ` “${doc.decisionNote}”` : ''} The month&rsquo;s quantities are locked; the day targets can still be moved.
          </AlertDescription>
        </Alert>
      )}
      {status === 'cancelled' && (
        <Alert variant="destructive" className="mb-4">
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>Cancelled{doc.decidedBy?.name ? ` by ${doc.decidedBy.name}` : ''}</AlertTitle>
          <AlertDescription>{doc.decisionNote || 'This plan is no longer in use.'}</AlertDescription>
        </Alert>
      )}
      {doc.warnings.length > 0 && status !== 'cancelled' && (
        <Alert className={cn('mb-4', WARN_ALERT)}>
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>{doc.warnings.length === 1 ? 'One thing to check' : `${doc.warnings.length} things to check`}</AlertTitle>
          <AlertDescription>
            <ul className="mt-1 list-disc space-y-1 pl-4">{doc.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          </AlertDescription>
        </Alert>
      )}

      <div className={cn('mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4', dirty && 'opacity-40')}>
        <Stat label="To cook" value={batchWord(doc.totals.batches)} sub={`${fmtQty(doc.totals.kg, 'kg')} of good product`} />
        <Stat label="Pouches to fill" value={fmtQty(pouches)} sub={`${plural(planned.length, 'recipe')}`} />
        <Stat label="Boxes to pack" value={fmtQty(boxes)} />
        <Stat label="To buy" value={toBuy.length ? plural(toBuy.length, 'item') : 'Nothing'} sub={showCost && doc.totals.toBuyValue > 0 ? `about ${fmtMoney(doc.totals.toBuyValue)}` : undefined} />
      </div>

      {dirty && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>You changed the plan. The greyed figures are from before — work it out to see the new batches and buying list.</span>
            <Button size="sm" onClick={onSave} disabled={Boolean(busy)}>{busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Work it out</Button>
          </AlertDescription>
        </Alert>
      )}

      {/* ---- Step 1: demand ---- */}
      <Card className="mb-4">
        <StepHead n={1} title="What we will sell, and what to keep">
          Demand is the average of {doc.historyLabels.join(', ')} plus the open orders{editable ? ' — correct it where you know better' : ''}. To make = demand + to keep − in stock.
        </StepHead>
        <CardContent className="p-0">
          <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3 sm:px-6">
            <FilterChip active={show === 'live'} onClick={() => setShow('live')} count={liveCount}>In play</FilterChip>
            <FilterChip active={show === 'all'} onClick={() => setShow('all')} count={products.length}>All items</FilterChip>
            {products.length > 12 && (
              <div className="relative ml-auto w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input type="search" className="h-10 pl-9" value={search} placeholder="Find an item" aria-label="Find an item" onChange={(e) => setSearch(e.target.value)} />
              </div>
            )}
          </div>
          {shown.length === 0 ? (
            <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">
              {products.length === 0 ? 'No SFG or FG item is in use yet — add them under Items first.' : search.trim() ? 'No item matches your search.' : show === 'live' ? 'Nothing has sold and nothing is in stock. Open “All items” to type a demand.' : 'No item matches.'}
            </p>
          ) : (
            <>
              {/* A computer gets the whole working in one table… */}
              <div className="hidden border-t md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Item</TableHead>
                      {doc.historyLabels.map((l) => <TableHead key={l} className="hidden text-right xl:table-cell">{l}</TableHead>)}
                      <TableHead className="text-right">Average</TableHead>
                      <TableHead className="text-right">Open orders</TableHead>
                      <TableHead className="text-right">Demand</TableHead>
                      <TableHead className="text-right">In stock</TableHead>
                      <TableHead className="text-right">To keep</TableHead>
                      <TableHead className="text-right">To make</TableHead>
                      {showMade && <TableHead className="text-right">Made so far</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((p) => {
                      const key = p.item._id;
                      return (
                        <TableRow key={key}>
                          <TableCell>
                            <p className="font-medium">{p.item.name}</p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <TypeChip type={p.type} />
                              {p.type === 'sfg' && !p.bomRoot && <Chip tone="warn" icon={TriangleAlert}>No recipe</Chip>}
                            </p>
                          </TableCell>
                          {p.history.map((q, i) => <TableCell key={i} className="hidden text-right tabular-nums text-muted-foreground xl:table-cell">{fmtQty(q)}</TableCell>)}
                          <TableCell className="text-right tabular-nums">{fmtQty(p.avgQty)}</TableCell>
                          <TableCell className="text-right tabular-nums">{p.openQty ? fmtQty(p.openQty) : <span className="text-muted-foreground">—</span>}</TableCell>
                          <TableCell className="text-right">
                            {editable ? (
                              <div className="flex flex-col items-end">
                                <QtyBox id={`pd-${key}`} value={demand[key] ?? ''} aria-label={`Demand for ${p.item.name}`} onChange={setQty(setDemand)(key)} />
                                {Number(demand[key]) !== p.suggested && <span className="mt-0.5 text-xs text-muted-foreground">suggested {fmtQty(p.suggested)}</span>}
                              </div>
                            ) : (
                              <>
                                <span className="font-medium tabular-nums">{fmtQty(p.demand)}</span>
                                {p.demandSet && <span className="block text-xs text-muted-foreground">suggested {fmtQty(p.suggested)}</span>}
                              </>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{fmtQty(p.stock)}</TableCell>
                          <TableCell className="text-right">
                            {editable ? (
                              <div className="flex justify-end"><QtyBox className="w-20" value={safety[key] ?? ''} aria-label={`Stock to keep of ${p.item.name}`} onChange={setQty(setSafety)(key)} /></div>
                            ) : (
                              <span className="tabular-nums">{p.safety ? fmtQty(p.safety) : <span className="text-muted-foreground">—</span>}</span>
                            )}
                          </TableCell>
                          <TableCell><ToMake p={p} stale={dirty} /></TableCell>
                          {showMade && <TableCell className="text-right tabular-nums">{progress.products[key] ? fmtQty(progress.products[key], p.item.unit) : <span className="text-muted-foreground">—</span>}</TableCell>}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              {/* …a phone gets one item at a time. */}
              <ul className="divide-y border-t md:hidden">
                {shown.map((p) => {
                  const key = p.item._id;
                  return (
                    <li key={key} className="space-y-3 px-4 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium leading-snug">{p.item.name}</p>
                          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <TypeChip type={p.type} />
                            {p.type === 'sfg' && !p.bomRoot && <Chip tone="warn" icon={TriangleAlert}>No recipe</Chip>}
                          </p>
                        </div>
                        <div className="shrink-0">
                          <p className="text-right text-[11px] uppercase tracking-wide text-muted-foreground">To make</p>
                          <ToMake p={p} stale={dirty} />
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Sold {p.history.map((q) => fmtQty(q)).join(' · ')} · average {fmtQty(p.avgQty)}{p.openQty ? ` · ${fmtQty(p.openQty)} on open orders` : ''} · {fmtQty(p.stock)} in stock
                      </p>
                      {editable ? (
                        <div className="grid grid-cols-2 gap-3">
                          <Field label="Demand" htmlFor={`pdm-${key}`} hint={Number(demand[key]) !== p.suggested ? `Suggested ${fmtQty(p.suggested)}` : undefined}>
                            <NumberField id={`pdm-${key}`} step="1" inputMode="numeric" unit={p.item.unit} value={demand[key] ?? ''} onChange={setQty(setDemand)(key)} />
                          </Field>
                          <Field label="To keep" htmlFor={`psm-${key}`}>
                            <NumberField id={`psm-${key}`} step="1" inputMode="numeric" unit={p.item.unit} value={safety[key] ?? ''} onChange={setQty(setSafety)(key)} />
                          </Field>
                        </div>
                      ) : (
                        <p className="text-sm">
                          Demand <span className="font-semibold tabular-nums">{fmtQty(p.demand, p.item.unit)}</span>
                          {p.demandSet && <span className="text-muted-foreground"> (suggested {fmtQty(p.suggested)})</span>}
                          {p.safety > 0 && <> · keep <span className="font-semibold tabular-nums">{fmtQty(p.safety)}</span></>}
                          {showMade && progress.products[key] ? <> · made <span className="font-semibold tabular-nums">{fmtQty(progress.products[key])}</span></> : null}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </CardContent>
      </Card>

      {/* ---- Step 2: batches ---- */}
      <Card className="mb-4">
        <StepHead n={2} title="Batches to cook"
          aside={hiddenRecipes > 0 || allRecipes ? (
            <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setAllRecipes((v) => !v)}>{allRecipes ? 'Only the ones planned' : `All ${doc.recipes.length} recipes`}</Button>
          ) : null}
        >
          The pouches to fill, by weight, over what one batch gives after its expected wastage — rounded up to whole batches.
        </StepHead>
        <CardContent className="p-0">
          {recipes.length === 0 ? (
            <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">
              {doc.recipes.length === 0 ? 'No recipe is approved yet — the plan cannot work out batches without one.' : 'Nothing needs cooking: the stores already hold what the demand asks for.'}
            </p>
          ) : (
            <ul className="divide-y border-t">
              {recipes.map((r) => {
                const done = progress.recipes[r.bomRoot];
                return (
                  <li key={r.bomRoot} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-6">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-medium">{r.name} <span className="text-xs font-normal text-muted-foreground">v{r.version}</span></p>
                      <p className={cn('mt-0.5 text-xs text-muted-foreground', dirty && 'opacity-40')}>
                        {r.kgNeeded > 0 ? `${fmtQty(r.kgNeeded, 'kg')} needed ÷ ${fmtQty(r.goodKgPerBatch, 'kg')} good a batch = ${batchWord(r.suggestedBatches)}` : `One batch gives ${fmtQty(r.goodKgPerBatch, 'kg')} good · nothing needed`}
                        {r.batchesSet && ` · you set ${fmtQty(r.batches)}`}
                      </p>
                      {showMade && (
                        <p className="mt-1 text-xs">
                          <Chip tone={done?.made >= r.batches ? 'good' : 'info'}>{fmtQty(done?.made || 0)} of {fmtQty(r.batches)} made</Chip>
                          {done?.started > 0 && <span className="ml-2 text-muted-foreground">{fmtQty(done.started)} in progress</span>}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      {editable ? (
                        <Field label="Batches" htmlFor={`pb-${r.bomRoot}`} className="w-28">
                          <NumberField id={`pb-${r.bomRoot}`} step="1" inputMode="numeric" value={batches[r.bomRoot] ?? ''} placeholder={String(r.suggestedBatches)} onChange={setQty(setBatches)(r.bomRoot)} />
                        </Field>
                      ) : (
                        <div className="text-right">
                          <p className="text-lg font-semibold leading-tight tabular-nums">{batchWord(r.batches)}</p>
                          <p className="text-xs text-muted-foreground">{fmtQty(r.plannedKg, 'kg')} good</p>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* ---- Step 3: material ---- */}
      <Card className="mb-4">
        <StepHead n={3} title="Material for these batches">
          The recipes give what the batches use, plus an empty pouch for every pouch filled and a box for every box packed. To buy = needed − in the plant − on its way.
        </StepHead>
        <CardContent className={cn('p-0', dirty && 'opacity-40')}>
          {doc.materials.length === 0 ? (
            <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">No batches, so no material is needed.</p>
          ) : (
            <>
              <div className="hidden border-t md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Item</TableHead>
                      <TableHead className="text-right">Needed</TableHead>
                      <TableHead className="text-right">In RM store</TableHead>
                      <TableHead className="text-right">On the floor</TableHead>
                      {anyQc && <TableHead className="text-right">With QC</TableHead>}
                      <TableHead className="text-right">On order</TableHead>
                      <TableHead className="text-right">Asked already</TableHead>
                      <TableHead className="text-right">To buy</TableHead>
                      {showCost && <TableHead className="text-right">About</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {doc.materials.map((m) => {
                      const dash = (n) => (n ? fmtQty(n) : <span className="text-muted-foreground">—</span>);
                      return (
                        <TableRow key={m.item?._id}>
                          <TableCell>
                            <p className="font-medium">{m.item?.name}</p>
                            <p className="mt-0.5"><TypeChip type={m.item?.type} /></p>
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{fmtQty(m.need, m.item?.unit)}</TableCell>
                          <TableCell className="text-right tabular-nums">{dash(m.inStore)}</TableCell>
                          <TableCell className="text-right tabular-nums">{dash(m.onFloor)}</TableCell>
                          {anyQc && <TableCell className="text-right tabular-nums">{dash(m.inQc)}</TableCell>}
                          <TableCell className="text-right tabular-nums">{dash(m.onOrder)}</TableCell>
                          <TableCell className="text-right tabular-nums">{dash(m.onIndent)}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {m.toBuy > 0 ? <span className="font-semibold text-primary">{fmtQty(m.toBuy, m.item?.unit)}</span> : <Chip tone="good" icon={Check}>Covered</Chip>}
                          </TableCell>
                          {showCost && <TableCell className="text-right tabular-nums text-muted-foreground">{m.value > 0 ? fmtMoney(m.value) : '—'}</TableCell>}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <ul className="divide-y border-t md:hidden">
                {doc.materials.map((m) => (
                  <li key={m.item?._id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{m.item?.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Needs {fmtQty(m.need, m.item?.unit)} · has {fmtQty(m.inStore + m.onFloor + m.inQc)}
                        {m.onOrder + m.onIndent > 0 ? ` · ${fmtQty(m.onOrder + m.onIndent)} coming` : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      {m.toBuy > 0 ? (
                        <>
                          <p className="font-semibold tabular-nums text-primary">{fmtQty(m.toBuy, m.item?.unit)}</p>
                          <p className="text-xs text-muted-foreground">to buy{showCost && m.value > 0 ? ` · ${fmtMoney(m.value)}` : ''}</p>
                        </>
                      ) : <Chip tone="good" icon={Check}>Covered</Chip>}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {doc.materials.length > 0 && status !== 'approved' && status !== 'cancelled' && (
            <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
              {toBuy.length ? `When management approves the plan, the ${toBuy.length === 1 ? 'item' : `${toBuy.length} items`} to buy go to purchase as one indent.` : 'Everything is covered — approving this plan raises no indent.'}
            </p>
          )}
        </CardContent>
      </Card>

      {/* ---- Day targets ---- */}
      <Card>
        <CardHeader className="flex-col gap-3 space-y-0 pb-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle>Day targets</CardTitle>
            <CardDescription className="mt-1">
              How many batches of each recipe on each day. {daysEditable ? 'Spread by the system over the working days — move them to suit the floor.' : 'Set by planning.'}
              {meta?.feedsDayEnd && status === 'approved' ? ` These show on the Day End Report as planned production${doc.fedDays ? ` (${plural(doc.fedDays, 'figure')} written)` : ''}.` : ''}
            </CardDescription>
          </div>
          {daysEditable && planned.length > 0 && (
            <div className="flex shrink-0 gap-2">
              <Button variant="outline" size="sm" className="h-10" disabled={Boolean(busy) || dirty} onClick={onSpread}>
                {busy === 'auto' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />} Spread evenly
              </Button>
              <Button size="sm" className="h-10" disabled={Boolean(busy) || dirty || !daysDirty} onClick={onSaveDays}>
                {busy === 'days' && <Loader2 className="h-4 w-4 animate-spin" />} Save days
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {planned.length === 0 ? (
            <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">No batches to place.</p>
          ) : (
            <>
              {dirty && daysEditable && <p className="border-t px-4 py-2 text-xs text-muted-foreground sm:px-6">Work the plan out first — the batches to place may change.</p>}
              {/* Reading the targets on a phone: the days with a batch, as a list. */}
              {!daysEditable && (
                <ul className="divide-y border-t md:hidden">
                  {busyDays.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted-foreground">No batch is placed on a day yet.</li>}
                  {busyDays.map((c) => (
                    <li key={c.date} className={cn('flex items-center gap-3 px-4 py-3', c.date === today && 'bg-primary/5')}>
                      <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground">
                        <span className="text-base font-semibold leading-none text-foreground tabular-nums">{Number(c.date.slice(8))}</span>
                        {weekday(c.date)}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        {c.batches.map((b) => (
                          <p key={b.root} className="flex items-center justify-between gap-3 text-sm">
                            <span className="truncate font-medium">{b.name}</span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">{batchWord(b.n)}</span>
                          </p>
                        ))}
                      </div>
                      {c.date === today && <Chip tone="info">Today</Chip>}
                    </li>
                  ))}
                </ul>
              )}
              <div className={cn('overflow-x-auto border-t', !daysEditable && 'hidden md:block')}>
                <table className="w-max min-w-full border-collapse text-sm">
                  <thead>
                    <tr className="bg-muted/50">
                      <th scope="col" className="sticky left-0 z-10 min-w-40 bg-muted px-4 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground sm:min-w-52 sm:px-6">Recipe</th>
                      {doc.calendar.map((c) => (
                        <th key={c.date} scope="col" className={cn('w-11 px-0.5 py-2 text-center text-[11px] font-semibold text-muted-foreground', c.off && 'bg-muted', c.date === today && 'text-primary')}>
                          <span className="block text-sm leading-none tabular-nums">{Number(c.date.slice(8))}</span>
                          <span className="block font-normal">{weekday(c.date)}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {planned.map((r) => {
                      const n = placed(r.bomRoot);
                      return (
                        <tr key={r.bomRoot} className="border-t border-border/70">
                          <th scope="row" className="sticky left-0 z-10 bg-card px-4 py-2 text-left font-medium sm:px-6">
                            <span className="block max-w-44 truncate">{r.name}</span>
                            <Chip tone={n === r.batches ? 'good' : 'warn'} icon={n === r.batches ? Check : TriangleAlert} className="mt-1">
                              {fmtQty(n)} of {fmtQty(r.batches)} placed
                            </Chip>
                          </th>
                          {doc.calendar.map((c) => {
                            const key = `${c.date}|${r.bomRoot}`;
                            const v = cells[key] ?? '';
                            return (
                              <td key={c.date} className={cn('px-0.5 py-1.5 text-center', c.off && 'bg-muted/60', c.date === today && 'bg-primary/5')}>
                                {daysEditable ? (
                                  <input
                                    type="number" inputMode="numeric" min="0" step="1" value={v} disabled={dirty}
                                    aria-label={`${r.name} on ${Number(c.date.slice(8))} ${doc.monthLabel}`}
                                    onWheel={(e) => e.currentTarget.blur()}
                                    onChange={(e) => { setCells((m) => ({ ...m, [key]: e.target.value })); setDaysDirty(true); }}
                                    className={cn(
                                      'h-9 w-10 rounded-md border bg-background text-center text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                                      Number(v) > 0 ? 'border-primary/50 font-semibold text-primary' : 'border-input text-muted-foreground'
                                    )}
                                  />
                                ) : Number(v) > 0 ? (
                                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 font-semibold tabular-nums text-primary">{fmtQty(v)}</span>
                                ) : (
                                  <span className="text-muted-foreground/50">·</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {planned.length > 1 && (
                      <tr className="border-t bg-muted/30 text-xs text-muted-foreground">
                        <th scope="row" className="sticky left-0 z-10 bg-muted px-4 py-2 text-left font-medium sm:px-6">Batches that day</th>
                        {doc.calendar.map((c) => <td key={c.date} className="py-2 text-center tabular-nums">{dayTotal(c.date) || ''}</td>)}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {unplaced > 0 && (
                <p className="flex items-start gap-2 border-t px-4 py-3 text-xs text-amber-800 dark:text-amber-300 sm:px-6">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {unplaced === 1 ? 'One recipe has' : `${unplaced} recipes have`} a different number of batches on the days than on the plan.{daysEditable ? ' Place the rest, or press Spread evenly.' : ''}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {editable && (
        <ActionBar note={dirty ? 'You have changes that are not worked out yet.' : 'Every save works the plan out again from the stock as it stands now.'}>
          <Button variant="ghost" className="text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel plan</Button>
          <Button variant="outline" disabled={Boolean(busy)} onClick={onSave}>
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Work it out
          </Button>
          <Button disabled={Boolean(busy)} onClick={() => setDialog('submit')}><Send className="h-4 w-4" /> Send for approval</Button>
        </ActionBar>
      )}
      {status === 'pending' && (meta?.canApprove || meta?.canPlan) && (
        <ActionBar note={meta.canApprove ? 'Approving sends the indent to purchase at once.' : 'With management. Cancel it only if it should not go ahead.'}>
          <Button variant="ghost" className="text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel plan</Button>
          {meta.canApprove && <Button variant="outline" disabled={Boolean(busy)} onClick={() => setDialog('return')}><Undo2 className="h-4 w-4" /> Send back</Button>}
          {meta.canApprove && <Button disabled={Boolean(busy)} onClick={() => setDialog('approve')}><Check className="h-4 w-4" /> Approve</Button>}
        </ActionBar>
      )}
      {status === 'approved' && meta?.canApprove && (
        <ActionBar note="Cancel only if the month will not be run to this plan. The indent to purchase stays as it is.">
          <Button variant="outline" className="text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel plan</Button>
        </ActionBar>
      )}

      <ConfirmDialog
        open={dialog === 'submit'} onOpenChange={(v) => !v && setDialog('')} title={`Send the plan for ${doc.monthLabel} to management?`}
        description={`It is worked out once more from the stock as it stands, then frozen until management decides.${unplaced > 0 ? ' Some batches are not placed on a day yet — that can be done after approval too.' : ''}`}
        confirmLabel="Send for approval" loading={busy === 'submit'} onConfirm={onSubmit}
      />
      <ConfirmDialog
        open={dialog === 'approve'} onOpenChange={(v) => !v && setDialog('')} title={`Approve the plan for ${doc.monthLabel}?`}
        description={
          `${batchWord(doc.totals.batches)} across ${plural(planned.length, 'recipe')}. ` +
          (toBuy.length
            ? `An indent for ${plural(toBuy.length, 'item')}${showCost && doc.totals.toBuyValue > 0 ? ` (about ${fmtMoney(doc.totals.toBuyValue)})` : ''} goes to purchase at once.`
            : 'Nothing needs buying, so no indent is raised.')
        }
        confirmLabel="Approve" loading={busy === 'approve'} onConfirm={() => run('approve', () => api.post(`/pms/plans/${id}/approve`, {}))}
      />
      <NoteDialog
        open={dialog === 'return'} onOpenChange={(v) => !v && setDialog('')} title="Send the plan back?"
        description="It goes back to planning as a draft. Say what should change." label="What should change?" placeholder="e.g. Keep 200 more pouches of Makhani"
        required confirmLabel="Send back" loading={busy === 'return'}
        onConfirm={(note) => run('return', () => api.post(`/pms/plans/${id}/return`, { note }))}
      />
      <NoteDialog
        open={dialog === 'cancel'} onOpenChange={(v) => !v && setDialog('')} title={`Cancel ${doc.number}?`}
        description={status === 'approved' ? `The plan for ${doc.monthLabel} stops being the plan. The indent already with purchase is not touched — close it there if the material should not be bought.` : `The plan for ${doc.monthLabel} is given up. A new one can be started for the month.`}
        label="Why?" placeholder="e.g. Order book changed" required={status === 'approved'} confirmLabel="Cancel the plan" variant="destructive" loading={busy === 'cancel'}
        onConfirm={(note) => run('cancel', () => api.post(`/pms/plans/${id}/cancel`, { note }))}
      />
    </div>
  );
}

/** Today's batches from the approved plan — for the overview of the desks that run the floor. */
export function TodayTarget({ updated }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    api.get('/pms/plans/today')
      .then((res) => { if (live) setData(res.data.data); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [updated]);
  if (!data || data.targets.length === 0) return null;
  return (
    <Card className="overflow-hidden">
      <div className="pms-panel-title">
        <h2>Today&rsquo;s production <span className="ml-2 text-xs font-normal tracking-normal text-muted-foreground">{data.monthLabel} plan</span></h2>
        <Link to="/plant/production">Open production <ArrowRight /></Link>
      </div>
      <ul className="divide-y">
        {data.targets.map((t) => (
          <li key={t.bomRoot} className="grid grid-cols-[1fr_auto] items-center gap-x-5 gap-y-2 px-5 py-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(8rem,30%)_9rem]">
            <div className="min-w-0">
              <p className="font-semibold">{t.name}</p>
              <p className="text-xs text-muted-foreground">{batchWord(t.batches)} planned · {fmtQty(t.started || 0)} started</p>
            </div>
            <progress className="pms-progress col-span-2 row-start-2 h-2 w-full md:col-span-1 md:col-start-2 md:row-start-1"
              aria-label={t.name + ' batches posted'} max={t.batches} value={Math.min(t.posted || 0, t.batches)} />
            <div className="text-right">
              <Chip tone={t.posted >= t.batches ? 'good' : t.started > 0 ? 'info' : 'neutral'}>
                {fmtQty(t.posted || 0)} of {fmtQty(t.batches)} posted
              </Chip>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
