import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { fmtMoney, fmtQty } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ActionBar, BackLink, Chip, Field, PaperStatus, Segmented } from '@/components/plant/PlantBits';
import { DAY_VIEWS, DayPlan, MonthCalendar, PlaceBoard, WeekPlan, daysToApprove, longDay, openingDay, standing, weekOfPlan } from '@/components/plant/PlanDays';
import { PlanCheck, PlanSteps, WhatToMake, productLines } from '@/components/plant/PlanSteps';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import {
  ArrowLeft, ArrowRight, CalendarRange, Check, ChevronRight, Clock, Info, Loader2, Plus, Send, TriangleAlert, Undo2,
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
            Three short steps: what to make, which day to cook it, then check it and send it to management.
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
            <span>Purchase needs time to have the material in by the 1st.</span>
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
            description="A plan says what to make in the month, on which day, and what to buy for it. Start with next month.">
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

/**
 * One month's plan (user, 2026-12-19: "people will get confused"). While it is
 * being made it is three short steps — what to make, which day, check and send
 * — and nothing else. Once approved it is a calendar: the month, a week, a day.
 */
export function PlanView() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [make, setMake] = useState({});
  const [dirty, setDirty] = useState(false);
  const [dayDirty, setDayDirty] = useState(false);
  const [leaving, setLeaving] = useState(null); // where the planner was going with a day not saved
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState('');
  const [backDay, setBackDay] = useState(null); // the day management is sending back

  /** Takes the server's copy of the plan as the screen's. */
  const apply = useCallback((payload) => {
    const d = payload.data;
    setDoc(d);
    setMeta(payload.meta);
    // Nothing to make is an empty box, not a 0 to rub out first.
    setMake(Object.fromEntries(d.recipes.map((r) => [r.bomRoot, r.makeKg > 0 ? String(r.makeKg) : ''])));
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

  const { status } = doc;
  const making = status === 'draft' && Boolean(meta?.canPlan);
  const monthOver = doc.month < meta.today.slice(0, 7);
  const canSet = ['draft', 'approved'].includes(status) && Boolean(meta?.canPlan) && !monthOver;

  /** Sends one change; true when it went through. `quiet` where the screen itself shows it. */
  const run = async (key, call, quiet = false) => {
    setBusy(key);
    try {
      const res = await call();
      apply(res.data);
      if (!quiet) toast.success(res.data.message);
      return true;
    } catch (err) {
      toast.error(apiError(err));
      return false;
    } finally {
      setBusy('');
      setDialog('');
    }
  };
  const body = () => ({ recipes: productLines(doc).map((l) => ({ bom: l.recipe.bomRoot, kg: make[l.recipe.bomRoot] ?? '' })) });
  const save = (quiet) => run('save', () => api.put(`/pms/plans/${id}`, body()), quiet);

  // ---- which screen, which day: in the address, so Back works and a day can be linked to ----
  const home = making ? 'make' : status === 'approved' ? 'month' : 'check';
  const views = [...(making ? ['make'] : []), ...DAY_VIEWS.map((v) => v.value), 'check'];
  const view = views.includes(params.get('view')) ? params.get('view') : home;
  const asked = params.get('date');
  const date = doc.calendar.some((c) => c.date === asked) ? asked : openingDay(doc, meta.today);
  const showView = (next) => {
    setParams(next.view === home ? {} : ['week', 'day'].includes(next.view) ? { view: next.view, date: next.date || date } : { view: next.view });
    document.querySelector('main')?.scrollTo({ top: 0 });
  };
  /** Moving on saves what was typed in step 1; a day typed and not saved is asked about. */
  const go = async (next) => {
    if (dayDirty) return setLeaving(next);
    if (dirty && !(await save(true))) return undefined;
    return showView(next);
  };
  const openDay = (d) => go({ view: 'day', date: d });
  const openWeek = (d) => go({ view: 'week', date: d });

  // ---- putting products on days, from the calendar ----
  const dayRows = (d, without) => doc.days.filter((x) => x.date === d && x.bomRoot !== without).map((x) => ({ bom: x.bomRoot, kg: x.kg }));
  const onPlace = (d, root, kg) => {
    const there = doc.days.find((x) => x.date === d && x.bomRoot === root)?.kg || 0;
    return run('place', () => api.put(`/pms/plans/${id}/days/${d}`, { rows: [...dayRows(d, root), { bom: root, kg: there + kg }] }), true);
  };
  const onTakeOff = (root, dates) => run('place', async () => {
    let res;
    for (const d of dates) res = await api.put(`/pms/plans/${id}/days/${d}`, { rows: dayRows(d, root) }); // one day after the other: each is a save of the same plan
    return res;
  }, true);
  const onSpread = () => run('spread', () => api.post(`/pms/plans/${id}/spread`));

  // ---- management's answer on the days of an approved plan ----
  const canDecide = status === 'approved' && Boolean(meta?.canApprove) && !monthOver;
  const toApprove = status === 'approved' && !monthOver ? daysToApprove(doc) : [];
  const inView = view === 'week' ? daysToApprove(doc, weekOfPlan(doc, date)) : toApprove;
  const onApproveDays = (days) => run('day', () => api.post(`/pms/plans/${id}/days/approve`, { days: days.map((d) => ({ date: d.date, sig: d.sig })) }));

  // ---- how far the plan is ----
  const stand = standing(doc);
  const leftKg = Math.round(stand.reduce((s, r) => s + Math.max(0, r.left), 0));
  const typed = productLines(doc).map((l) => Number(make[l.recipe.bomRoot]) || 0).filter((kg) => kg > 0);
  const typedKg = typed.reduce((s, kg) => s + kg, 0);
  // What goes into them and is cooked here too (ginger garlic paste): known once the figures are saved.
  const pasteKg = dirty ? 0 : Math.max(0, Math.round(doc.totals.kg - typedKg));
  const toBuy = doc.materials.filter((m) => m.toBuy > 0);
  const planned = doc.recipes.filter((r) => r.kg > 0);
  const madeKg = Math.round(Object.values(doc.progress?.recipes || {}).reduce((s, r) => s + r.madeKg, 0));
  const step = view === 'make' ? 1 : view === 'check' ? 3 : 2;
  const working = Boolean(busy);
  const canCancel = (['draft', 'pending'].includes(status) && meta.canPlan) || (status === 'approved' && meta.canApprove);

  const steps = [
    { title: 'What to make', done: typedKg > 0, hint: typedKg > 0 ? `${plural(typed.length, 'product')} · ${fmtQty(typedKg, 'kg')}` : 'Nothing filled in yet' },
    {
      title: 'Which day', disabled: !typedKg, done: doc.totals.kg > 0 && !dirty && leftKg === 0,
      hint: !typedKg || !doc.totals.kg ? 'After step 1' : leftKg > 0 ? `${fmtQty(leftKg, 'kg')} to put on a day` : 'Every product is on a day',
    },
    {
      title: 'Check and send', disabled: !typedKg, done: false,
      hint: !typedKg || !doc.totals.kg ? 'After step 2' : toBuy.length ? `${plural(toBuy.length, 'item')} to buy` : 'Nothing to buy',
    },
  ];

  return (
    <div>
      <BackLink to="/plant/plan">Monthly Plan</BackLink>
      <PageHeader showTitle
        title={`Plan for ${doc.monthLabel}`}
        description={`${doc.number}${doc.createdBy?.name ? ` · prepared by ${doc.createdBy.name}` : ''}${doc.note ? ` · ${doc.note}` : ''}`}
      >
        <PaperStatus kind="plan" status={status} />
        {canCancel && <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={working} onClick={() => setDialog('cancel')}>Cancel plan</Button>}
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
          <AlertDescription>Sent{doc.submittedBy?.name ? ` by ${doc.submittedBy.name}` : ''}{doc.submittedAt ? ` on ${formatDate(doc.submittedAt)}` : ''}. It cannot be changed until they answer.</AlertDescription>
        </Alert>
      )}
      {status === 'approved' && ['month', 'check'].includes(view) && (
        <Alert className={cn('mb-4', GOOD_ALERT)}>
          <Check className="h-4 w-4" />
          <AlertTitle>Approved{doc.decidedBy?.name ? ` by ${doc.decidedBy.name}` : ''}{doc.decidedAt ? ` on ${formatDate(doc.decidedAt)}` : ''}</AlertTitle>
          <AlertDescription>
            {fmtQty(madeKg, 'kg')} made so far, {fmtQty(doc.totals.kg, 'kg')} planned.{' '}
            {doc.purchaseIndent ? (
              <>
                <Link to={`/plant/indents/${doc.purchaseIndent._id}`} className="font-semibold underline underline-offset-2">{doc.purchaseIndent.number}</Link>
                {' '}is with purchase: {doc.purchaseIndent.status === 'open' ? `${fmtQty(doc.purchaseIndent.ordered)} of ${plural(doc.purchaseIndent.lines, 'item')} ordered.` : doc.purchaseIndent.status === 'done' ? 'all of it is ordered.' : 'it was closed there.'}
              </>
            ) : 'Nothing had to be bought.'}
            {doc.decisionNote ? ` “${doc.decisionNote}”` : ''}
            {meta.feedsDayEnd && doc.fedDays ? ' The days show on the Day End Report as planned production.' : ''}
          </AlertDescription>
        </Alert>
      )}
      {['month', 'week'].includes(view) && inView.length > 0 && (
        <Alert className={cn('mb-4', WARN_ALERT)}>
          <Clock className="h-4 w-4" />
          <AlertTitle>{plural(inView.length, 'day')}{view === 'week' ? ' of this week' : ''} waiting for {canDecide ? 'your' : 'management’s'} approval</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>Production can start a day only after it is approved.{canDecide ? ' Press a day to look at it.' : ''}</span>
            {canDecide && (
              <Button size="sm" disabled={working} onClick={() => setDialog('days')}>
                <Check className="h-4 w-4" /> {inView.length === 1 ? 'Approve it' : `Approve all ${inView.length} days`}
              </Button>
            )}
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

      {making && <PlanSteps step={step} steps={steps} onStep={(n) => go({ view: ['make', 'month', 'check'][n - 1] })} />}
      {making ? step === 2 && (
        <Segmented aria-label="Show the month, a week or a day" className="mb-4 max-w-sm" value={view} onChange={(v) => v !== view && go({ view: v })} options={DAY_VIEWS} />
      ) : (
        <Segmented aria-label="What to show" className="mb-4 max-w-2xl" value={view} onChange={(v) => v !== view && go({ view: v })} options={[...DAY_VIEWS, { value: 'check', label: 'Products and material' }]} />
      )}
      {dirty && view !== 'make' && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>What you typed in step 1 is not saved yet.</span>
            <Button size="sm" disabled={working} onClick={() => save()}>Save it</Button>
          </AlertDescription>
        </Alert>
      )}

      {view === 'make' && <WhatToMake doc={doc} make={make} locked={working} onType={(root, value) => { setMake((m) => ({ ...m, [root]: value })); setDirty(true); }} />}
      {view === 'month' && (canSet && (making || leftKg > 0) ? (
        <PlaceBoard doc={doc} meta={meta} busy={working || dirty} onPlace={onPlace} onTakeOff={onTakeOff} onSpread={() => (doc.days.length ? setDialog('spread') : onSpread())} onDay={openDay} onWeek={openWeek} />
      ) : (
        <Card className="overflow-hidden">
          <p className="px-4 py-3 text-sm text-muted-foreground">Press a day to see what is cooked on it{canSet ? ' or to change it' : ''}. Press a week to see that week.</p>
          <MonthCalendar doc={doc} meta={meta} onDay={openDay} onWeek={openWeek} />
        </Card>
      ))}
      {view === 'week' && <WeekPlan doc={doc} meta={meta} date={date} canSet={canSet} onDay={openDay} onWeek={openWeek} onPlace={() => go({ view: 'month' })} />}
      {view === 'day' && (
        <DayPlan
          doc={doc} meta={meta} date={date} canSet={canSet} locked={dirty} saving={busy === 'day'} onDirty={setDayDirty} onDay={openDay}
          onApprove={canDecide ? onApproveDays : null} onReturn={setBackDay}
          onSave={(rows) => run('day', () => api.put(`/pms/plans/${id}/days/${date}`, { rows }))}
        />
      )}
      {view === 'check' && <PlanCheck doc={doc} meta={meta} onPlace={canSet ? () => go({ view: 'month' }) : null} />}

      {making && view === 'make' && (
        <ActionBar note={<span className="text-sm font-medium text-foreground">{typedKg > 0 ? `${plural(typed.length, 'product')}, ${fmtQty(typedKg, 'kg')} to make${pasteKg > 0 ? `, plus ${fmtQty(pasteKg, 'kg')} for other recipes` : ''}` : 'Nothing filled in yet'}</span>}>
          <Button variant="outline" disabled={!dirty || working} onClick={() => save()}>{busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save</Button>
          <Button disabled={!typedKg || working} onClick={() => go({ view: 'month' })}>Next: which day <ArrowRight className="h-4 w-4" /></Button>
        </ActionBar>
      )}
      {making && view === 'month' && (
        <ActionBar note={<span className="text-sm font-medium text-foreground">{leftKg > 0 ? `${fmtQty(leftKg, 'kg')} still to put on a day. It can also be done after approval.` : 'Every product is on a day.'}</span>}>
          <Button variant="outline" disabled={working} onClick={() => go({ view: 'make' })}><ArrowLeft className="h-4 w-4" /> Back</Button>
          <Button disabled={working} onClick={() => go({ view: 'check' })}>Next: check and send <ArrowRight className="h-4 w-4" /></Button>
        </ActionBar>
      )}
      {making && view === 'check' && (
        <ActionBar note="Read it through, then send it. Management approves it or sends it back.">
          <Button variant="outline" disabled={working} onClick={() => go({ view: 'month' })}><ArrowLeft className="h-4 w-4" /> Back</Button>
          <Button disabled={working || dirty || !doc.totals.kg} onClick={() => setDialog('submit')}><Send className="h-4 w-4" /> Send for approval</Button>
        </ActionBar>
      )}
      {status === 'pending' && meta.canApprove && view === 'check' && (
        <ActionBar note={toBuy.length ? `Approving sends ${plural(toBuy.length, 'item')} to purchase at once.` : 'Nothing has to be bought for this plan.'}>
          <Button variant="outline" disabled={working} onClick={() => setDialog('return')}><Undo2 className="h-4 w-4" /> Send back</Button>
          <Button disabled={working} onClick={() => setDialog('approve')}><Check className="h-4 w-4" /> Approve</Button>
        </ActionBar>
      )}

      <ConfirmDialog
        open={Boolean(leaving)} onOpenChange={(v) => !v && setLeaving(null)} title="Leave without saving this day?"
        description="You changed this day and have not saved it. The changes are lost if you leave." confirmLabel="Leave without saving"
        onConfirm={() => { setDayDirty(false); showView(leaving); setLeaving(null); }}
      />
      <ConfirmDialog
        open={dialog === 'spread'} onOpenChange={(v) => !v && setDialog('')} title="Spread the days for you?"
        description={`Every product is put on a working day again, also the ones you have put on a day yourself.${status === 'approved' && !meta.canApprove ? ' The days that change have to be approved again.' : ''}`} confirmLabel="Spread the days" variant="default"
        loading={busy === 'spread'} onConfirm={onSpread}
      />
      <ConfirmDialog
        open={dialog === 'submit'} onOpenChange={(v) => !v && setDialog('')} title={`Send the plan for ${doc.monthLabel} to management?`}
        description={`You cannot change it until they answer.${leftKg > 0 ? ' What is not on a day yet can still be put there after approval.' : ''}`}
        confirmLabel="Send for approval" variant="default" loading={busy === 'submit'} onConfirm={() => run('submit', () => api.post(`/pms/plans/${id}/submit`, body()))}
      />
      <ConfirmDialog
        open={dialog === 'approve'} onOpenChange={(v) => !v && setDialog('')} title={`Approve the plan for ${doc.monthLabel}?`}
        description={
          `${fmtQty(doc.totals.kg, 'kg')} to cook, ${plural(planned.length, 'product')}. The days are approved separately, after this. ` +
          (toBuy.length
            ? `An indent for ${plural(toBuy.length, 'item')}${meta.showCost && doc.totals.toBuyValue > 0 ? ` (about ${fmtMoney(doc.totals.toBuyValue)})` : ''} goes to purchase at once.`
            : 'Nothing needs buying, so no indent is raised.')
        }
        confirmLabel="Approve" variant="default" loading={busy === 'approve'} onConfirm={() => run('approve', () => api.post(`/pms/plans/${id}/approve`, {}))}
      />
      <ConfirmDialog
        open={dialog === 'days'} onOpenChange={(v) => !v && setDialog('')} title={inView.length === 1 ? `Approve ${longDay(inView[0].date)}?` : `Approve ${inView.length} days?`}
        description={`${fmtQty(inView.reduce((s, d) => s + d.kg, 0), 'kg')} to cook${inView.length > 1 ? `, from ${longDay(inView[0].date)} to ${longDay(inView[inView.length - 1].date)}` : ''}. Production can start each day when it comes. A day that is changed later needs approval again.`}
        confirmLabel="Approve" variant="default" loading={busy === 'day'} onConfirm={() => onApproveDays(inView)}
      />
      <NoteDialog
        open={Boolean(backDay)} onOpenChange={(v) => !v && setBackDay(null)} title={backDay ? `Send ${longDay(backDay.date)} back?` : ''}
        description="It goes back to planning, and production cannot start it. Say what should change." label="What should change?" placeholder="e.g. Make White Gravy first"
        required confirmLabel="Send back" loading={busy === 'day'}
        onConfirm={(note) => run('day', () => api.post(`/pms/plans/${id}/days/${backDay.date}/return`, { sig: backDay.sig, note })).then(() => setBackDay(null))}
      />
      <NoteDialog
        open={dialog === 'return'} onOpenChange={(v) => !v && setDialog('')} title="Send the plan back?"
        description="It goes back to planning. Say what should change." label="What should change?" placeholder="e.g. 200 kg more of Makhani"
        required confirmLabel="Send back" loading={busy === 'return'}
        onConfirm={(note) => run('return', () => api.post(`/pms/plans/${id}/return`, { note }))}
      />
      <NoteDialog
        open={dialog === 'cancel'} onOpenChange={(v) => !v && setDialog('')} title={`Cancel the plan for ${doc.monthLabel}?`}
        description={status === 'approved' ? 'It stops being the plan for the month. The indent already with purchase is not touched — close it there if the material should not be bought.' : 'It is given up. A new one can be started for the month.'}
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
