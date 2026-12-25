import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { REJECT_REASONS_POUCH, dayInput, fmtMoney, fmtPaperDate, fmtQty, hasDesk, qcChecksFor, isAhead, runTime, todayIst, tomorrowIst } from '@/lib/plant';
import { useAuth } from '@/context/AuthContext';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import Pagination from '@/components/shared/Pagination';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox } from '@/components/ui/checkbox';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ActionBar, BackLink, Chip, Field, FilterChip, NumberField, PaperStatus, Picks, ReasonChips, Segmented } from '@/components/plant/PlantBits';
import ItemPicker from '@/components/plant/ItemPicker';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import { Check, ChevronRight, Clock, CookingPot, Hourglass, Loader2, PackageCheck, Plus, Search, Trash2, TriangleAlert } from 'lucide-react';

const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const num = (v) => Number(v) || 0;

/** How a yield compares with what the recipe expects: within a point is fine. */
const yieldTone = (pct, expected) => (pct >= expected - 1 ? 'good' : pct >= expected - 5 ? 'warn' : 'bad');

function YieldChip({ pct, expected }) {
  if (!(pct > 0)) return null;
  return <Chip tone={yieldTone(pct, expected)}>Yield {fmtQty(pct)}%</Chip>;
}

/** "Day shift · Line 1" — where and when a batch was made. */
const shiftLine = (b) => [b.shift && (/shift/i.test(b.shift) ? b.shift : `${b.shift} shift`), b.line].filter(Boolean).join(' · ');

/**
 * Shift or line: a row of thumb-sized buttons while the list is short, a
 * drop-down once it is not. A value no longer on the list stays choosable.
 */
function Choice({ id, label, options, value, onChange }) {
  const all = value && !options.includes(value) ? [...options, value] : options;
  if (all.length <= 3) return <Segmented aria-label={label} value={value} onChange={onChange} options={all.map((o) => ({ value: o, label: o }))} />;
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="h-11 sm:h-10"><SelectValue placeholder="Choose" /></SelectTrigger>
      <SelectContent>{all.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
    </Select>
  );
}

// ---------------------------------------------------------------------------
// Starting a batch
// ---------------------------------------------------------------------------

/**
 * Starting a batch — and asking for its material. The recipe's material is filled
 * in for the batch size; production changes what it is really using, and on
 * Start the batch gets its number and that material is asked from the RM
 * store (the material indent). The batch waits until the store gives it —
 * without that it cannot be filled in (user, 2026-12-15). Pouch sizes and the
 * retort are not asked here: they are filled in while the batch is being made
 * (user, 2026-12-19).
 *
 * `planned` ({ bom, name, leftKg }) starts what today's plan still asks of a
 * product: all of it in one go — 600 kg is one batch, not six (user,
 * 2026-12-19) — unless fewer kilos are typed. Without it the production head
 * or management picks any approved recipe, day and kilos (a batch outside the
 * plan). `anyKg` is for the desks that may make more than the plan asks.
 */
