import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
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
import { ActionBar, BackLink, Chip, Field, FilterChip, NumberField, PaperStatus, Segmented, TypeChip } from '@/components/plant/PlantBits';
import { DayPlan, MonthCalendar, PLAN_VIEWS, StillToPlace, WeekPlan, openingDay } from '@/components/plant/PlanDays';
import StatTile from '@/components/plant/StatTile';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import {
  ArrowRight, CalendarRange, Check, ChevronRight, CookingPot, Info, Loader2, Package, Plus, RefreshCw, Search, Send, ShoppingCart, TriangleAlert, Undo2, Wand2,
} from 'lucide-react';

const plural = (n, word) => `${fmtQty(n)} ${word}${Number(n) === 1 ? '' : 's'}`;
const WARN_ALERT = 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 [&>svg]:text-amber-700 dark:[&>svg]:text-amber-300';
const GOOD_ALERT = 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 [&>svg]:text-emerald-700 dark:[&>svg]:text-emerald-300';

// ---------------------------------------------------------------------------
// Starting a plan
// ---------------------------------------------------------------------------

/** Pick the month. The plan opens with the figures to look at; what to make is for the planner to fill in. */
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
            It opens with the sales of the last three months, the open orders and the stock of each item. You fill in what to make; the kilos and the material follow from that.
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
  const running = meta?.months[0]?.plan; // this month's plan
  const start = canStart && <Button onClick={() => open()}><Plus className="h-4 w-4" /> Plan a month</Button>;

  return (
    <div>
      <PageHeader title="Monthly Plan" description="Made around the 25th: what to make next month, on which day, and what to buy for it.">
        {running && <Button asChild variant="outline"><Link to={`/plant/plan/${running._id}?view=week`}>This week&rsquo;s plan</Link></Button>}
        {running && <Button asChild variant="outline"><Link to={`/plant/plan/${running._id}?view=day`}>Today&rsquo;s plan</Link></Button>}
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
            description="A plan turns sales and stock into kilos to cook on each day and material to buy. Start with next month.">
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
                        {fmtQty(p.totals.kg, 'kg')} to cook · {plural(p.totals.recipes || 0, 'product')}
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

/** The heading of one of the plan's steps: a number, what it answers, how it is worked out. */
function StepHead({ n, title, children, aside }) {
  return (
    <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
      <div className="flex min-w-0 gap-3">
        {n && <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">{n}</span>}
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          <CardDescription className="mt-1">{children}</CardDescription>
        </div>
      </div>
      {aside}
    </CardHeader>
  );
}

/** A long list scrolls inside its step, its headings staying put, so the next step is not a page away. */
const LONG_TABLE = 'border-t [&>div]:max-h-[30rem] [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10 [&_thead_th]:bg-muted';

const dash = <span className="text-muted-foreground">—</span>;
/** Pouches as the kilos in them. */
const inKg = (p, qty) => (p.packGrams > 0 ? Math.round((qty * p.packGrams) / 100) / 10 : 0);

/**
 * How much of an item to make: the one figure the planner types here, in
 * pouches, with the kilos in it. The suggestion (demand + to keep − in stock)
 * is only shown: the planner decides (user, 2026-12-19), and blank is none.
 */
function ToMake({ p, value, onChange, stale }) {
  const typing = Boolean(onChange);
  const qty = typing ? Number(value) || 0 : p.toMake;
  return (
    <div className="whitespace-nowrap text-right">
      {typing ? (
        <NumberField
          id={`pm-${p.item._id}`} unit={p.item.unit} step="1" inputMode="numeric" className="ml-auto w-36 font-semibold"
          aria-label={`${p.item.name} to make`} value={value ?? ''} onChange={onChange}
        />
      ) : (
        <p className={cn('font-semibold tabular-nums', !qty && 'font-normal text-muted-foreground')}>{qty ? fmtQty(qty, p.item?.unit) : '—'}</p>
      )}
      {qty > 0 && p.packGrams > 0 && <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">{fmtQty(inKg(p, qty), 'kg')}</p>}
      {p.suggestedMake > 0 && qty !== p.suggestedMake && <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">suggested {fmtQty(p.suggestedMake)}</p>}
      {!stale && p.planned > 0 && p.planned !== p.toMake && <p className="text-xs tabular-nums text-muted-foreground">the kilos below give {fmtQty(p.planned)}</p>}
      {p.forCooking > 0 && <p className="text-xs text-muted-foreground">other recipes use {fmtQty(p.forCooking)}</p>}
    </div>
  );
}

const dayNo = (date) => Number(date.slice(8));

/**
 * One month's plan, in kilos (user, 2026-12-19). The monthly plan works out
 * what to cook and what to buy; the weekly and daily plans are the same kilos
 * on their days, where the planner sets them.
 */
export function PlanView() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [make, setMake] = useState({});
  const [kilos, setKilos] = useState({});
  const [dirty, setDirty] = useState(false);
  const [dayDirty, setDayDirty] = useState(false);
  const [leaving, setLeaving] = useState(null); // where the planner was going with a day not saved
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState('');
  const [picked, setPicked] = useState(''); // which items the demand table lists; blank = the usual for the plan's stage
  const [search, setSearch] = useState('');
  const [allRecipes, setAllRecipes] = useState(false);

  /** Takes the server's copy of the plan as the screen's. */
  const apply = useCallback((payload) => {
    const d = payload.data;
    setDoc(d);
    setMeta(payload.meta);
    // Nothing to make is an empty box, not a 0 to rub out first.
    setMake(Object.fromEntries(d.products.map((p) => [p.item?._id, p.toMake > 0 ? String(p.toMake) : ''])));
    setKilos(Object.fromEntries(d.recipes.map((r) => [r.bomRoot, String(r.kg)])));
    setDirty(false);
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

  // Closing the browser with figures typed and not saved asks first.
  useEffect(() => {
    if (!dirty && !dayDirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, dayDirty]);

  const status = doc?.status;
  const monthOver = Boolean(doc && meta && doc.month < meta.today.slice(0, 7));
  const editable = status === 'draft' && Boolean(meta?.canPlan);
  const canSet = ['draft', 'approved'].includes(status) && Boolean(meta?.canPlan) && !monthOver;
  const showCost = Boolean(meta?.showCost);

  const body = () => ({
    products: doc.products.filter((p) => p.item).map((p) => ({ item: p.item._id, toMake: make[p.item._id] ?? '' })),
    // An emptied kilos box means "work it out from what is to be made".
    recipes: doc.recipes.map((r) => ({ bom: r.bomRoot, kg: String(kilos[r.bomRoot] ?? '').trim() === '' ? null : kilos[r.bomRoot] })),
  });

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
  const onSave = () => run('save', () => api.put(`/pms/plans/${id}`, body()));
  const onSubmit = () => run('submit', () => api.post(`/pms/plans/${id}/submit`, body()));
  const onSpread = () => run('spread', () => api.post(`/pms/plans/${id}/spread`));

  // ---- which view, which day: in the address, so Back works and a day can be linked to ----
  const view = PLAN_VIEWS.some((v) => v.value === params.get('view')) ? params.get('view') : 'month';
  const asked = params.get('date');
  const date = doc && (doc.calendar.some((c) => c.date === asked) ? asked : openingDay(doc, meta?.today));
  const showView = (next) => setParams(next.view === 'month' ? {} : { view: next.view, date: next.date || date });
  const go = (next) => (dayDirty ? setLeaving(next) : showView(next));
  const openDay = (d) => go({ view: 'day', date: d });
  const openWeek = (d) => go({ view: 'week', date: d });

  const show = picked || (editable ? 'live' : 'make');
  const products = doc?.products || [];
  const inPlay = (p) => p.toMake > 0 || p.demand > 0 || p.openQty > 0 || p.stock > 0 || p.safety > 0 || p.history.some((q) => q > 0);
  const liveCount = useMemo(() => products.filter(inPlay).length, [products]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => p.item && (show === 'all' || (show === 'make' ? p.toMake > 0 || p.planned > 0 : inPlay(p))))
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

  /** The kilos the figures typed in "To make" come to, before the server has worked them out. */
  const kilosFor = (r) => {
    const more = products.filter((p) => p.item && p.bomRoot === r.bomRoot)
      .reduce((s, p) => s + (((Number(make[p.item._id]) || 0) - p.toMake) * p.packGrams) / 1000, 0);
    return Math.max(0, Math.ceil((r.kgNeeded + more) / (1 - Math.min(r.expectedWastagePct || 0, 99) / 100) - 1e-6));
  };
  const onDays = (root) => doc.days.filter((d) => d.bomRoot === root);
  const recipes = doc.recipes.filter((r) => allRecipes || r.kg > 0 || r.kgNeeded > 0 || r.kgSet || (dirty && kilosFor(r) > 0) || (!dirty && onDays(r.bomRoot).length > 0));
  const hiddenRecipes = doc.recipes.length - recipes.length;
  const planned = doc.recipes.filter((r) => r.kg > 0);
  const toBuy = doc.materials.filter((m) => m.toBuy > 0);
  const pouches = products.reduce((s, p) => s + Math.max(p.planned, 0), 0);
  const progress = doc.progress || { recipes: {}, products: {}, days: {} };
  const madeKg = Object.values(progress.recipes).reduce((s, r) => s + r.madeKg, 0);
  const showMade = Object.keys(progress.recipes).length > 0;
  const anyQc = doc.materials.some((m) => m.inQc > 0);
  const forOthers = planned.some((r) => r.forCookingKg > 0);
  const unplaced = planned.filter((r) => r.kg - onDays(r.bomRoot).reduce((s, d) => s + d.kg, 0) > 0.1);

  const typeKilos = (root) => (e) => {
    setKilos((m) => ({ ...m, [root]: e.target.value }));
    setDirty(true);
  };
  // The kilos follow what is to be made, also where they were typed before.
  const typeMake = (p) => (e) => {
    setMake((m) => ({ ...m, [p.item._id]: e.target.value }));
    if (p.bomRoot) setKilos((m) => ({ ...m, [p.bomRoot]: '' }));
    setDirty(true);
  };
  const workOut = (
    <Button size="sm" onClick={onSave} disabled={Boolean(busy)}>{busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Work it out</Button>
  );

  // While the plan is being made the days come last; once it is made they are what is looked at.
  const calendarCard = (
    <Card className="mb-4 overflow-hidden">
      <StepHead n={editable ? 4 : null} title="Which day each is cooked"
        aside={canSet && planned.length > 0 ? (
          <Button variant="outline" size="sm" className="h-10 shrink-0" disabled={Boolean(busy) || dirty} onClick={() => (doc.days.length ? setDialog('spread') : onSpread())}>
            {busy === 'spread' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />} {doc.days.length ? 'Spread the days again' : 'Spread the days for me'}
          </Button>
        ) : null}
      >
        Press a day to see what is planned on it{canSet ? ' and change it' : ''}; press a week for its weekly plan.
        {canSet && planned.length > 0 && doc.days.length === 0 && ' Nothing is on a day until you put it there, or ask for the days to be spread for you.'}
        {meta?.feedsDayEnd && status === 'approved' ? ` These show on the Day End Report as planned production${doc.fedDays ? ` (${plural(doc.fedDays, 'figure')} written)` : ''}.` : ''}
      </StepHead>
      <CardContent className={cn('p-0', dirty && 'opacity-40')}>
        {planned.length === 0 && doc.days.length === 0 && !showMade ? (
          <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">Nothing to place on a day yet.</p>
        ) : (
          <>
            <MonthCalendar doc={doc} meta={meta} onDay={openDay} onWeek={openWeek} />
            <StillToPlace doc={doc} />
          </>
        )}
      </CardContent>
    </Card>
  );

  return (
    <div>
      <BackLink to="/plant/plan">Monthly Plan</BackLink>
      <PageHeader showTitle
        title={`Plan for ${doc.monthLabel}`}
        description={`${doc.number}${doc.createdBy?.name ? ` · prepared by ${doc.createdBy.name}` : ''}${doc.computedAt ? ` · worked out ${formatDate(doc.computedAt)}` : ''}${doc.note ? ` · ${doc.note}` : ''}`}
      >
        <PaperStatus kind="plan" status={status} />
      </PageHeader>

      <Segmented
        aria-label="Which plan to show" className="mb-4 max-w-xl" value={view}
        onChange={(v) => v !== view && go({ view: v, date })} options={PLAN_VIEWS}
      />

      {dirty && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>You changed the monthly plan. {view === 'month' ? 'The greyed figures are from before — work it out to see the new kilos and buying list.' : 'Work it out first, then set the days.'}</span>
            {workOut}
          </AlertDescription>
        </Alert>
      )}
      {view !== 'month' && status === 'pending' && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>This plan is waiting for management. Its days can be set again once it is approved or sent back.</AlertDescription>
        </Alert>
      )}

      {view === 'week' && <WeekPlan doc={doc} meta={meta} date={date} canSet={canSet} onDay={openDay} onWeek={openWeek} />}
      {view === 'day' && (
        <DayPlan
          doc={doc} meta={meta} date={date} canSet={canSet} locked={dirty} saving={busy === 'day'} onDirty={setDayDirty} onDay={openDay}
          onSave={(rows) => run('day', () => api.put(`/pms/plans/${id}/days/${date}`, { rows }))}
        />
      )}

      {view === 'month' && (
        <>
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
                ) : 'Everything this plan needs is already in the plant or on its way — nothing went to purchase.'}
                {doc.decisionNote ? ` “${doc.decisionNote}”` : ''} The month&rsquo;s kilos are locked; the weekly and daily plan can still be changed.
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
            <StatTile compact icon={CookingPot} label="To cook" value={fmtQty(doc.totals.kg, 'kg')} hint={plural(planned.length, 'product')} />
            <StatTile compact icon={Package} tone="info" label="Pouches to fill" value={fmtQty(pouches)} />
            <StatTile compact icon={Check} tone="success" label="Made so far" value={fmtQty(Math.round(madeKg), 'kg')} hint={doc.totals.kg > 0 && madeKg > 0 ? `${Math.round((madeKg / doc.totals.kg) * 100)}% of the plan` : undefined} />
            <StatTile compact icon={ShoppingCart} tone="warning" label="To buy" value={toBuy.length ? plural(toBuy.length, 'item') : 'Nothing'} hint={showCost && doc.totals.toBuyValue > 0 ? `about ${fmtMoney(doc.totals.toBuyValue)}` : undefined} />
          </div>

          {!editable && calendarCard}

          {/* ---- Step 1: what to make ---- */}
          <Card className="mb-4">
            <StepHead n={1} title="What to make">
              {editable ? 'Fill in “To make” for what you want made; an empty box is none. The suggestion under it is only a help: ' : 'The suggestion is '}demand (the average of {doc.historyLabels.join(', ')} plus the open orders) + to keep − in stock.
            </StepHead>
            <CardContent className="p-0">
              <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3 sm:px-6">
                <FilterChip active={show === 'make'} onClick={() => setPicked('make')} count={products.filter((p) => p.item && (p.toMake > 0 || p.planned > 0)).length}>To make</FilterChip>
                <FilterChip active={show === 'live'} onClick={() => setPicked('live')} count={liveCount}>Selling or in stock</FilterChip>
                <FilterChip active={show === 'all'} onClick={() => setPicked('all')} count={products.length}>All items</FilterChip>
                {products.length > 12 && (
                  <div className="relative ml-auto w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input type="search" className="h-10 pl-9" value={search} placeholder="Find an item" aria-label="Find an item" onChange={(e) => setSearch(e.target.value)} />
                  </div>
                )}
              </div>
              {shown.length === 0 ? (
                <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">
                  {products.length === 0 ? 'No SFG item is in use yet — add them under Items first.' : search.trim() ? 'No item matches your search.' : show === 'live' ? 'Nothing has sold and nothing is in stock. Open “All items” to fill in what to make.' : editable ? 'Nothing is filled in yet. Open “Selling or in stock” or “All items” and fill in “To make”.' : 'Nothing is to be made.'}
                </p>
              ) : (
                <div className={LONG_TABLE}>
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
                              {!p.bomRoot && <Chip tone="warn" icon={TriangleAlert} className="mt-0.5">No recipe</Chip>}
                            </TableCell>
                            {p.history.map((q, i) => <TableCell key={i} className="hidden text-right tabular-nums text-muted-foreground xl:table-cell">{fmtQty(q)}</TableCell>)}
                            <TableCell className="text-right tabular-nums">{fmtQty(p.avgQty)}</TableCell>
                            <TableCell className="text-right tabular-nums">{p.openQty ? fmtQty(p.openQty) : dash}</TableCell>
                            <TableCell className="text-right tabular-nums">{fmtQty(p.demand)}</TableCell>
                            <TableCell className="text-right tabular-nums">{fmtQty(p.stock)}</TableCell>
                            <TableCell className="text-right tabular-nums">{p.safety ? fmtQty(p.safety) : dash}</TableCell>
                            <TableCell><ToMake p={p} value={make[key]} onChange={editable ? typeMake(p) : undefined} stale={dirty} /></TableCell>
                            {showMade && <TableCell className="text-right tabular-nums">{progress.products[key] ? fmtQty(progress.products[key], p.item.unit) : dash}</TableCell>}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ---- Step 2: kilos ---- */}
          <Card className="mb-4">
            <StepHead n={2} title="Kilos to cook"
              aside={hiddenRecipes > 0 || allRecipes ? (
                <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setAllRecipes((v) => !v)}>{allRecipes ? 'Only the ones planned' : `All ${doc.recipes.length} recipes`}</Button>
              ) : null}
            >
              The pouches to fill, by weight, plus what the recipe loses in cooking.{editable ? ' Change the kilos where you want more or less.' : ''}
            </StepHead>
            <CardContent className="p-0">
              {recipes.length === 0 ? (
                <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">
                  {doc.recipes.length === 0 ? 'No recipe is approved yet — the plan cannot work out the kilos without one.' : 'Nothing to cook until “To make” is filled in above.'}
                </p>
              ) : (
                <div className="border-t">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Product</TableHead>
                        <TableHead className="text-right">Good product needed</TableHead>
                        {forOthers && <TableHead className="text-right">Of it, for other recipes</TableHead>}
                        <TableHead className="text-right">Loss</TableHead>
                        <TableHead className="w-44 text-right">To cook</TableHead>
                        <TableHead>On</TableHead>
                        {showMade && <TableHead className="text-right">Made so far</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {recipes.map((r) => {
                        const done = progress.recipes[r.bomRoot];
                        const days = onDays(r.bomRoot);
                        const over = days.reduce((s, d) => s + d.kg, 0) - r.kg;
                        const stale = cn('text-right tabular-nums', dirty && 'opacity-40');
                        return (
                          <TableRow key={r.bomRoot}>
                            <TableCell>
                              <p className="font-medium">{r.name}</p>
                              {r.loose && <Chip tone="violet" className="mt-0.5">Used in other recipes</Chip>}
                            </TableCell>
                            <TableCell className={stale}>{r.kgNeeded > 0 ? fmtQty(r.kgNeeded, 'kg') : dash}</TableCell>
                            {forOthers && <TableCell className={stale}>{r.forCookingKg > 0 ? fmtQty(r.forCookingKg, 'kg') : dash}</TableCell>}
                            <TableCell className={stale}>{r.expectedWastagePct > 0 ? `${fmtQty(r.expectedWastagePct)}%` : dash}</TableCell>
                            <TableCell className="text-right">
                              {editable ? (
                                <>
                                  <NumberField id={`pk-${r.bomRoot}`} unit="kg" aria-label={`Kilos of ${r.name} to cook`} value={kilos[r.bomRoot] ?? ''} placeholder={String(kilosFor(r))} onChange={typeKilos(r.bomRoot)} />
                                  {String(kilos[r.bomRoot] ?? '').trim() !== '' && Number(kilos[r.bomRoot]) !== kilosFor(r) && <span className="mt-0.5 block text-xs text-muted-foreground">suggested {fmtQty(kilosFor(r), 'kg')}</span>}
                                </>
                              ) : (
                                <>
                                  <span className="text-base font-semibold tabular-nums">{fmtQty(r.kg, 'kg')}</span>
                                  {r.kgSet && <span className="block text-xs text-muted-foreground">suggested {fmtQty(r.suggestedKg, 'kg')}</span>}
                                </>
                              )}
                            </TableCell>
                            <TableCell className={cn('text-sm', dirty && 'opacity-40')}>
                              {days.length ? (
                                <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                                  {days.map((d) => (
                                    <button key={d.date} type="button" className="tabular-nums text-primary hover:underline" aria-label={`Open ${dayNo(d.date)} ${doc.monthLabel}`} onClick={() => openDay(d.date)}>
                                      {dayNo(d.date)} {doc.monthLabel.slice(0, 3)}{days.length > 1 ? ` (${fmtQty(d.kg)})` : ''}
                                    </button>
                                  ))}
                                </span>
                              ) : r.kg > 0 ? <span className="text-amber-700 dark:text-amber-400">No day yet</span> : dash}
                              {over > 0.1 && <span className="mt-0.5 block text-xs text-amber-700 dark:text-amber-400">The days add up to {fmtQty(over, 'kg')} more than this</span>}
                            </TableCell>
                            {showMade && (
                              <TableCell className="text-right tabular-nums">
                                {done?.madeKg > 0 ? <Chip tone={done.madeKg + 0.1 >= r.kg ? 'good' : 'info'}>{fmtQty(done.madeKg)} of {fmtQty(r.kg, 'kg')}</Chip> : dash}
                                {done?.startedKg > 0 && <span className="mt-0.5 block text-xs text-muted-foreground">{fmtQty(done.startedKg, 'kg')} on the floor</span>}
                              </TableCell>
                            )}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ---- Step 3: material ---- */}
          <Card className="mb-4">
            <StepHead n={3} title="Material for the month">
              What the recipes take for these kilos, plus an empty pouch for every pouch filled. To buy = needed − in the plant − on its way. What another recipe makes is cooked here, not bought.
            </StepHead>
            <CardContent className={cn('p-0', dirty && 'opacity-40')}>
              {doc.materials.length === 0 ? (
                <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">Nothing to cook, so no material is needed.</p>
              ) : (
                <div className={LONG_TABLE}>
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
                        const qty = (n) => (n ? fmtQty(n) : dash);
                        return (
                          <TableRow key={m.item?._id}>
                            <TableCell>
                              <p className="font-medium">{m.item?.name}</p>
                              <p className="mt-0.5 flex gap-1.5"><TypeChip type={m.item?.type} />{m.madeHere && <Chip tone="violet">Made here</Chip>}</p>
                            </TableCell>
                            <TableCell className="text-right font-medium tabular-nums">{fmtQty(m.need, m.item?.unit)}</TableCell>
                            <TableCell className="text-right tabular-nums">{qty(m.inStore)}</TableCell>
                            <TableCell className="text-right tabular-nums">{qty(m.onFloor)}</TableCell>
                            {anyQc && <TableCell className="text-right tabular-nums">{qty(m.inQc)}</TableCell>}
                            <TableCell className="text-right tabular-nums">{qty(m.onOrder)}</TableCell>
                            <TableCell className="text-right tabular-nums">{qty(m.onIndent)}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {m.toBuy > 0 ? <span className="font-semibold text-primary">{fmtQty(m.toBuy, m.item?.unit)}</span>
                                : m.toMake > 0 ? <Chip tone="violet">Make {fmtQty(m.toMake, m.item?.unit)}</Chip>
                                  : <Chip tone="good" icon={Check}>Covered</Chip>}
                            </TableCell>
                            {showCost && <TableCell className="text-right tabular-nums text-muted-foreground">{m.value > 0 ? fmtMoney(m.value) : '—'}</TableCell>}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
              {doc.materials.length > 0 && status !== 'approved' && status !== 'cancelled' && (
                <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
                  {toBuy.length ? `When management approves the plan, the ${toBuy.length === 1 ? 'item' : `${toBuy.length} items`} to buy go to purchase as one indent.` : 'Everything is covered — approving this plan raises no indent.'}
                </p>
              )}
            </CardContent>
          </Card>

          {editable && calendarCard}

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
        </>
      )}

      <ConfirmDialog
        open={Boolean(leaving)} onOpenChange={(v) => !v && setLeaving(null)} title="Leave without saving this day?"
        description="You changed this day and have not saved it. The changes are lost if you leave." confirmLabel="Leave without saving"
        onConfirm={() => { setDayDirty(false); showView(leaving); setLeaving(null); }}
      />
      <ConfirmDialog
        open={dialog === 'spread'} onOpenChange={(v) => !v && setDialog('')} title="Spread the days again?"
        description="The days as they stand are replaced: the system spreads the kilos over the working days that are left." confirmLabel="Spread again" variant="default"
        loading={busy === 'spread'} onConfirm={onSpread}
      />
      <ConfirmDialog
        open={dialog === 'submit'} onOpenChange={(v) => !v && setDialog('')} title={`Send the plan for ${doc.monthLabel} to management?`}
        description={`It is worked out once more from the stock as it stands, then frozen until management decides.${unplaced.length > 0 ? ' Some kilos are not on a day yet — that can be done after approval too.' : ''}`}
        confirmLabel="Send for approval" variant="default" loading={busy === 'submit'} onConfirm={onSubmit}
      />
      <ConfirmDialog
        open={dialog === 'approve'} onOpenChange={(v) => !v && setDialog('')} title={`Approve the plan for ${doc.monthLabel}?`}
        description={
          `${fmtQty(doc.totals.kg, 'kg')} to cook across ${plural(planned.length, 'product')}. ${unplaced.length > 0 ? 'Some of it is not on a day yet; planning can do that after. ' : ''}` +
          (toBuy.length
            ? `An indent for ${plural(toBuy.length, 'item')}${showCost && doc.totals.toBuyValue > 0 ? ` (about ${fmtMoney(doc.totals.toBuyValue)})` : ''} goes to purchase at once.`
            : 'Nothing needs buying, so no indent is raised.')
        }
        confirmLabel="Approve" variant="default" loading={busy === 'approve'} onConfirm={() => run('approve', () => api.post(`/pms/plans/${id}/approve`, {}))}
      />
      <NoteDialog
        open={dialog === 'return'} onOpenChange={(v) => !v && setDialog('')} title="Send the plan back?"
        description="It goes back to planning as a draft. Say what should change." label="What should change?" placeholder="e.g. 200 kg more of Makhani"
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

/** Today's kilos from the approved plan — for the overview of the desks that run the floor. */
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
        {data.targets.map((t) => {
          // Today's own kilos, and what earlier days left for today.
          const due = Math.max(t.kg, t.startedKg + t.leftKg);
          return (
            <li key={t.bomRoot} className="grid grid-cols-[minmax(0,1fr)_minmax(8rem,30%)_12rem] items-center gap-x-5 px-5 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-semibold">{t.name}</p>
                <p className="text-xs text-muted-foreground">
                  {fmtQty(t.kg, 'kg')} planned{t.carriedKg > 0 ? ` · ${fmtQty(t.carriedKg, 'kg')} left over` : ''}{t.startedKg > 0 ? ` · ${fmtQty(t.startedKg, 'kg')} started` : ''}
                </p>
              </div>
              <progress className="pms-progress h-2 w-full" aria-label={`${t.name}, kilos made`} max={due || 1} value={Math.min(t.postedKg, due || 1)} />
              <div className="text-right">
                <Chip tone={due > 0 && t.postedKg + 0.1 >= due ? 'good' : t.startedKg > 0 || t.open.length ? 'info' : 'neutral'}>
                  {fmtQty(t.postedKg)} of {fmtQty(due, 'kg')} made
                </Chip>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
