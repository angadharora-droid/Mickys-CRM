import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtQty } from '@/lib/plant';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip, NumberField } from '@/components/plant/PlantBits';
import LoadError from '@/components/plant/LoadError';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clock, Flame, Loader2, Plus, TriangleAlert, X } from 'lucide-react';

/**
 * The days of a monthly plan, in kilos (user, 2026-12-19): the month as a
 * calendar, one week, and one day. Whoever sets a day sees what is already
 * planned on it, what is still to be placed and what material it takes.
 */

const num = (v) => Number(v) || 0;
const r3 = (n) => Math.round(num(n) * 1000) / 1000;
const sum = (list, pick) => r3(list.reduce((s, x) => s + num(pick(x)), 0));
const kgText = (n) => fmtQty(n, 'kg');
const plural = (n, word) => `${fmtQty(n)} ${word}${Number(n) === 1 ? '' : 's'}`;

const utc = (day) => new Date(`${day}T00:00:00.000Z`);
const dayText = (day, opts) => utc(day).toLocaleDateString('en-IN', { timeZone: 'UTC', ...opts });
export const addDays = (day, n) => new Date(utc(day).getTime() + n * 86400000).toISOString().slice(0, 10);
export const mondayOf = (day) => addDays(day, -((utc(day).getUTCDay() + 6) % 7));
const weekDays = (day) => Array.from({ length: 7 }, (_, i) => addDays(mondayOf(day), i));
const longDay = (day) => dayText(day, { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = (day) => dayText(day, { day: 'numeric', month: 'short' });

/** The day a plan opens on: today in the running month, else its first working day. */
export function openingDay(doc, today) {
  const days = doc.calendar.map((c) => c.date);
  if (days.includes(today)) return today;
  return doc.calendar.find((c) => !c.off)?.date || days[0];
}

/** Everything on a day: what is planned, and what the floor started without a plan. */
function rowsOf(doc, date) {
  const done = doc.progress?.days?.[date] || {};
  const name = (root) => doc.recipes.find((r) => r.bomRoot === root)?.name || 'Recipe';
  const rows = doc.days
    .filter((d) => d.date === date)
    .map((d) => ({ root: d.bomRoot, name: name(d.bomRoot), kg: d.kg, startedKg: done[d.bomRoot]?.startedKg || 0, madeKg: done[d.bomRoot]?.madeKg || 0 }));
  for (const [root, d] of Object.entries(done)) {
    if (!rows.some((r) => r.root === root)) rows.push({ root, name: d.name, kg: 0, startedKg: d.startedKg, madeKg: d.madeKg, extra: true });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** The kilos of each product the days do not hold yet, biggest first. */
function toPlace(doc) {
  return doc.recipes
    .map((r) => ({ root: r.bomRoot, name: r.name, kg: r.kg, left: r3(r.kg - sum(doc.days.filter((d) => d.bomRoot === r.bomRoot), (d) => d.kg)) }))
    .filter((r) => r.left > 0.1)
    .sort((a, b) => b.left - a.left);
}

/** How a planned product stands: made, on the floor, or missed. Nothing for a day still to come. */
function StandChip({ row, past }) {
  if (row.extra) return <Chip tone="neutral">Not on the plan</Chip>;
  if (row.kg > 0 && row.madeKg + 0.1 >= row.kg) return <Chip tone="good" icon={Check}>Made</Chip>;
  if (row.startedKg > 0) return <Chip tone="info" icon={Flame}>On the floor</Chip>;
  if (row.madeKg > 0) return <Chip tone={past ? 'warn' : 'info'}>{kgText(row.madeKg)} made</Chip>;
  if (past) return <Chip tone="warn" icon={Clock}>Not made</Chip>;
  return null;
}

/** The kilos still to be put on a day, product by product. */
function ToPlaceList({ list, action }) {
  return (
    <ul className="divide-y border-t">
      {list.map((r) => (
        <li key={r.root} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
          <div className="min-w-0">
            <p className="font-medium leading-snug">{r.name}</p>
            <p className="text-xs tabular-nums text-muted-foreground">{kgText(r.left)} left of {kgText(r.kg)}</p>
          </div>
          {action && action(r)}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// The month
// ---------------------------------------------------------------------------

/** The month as a calendar: the products and kilos of each day, the total of each week. */
export function MonthCalendar({ doc, meta, onDay, onWeek }) {
  const today = meta?.today;
  const weeks = useMemo(() => {
    const starts = [...new Set(doc.calendar.map((c) => mondayOf(c.date)))];
    return starts.map((monday) => weekDays(monday));
  }, [doc]);
  const inMonth = new Map(doc.calendar.map((c) => [c.date, c]));
  return (
    <div className="overflow-x-auto border-t">
      <table className="w-full min-w-[56rem] table-fixed border-collapse text-sm">
        <thead>
          <tr className="bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <th scope="col" className="w-24 px-3 py-2 text-left">Week</th>
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <th key={d} scope="col" className="px-2 py-2 text-left">{d}</th>)}
          </tr>
        </thead>
        <tbody>
          {weeks.map((days) => {
            const own = days.filter((d) => inMonth.has(d));
            const total = sum(doc.days.filter((d) => own.includes(d.date)), (d) => d.kg);
            return (
              <tr key={days[0]} className="border-t">
                <th scope="row" className="border-r bg-muted/20 p-0 text-left align-top font-normal">
                  <button type="button" onClick={() => onWeek(own[0])} className="block h-full w-full px-3 py-2 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="block text-xs text-muted-foreground">{shortDay(own[0])} –<br />{shortDay(own[own.length - 1])}</span>
                    <span className="mt-1 block font-semibold tabular-nums">{total > 0 ? kgText(total) : '—'}</span>
                  </button>
                </th>
                {days.map((date) => {
                  const c = inMonth.get(date);
                  if (!c) return <td key={date} className="border-r bg-muted/30 last:border-r-0" />;
                  const rows = rowsOf(doc, date);
                  const kg = sum(rows, (r) => r.kg);
                  return (
                    <td key={date} className={cn('border-r p-0 align-top last:border-r-0', c.off && 'bg-muted/40', date === today && 'bg-primary/5')}>
                      <button
                        type="button" onClick={() => onDay(date)} aria-label={`${longDay(date)} — ${rows.length ? `${plural(rows.length, 'product')}, ${kgText(kg)}` : 'nothing planned'}`}
                        className="flex h-full min-h-24 w-full flex-col gap-1 px-2 py-2 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="flex items-baseline justify-between gap-1">
                          <span className={cn('font-semibold tabular-nums', date === today && 'text-primary')}>{Number(date.slice(8))}{date === today && <span className="ml-1 text-[11px]">Today</span>}</span>
                          {rows.length > 1 && <span className="text-xs tabular-nums text-muted-foreground">{kgText(kg)}</span>}
                        </span>
                        {rows.slice(0, 3).map((r) => (
                          <span key={r.root} className="block w-full rounded bg-muted px-1.5 py-1 text-xs leading-tight">
                            <span className="line-clamp-2">{r.name}</span>
                            <span className="flex items-center gap-1 font-semibold tabular-nums">
                              {kgText(r.kg || r.madeKg || r.startedKg)}
                              {r.madeKg > 0 && r.madeKg + 0.1 >= r.kg && <Check className="h-3 w-3 text-emerald-600" aria-label="made" />}
                            </span>
                          </span>
                        ))}
                        {rows.length > 3 && <span className="text-xs text-muted-foreground">+ {rows.length - 3} more</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Under the calendar: what no day holds yet. */
export function StillToPlace({ doc, className }) {
  const list = toPlace(doc);
  if (!list.length) return null;
  return (
    <div className={className}>
      <p className="flex items-center gap-2 border-t px-4 py-3 text-sm font-medium text-amber-800 dark:text-amber-300 sm:px-6">
        <TriangleAlert className="h-4 w-4 shrink-0" /> {kgText(sum(list, (r) => r.left))} is not on any day yet
      </p>
      <ToPlaceList list={list} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Material for a day or a week
// ---------------------------------------------------------------------------

/** What a stretch of days takes out of the stores, and whether it will be there. */
function MaterialCard({ doc, from, to, title }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    setRows(null); setError('');
    api.get(`/pms/plans/${doc._id}/material`, { params: { from, to } })
      .then((res) => { if (live) setRows(res.data.data); })
      .catch((err) => { if (live) setError(apiError(err)); });
    return () => { live = false; };
  }, [doc, from, to, again]);

  const short = (rows || []).filter((r) => r.short > 0);
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
        <div>
          <CardTitle>{title}</CardTitle>
          <CardDescription className="mt-1">From the recipes. “Will be there” is what the plant holds and makes by then, after the days before have taken theirs.</CardDescription>
        </div>
        {rows?.length > 0 && (short.length ? <Chip tone="warn" icon={TriangleAlert}>{plural(short.length, 'item')} short</Chip> : <Chip tone="good" icon={Check}>All there</Chip>)}
      </CardHeader>
      <CardContent className="border-t p-0">
        {error ? (
          <LoadError bare what="the material" error={error} onRetry={() => setAgain((n) => n + 1)} />
        ) : !rows ? (
          <Skeleton className="m-4 h-24" />
        ) : rows.length === 0 ? (
          <p className="px-6 py-6 text-center text-sm text-muted-foreground">Nothing left to cook, so no material is needed.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Material</TableHead>
                <TableHead className="text-right">Needed</TableHead>
                <TableHead className="text-right">Will be there</TableHead>
                <TableHead className="text-right">On its way</TableHead>
                <TableHead className="text-right">Short by</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => (
                <TableRow key={m.item._id}>
                  <TableCell>
                    <span className="font-medium">{m.item.name}</span>
                    {m.madeHere && <Chip tone="violet" className="ml-2">Made here</Chip>}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{fmtQty(m.need, m.item.unit)}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtQty(m.free, m.item.unit)}</TableCell>
                  <TableCell className="text-right tabular-nums">{m.coming > 0 ? fmtQty(m.coming, m.item.unit) : <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {m.short > 0 ? <span className="font-semibold text-destructive">{fmtQty(m.short, m.item.unit)}</span> : <Chip tone="good" icon={Check}>Enough</Chip>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Moving between weeks
// ---------------------------------------------------------------------------

/** ‹ the week, its days and kilos › — a day is opened by pressing it. */
function WeekBar({ doc, date, today, onDay, onWeek, days: showDays }) {
  const dates = doc.calendar.map((c) => c.date);
  const days = weekDays(date);
  const own = days.filter((d) => dates.includes(d));
  const before = addDays(days[0], -1);
  const after = addDays(days[6], 1);
  const step = (day, Icon, label) => (
    <Button variant="outline" size="icon" className="h-10 w-10 shrink-0" aria-label={label} title={label} disabled={!dates.includes(day)} onClick={() => onWeek(day)}>
      <Icon className="h-4 w-4" />
    </Button>
  );
  // A day is opened on the same weekday of the next week, as far as the month goes.
  const prevDay = showDays ? [addDays(date, -7), dates[0]].find((d) => dates.includes(d) && d < days[0]) || before : before;
  const nextDay = showDays ? [addDays(date, 7), dates[dates.length - 1]].find((d) => dates.includes(d) && d > days[6]) || after : after;
  return (
    <div className="mb-4 flex items-stretch gap-2">
      <div className="flex items-center">{step(prevDay, ChevronLeft, 'The week before')}</div>
      {showDays ? (
        <div className="grid flex-1 grid-cols-7 gap-1.5">
          {days.map((d) => {
            const here = dates.includes(d);
            const kg = here ? sum(doc.days.filter((x) => x.date === d), (x) => x.kg) : 0;
            const active = d === date;
            return (
              <button
                key={d} type="button" disabled={!here} aria-current={active ? 'date' : undefined} onClick={() => onDay(d)}
                className={cn(
                  'rounded-lg border px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
                  active ? 'border-primary bg-primary/10' : 'bg-card hover:border-primary/40'
                )}
              >
                <span className={cn('block text-xs', active ? 'font-semibold text-primary' : 'text-muted-foreground')}>{dayText(d, { weekday: 'short', day: 'numeric' })}{d === today && ' · Today'}</span>
                <span className="block text-sm font-semibold tabular-nums">{kg > 0 ? kgText(kg) : '—'}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="flex flex-1 flex-wrap items-center gap-x-3 px-1 text-base font-semibold">
          {shortDay(own[0])} – {shortDay(own[own.length - 1])}
          <span className="text-sm font-normal text-muted-foreground">{kgText(sum(doc.days.filter((x) => own.includes(x.date)), (x) => x.kg))} to cook</span>
        </p>
      )}
      <div className="flex items-center">{step(nextDay, ChevronRight, 'The week after')}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The week
// ---------------------------------------------------------------------------

/** The weekly plan: each day of the week with its products and kilos. */
export function WeekPlan({ doc, meta, date, canSet, onDay, onWeek }) {
  const today = meta?.today;
  const calendar = new Map(doc.calendar.map((c) => [c.date, c]));
  const days = weekDays(date);
  const own = days.filter((d) => calendar.has(d));
  const left = toPlace(doc);
  return (
    <div>
      <WeekBar doc={doc} date={date} today={today} onWeek={onWeek} />
      <div className="mb-4 overflow-x-auto">
        <div className="grid min-w-[60rem] grid-cols-7 gap-2">
          {days.map((d) => {
            const c = calendar.get(d);
            if (!c) {
              return (
                <div key={d} className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">
                  <p>{dayText(d, { weekday: 'short', day: 'numeric' })}</p>
                  <p className="mt-1 text-xs">In the {dayText(d, { month: 'long' })} plan</p>
                </div>
              );
            }
            const rows = rowsOf(doc, d);
            const past = d < today;
            return (
              <div key={d} className={cn('flex flex-col rounded-xl border bg-card', c.off && 'bg-muted/40', d === today && 'border-primary')}>
                <div className="border-b px-3 py-2">
                  <p className={cn('text-sm font-semibold', d === today && 'text-primary')}>{dayText(d, { weekday: 'short', day: 'numeric' })}{d === today && ' · Today'}</p>
                  <p className="text-xs tabular-nums text-muted-foreground">{rows.length ? `${kgText(sum(rows, (r) => r.kg))} planned` : 'Nothing planned'}</p>
                </div>
                <ul className="flex-1 space-y-2 px-3 py-2">
                  {rows.map((r) => (
                    <li key={r.root} className="text-sm">
                      <p className="leading-snug">{r.name}</p>
                      <p className="flex flex-wrap items-center gap-1.5 font-semibold tabular-nums">{kgText(r.kg || r.madeKg || r.startedKg)} <StandChip row={r} past={past} /></p>
                    </li>
                  ))}
                </ul>
                <div className="px-2 pb-2">
                  <Button variant="ghost" size="sm" className="w-full text-primary" aria-label={`Open ${longDay(d)}`} onClick={() => onDay(d)}>
                    {canSet && !past ? (rows.length ? 'Change' : 'Set this day') : 'Open'}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {left.length > 0 && (
        <Card className="mb-4 overflow-hidden">
          <CardHeader className="pb-3">
            <CardTitle>Still to place</CardTitle>
            <CardDescription>On the month&rsquo;s plan, but not on any day yet.{canSet ? ' Open a day to put it there.' : ''}</CardDescription>
          </CardHeader>
          <ToPlaceList list={left} />
        </Card>
      )}
      <MaterialCard doc={doc} from={own[0]} to={own[own.length - 1]} title="Material for this week" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The day
// ---------------------------------------------------------------------------

/** What earlier days left over — on the floor's list today already, so not to be planned again. */
function LeftOver({ doc, date, today }) {
  const [list, setList] = useState([]);
  const show = date === today && doc.status === 'approved';
  useEffect(() => {
    if (!show) { setList([]); return undefined; }
    let live = true;
    api.get('/pms/plans/today')
      .then((res) => { if (live) setList((res.data.data?.targets || []).filter((t) => t.carriedKg > 0)); })
      .catch(() => {});
    return () => { live = false; };
  }, [show, doc]);
  if (!list.length) return null;
  return (
    <p className="flex items-start gap-2 border-t bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200 sm:px-6">
      <Clock className="mt-0.5 h-4 w-4 shrink-0" />
      <span>Left over from earlier days, on top of the above: {list.map((t) => `${t.name} ${kgText(t.carriedKg)}`).join(', ')}. Production has it on today&rsquo;s list already.</span>
    </p>
  );
}

/**
 * The daily plan. The planner sees what is already planned for the day, changes
 * the kilos, adds a product from the ones still to place, and saves the day.
 */
export function DayPlan({ doc, meta, date, canSet, locked, saving, onSave, onDirty, onDay, onWeek }) {
  const today = meta?.today;
  const past = date < today;
  const editable = canSet && !past;
  const maxCook = meta?.maxCookKg || 0;
  const fresh = useMemo(() => rowsOf(doc, date).map((r) => ({ ...r, typed: r.extra ? '' : String(r.kg) })), [doc, date]);
  const [rows, setRows] = useState(fresh);
  const [dirty, setDirty] = useState(false);
  const boxes = useRef({});
  const focusOn = useRef('');
  useEffect(() => { setRows(fresh); setDirty(false); }, [fresh]);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  useEffect(() => {
    if (!focusOn.current) return;
    boxes.current[focusOn.current]?.focus();
    boxes.current[focusOn.current]?.select();
    focusOn.current = '';
  }, [rows]);

  // What the month still has to place, with this day as it is typed now.
  const elsewhere = (root) => sum(doc.days.filter((d) => d.bomRoot === root && d.date !== date), (d) => d.kg);
  const typedOf = (root) => num(rows.find((r) => r.root === root)?.typed);
  const left = doc.recipes
    .map((r) => ({ root: r.bomRoot, name: r.name, kg: r.kg, left: r3(r.kg - elsewhere(r.bomRoot) - typedOf(r.bomRoot)) }));
  const waiting = left.filter((r) => r.left > 0.1).sort((a, b) => b.left - a.left);
  const others = left.filter((r) => !rows.some((x) => x.root === r.root && !x.extra));

  const change = (root, typed) => { setRows((list) => list.map((r) => (r.root === root ? { ...r, typed } : r))); setDirty(true); };
  const remove = (root) => { setRows((list) => list.filter((r) => r.root !== root || r.startedKg + r.madeKg > 0).map((r) => (r.root === root ? { ...r, typed: '', extra: true } : r))); setDirty(true); };
  const add = (root) => {
    const r = left.find((x) => x.root === root);
    if (!r) return;
    const has = rows.find((x) => x.root === root);
    const room = maxCook > 0 ? Math.min(r.left, Math.max(0, maxCook - num(has?.typed))) : r.left;
    const kg = r3(num(has?.typed) + (room > 0 ? room : r.left > 0 ? r.left : 0));
    const typed = kg > 0 ? String(kg) : '';
    setRows((list) => (has ? list.map((x) => (x.root === root ? { ...x, typed, extra: false } : x)) : [...list, { root, name: r.name, kg: 0, startedKg: 0, madeKg: 0, typed }]));
    focusOn.current = root;
    setDirty(true);
  };
  const save = () => onSave(rows.filter((r) => num(r.typed) > 0).map((r) => ({ bom: r.root, kg: num(r.typed) })));

  const planned = rows.filter((r) => (editable ? num(r.typed) : r.kg) > 0);
  const total = sum(rows, (r) => (editable ? r.typed : r.kg));
  const anyDone = rows.some((r) => r.madeKg > 0 || r.startedKg > 0);

  return (
    <div>
      <WeekBar doc={doc} date={date} today={today} onDay={onDay} onWeek={onDay} days />
      <div className={cn('mb-4 grid items-start gap-4', editable && 'lg:grid-cols-[minmax(0,1fr)_20rem]')}>
        <Card className="overflow-hidden">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
            <div>
              <CardTitle>{past ? 'Planned for' : 'Already planned for'} {longDay(date)}</CardTitle>
              <CardDescription className="mt-1">
                {planned.length ? `${plural(planned.length, 'product')}, ${kgText(total)} to cook.` : 'Nothing is planned for this day.'}
                {editable && ' Each line is cooked in one go.'}
                {past && ' This day is over, so it cannot be changed.'}
              </CardDescription>
            </div>
            {dirty && <Chip tone="warn" icon={Clock}>Not saved</Chip>}
          </CardHeader>
          <CardContent className="p-0">
            {rows.length > 0 && (
              <div className="border-t">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead className={cn('text-right', editable && 'w-44')}>Kilos to cook</TableHead>
                      {anyDone && <TableHead className="text-right">Made</TableHead>}
                      {(anyDone || past) && <TableHead className="text-right">Status</TableHead>}
                      {editable && <TableHead className="w-12"><span className="sr-only">Remove</span></TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => {
                      const month = left.find((x) => x.root === r.root);
                      const over = editable && month && month.left < -0.1 && num(r.typed) > 0;
                      const big = editable && maxCook > 0 && num(r.typed) > maxCook;
                      return (
                        <TableRow key={r.root}>
                          <TableCell>
                            <p className="font-medium">{r.name}</p>
                            {big && <p className="text-xs text-amber-700 dark:text-amber-400">More than the {kgText(maxCook)} cooked of one product in a day</p>}
                            {over && <p className="text-xs text-amber-700 dark:text-amber-400">{month.kg > 0 ? <>The days hold {kgText(-month.left)} more than the month&rsquo;s plan of {kgText(month.kg)}</> : <>Not on the month&rsquo;s plan</>}</p>}
                          </TableCell>
                          <TableCell className="text-right">
                            {editable ? (
                              <NumberField
                                ref={(el) => { boxes.current[r.root] = el; }} unit="kg" aria-label={`Kilos of ${r.name}`} value={r.typed} disabled={locked}
                                onChange={(e) => change(r.root, e.target.value)}
                              />
                            ) : <span className="font-semibold tabular-nums">{r.kg > 0 ? kgText(r.kg) : '—'}</span>}
                          </TableCell>
                          {anyDone && <TableCell className="text-right tabular-nums">{r.madeKg > 0 ? kgText(r.madeKg) : <span className="text-muted-foreground">—</span>}</TableCell>}
                          {(anyDone || past) && <TableCell className="text-right"><StandChip row={r} past={past} /></TableCell>}
                          {editable && (
                            <TableCell>
                              {!r.extra && (
                                <Button variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-destructive" aria-label={`Take ${r.name} off this day`} title="Take off this day" disabled={locked} onClick={() => remove(r.root)}>
                                  <X className="h-4 w-4" />
                                </Button>
                              )}
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                  {planned.length > 1 && (
                    <TableFooter>
                      <TableRow>
                        <TableCell>Total for the day</TableCell>
                        <TableCell className={cn('text-right font-semibold tabular-nums', editable && 'pr-7')}>{kgText(total)}</TableCell>
                        {anyDone && <TableCell className="text-right tabular-nums">{kgText(sum(rows, (r) => r.madeKg))}</TableCell>}
                        {(anyDone || past) && <TableCell />}
                        {editable && <TableCell />}
                      </TableRow>
                    </TableFooter>
                  )}
                </Table>
              </div>
            )}
            <LeftOver doc={doc} date={date} today={today} />
            {editable && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 sm:px-6">
                <label className="flex items-center gap-2 text-sm">
                  <Plus className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <span className="sr-only">Add another product</span>
                  <select
                    value="" disabled={locked} onChange={(e) => add(e.target.value)}
                    className="h-10 max-w-72 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <option value="">Add another product…</option>
                    {others.map((r) => <option key={r.root} value={r.root}>{r.name}{r.left > 0.1 ? ` — ${kgText(r.left)} to place` : ''}</option>)}
                  </select>
                </label>
                <div className="flex gap-2">
                  {dirty && <Button variant="outline" disabled={saving} onClick={() => { setRows(fresh); setDirty(false); }}>Undo changes</Button>}
                  <Button disabled={!dirty || saving || locked} onClick={save}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save this day</Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {editable && (
          <Card className="overflow-hidden">
            <CardHeader className="pb-3">
              <CardTitle>Still to place</CardTitle>
              <CardDescription>{waiting.length ? 'On the month’s plan, but not on any day yet.' : 'Every kilo of the month’s plan is on a day.'}</CardDescription>
            </CardHeader>
            {waiting.length > 0 && (
              <div className="max-h-96 overflow-y-auto">
                <ToPlaceList list={waiting} action={(r) => (
                  <Button variant="outline" size="sm" className="shrink-0" disabled={locked} aria-label={`Add ${r.name} to this day`} onClick={() => add(r.root)}><Plus className="h-4 w-4" /> Add</Button>
                )} />
              </div>
            )}
          </Card>
        )}
      </div>

      {!past && <MaterialCard doc={doc} from={date} to={date} title={dirty ? 'Material for this day, as last saved' : 'Material for this day'} />}
      {past && anyDone && (
        <p className="text-sm text-muted-foreground"><Link to={`/plant/day-report/${date}`} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">Daily Production Report of {shortDay(date)} <ArrowRight className="h-3.5 w-3.5" /></Link></p>
      )}
    </div>
  );
}

export const PLAN_VIEWS = [
  { value: 'month', label: 'Monthly plan' },
  { value: 'week', label: 'Weekly plan' },
  { value: 'day', label: 'Daily plan' },
];