export function StartBatchDialog({ open, onOpenChange, planned = null, anyKg = false, date: fixedDate = '' }) {
  const navigate = useNavigate();
  const [recipes, setRecipes] = useState(null);
  const [bom, setBom] = useState('');
  const [date, setDate] = useState(todayIst());
  const [kg, setKg] = useState('');
  const [using, setUsing] = useState({});
  const [lists, setLists] = useState({ shifts: [], lines: [] });
  const [shift, setShift] = useState('');
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError(''); setDate(fixedDate || todayIst()); setRecipes(null); setUsing({});
    api.get('/pms/batches/recipes')
      .then((res) => {
        const { shifts = [], lines = [] } = res.data.meta || {};
        setLists({ shifts, lines });
        // A plant with one shift or line is not asked to pick it.
        setShift(shifts.length === 1 ? shifts[0] : '');
        setLine(lines.length === 1 ? lines[0] : '');
        setRecipes(res.data.data);
        const pick = planned ? res.data.data.find((r) => r._id === String(planned.bom)) : res.data.data.length === 1 ? res.data.data[0] : null;
        setBom(pick?._id || '');
        setKg(pick ? String(planned?.leftKg || pick.batchSizeKg) : '');
      })
      .catch((err) => { toast.error(apiError(err)); onOpenChange(false); });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Asked for one day before it is made: only the material moves now.
  const ahead = isAhead(date);
  const recipe = recipes?.find((r) => r._id === bom);
  const scale = recipe?.batchSizeKg > 0 && num(kg) > 0 ? num(kg) / recipe.batchSizeKg : 1;
  const over = planned && !anyKg && num(kg) > planned.leftKg + 0.0005;
  // The recipe's quantity for these kilos; what is typed overrides it. Pouches
  // of another product are opened whole.
  const lines = (recipe?.ingredients || []).map((i) => {
    const need = i.type === 'sfg' ? Math.ceil(r3(i.qty * scale)) : r3(i.qty * scale);
    const typed = using[i.item];
    const qty = typed === undefined || typed === '' ? need : num(typed);
    const have = r3(num(i.inStore) + num(i.onFloor));
    return { ...i, need, qty, typed, have, short: qty > have + 0.0005 };
  });
  const anyShort = lines.some((l) => l.short);

  const changeRecipe = (v) => { setBom(v); setKg(String(recipes.find((r) => r._id === v)?.batchSizeKg || '')); setUsing({}); setError(''); };

  const submit = async (e) => {
    e.preventDefault();
    if (!recipe) return setError('Choose the recipe');
    if (!(num(kg) > 0)) return setError('Enter how many kilos to make');
    if (over) return setError(`Only ${fmtQty(planned.leftKg, 'kg')} is left to make ${ahead ? 'tomorrow' : 'today'}. Ask the production head if more is needed.`);
    if (!planned && lists.shifts.length && !shift) return setError('Choose the shift');
    if (!planned && lists.lines.length && !line) return setError('Choose the line');
    if (anyShort) return setError('There is not enough of the material marked in red. Get it first, or make fewer kilos.');
    setBusy(true);
    try {
      const res = await api.post('/pms/batches', {
        bom, date, plannedKg: kg, shift, line,
        uses: lines.map((l) => ({ item: l.item, qty: l.qty })),
      });
      toast.success(res.data.message);
      onOpenChange(false);
      return navigate(`/plant/batches/${res.data.data._id}`);
    } catch (err) {
      return setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{planned ? `${ahead ? 'Material for' : 'Make'} ${planned.name}${ahead ? ' — tomorrow' : ''}` : 'Start a batch outside the plan'}</DialogTitle>
          <DialogDescription>
            {ahead
              ? 'Check the kilos and the material. Pressing the button asks the RM store for it, and it is kept in the Day Store. The batch itself is made and finished tomorrow.'
              : 'Check the kilos and the material. Pressing the button asks the RM store for it and gives the batch its number. You can fill in the batch once the store gives the material.'}
          </DialogDescription>
        </DialogHeader>
        {!recipes ? (
          <Skeleton className="h-48 w-full" />
        ) : recipes.length === 0 || (planned && !recipe) ? (
          <Alert><AlertDescription>{planned ? 'This recipe is not approved any more. Ask the production head.' : 'There is no approved recipe yet. A recipe is made under Recipes and approved by management before a batch can be started from it.'}</AlertDescription></Alert>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {!planned && (
              <>
                <Field label="Recipe" htmlFor="start-bom" required>
                  <Select value={bom} onValueChange={changeRecipe}>
                    <SelectTrigger id="start-bom" className="h-10"><SelectValue placeholder="Choose a recipe" /></SelectTrigger>
                    <SelectContent>{recipes.map((r) => <SelectItem key={r._id} value={r._id}>{r.name}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Production day" htmlFor="start-date" required hint={ahead ? 'Only the material is asked for now.' : undefined}>
                    <Input id="start-date" type="date" className="h-10" value={date} max={tomorrowIst()} onChange={(e) => setDate(e.target.value)} />
                  </Field>
                  <Field label="Kilos to make" htmlFor="start-kg" required hint="All of it is one batch.">
                    <NumberField id="start-kg" unit="kg" value={kg} onChange={(e) => { setKg(e.target.value); setUsing({}); setError(''); }} />
                  </Field>
                </div>
                {lists.shifts.length > 1 && (
                  <Field label="Shift" htmlFor="start-shift" required>
                    <Choice id="start-shift" label="Shift" options={lists.shifts} value={shift} onChange={(v) => { setShift(v); setError(''); }} />
                  </Field>
                )}
                {lists.lines.length > 1 && (
                  <Field label="Line" htmlFor="start-line" required>
                    <Choice id="start-line" label="Line" options={lists.lines} value={line} onChange={(v) => { setLine(v); setError(''); }} />
                  </Field>
                )}
              </>
            )}
            {planned && recipe && (
              <div className="grid items-start gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <Field label="Kilos to make" htmlFor="start-kg" required error={over ? `Only ${fmtQty(planned.leftKg, 'kg')} is left ${ahead ? 'tomorrow' : 'today'}` : undefined}>
                  <NumberField id="start-kg" unit="kg" value={kg} aria-invalid={Boolean(over)} onChange={(e) => { setKg(e.target.value); setUsing({}); setError(''); }} />
                </Field>
                <p className="pt-7 text-sm text-muted-foreground">
                  {num(kg) < planned.leftKg - 0.0005 && num(kg) > 0
                    ? <>{fmtQty(r3(planned.leftKg - num(kg)), 'kg')} stays on {ahead ? 'tomorrow’s' : 'today’s'} list.</>
                    : <>Everything {ahead ? 'planned for tomorrow' : 'left for today'}, made in one go as one batch.</>}
                  {' '}Batch number starts <span className="font-mono font-semibold text-foreground">{recipe.batchPrefix}</span>.
                </p>
              </div>
            )}
            {recipe && (
              <div className="overflow-hidden rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left">Material</th>
                      <th className="px-3 py-2 text-right">Recipe</th>
                      <th className="w-44 px-3 py-2 text-right">Using</th>
                      <th className="px-3 py-2 text-right">In the store</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {lines.map((l) => (
                      <tr key={l.item} className={cn(l.short && 'bg-destructive/5')}>
                        <td className="px-3 py-2">
                          <span className="font-medium">{l.name}</span>
                          {l.madeHere && <span className="block text-xs text-muted-foreground">{l.type === 'sfg' ? `Made here — pouches from the SFG store${l.packGrams > 0 ? `, ${fmtQty((l.qty * l.packGrams) / 1000, 'kg')}` : ''}` : 'Made here'}</span>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmtQty(l.need, l.unit)}</td>
                        <td className="px-3 py-1.5">
                          <NumberField
                            aria-label={`${l.name} — using`}
                            className="h-9 sm:h-9"
                            unit={l.unit}
                            value={l.typed === undefined ? String(l.need) : l.typed}
                            onChange={(e) => { setUsing((m) => ({ ...m, [l.item]: e.target.value })); setError(''); }}
                          />
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          <span className={cn(l.short && 'font-semibold text-destructive')}>{fmtQty(num(l.inStore), l.unit)}</span>
                          {num(l.onFloor) > 0 && <span className="block text-xs text-muted-foreground">+ {fmtQty(num(l.onFloor), l.unit)} free in the Day Store</span>}
                          {l.short && <span className="block text-xs font-medium text-destructive"><TriangleAlert className="mr-0.5 inline h-3 w-3" />{l.madeHere ? 'Make it first' : 'Not enough'}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Not now</Button>
              <Button type="submit" disabled={busy || !recipe}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Ask the RM store for material</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** Production batches: the ones being made first, then the record of what was made. */
export default function PlantBatches() {
  const [params, setParams] = useSearchParams();
  const tab = ['requested', 'draft', 'posted', 'report', 'to_approve', 'closed'].includes(params.get('tab')) ? params.get('tab') : 'all';
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api.get('/pms/batches', { params: { status: tab, search: search || undefined, page, limit: 30 } })
        .then((res) => { if (!live) return; setRows(res.data.data); setMeta(res.data.meta); setError(''); })
        .catch((err) => { if (!live) return; const message = apiError(err); setError(message); toast.error(message); })
        .finally(() => live && setLoading(false));
    }, search ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [tab, search, page, reload]);

  const setTab = (v) => { setParams(v === 'all' ? {} : { tab: v }, { replace: true }); setPage(1); };

  return (
    <div>
      <PageHeader title="All Batches" description="One form per cook: what was used, how many pouches came out, and the yield against the recipe.">
        {meta?.canMake && <Button asChild><Link to="/plant/production"><CookingPot className="h-4 w-4" /> Today&rsquo;s production</Link></Button>}
      </PageHeader>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 sm:pb-0">
          <FilterChip active={tab === 'all'} onClick={() => setTab('all')} className="shrink-0">All</FilterChip>
          {(meta?.requested > 0 || tab === 'requested') && (
            <FilterChip active={tab === 'requested'} onClick={() => setTab('requested')} count={meta ? meta.requested : undefined} className="shrink-0">Waiting for store</FilterChip>
          )}
          <FilterChip active={tab === 'draft'} onClick={() => setTab('draft')} count={meta ? meta.drafts : undefined} className="shrink-0">In progress</FilterChip>
          <FilterChip active={tab === 'posted'} onClick={() => setTab('posted')} className="shrink-0">Posted</FilterChip>
          {(meta?.reportsToFill > 0 || tab === 'report') && (
            <FilterChip active={tab === 'report'} onClick={() => setTab('report')} count={meta ? meta.reportsToFill : undefined} className="shrink-0">Report to fill</FilterChip>
          )}
          {(meta?.canApprove || meta?.toApprove > 0 || tab === 'to_approve') && (
            <FilterChip active={tab === 'to_approve'} onClick={() => setTab('to_approve')} count={meta ? meta.toApprove : undefined} className="shrink-0">To sign off</FilterChip>
          )}
          <FilterChip active={tab === 'closed'} onClick={() => setTab('closed')} className="shrink-0">Cancelled</FilterChip>
        </div>
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search batches" className="h-11 pl-9 sm:h-10" placeholder="Batch number or recipe" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
      ) : error ? (
        <LoadError what="the batches" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <Card>
          {search.trim() ? (
            <EmptyState icon={Search} title="No matching batches" description="Try a different batch number or recipe.">
              <Button variant="outline" onClick={() => { setSearch(''); setPage(1); }}>Clear search</Button>
            </EmptyState>
          ) : tab === 'report' ? (
            <EmptyState icon={Check} title="Every posted batch has its report" description="A batch shows here once it is posted, until production fills its batch report." />
          ) : tab === 'to_approve' ? (
            <EmptyState icon={Check} title="Every posted batch is signed off" description="A batch the floor posts shows here until the production head has checked its form." />
          ) : (
            <EmptyState icon={CookingPot} title={tab === 'draft' ? 'No batch is being made right now' : tab === 'requested' ? 'No batch is waiting for the RM store' : 'No batches here yet'}
              description={meta?.canMake ? 'A batch is started from the day’s plan on the Production screen. It gets its batch number straight away.' : 'Batches started by the production desk show here.'}>
              {meta?.canMake && <Button asChild><Link to="/plant/production"><CookingPot className="h-4 w-4" /> Today&rsquo;s production</Link></Button>}
            </EmptyState>
          )}
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y">
              {rows.map((b) => (
                <li key={b._id}>
                  <Link to={`/plant/batches/${b._id}`} className="group flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{b.number}</span>
                        {b.status === 'draft' && isAhead(b.date) ? <Chip tone="info" icon={PackageCheck}>Material ready</Chip> : <PaperStatus kind="batch" status={b.status} />}
                        {b.status === 'posted' && <YieldChip pct={b.yieldPct} expected={b.expectedYieldPct} />}
                        {b.approval === 'pending' && <Chip tone="warn" icon={Clock}>To sign off</Chip>}
                        {b.reportDone === false && <Chip tone="warn" icon={Clock}>Batch report to fill</Chip>}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {b.bomName} · {formatDate(b.date)}{shiftLine(b) ? ` · ${shiftLine(b)}` : ''} · {fmtQty(b.plannedKg, 'kg')}
                        {b.outputs.length > 0 ? ` · ${b.outputs.map((o) => (o.loose ? `${fmtQty(o.goodQty, o.unit)} of ${o.name}` : `${fmtQty(o.goodQty)} × ${o.name}`)).join(', ')}` : ''}
                      </p>
                    </div>
                    {b.costPerKg !== undefined && b.status === 'posted' && (
                      <p className="hidden shrink-0 text-right text-sm tabular-nums sm:block">
                        <span className="font-semibold">{fmtMoney(b.costPerKg, { paise: true })}</span><span className="text-muted-foreground">/kg</span>
                        <span className="block text-xs text-muted-foreground">{fmtMoney(b.totalCost)} in all</span>
                      </p>
                    )}
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination meta={meta} onPageChange={setPage} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One batch
// ---------------------------------------------------------------------------

/** Good kg against the planned batch, with the recipe's expected mark. */
function YieldBar({ goodKg, plannedKg, expected, final = false }) {
  const pct = plannedKg > 0 ? Math.round((goodKg / plannedKg) * 1000) / 10 : 0;
  const tone = yieldTone(pct, expected);
  const fill = { good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500' }[tone];
  const gap = Math.round((pct - expected) * 10) / 10;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-2xl font-bold tabular-nums">{goodKg > 0 || final ? `${fmtQty(pct)}%` : '—'}</p>
        <p className="text-right text-xs text-muted-foreground">
          <span className="font-medium tabular-nums text-foreground">{fmtQty(goodKg, 'kg')}</span> good of <span className="tabular-nums">{fmtQty(plannedKg, 'kg')}</span>
        </p>
      </div>
      <div className="relative mt-2 h-2.5 rounded-full bg-muted" role="img" aria-label={`Yield ${pct}% against ${expected}% expected`}>
        <div className={cn('h-full rounded-full transition-all', goodKg > 0 ? fill : 'bg-transparent')} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
        <span className="absolute -top-1 h-4 w-0.5 rounded bg-foreground/70" style={{ left: `${Math.min(100, expected)}%` }} aria-hidden="true" />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        The recipe expects {fmtQty(expected)}%
        {goodKg > 0 && (
          <span className={cn('font-medium', tone === 'good' ? 'text-emerald-700 dark:text-emerald-400' : tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-destructive')}>
            {' · '}{gap === 0 ? 'right on it' : gap > 0 ? `${fmtQty(gap)} points over` : `${fmtQty(-gap)} points under`}
          </span>
        )}
      </p>
    </div>
  );
}

const Stat = ({ label, value, sub }) => (
  <div className="rounded-lg border bg-card px-3 py-2.5">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className="mt-0.5 text-lg font-semibold leading-tight tabular-nums">{value}</p>
    {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
  </div>
);

// ---------------------------------------------------------------------------
// The batch report — filled once the batch is posted
// ---------------------------------------------------------------------------

const BLANK_CYCLE = { retort: '', cycleNo: '', item: '', start: '', end: '', pouches: '' };
const timeOk = (t) => !t || /^\d{1,2}:\d{2}$/.test(t);

/** The report as the form holds it; a new one starts from the retort picked on the batch. */
function reportForm(doc) {
  const r = doc.report || {};
  const single = doc.outputs.length === 1 ? String(doc.outputs[0].item?._id || doc.outputs[0].item) : '';
  let key = 0;
  const cycles = (r.cycles || []).map((c) => ({
    key: ++key, retort: c.retort || '', cycleNo: c.cycleNo || '', item: c.item ? String(c.item._id || c.item) : single,
    start: c.start || '', end: c.end || '', pouches: c.pouches ?? '',
  }));
  if (!cycles.length) cycles.push({ ...BLANK_CYCLE, key: ++key, retort: doc.retort || '', cycleNo: doc.retortCycle || '', item: single });
  return {
    machine: r.machine || '', kettleKg: r.kettleKg ?? '', machineStart: r.machineStart || '', machineEnd: r.machineEnd || '', runTime: r.runTime || '', machineOperator: r.machineOperator || '',
    kettleOperator: r.kettleOperator || '', lot: r.lot || '', note: r.note || '', cycles,
  };
}

/**
 * The batch report (user, 2026-12-15: "once the batch finishes they should be
 * shown the batch report to fill"). Opens to be filled as soon as the batch is
 * posted; it feeds that day's Daily Production Report — its line for this
 * batch and the retort cycles. A record only: nothing here moves stock.
 */
function BatchReportCard({ doc, meta, onSaved }) {
  const canFill = Boolean(meta?.canMake);
  const filled = Boolean(doc.report?.at);
  const [editing, setEditing] = useState(!filled && canFill);
  const [form, setForm] = useState(() => reportForm(doc));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setForm(reportForm(doc)); setEditing(!doc.report?.at && canFill); }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const outs = doc.outputs.filter((o) => o.item);
  // Material kept loose is not filled: no pouches and no retort cycles to write.
  const fills = outs.some((o) => !o.loose);
  const retorts = meta?.retorts || [];
  const hints = meta?.hints || {};
  const day = new Date(doc.date).toISOString().slice(0, 10);
  // What went into good and QC pouches — the sheet's "total" — and the loss against the kettle.
  const pouchKg = r3(outs.reduce((s, o) => s + ((o.goodQty + o.sampleQty) * (o.packGrams || o.item.packGrams || 0)) / 1000, 0));
  const kettle = num(form.kettleKg);
  const loss = kettle > 0 ? r3(kettle - pouchKg) : null;
  const lossPct = kettle > 0 ? Math.round(((kettle - pouchKg) / kettle) * 1000) / 10 : null;
  const sizeName = (id) => outs.find((o) => String(o.item._id) === String(id))?.item.name || '';

  // Worked out from the two times; a report filled before they were asked for keeps the hours typed then.
  const ran = runTime(form.machineStart, form.machineEnd) || (form.machineStart || form.machineEnd ? '' : form.runTime);

  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErrors((er) => ({ ...er, [k]: undefined })); };
  const setCycle = (key, patch) => { setForm((f) => ({ ...f, cycles: f.cycles.map((c) => (c.key === key ? { ...c, ...patch } : c)) })); setErrors((er) => ({ ...er, cycles: undefined })); };
  const addCycle = () => setForm((f) => {
    const last = f.cycles[f.cycles.length - 1];
    const n = parseInt(last?.cycleNo, 10);
    return { ...f, cycles: [...f.cycles, { ...BLANK_CYCLE, key: Date.now(), retort: last?.retort || doc.retort || '', cycleNo: n > 0 ? String(n + 1) : '', item: outs.length === 1 ? String(outs[0].item._id) : '' }] };
  });

  const save = async () => {
    const found = {};
    if (!(num(form.kettleKg) > 0)) found.kettleKg = 'Enter the kettle output in kg';
    if (!timeOk(form.machineStart)) found.machineStart = 'Time is hh:mm';
    else if (form.machineEnd && !form.machineStart) found.machineStart = 'Enter the start time too';
    if (!timeOk(form.machineEnd)) found.machineEnd = 'Time is hh:mm';
    else if (form.machineStart && !form.machineEnd) found.machineEnd = 'Enter the end time too';
    else if (form.machineStart && form.machineStart === form.machineEnd) found.machineEnd = 'Same as the start time';
    if (form.cycles.some((c) => !timeOk(c.start) || !timeOk(c.end))) found.cycles = 'Cycle times are hh:mm';
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(`report-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const res = await api.put(`/pms/batches/${doc._id}/report`, {
        machine: form.machine.trim(), kettleKg: num(form.kettleKg), machineStart: form.machineStart, machineEnd: form.machineEnd, runTime: ran, machineOperator: form.machineOperator.trim(),
        kettleOperator: form.kettleOperator.trim(), lot: form.lot.trim(), note: form.note.trim(),
        cycles: (fills ? form.cycles : []).map((c) => ({ retort: c.retort, cycleNo: c.cycleNo.trim(), item: c.item || null, start: c.start, end: c.end, pouches: c.pouches === '' ? undefined : num(c.pouches) })),
      });
      toast.success(res.data.message);
      onSaved();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const r = doc.report || {};
  return (
    <Card id="batch-report" className={cn('scroll-mt-20', !filled && 'border-amber-300 dark:border-amber-800')}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex flex-wrap items-center gap-2">
              Batch report
              {filled ? <Chip tone="good" icon={Check}>Filled</Chip> : <Chip tone="warn" icon={Clock}>To fill</Chip>}
            </CardTitle>
            <CardDescription>
              {filled
                ? <>Filled by {r.by?.name || 'someone'} on {fmtPaperDate(r.at)}. It is on the <Link to={`/plant/day-report/${day}`} className="font-medium text-primary hover:underline">Daily Production Report of {formatDate(doc.date)}</Link>.</>
                : 'The batch is posted — now write what the floor saw. It goes onto the Daily Production Report for this day.'}
            </CardDescription>
          </div>
          {filled && canFill && !editing && <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => setEditing(true)}>Change</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {editing ? (
          <>
            <datalist id="report-machines">{(hints.machines || []).map((m) => <option key={m} value={m} />)}</datalist>
            <datalist id="report-operators">{(hints.operators || []).map((m) => <option key={m} value={m} />)}</datalist>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Kettle output" htmlFor="report-kettleKg" required error={errors.kettleKg} hint="Weighed before filling">
                <NumberField id="report-kettleKg" unit="kg" value={form.kettleKg} onChange={set('kettleKg')} aria-invalid={Boolean(errors.kettleKg)} />
              </Field>
              <Field label="Filling machine" htmlFor="report-machine">
                <Input id="report-machine" list="report-machines" className="h-10" value={form.machine} maxLength={120} autoComplete="off" onChange={set('machine')} />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Machine start" htmlFor="report-machineStart" error={errors.machineStart}>
                  <Input id="report-machineStart" type="time" className="h-10 px-2" value={form.machineStart} onChange={set('machineStart')} aria-invalid={Boolean(errors.machineStart)} />
                </Field>
                <Field label="Machine end" htmlFor="report-machineEnd" error={errors.machineEnd} hint={ran ? `Ran ${ran} hours` : undefined}>
                  <Input id="report-machineEnd" type="time" className="h-10 px-2" value={form.machineEnd} onChange={set('machineEnd')} aria-invalid={Boolean(errors.machineEnd)} />
                </Field>
              </div>
              <Field label="Machine operator" htmlFor="report-machineOperator">
                <Input id="report-machineOperator" list="report-operators" className="h-10" value={form.machineOperator} maxLength={120} autoComplete="off" onChange={set('machineOperator')} />
              </Field>
              <Field label="Kettle operator" htmlFor="report-kettleOperator">
                <Input id="report-kettleOperator" list="report-operators" className="h-10" value={form.kettleOperator} maxLength={120} autoComplete="off" onChange={set('kettleOperator')} />
              </Field>
              <Field label="Lot" htmlFor="report-lot">
                <Input id="report-lot" className="h-10" value={form.lot} maxLength={40} autoComplete="off" onChange={set('lot')} />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Stat label={fills ? 'In good + QC pouches' : 'Put into the store'} value={fmtQty(pouchKg, 'kg')} />
              <Stat label={fills ? 'Loss (kettle − pouches)' : 'Loss'} value={loss === null ? '—' : fmtQty(loss, 'kg')} />
              <Stat label="Loss %" value={lossPct === null ? '—' : `${fmtQty(lossPct)}%`} />
            </div>

            {fills && <div>
              <p className="mb-2 text-sm font-medium">Retort cycles</p>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[40rem] text-sm">
                  <thead className="bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <tr>
                      <th className="px-2 py-2 text-left">Retort</th>
                      <th className="px-2 py-2 text-left">Cycle no.</th>
                      {outs.length > 1 && <th className="px-2 py-2 text-left">Pouch size</th>}
                      <th className="px-2 py-2 text-left">Start</th>
                      <th className="px-2 py-2 text-left">End</th>
                      <th className="px-2 py-2 text-right">Pouches</th>
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {form.cycles.map((c) => (
                      <tr key={c.key}>
                        <td className="px-2 py-1.5">
                          {retorts.length > 0 ? (
                            <Select value={c.retort} onValueChange={(v) => setCycle(c.key, { retort: v })}>
                              <SelectTrigger aria-label="Retort" className="h-9 w-32"><SelectValue placeholder="Choose" /></SelectTrigger>
                              <SelectContent>{[...new Set([...retorts, ...(c.retort ? [c.retort] : [])])].map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                            </Select>
                          ) : (
                            <Input aria-label="Retort" className="h-9 w-32" value={c.retort} maxLength={40} onChange={(e) => setCycle(c.key, { retort: e.target.value })} />
                          )}
                        </td>
                        <td className="px-2 py-1.5"><Input aria-label="Cycle no." className="h-9 w-20" value={c.cycleNo} maxLength={20} onChange={(e) => setCycle(c.key, { cycleNo: e.target.value })} /></td>
                        {outs.length > 1 && (
                          <td className="px-2 py-1.5">
                            <Select value={c.item} onValueChange={(v) => setCycle(c.key, { item: v })}>
                              <SelectTrigger aria-label="Pouch size" className="h-9 w-44"><SelectValue placeholder="Choose" /></SelectTrigger>
                              <SelectContent>{outs.map((o) => <SelectItem key={o.item._id} value={String(o.item._id)}>{o.item.name}</SelectItem>)}</SelectContent>
                            </Select>
                          </td>
                        )}
                        <td className="px-2 py-1.5"><Input aria-label="Cycle start" type="time" className="h-9 w-28" value={c.start} onChange={(e) => setCycle(c.key, { start: e.target.value })} /></td>
                        <td className="px-2 py-1.5"><Input aria-label="Cycle end" type="time" className="h-9 w-28" value={c.end} onChange={(e) => setCycle(c.key, { end: e.target.value })} /></td>
                        <td className="px-2 py-1.5"><NumberField aria-label="Pouches in this cycle" step="1" className="h-9 sm:h-9" value={c.pouches} onChange={(e) => setCycle(c.key, { pouches: e.target.value })} /></td>
                        <td className="px-1 py-1.5">
                          <Button type="button" variant="ghost" className="h-9 w-9 px-0 text-muted-foreground hover:text-destructive" aria-label="Remove this cycle" onClick={() => setForm((f) => ({ ...f, cycles: f.cycles.filter((x) => x.key !== c.key) }))}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {errors.cycles && <p className="mt-1.5 text-xs text-destructive" role="alert">{errors.cycles}</p>}
              <Button type="button" variant="outline" size="sm" className="mt-2 h-10" onClick={addCycle}><Plus className="h-4 w-4" /> Add a cycle</Button>
            </div>}

            <Field label="Note" htmlFor="report-note" hint="Optional — anything the floor wants on record.">
              <Input id="report-note" className="h-10" value={form.note} maxLength={600} autoComplete="off" onChange={set('note')} />
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              {filled && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setForm(reportForm(doc)); setEditing(false); setErrors({}); }}>Cancel</Button>}
              <Button type="button" disabled={busy} onClick={save}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Save batch report</Button>
            </div>
          </>
        ) : filled ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Kettle output" value={fmtQty(r.kettleKg, 'kg')} sub={r.kettleKg > 0 ? `Loss ${fmtQty(r3(r.kettleKg - pouchKg), 'kg')} (${fmtQty(Math.round(((r.kettleKg - pouchKg) / r.kettleKg) * 1000) / 10)}%)` : undefined} />
              <Stat label="Filling machine" value={r.machine || '—'} sub={[r.machineStart && r.machineEnd && `${r.machineStart} to ${r.machineEnd}`, r.runTime && `ran ${r.runTime}`].filter(Boolean).join(' · ') || undefined} />
              <Stat label="Machine operator" value={r.machineOperator || '—'} />
              <Stat label="Kettle operator" value={r.kettleOperator || '—'} sub={r.lot ? `Lot ${r.lot}` : undefined} />
            </div>
            {r.cycles?.length > 0 && (
              <ul className="divide-y rounded-lg border text-sm">
                {r.cycles.map((c, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span><span className="font-medium">{c.retort || 'Retort'}</span>{c.cycleNo ? ` · cycle ${c.cycleNo}` : ''}{outs.length > 1 && c.item ? ` · ${sizeName(c.item._id || c.item)}` : ''}</span>
                    <span className="tabular-nums text-muted-foreground">{c.start || '—'} to {c.end || '—'}{c.pouches !== null && c.pouches !== undefined ? ` · ${fmtQty(c.pouches)} pouches` : ''}</span>
                  </li>
                ))}
              </ul>
            )}
            {r.note && <p className="text-sm"><span className="text-muted-foreground">Note: </span>{r.note}</p>}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Production fills this in once the batch is posted.</p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The production form. While the batch is being made it is a working sheet:
 * the recipe's quantities are filled in, the floor corrects what was really
 * used, counts the pouches, and sees the yield as it types. Posting moves the
 * stock and locks the form.
 */
export function BatchForm() {
  const { id } = useParams();
  const { user } = useAuth();
  const [doc, setDoc] = useState(null);
  const [meta, setMeta] = useState(null);
  const [date, setDate] = useState('');
  const [kg, setKg] = useState('');
  const [note, setNote] = useState('');
  const [shift, setShift] = useState('');
  const [line, setLine] = useState('');
  // The retort its pouches go into and the cycle number: picked here, while
  // the batch is being made, not when it is started (user, 2026-12-19).
  const [retort, setRetort] = useState('');
  const [cycle, setCycle] = useState('');
  const [uses, setUses] = useState([]);
  const [outs, setOuts] = useState([]);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState('');
  const keys = useRef(0);
  const newKey = () => `u${++keys.current}`;

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    try {
      const res = await api.get(`/pms/batches/${id}`);
      const d = res.data.data;
      setDoc(d);
      setMeta(res.data.meta);
      setDate(dayInput(d.date));
      setKg(String(d.plannedKg));
      setNote(d.note || '');
      setShift(d.shift || '');
      setLine(d.line || '');
      const { retorts: known = [], nextCycle = '' } = res.data.meta || {};
      setRetort(d.retort || (known.length === 1 ? known[0] : ''));
      // The day's next cycle, until this form is saved with its own.
      setCycle(d.retortCycle || (d.retort ? '' : nextCycle));
      setUses(d.uses.filter((u) => u.item).map((u) => ({
        key: newKey(), item: u.item, qty: u.qty === 0 && u.plannedQty === 0 ? '' : String(u.qty),
        // The recipe's quantity for one kg of batch, so a changed batch size rescales it.
        perKg: d.plannedKg > 0 ? u.plannedQty / d.plannedKg : 0, recipe: u.plannedQty > 0,
      })));
      setOuts(d.outputs.filter((o) => o.item).map((o) => {
        const filled = o.goodQty + o.rejectedQty + o.sampleQty;
        return {
          id: o.item._id, item: o.item, loose: Boolean(o.loose), pouch: o.pouchItem, packGrams: o.packGrams || o.item.packGrams,
          good: o.goodQty ? String(o.goodQty) : '', rejected: o.rejectedQty ? String(o.rejectedQty) : '', reason: o.rejectReason || '',
          sample: o.sampleQty ? String(o.sampleQty) : '',
          // Blank means "one empty pouch per pouch filled".
          pouchQty: o.pouchQty && o.pouchQty !== filled ? String(o.pouchQty) : '',
          // The SKU's finished-batch QC parameters (or the one default check),
          // with what was ticked kept. Every one must be ticked to post.
          checks: qcChecksFor(o.item).map((label) => ({ label, ok: Boolean((o.checks || []).find((c) => c.label === label)?.ok) })),
        };
      }));
      setErrors({});
    } catch (err) {
      setRecordError(apiError(err));
    }
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  // Opened at #batch-report (from "Batch reports to fill"): go straight to it.
  const jumped = useRef(false);
  useEffect(() => {
    if (!doc || jumped.current || window.location.hash !== '#batch-report') return;
    jumped.current = true;
    requestAnimationFrame(() => document.getElementById('batch-report')?.scrollIntoView({ block: 'start' }));
  }, [doc]);

  const live = useMemo(() => {
    const kgOf = (pick) => r3(outs.reduce((s, o) => s + (num(pick(o)) * (o.packGrams || 0)) / 1000, 0));
    return { goodKg: kgOf((o) => o.good), filledKg: kgOf((o) => num(o.good) + num(o.rejected) + num(o.sample)) };
  }, [outs]);

  if (recordError) return <RecordError to="/plant/batches" label="All batches" error={recordError} onRetry={load} />;
  if (!doc) return <div className="mx-auto max-w-3xl space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-32 w-full" /><Skeleton className="h-72 w-full" /></div>;

  const draft = doc.status === 'draft';
  // Started, and waiting for the RM store to give its material: nothing can be filled in yet.
  const requested = doc.status === 'requested';
  // Its material was asked for a day ahead: it is filled in and finished on its own day.
  const ahead = (draft || requested) && isAhead(doc.date);
  const editable = draft && !ahead && meta?.canMake;
  const showCost = Boolean(meta?.showCost);
  const expected = doc.totals?.expectedYieldPct ?? 100 - (doc.expectedWastagePct || 0);
  // Pouches of another product are opened whole.
  const planned = (u) => (u.item?.type === 'sfg' ? Math.ceil(r3(u.perKg * num(kg))) : r3(u.perKg * num(kg)));
  const fills = outs.some((o) => !o.loose);
  const keepsLoose = outs.some((o) => o.loose);
  // What the batch can still draw: the floor first (what was taken at the
  // start), then straight from its store. An item added by hand brings its own figure.
  const onFloor = (itemId) => {
    const added = uses.find((u) => u.item?._id === itemId && u.item.stock !== undefined);
    return added ? added.item.stock : r3((doc.onFloor?.[itemId] || 0) + (doc.inStore?.[itemId] || 0));
  };
  const filledOf = (o) => num(o.good) + num(o.rejected) + num(o.sample);

  const setUse = (key, patch) => { setUses((us) => us.map((u) => (u.key === key ? { ...u, ...patch } : u))); setErrors((er) => ({ ...er, [key]: undefined, uses: undefined })); };
  const setOut = (oid, patch) => { setOuts((os) => os.map((o) => (o.id === oid ? { ...o, ...patch } : o))); setErrors((er) => ({ ...er, [oid]: undefined, outs: undefined })); };

  const shifts = meta?.shifts || [];
  const lines = meta?.lines || [];
  const retorts = meta?.retorts || [];
  // Material kept loose for other recipes is not filled into pouches, so it goes into no retort.
  const askRetort = fills && (retorts.length > 0 || Boolean(retort));
  const body = () => ({
    date, plannedKg: kg, note: note.trim(), shift, line,
    // A cycle number belongs to a retort: without one picked it is not kept.
    retort: askRetort ? retort : '', retortCycle: askRetort && retort ? cycle.trim() : '',
    uses: uses.filter((u) => u.item).map((u) => ({ item: u.item._id, qty: num(u.qty) })),
    outputs: outs.map((o) => ({ item: o.id, goodQty: num(o.good), rejectedQty: num(o.rejected), rejectReason: o.reason.trim(), sampleQty: num(o.sample), pouchQty: o.pouchQty === '' ? undefined : num(o.pouchQty), checks: o.checks })),
  });

  const focusFirst = (found) => {
    const first = Object.keys(found)[0];
    if (first) requestAnimationFrame(() => { const el = document.getElementById(`batch-${first}`); el?.focus(); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
    return !first;
  };

  const onSave = async () => {
    if (!(num(kg) > 0)) { setErrors({ kg: 'Enter the kilos cooked' }); return focusFirst({ kg: 1 }); }
    setBusy('save');
    try {
      const res = await api.put(`/pms/batches/${id}`, body());
      toast.success(res.data.message);
      await load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
    return undefined;
  };

  /** Everything the server would refuse, said next to the field before the confirm opens. */
  const checkPost = () => {
    const found = {};
    if (!(num(kg) > 0)) found.kg = 'Enter the kilos cooked';
    if (shifts.length && !shift) found.shift = 'Choose the shift that made this batch';
    if (lines.length && !line) found.line = 'Choose the line this batch ran on';
    if (retorts.length && !retort && outs.some((o) => !o.loose && filledOf(o) > 0)) found.retort = 'Choose the retort the pouches went into';
    const used = uses.filter((u) => u.item && num(u.qty) > 0);
    if (used.length === 0) found.uses = 'Enter what was used to make this batch';
    for (const u of used) if (num(u.qty) > onFloor(u.item._id) + 0.0005) found[u.key] = `Only ${fmtQty(onFloor(u.item._id), u.item.unit)} is in stock — get more first, or enter less`;
    if (!outs.some((o) => filledOf(o) > 0)) found.outs = fills ? 'Enter how many pouches were filled' : 'Enter how many kilos came out';
    for (const o of outs) {
      if (num(o.good) > 0 && (o.checks || []).some((c) => !c.ok)) found[o.id] = `Tick every QC check before posting${o.loose ? '' : ' — pouches that did not pass are rejected, not posted as good'}`;
      else if (num(o.rejected) > 0 && !o.reason.trim()) found[o.id] = 'Say why the pouches were rejected';
      else if (o.pouch && o.pouchQty !== '' && num(o.pouchQty) < filledOf(o)) found[o.id] = `${filledOf(o)} pouches were filled, so at least that many empty pouches were used`;
      else if (o.pouch && Math.max(num(o.pouchQty), filledOf(o)) > onFloor(o.pouch._id) + 0.0005) found[o.id] = `Only ${fmtQty(onFloor(o.pouch._id), o.pouch.unit)} of ${o.pouch.name} is in stock`;
    }
    setErrors(found);
    return focusFirst(found);
  };

  const onPost = async () => {
    setBusy('post');
    try {
      const res = await api.post(`/pms/batches/${id}/post`, body());
      toast.success(res.data.message);
      setDialog('');
      await load();
      // Posted: the batch report opens to be filled straight away (user, 2026-12-15).
      requestAnimationFrame(() => {
        const card = document.getElementById('batch-report');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else window.scrollTo({ top: 0 });
        document.getElementById('report-kettleKg')?.focus({ preventScroll: true });
      });
    } catch (err) {
      toast.error(apiError(err));
      setDialog('');
    } finally {
      setBusy('');
    }
  };

  const act = async (path, why) => {
    setBusy(path);
    try {
      const res = await api.post(`/pms/batches/${id}/${path}`, { note: why });
      toast.success(res.data.message);
      setDialog('');
      await load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy('');
    }
  };

  const T = doc.totals || {};
  const usedIds = uses.filter((u) => u.item).map((u) => u.item._id);
  const good = outs.reduce((s, o) => s + (o.loose ? 0 : num(o.good)), 0);
  const looseKg = r3(outs.reduce((s, o) => s + (o.loose ? num(o.good) : 0), 0));
  const rejected = outs.reduce((s, o) => s + num(o.rejected), 0);
  const sample = outs.reduce((s, o) => s + num(o.sample), 0);
  const signOff = doc.status === 'posted' ? doc.approval?.status || '' : '';
  const canSign = signOff === 'pending' && Boolean(meta?.canApprove);
  // Nothing to pack when the batch gave no good pouch.
  const canPack = Boolean(meta?.canMake) && doc.status === 'posted' && doc.outputs.some((o) => !o.loose && o.goodQty > 0);

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink to="/plant/production">Production</BackLink>
      <PageHeader showTitle
        title={<span className="font-mono">{doc.number}</span>}
        description={`${doc.bomName} · recipe version ${doc.bomVersion}${!editable && shiftLine(doc) ? ` · ${shiftLine(doc)}` : ''}${!editable && doc.retort ? ` · ${doc.retort}${doc.retortCycle ? `, cycle ${doc.retortCycle}` : ''}` : ''} · ${requested || (draft && ahead) ? `asked by ${doc.createdBy?.name || 'someone'}` : draft ? `started by ${doc.createdBy?.name || 'someone'}` : doc.postedBy ? `posted by ${doc.postedBy.name} on ${fmtPaperDate(doc.postedAt)}` : `started by ${doc.createdBy?.name || 'someone'}`}`}
      >
        {draft && ahead ? <Chip tone="info" icon={PackageCheck}>Material ready</Chip> : <PaperStatus kind="batch" status={doc.status} />}
        {signOff === 'pending' && <Chip tone="warn" icon={Clock}>To sign off</Chip>}
        {signOff === 'approved' && <Chip tone="good" icon={Check}>Signed off</Chip>}
      </PageHeader>

      <div className="space-y-4">
        {draft && ahead && (
          <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
            <Clock className="h-4 w-4" />
            <AlertDescription>
              This batch is for {formatDate(doc.date)}. Its material is ready in the <Link to="/plant/floor" className="font-medium underline underline-offset-2">Day Store</Link>. It can be filled in and finished on that day.
            </AlertDescription>
          </Alert>
        )}
        {requested && (
          <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
            <Hourglass className="h-4 w-4" />
            <AlertDescription>
              Waiting for the RM store to give the material{doc.startIndent?.number ? ` (${doc.startIndent.number})` : ''}. {ahead ? `The batch is for ${formatDate(doc.date)} and can be filled in on that day.` : 'This batch can be filled in only after the store gives it.'}
              {hasDesk(user, 'stores') && (
                <> <Link to="/plant/material-requests" className="font-medium underline underline-offset-2">Give it from Material for Production</Link>.</>
              )}
            </AlertDescription>
          </Alert>
        )}
        {signOff === 'pending' && (
          <Alert>
            <AlertDescription>
              {canSign
                ? 'This form is waiting for your sign-off. Check what was used, the pouches counted and the reasons for any rejects.'
                : 'Posted, and waiting for the production head to sign it off. What it made is already in the store.'}
            </AlertDescription>
          </Alert>
        )}
        {signOff === 'approved' && doc.approval.by && (
          <p className="text-sm text-muted-foreground">
            Signed off by <span className="font-medium text-foreground">{doc.approval.by.name}</span> on {fmtPaperDate(doc.approval.at)}
            {doc.approval.note ? <> — {doc.approval.note}</> : null}
          </p>
        )}
        {(doc.status === 'cancelled' || doc.status === 'reversed') && (
          <Alert variant="destructive">
            <AlertDescription>
              {doc.status === 'cancelled' ? 'This batch was started and not made' : 'This batch was reversed — its stock moves were taken back'} by {doc.closedBy?.name || 'someone'} on {fmtPaperDate(doc.closedAt)}
              {doc.closeNote ? ` — ${doc.closeNote}` : ''}. Its number is not used again.
            </AlertDescription>
          </Alert>
        )}

        {/* ---- posted: the result first ---- */}
        {!draft && !requested && doc.status !== 'cancelled' && (
          <Card>
            <CardContent className="space-y-4 p-4 sm:p-6">
              <YieldBar goodKg={T.goodKg || 0} plannedKg={doc.plannedKg} expected={expected} final />
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {keepsLoose && <Stat label="Kept loose" value={fmtQty(doc.outputs.reduce((s, o) => s + (o.loose ? o.goodQty : 0), 0), 'kg')} sub="in the RM store" />}
                {fills && <Stat label="Good pouches" value={fmtQty(doc.outputs.reduce((s, o) => s + (o.loose ? 0 : o.goodQty), 0))} sub={keepsLoose ? undefined : fmtQty(T.goodKg, 'kg')} />}
                {fills && <Stat label="Rejected" value={fmtQty(doc.outputs.reduce((s, o) => s + o.rejectedQty, 0))} sub={fmtQty(T.rejectedKg, 'kg')} />}
                {fills && <Stat label="QC samples" value={fmtQty(doc.outputs.reduce((s, o) => s + o.sampleQty, 0))} sub={fmtQty(T.sampleKg, 'kg')} />}
                {showCost ? <Stat label="Cost per good kg" value={T.goodKg > 0 ? fmtMoney(T.costPerKg, { paise: true }) : '—'} sub={`${fmtMoney(T.totalCost)} in all`} /> : <Stat label="Production day" value={formatDate(doc.date)} sub={`${fmtQty(doc.plannedKg, 'kg')} cooked`} />}
              </div>
            </CardContent>
          </Card>
        )}

        {/* ---- posted: the batch report, which feeds the Daily Production Report ---- */}
        {doc.status === 'posted' && <BatchReportCard doc={doc} meta={meta} onSaved={load} />}

        {/* ---- the batch ---- */}
        {editable && (
          <Card>
            <CardContent className="grid grid-cols-2 gap-3 p-4 sm:gap-4 sm:p-6">
              <Field label="Production day" htmlFor="batch-date">
                <Input id="batch-date" type="date" className="h-11 sm:h-10" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
              </Field>
              <Field label="Kilos cooked" htmlFor="batch-kg" error={errors.kg} hint="Changing it changes the recipe quantities with it.">
                <NumberField id="batch-kg" unit="kg" value={kg} onChange={(e) => { setKg(e.target.value); setErrors((er) => ({ ...er, kg: undefined })); }} aria-invalid={Boolean(errors.kg)} />
              </Field>
              {(shifts.length > 0 || shift) && (
                <Field label="Shift" htmlFor="batch-shift" error={errors.shift} className="col-span-2 sm:col-span-1">
                  <div id="batch-shift" tabIndex={-1} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Choice id="batch-shift-pick" label="Shift" options={shifts} value={shift} onChange={(v) => { setShift(v); setErrors((er) => ({ ...er, shift: undefined })); }} />
                  </div>
                </Field>
              )}
              {(lines.length > 0 || line) && (
                <Field label="Line" htmlFor="batch-line" error={errors.line} className="col-span-2 sm:col-span-1">
                  <div id="batch-line" tabIndex={-1} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Choice id="batch-line-pick" label="Line" options={lines} value={line} onChange={(v) => { setLine(v); setErrors((er) => ({ ...er, line: undefined })); }} />
                  </div>
                </Field>
              )}
              {askRetort && (
                <>
                  <Field label="Retort" htmlFor="batch-retort" error={errors.retort} className="col-span-2 sm:col-span-1">
                    <div id="batch-retort" tabIndex={-1} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <Choice id="batch-retort-pick" label="Retort" options={retorts} value={retort} onChange={(v) => { setRetort(v); setErrors((er) => ({ ...er, retort: undefined })); }} />
                    </div>
                  </Field>
                  <Field label="Retort cycle no." htmlFor="batch-cycle" hint="Counted from 1 each day" className="col-span-2 sm:col-span-1">
                    <Input id="batch-cycle" className="h-11 sm:h-10" value={cycle} maxLength={20} autoComplete="off" onChange={(e) => setCycle(e.target.value)} />
                  </Field>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {/* ---- what was used ---- */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <CardTitle>{requested ? 'Material asked for' : ahead ? 'Material kept ready' : 'What was used'}</CardTitle>
                <CardDescription>{editable ? 'The recipe quantities are filled in. Change only what was really different.' : requested ? 'What production asked the RM store for to start this batch.' : ahead ? 'What the batch will use. It is in the Day Store.' : 'Taken from the Day Store, oldest batch first.'}</CardDescription>
              </div>
              {editable && (
                <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => setUses((us) => us.map((u) => (u.recipe ? { ...u, qty: String(planned(u)) } : u)))}>
                  Reset to recipe
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className={editable ? undefined : 'p-0'}>
            {editable ? (
              <>
                <ul className="space-y-2">
                  {uses.map((u) => {
                    const diff = u.item && u.recipe ? r3(num(u.qty) - planned(u)) : 0;
                    const short = u.item && num(u.qty) > onFloor(u.item._id) + 0.0005;
                    return (
                      <li key={u.key} className="rounded-lg border p-3">
                        <div className={cn('grid gap-2 sm:items-center', u.recipe ? 'grid-cols-[minmax(0,1fr)_132px] sm:grid-cols-[minmax(0,1fr)_170px]' : 'sm:grid-cols-[minmax(0,1fr)_170px_44px]')}>
                          {u.recipe ? (
                            <div className="min-w-0">
                              <p className="font-medium leading-snug">{u.item.name}</p>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                Recipe <span className="tabular-nums">{fmtQty(planned(u), u.item.unit)}</span> · {u.item.type === 'sfg' ? 'in the SFG store' : 'in stock'} <span className={cn('tabular-nums', short && 'font-medium text-amber-700 dark:text-amber-400')}>{fmtQty(onFloor(u.item._id), u.item.unit)}</span>
                              </p>
                            </div>
                          ) : (
                            <div className="min-w-0">
                              <label htmlFor={`batch-item-${u.key}`} className="mb-1 block text-xs text-muted-foreground">Other material used</label>
                              <ItemPicker id={`batch-item-${u.key}`} types={['rm', 'pm', 'sfg']} stockAt="batch" value={u.item} exclude={usedIds}
                                onChange={(item) => setUse(u.key, { item })} placeholder="Search material, or pouches of another product…" />
                            </div>
                          )}
                          <div>
                            <label htmlFor={`batch-${u.key}`} className="sr-only">{u.item ? `${u.item.name} used` : 'Quantity used'}</label>
                            <NumberField id={`batch-${u.key}`} unit={u.item?.unit} value={u.qty} disabled={!u.item} placeholder="0"
                              onChange={(e) => setUse(u.key, { qty: e.target.value })} aria-invalid={Boolean(errors[u.key])} />
                          </div>
                          {!u.recipe && (
                            <div className="flex justify-end">
                              <Button type="button" variant="ghost" className="h-10 w-10 shrink-0 px-0 text-muted-foreground hover:text-destructive" aria-label="Remove this line" onClick={() => setUses((us) => us.filter((x) => x.key !== u.key))}>
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </div>
                        {errors[u.key] ? (
                          <p className="mt-1.5 text-xs text-destructive" role="alert">{errors[u.key]}</p>
                        ) : short ? (
                          <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400"><TriangleAlert className="h-3.5 w-3.5 shrink-0" /> More than is in stock — {fmtQty(r3(num(u.qty) - onFloor(u.item._id)), u.item.unit)} short. Get more first, or enter less.</p>
                        ) : diff !== 0 && u.qty !== '' ? (
                          <p className="mt-1.5 text-xs text-muted-foreground">{diff > 0 ? `${fmtQty(diff, u.item.unit)} more than` : `${fmtQty(-diff, u.item.unit)} less than`} the recipe</p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {errors.uses && <p id="batch-uses" tabIndex={-1} className="mt-3 text-xs text-destructive" role="alert">{errors.uses}</p>}
                <Button type="button" variant="outline" className="mt-3 h-11 w-full sm:h-10 sm:w-auto" onClick={() => setUses((us) => [...us, { key: newKey(), item: null, qty: '', perKg: 0, recipe: false }])}>
                  <Plus className="h-4 w-4" /> Something else was used
                </Button>
              </>
            ) : (
              <ul className="divide-y border-t">
                {doc.uses.filter((u) => u.item && (u.qty > 0 || u.plannedQty > 0)).map((u) => (
                  <li key={u._id} className="px-4 py-3 sm:px-6">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium leading-snug">{u.item.name}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {u.plannedQty > 0 ? `Recipe ${fmtQty(u.plannedQty, u.item.unit)}` : 'Not in the recipe'}
                          {u.plannedQty > 0 && r3(u.qty - u.plannedQty) !== 0 ? ` · ${u.qty > u.plannedQty ? '+' : '−'}${fmtQty(Math.abs(r3(u.qty - u.plannedQty)), u.item.unit)}` : ''}
                        </p>
                      </div>
                      <p className="shrink-0 text-right font-semibold tabular-nums">
                        {fmtQty(u.qty, u.item.unit)}
                        {u.value !== undefined && doc.status !== 'draft' && <span className="block text-xs font-normal text-muted-foreground">{fmtMoney(u.value)}</span>}
                      </p>
                    </div>
                    <Picks picks={u.picks} unit={u.item.unit} lead="Batch" className="mt-1.5" />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* ---- pouches ---- */}
        {!requested && <Card>
          <CardHeader className="pb-3">
            <CardTitle>{fills ? 'Pouches filled' : 'What came out'}</CardTitle>
            <CardDescription>
              {!fills
                ? (editable ? 'Weigh what came out. It is kept loose in the RM store, in kilos, for the recipes that use it.' : `Batch ${doc.number} in the RM store, for other recipes`)
                : editable ? 'Count each pouch size. Good pouches go into the SFG store under this batch number.'
                  : doc.status === 'posted' && !(T.goodKg > 0) ? 'No good pouch came out of this batch, so nothing went into the SFG store.' : `Batch ${doc.number} in the SFG store`}
            </CardDescription>
          </CardHeader>
          <CardContent className={editable ? 'space-y-3' : 'p-0'}>
            {editable ? (
              <>
                {outs.map((o) => {
                  const filled = filledOf(o);
                  return (
                    <div key={o.id} className="rounded-lg border p-3">
                      <p className="font-medium leading-snug">{o.item.name} <span className="text-xs font-normal text-muted-foreground">· {o.loose ? 'kept loose' : `${fmtQty(o.packGrams, 'g')} each`}</span></p>
                      {o.loose ? (
                        <Field label="Kilos made" htmlFor={`batch-good-${o.id}`} className="mt-2 max-w-48">
                          <NumberField id={`batch-good-${o.id}`} unit={o.item.unit} value={o.good} placeholder="0" onChange={(e) => setOut(o.id, { good: e.target.value })} />
                        </Field>
                      ) : <div className="mt-2 grid grid-cols-3 gap-2">
                        <Field label="Good" htmlFor={`batch-good-${o.id}`}>
                          <NumberField id={`batch-good-${o.id}`} step="1" value={o.good} placeholder="0" onChange={(e) => setOut(o.id, { good: e.target.value })} />
                        </Field>
                        <Field label="Rejected" htmlFor={`batch-rej-${o.id}`}>
                          <NumberField id={`batch-rej-${o.id}`} step="1" value={o.rejected} placeholder="0" onChange={(e) => setOut(o.id, { rejected: e.target.value })} />
                        </Field>
                        <Field label="QC samples" htmlFor={`batch-smp-${o.id}`}>
                          <NumberField id={`batch-smp-${o.id}`} step="1" value={o.sample} placeholder="0" onChange={(e) => setOut(o.id, { sample: e.target.value })} />
                        </Field>
                      </div>}
                      {o.checks?.length > 0 && (
                        <fieldset className="mt-3 rounded-md bg-muted/50 p-3">
                          <legend className="sr-only">QC checks for {o.item.name}</legend>
                          <p className="mb-2 text-xs font-medium text-muted-foreground">QC checks — must all be ticked before {o.loose ? 'it' : 'the good pouches'} can be posted</p>
                          <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                            {o.checks.map((c, ci) => (
                              <label key={c.label} className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm">
                                <Checkbox className="h-5 w-5" checked={c.ok} onCheckedChange={(v) => setOut(o.id, { checks: o.checks.map((x, xi) => (xi === ci ? { ...x, ok: Boolean(v) } : x)) })} />
                                {c.label}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      )}
                      {num(o.rejected) > 0 && (
                        <Field label="Why rejected" htmlFor={`batch-${o.id}`} required className="mt-3">
                          <Input id={`batch-${o.id}`} className="h-11 sm:h-10" value={o.reason} maxLength={200} autoComplete="off" onChange={(e) => setOut(o.id, { reason: e.target.value })} aria-invalid={Boolean(errors[o.id]) && !o.reason.trim()} />
                          <ReasonChips options={REJECT_REASONS_POUCH} value={o.reason} onPick={(r) => setOut(o.id, { reason: r })} />
                        </Field>
                      )}
                      {o.pouch && (
                        <Field
                          label={`Empty pouches used: ${o.pouch.name}`} htmlFor={`batch-pouch-${o.id}`} className="mt-3 sm:max-w-md"
                          hint={`Blank = one per pouch filled (${fmtQty(filled)}). Enter more if some were spoiled on the machine. In stock: ${fmtQty(onFloor(o.pouch._id), o.pouch.unit)}.`}
                        >
                          <NumberField id={`batch-pouch-${o.id}`} step="1" unit={o.pouch.unit} value={o.pouchQty} placeholder={filled ? String(filled) : '0'} onChange={(e) => setOut(o.id, { pouchQty: e.target.value })} />
                        </Field>
                      )}
                      {!(o.packGrams > 0) && <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400"><TriangleAlert className="h-3.5 w-3.5" /> This pouch has no weight in the item list — set it before posting.</p>}
                      {errors[o.id] && <p id={num(o.rejected) > 0 && !o.reason.trim() ? undefined : `batch-${o.id}`} tabIndex={-1} className="mt-2 text-xs text-destructive" role="alert">{errors[o.id]}</p>}
                    </div>
                  );
                })}
                {errors.outs && <p id="batch-outs" tabIndex={-1} className="text-xs text-destructive" role="alert">{errors.outs}</p>}
                <div className="rounded-lg bg-muted/60 p-3">
                  <YieldBar goodKg={live.goodKg} plannedKg={num(kg)} expected={expected} />
                </div>
              </>
            ) : (
              <ul className="divide-y border-t">
                {doc.outputs.filter((o) => o.item).map((o) => (
                  <li key={o._id} className="px-4 py-3 sm:px-6">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium leading-snug">{o.item.name}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {o.loose ? 'kept loose for other recipes' : o.rejectedQty > 0 ? `${fmtQty(o.rejectedQty)} rejected (${o.rejectReason})` : 'none rejected'}
                          {o.sampleQty > 0 ? ` · ${fmtQty(o.sampleQty)} kept by QC` : ''}
                          {o.pouchItem && o.pouchQty > 0 ? ` · ${fmtQty(o.pouchQty)} empty pouches used` : ''}
                        </p>
                        {o.checks?.length > 0 && (
                          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                            {o.checks.every((c) => c.ok)
                              ? <Chip tone="good" icon={Check}>QC: all {o.checks.length} checks done</Chip>
                              : <Chip tone="warn" icon={TriangleAlert}>QC: not ticked — {o.checks.filter((c) => !c.ok).map((c) => c.label).join(', ')}</Chip>}
                          </p>
                        )}
                      </div>
                      <p className="shrink-0 text-right font-semibold tabular-nums">
                        {fmtQty(o.goodQty, o.item.unit)}
                        {o.unitCost !== undefined && o.unitCost > 0 && <span className="block text-xs font-normal text-muted-foreground">{fmtMoney(o.unitCost, { paise: true })} {o.loose ? `a ${o.item.unit}` : 'each'}</span>}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>}

        {/* ---- cost (money desks, once posted) ---- */}
        {showCost && doc.status === 'posted' && (
          <Card>
            <CardHeader className="pb-3"><CardTitle>Cost of this batch</CardTitle></CardHeader>
            <CardContent className="p-0">
              <dl className="divide-y border-t text-sm">
                {[
                  ['Raw material and other inputs', T.materialCost],
                  ['Empty pouches', T.pouchCost],
                  [`Making cost (${fmtMoney(T.makingRate, { paise: true })} × ${fmtQty(doc.plannedKg, 'kg')})`, T.makingCost],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3 px-4 py-2.5 sm:px-6"><dt className="text-muted-foreground">{k}</dt><dd className="tabular-nums">{fmtMoney(v, { paise: true })}</dd></div>
                ))}
                <div className="flex justify-between gap-3 px-4 py-2.5 font-semibold sm:px-6"><dt>Cost of production</dt><dd className="tabular-nums">{fmtMoney(T.totalCost, { paise: true })}</dd></div>
                {T.wastageValue > 0 && <div className="flex justify-between gap-3 px-4 py-2.5 sm:px-6"><dt className="text-muted-foreground">Of which went into rejected pouches</dt><dd className="tabular-nums text-destructive">{fmtMoney(T.wastageValue, { paise: true })}</dd></div>}
                {T.sampleValue > 0 && <div className="flex justify-between gap-3 px-4 py-2.5 sm:px-6"><dt className="text-muted-foreground">Of which went into pouches kept by QC</dt><dd className="tabular-nums">{fmtMoney(T.sampleValue, { paise: true })}</dd></div>}
              </dl>
              <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
                {T.goodKg > 0
                  ? (fills ? 'The good pouches carry the whole cost of the batch, so a rejected pouch makes each good one cost more.' : 'The kilos that came out carry the whole cost of the batch, and pass it on to the recipes that use them.')
                  : 'This batch gave no good pouch, so its whole cost shows as wastage.'}
              </p>
            </CardContent>
          </Card>
        )}

        {editable ? (
          <Card>
            <CardContent className="p-4 sm:p-6">
              <Field label="Note" htmlFor="batch-note" hint="Optional — anything unusual about this batch.">
                <Input id="batch-note" className="h-11 sm:h-10" value={note} maxLength={600} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
              </Field>
            </CardContent>
          </Card>
        ) : doc.note ? (
          <Card><CardContent className="p-4 text-sm sm:px-6"><span className="text-muted-foreground">Note: </span>{doc.note}</CardContent></Card>
        ) : null}
      </div>

      {editable && (
        <ActionBar note="Save as often as you like through the shift. Posting moves the stock and locks the form.">
          <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel batch</Button>
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={onSave}>{busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save</Button>
          <Button type="button" disabled={Boolean(busy)} onClick={() => checkPost() && setDialog('post')}><PackageCheck className="h-4 w-4" /> Post batch</Button>
        </ActionBar>
      )}
      {(requested || (draft && ahead)) && meta?.canMake && (
        <ActionBar note={ahead ? 'The batch can be finished only on its own day.' : 'The batch starts once the RM store gives the material.'}>
          <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('cancel')}>Cancel batch</Button>
        </ActionBar>
      )}
      {doc.status === 'posted' && (meta?.canReverse || canPack || canSign) && (
        <ActionBar>
          {meta?.canReverse && (
            <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={Boolean(busy)} onClick={() => setDialog('reverse')}>Reverse batch</Button>
          )}
          {canPack && <Button asChild variant={canSign ? 'outline' : 'default'} className="h-11 sm:h-10"><Link to="/plant/packing/new"><PackageCheck className="h-4 w-4" /> Pack into boxes</Link></Button>}
          {canSign && <Button type="button" disabled={Boolean(busy)} onClick={() => setDialog('approve')}><Check className="h-4 w-4" /> Sign off</Button>}
        </ActionBar>
      )}

      <ConfirmDialog
        open={dialog === 'post'}
        onOpenChange={(v) => !v && setDialog('')}
        title={`Post batch ${doc.number}?`}
        description={`${fills ? `${fmtQty(good)} good pouches (${fmtQty(r3(live.goodKg - looseKg), 'kg')}) go into the SFG store as batch ${doc.number}.` : ''}${looseKg > 0 ? `${fills ? ' ' : ''}${fmtQty(looseKg, 'kg')} goes into the RM store, for the recipes that use it.` : ''}${rejected ? ` ${fmtQty(rejected)} rejected go to wastage.` : ''}${sample ? ` ${fmtQty(sample)} go to QC.` : ''} What was used leaves the floor. A posted batch cannot be changed.`}
        confirmLabel="Post batch"
        variant="default"
        loading={busy === 'post'}
        onConfirm={onPost}
      />
      <NoteDialog
        open={dialog === 'approve'}
        onOpenChange={(v) => !v && setDialog('')}
        title={`Sign off batch ${doc.number}?`}
        description="This records that you have checked the form: what was used, the pouches counted, the rejects and why. The stock moved when the batch was posted, so nothing else changes."
        label="Remark"
        placeholder="e.g. Yield low — retort seal checked"
        confirmLabel="Sign off"
        loading={busy === 'approve'}
        onConfirm={(why) => act('approve', why)}
      />
      <NoteDialog
        open={dialog === 'cancel'}
        onOpenChange={(v) => !v && setDialog('')}
        title={`Cancel batch ${doc.number}?`}
        description={requested ? 'The request to the RM store is withdrawn. No stock moves, and the number is not used again.' : 'For a batch that was started but not made. Its material goes back to the RM store, unless another batch has used some of it: then it stays in the Day Store. The number is not used again.'}
        label="Why"
        confirmLabel="Cancel batch"
        variant="destructive"
        loading={busy === 'cancel'}
        onConfirm={(why) => act('cancel', why)}
      />
      <NoteDialog
        open={dialog === 'reverse'}
        onOpenChange={(v) => !v && setDialog('')}
        title={`Reverse batch ${doc.number}?`}
        description="What it made leaves the store and the material goes back, as if the batch was never posted. It cannot be done once any of it has been packed, used or sent out."
        label="Why"
        required
        confirmLabel="Reverse batch"
        variant="destructive"
        loading={busy === 'reverse'}
        onConfirm={(why) => act('reverse', why)}
      />
    </div>
  );
}
