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
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clock, Flame, Loader2, Plus, TriangleAlert, Undo2, Wand2, X } from 'lucide-react';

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
export const longDay = (day) => dayText(day, { weekday: 'long', day: 'numeric', month: 'long' });
export const shortDay = (day) => dayText(day, { day: 'numeric', month: 'short' });

/** The day a plan opens on: today in the running month, else the first day something is cooked, else its first working day. */
export function openingDay(doc, today) {
  const days = doc.calendar.map((c) => c.date);
  if (days.includes(today)) return today;
  const cooked = doc.days.map((d) => d.date).sort()[0];
  return cooked || doc.calendar.find((c) => !c.off)?.date || days[0];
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

/** Each product's kilos, the days that hold them, and how many no day holds yet; below nothing where the days hold more. */
export const standing = (doc) =>
  doc.recipes.map((r) => {
    const days = doc.days.filter((d) => d.bomRoot === r.bomRoot);
    return { root: r.bomRoot, name: r.name, kg: r.kg, days, left: r3(r.kg - sum(days, (d) => d.kg)), forOthers: r.forCookingKg > 0 };
  });
/** The kilos of each product the days do not hold yet, biggest first. */
const toPlace = (doc) => standing(doc).filter((r) => r.left > 0.1).sort((a, b) => b.left - a.left);

/** How a planned product stands: made, started, or missed. For a day still to come (`ahead`), only whether its material is asked for. */
function StandChip({ row, past, ahead }) {
  if (row.extra) return <Chip tone="neutral">Not on the plan</Chip>;
  if (row.kg > 0 && row.madeKg + 0.1 >= row.kg) return <Chip tone="good" icon={Check}>Made</Chip>;
  if (row.startedKg > 0) return ahead ? <Chip tone="info" icon={Clock}>Material asked</Chip> : <Chip tone="info" icon={Flame}>Started</Chip>;
  if (row.madeKg > 0) return <Chip tone={past ? 'warn' : 'info'}>{kgText(row.madeKg)} made</Chip>;
  if (past) return <Chip tone="warn" icon={Clock}>Not made</Chip>;
  return null;
}

/** How a planned day of an approved plan stands with management; undefined where nothing is planned or the plan itself is not approved yet. */
const dayState = (doc, date) => doc.dayStates?.[date];
/** The days among these that management has not approved, with what is planned on them. */
export const daysToApprove = (doc, dates) =>
  Object.entries(doc.dayStates || {})
    .filter(([date, s]) => s.status === 'waiting' && (!dates || dates.includes(date)))
    .map(([date, s]) => ({ date, sig: s.sig, kg: sum(doc.days.filter((d) => d.date === date), (d) => d.kg) }))
    .sort((a, b) => a.date.localeCompare(b.date));
/** The days of the week a day is in, as far as they are in the plan's month. */
export const weekOfPlan = (doc, date) => weekDays(date).filter((d) => doc.calendar.some((c) => c.date === d));

const DAY_STATE = {
  approved: { tone: 'good', icon: Check, label: 'Approved' },
  waiting: { tone: 'warn', icon: Clock, label: 'To approve' },
  returned: { tone: 'bad', icon: Undo2, label: 'Sent back' },
};
function DayStateChip({ state, className }) {
  const s = state && DAY_STATE[state.status];
  return s ? <Chip tone={s.tone} icon={s.icon} className={className}>{s.label}</Chip> : null;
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

/**
 * The month as a calendar: the products and kilos of each day, the total of
 * each week. While a product is picked, pressing a day puts it there.
 */
export function MonthCalendar({ doc, meta, onDay, onWeek, picked = '', onPut }) {
  const today = meta?.today;
  const weeks = useMemo(() => {
    const starts = [...new Set(doc.calendar.map((c) => mondayOf(c.date)))];
    return starts.map((monday) => weekDays(monday));
  }, [doc]);
  const inMonth = new Map(doc.calendar.map((c) => [c.date, c]));
  return (
    <div className="overflow-x-auto border-t">
      <table className="w-full min-w-[46rem] table-fixed border-collapse text-sm">
        <thead>
          <tr className="bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <th scope="col" className="w-20 px-2 py-2 text-left">Week</th>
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
                  <button type="button" onClick={() => onWeek(own[0])} className="block h-full w-full px-2 py-2 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="block text-xs text-muted-foreground">{shortDay(own[0])} –<br />{shortDay(own[own.length - 1])}</span>
                    <span className="mt-1 block font-semibold tabular-nums">{total > 0 ? kgText(total) : '—'}</span>
                  </button>
                </th>
                {days.map((date) => {
                  const c = inMonth.get(date);
                  if (!c) return <td key={date} className="border-r bg-muted/30 last:border-r-0" />;
                  const rows = rowsOf(doc, date);
                  const kg = sum(rows, (r) => r.kg);
                  const gone = date < today;
                  const state = dayState(doc, date);
                  const planned = rows.length ? `${plural(rows.length, 'product')}, ${kgText(kg)}${state ? `, ${DAY_STATE[state.status].label.toLowerCase()}` : ''}` : 'nothing planned';
                  return (
                    <td key={date} className={cn('border-r p-0 align-top last:border-r-0', c.off && 'bg-muted/40', date === today && 'bg-primary/5')}>
                      <button
                        type="button" disabled={Boolean(picked) && gone} onClick={() => (picked ? onPut(date) : onDay(date))}
                        aria-label={picked ? `Put ${picked} on ${longDay(date)} — ${planned}` : `${longDay(date)} — ${planned}`}
                        className={cn(
                          'flex h-full min-h-24 w-full flex-col gap-1 px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                          picked ? 'hover:bg-primary/15' : 'hover:bg-accent/40'
                        )}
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
                        {!picked && <DayStateChip state={state} className="mt-auto self-start" />}
                        {picked && !gone && <span className="mt-auto flex items-center gap-1 text-xs font-medium text-primary"><Plus className="h-3 w-3" /> Put here</span>}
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

/** A product with its kilos and days in the list beside the calendar. */
const daysText = (days) => days.map((d) => (days.length > 1 ? `${shortDay(d.date)} (${kgText(d.kg)})` : shortDay(d.date))).join(', ');

/**
 * Putting the products on days: press a product, then press the day. The
 * calendar beside it shows what each day already holds. A product goes on a
 * day whole, as it is cooked in one go, unless fewer kilos are typed.
 */
export function PlaceBoard({ doc, meta, busy, onPlace, onTakeOff, onSpread, onDay, onWeek }) {
  const today = meta?.today;
  const [pick, setPick] = useState(null); // { root, kg } — the product waiting for its day
  const list = useMemo(() => standing(doc), [doc]);
  const waiting = list.filter((r) => r.left > 0.1).sort((a, b) => b.left - a.left);
  const placed = list.filter((r) => r.days.length > 0);
  // The plan moved on: what is left of the product is what is offered next.
  useEffect(() => {
    setPick((p) => {
      const r = p && standing(doc).find((x) => x.root === p.root);
      return r && r.left > 0.1 ? { root: p.root, kg: String(r.left) } : null;
    });
  }, [doc]);
  const picked = pick && list.find((r) => r.root === pick.root);
  const fits = picked && num(pick.kg) > 0;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <Card className="overflow-hidden lg:sticky lg:top-4">
        <CardHeader className="pb-3">
          <CardTitle>{waiting.length ? 'Press a product, then press its day' : 'Every product is on a day'}</CardTitle>
          {!waiting.length && <CardDescription>To change one, take it off below, or press its day.</CardDescription>}
        </CardHeader>
        <div className="max-h-[calc(100dvh-22rem)] min-h-48 overflow-y-auto">
          {waiting.length > 0 && (
            <ul className="divide-y border-t">
              {waiting.map((r) => {
                const on = pick?.root === r.root;
                return (
                  <li key={r.root} className={cn(on && 'bg-primary/10')}>
                    <button
                      type="button" aria-pressed={on} disabled={busy} onClick={() => setPick(on ? null : { root: r.root, kg: String(r.left) })}
                      className={cn('flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', !on && 'hover:bg-accent/40')}
                    >
                      <span className="min-w-0">
                        <span className={cn('block font-medium leading-snug', on && 'text-primary')}>{r.name}</span>
                        {r.forOthers && <span className="block text-xs text-muted-foreground">Used in other recipes, so cook it before them</span>}
                        {r.days.length > 0 && <span className="block text-xs text-muted-foreground">Part of it on {daysText(r.days)}</span>}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">{kgText(r.left)}</span>
                    </button>
                    {on && (
                      <div className="px-4 pb-3">
                        <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                          Kilos for that day
                          <NumberField className="w-32 text-foreground" unit="kg" value={pick.kg} onChange={(e) => setPick({ root: r.root, kg: e.target.value })} />
                        </label>
                        <p className="mt-2 text-sm font-medium text-primary">{fits ? 'Now press the day in the calendar.' : 'Type the kilos first.'}</p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {placed.length > 0 && (
            <>
              {waiting.length > 0 && <p className="border-t bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground">On a day already</p>}
              <ul className="divide-y border-t">
                {placed.map((r) => {
                  const ahead = r.days.filter((d) => d.date >= today);
                  return (
                    <li key={r.root} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                      <div className="min-w-0">
                        <p className="leading-snug">{r.name}</p>
                        <p className="text-xs tabular-nums text-muted-foreground">{daysText(r.days)} · {kgText(sum(r.days, (d) => d.kg))}</p>
                        {r.left < -0.1 && <p className="text-xs text-amber-700 dark:text-amber-400">{kgText(-r.left)} more than the plan</p>}
                      </div>
                      {ahead.length > 0 && (
                        <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-destructive" disabled={busy} aria-label={`Take ${r.name} off its day`} onClick={() => { setPick(null); onTakeOff(r.root, ahead.map((d) => d.date)); }}>Take off</Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
        {waiting.length > 0 && (
          <div className="border-t p-3">
            <Button variant="ghost" size="sm" className="w-full text-muted-foreground" disabled={busy} onClick={onSpread}><Wand2 className="h-4 w-4" /> Spread the days for me</Button>
          </div>
        )}
      </Card>
      <Card className="overflow-hidden">
        <div className={cn('px-4 py-3 text-sm', picked ? 'bg-primary font-medium text-primary-foreground' : 'text-muted-foreground')} aria-live="polite">
          {picked
            ? fits ? <>Press the day to cook {kgText(num(pick.kg))} of {picked.name}</> : <>Type how many kilos of {picked.name} to cook</>
            : 'Press a day to see it, change its kilos, and check its material.'}
        </div>
        <MonthCalendar doc={doc} meta={meta} onDay={onDay} onWeek={onWeek} picked={fits && !busy ? picked.name : ''} onPut={(date) => onPlace(date, pick.root, num(pick.kg))} />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Material for a day or a week
// ---------------------------------------------------------------------------

/** What a stretch of days takes out of the stores: what will be short, and the rest when asked for. */
function MaterialCard({ doc, from, to, title }) {
  const [all, setAll] = useState(false);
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
  const list = all ? rows : short;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
        <div>
          <CardTitle>{title}</CardTitle>
          <CardDescription className="mt-1">
            {!rows || !rows.length ? 'What the recipes of these days take.'
              : short.length ? `${plural(short.length, 'item')} will be short, after what the earlier days use up.` : `All ${rows.length} items will be there.`}
          </CardDescription>
        </div>
        {rows?.length > short.length && <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)}>{all ? 'Show only what is short' : `Show all ${rows.length} items`}</Button>}
      </CardHeader>
      <CardContent className={cn('p-0', !(rows?.length && !list.length) && 'border-t')}>
        {error ? (
          <LoadError bare what="the material" error={error} onRetry={() => setAgain((n) => n + 1)} />
        ) : !rows ? (
          <Skeleton className="m-4 h-24" />
        ) : rows.length === 0 ? (
          <p className="px-6 py-6 text-center text-sm text-muted-foreground">Nothing left to cook, so no material is needed.</p>
        ) : list.length === 0 ? null : (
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
              {list.map((m) => (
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
export function WeekPlan({ doc, meta, date, canSet, onDay, onWeek, onPlace }) {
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
                  <DayStateChip state={dayState(doc, d)} className="mt-1" />
                </div>
                <ul className="flex-1 space-y-2 px-3 py-2">
                  {rows.map((r) => (
                    <li key={r.root} className="text-sm">
                      <p className="leading-snug">{r.name}</p>
                      <p className="flex flex-wrap items-center gap-1.5 font-semibold tabular-nums">{kgText(r.kg || r.madeKg || r.startedKg)} <StandChip row={r} past={past} ahead={d > today} /></p>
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
        <p className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <TriangleAlert className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">{kgText(sum(left, (r) => r.left))} of the month is not on a day yet: {left.map((r) => r.name).join(', ')}.</span>
          {canSet && <Button variant="link" className="h-auto p-0 font-semibold" onClick={onPlace}>Put it on a day</Button>}
        </p>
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
 * Management approves it here or sends it back; production starts only then.
 */
export function DayPlan({ doc, meta, date, canSet, locked, saving, onSave, onDirty, onDay, onApprove, onReturn }) {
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
    .map((r) => ({ root: r.bomRoot, name: r.name, kg: r.kg, loose: r.loose, left: r3(r.kg - elsewhere(r.bomRoot) - typedOf(r.bomRoot)) }));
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
  const state = dayState(doc, date);

  return (
    <div>
      <WeekBar doc={doc} date={date} today={today} onDay={onDay} onWeek={onDay} days />
      {state?.status === 'returned' && (
        <p className="mb-4 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <Undo2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span><span className="font-semibold">{state.by?.name || 'Management'} sent this day back:</span> &ldquo;{state.note}&rdquo;. Change the day and save it, and it goes to management again.</span>
        </p>
      )}
      <div className={cn('mb-4 grid items-start gap-4', editable && waiting.length > 0 && 'lg:grid-cols-[minmax(0,1fr)_20rem]')}>
        <Card className="overflow-hidden">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
            <div>
              <CardTitle>{past ? 'Planned for' : 'To cook on'} {longDay(date)}</CardTitle>
              <CardDescription className="mt-1">
                {planned.length ? `${plural(planned.length, 'product')}, ${kgText(total)} to cook.` : 'Nothing is planned for this day.'}
                {editable && ' Each line is cooked in one go.'}
                {past && ' This day is over, so it cannot be changed.'}
              </CardDescription>
            </div>
            {dirty ? <Chip tone="warn" icon={Clock}>Not saved</Chip> : <DayStateChip state={state} />}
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
                      // On a draft, more on a day is more to make in the month.
                      const raises = editable && doc.status === 'draft' && month && !month.loose && month.left < -0.1 && num(r.typed) > r.kg;
                      const over = editable && !raises && month && month.left < -0.1 && num(r.typed) > 0;
                      const big = editable && maxCook > 0 && num(r.typed) > maxCook;
                      return (
                        <TableRow key={r.root}>
                          <TableCell>
                            <p className="font-medium">{r.name}</p>
                            {big && <p className="text-xs text-amber-700 dark:text-amber-400">More than the {kgText(maxCook)} cooked of one product in a day</p>}
                            {over && <p className="text-xs text-amber-700 dark:text-amber-400">{month.kg > 0 ? <>The days hold {kgText(-month.left)} more than the month&rsquo;s plan of {kgText(month.kg)}</> : <>Not on the month&rsquo;s plan</>}</p>}
                            {raises && <p className="text-xs text-muted-foreground">Saving puts the month&rsquo;s plan at {kgText(r3(month.kg - month.left))}</p>}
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
                          {(anyDone || past) && <TableCell className="text-right"><StandChip row={r} past={past} ahead={date > today} /></TableCell>}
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
            {state && state.status !== 'approved' && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/40 px-4 py-3 sm:px-6">
                <p className="min-w-0 flex-1 text-sm">
                  {onApprove
                    ? dirty ? 'Save your change first. A day you save yourself is approved.' : 'Production can start this day only after you approve it.'
                    : 'Production can start this day only after management approves it.'}
                </p>
                {onApprove && !dirty && (
                  <div className="flex gap-2">
                    {state.status === 'waiting' && !past && <Button variant="outline" disabled={locked || saving} onClick={() => onReturn({ date, sig: state.sig })}><Undo2 className="h-4 w-4" /> Send back</Button>}
                    <Button disabled={locked || saving} onClick={() => onApprove([{ date, sig: state.sig }])}><Check className="h-4 w-4" /> Approve this day</Button>
                  </div>
                )}
              </div>
            )}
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

        {editable && waiting.length > 0 && (
          <Card className="overflow-hidden">
            <CardHeader className="pb-3">
              <CardTitle>Not on a day yet</CardTitle>
              <CardDescription>Press Add to cook it on this day.</CardDescription>
            </CardHeader>
            <div className="max-h-96 overflow-y-auto">
              <ToPlaceList list={waiting} action={(r) => (
                <Button variant="outline" size="sm" className="shrink-0" disabled={locked} aria-label={`Add ${r.name} to this day`} onClick={() => add(r.root)}><Plus className="h-4 w-4" /> Add</Button>
              )} />
            </div>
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

export const DAY_VIEWS = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
  { value: 'day', label: 'Day' },
];
