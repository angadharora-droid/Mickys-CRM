import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate } from '@/lib/utils';
import { daysUntil, fmtQty, hasDesk, todayIst } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import StatTile from '@/components/plant/StatTile';
import EmptyState from '@/components/shared/EmptyState';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExpiryChip, LowChip, Segmented, TypeChip } from '@/components/plant/PlantBits';
import {
  Boxes, CalendarClock, ClipboardList, Factory, ListChecks, PackageCheck, PackagePlus, RefreshCw, Search, Send, Trash2, TriangleAlert, Truck, X,
} from 'lucide-react';

/**
 * One store on one page: what needs the store keeper first (tiles), its work
 * in the first row, and its stock status for a period — opening, in, out,
 * closing. Nobody types a figure here; every one is worked out from the entries.
 */
const STORES = {
  rm: {
    key: 'rm_store', title: 'RM Store', what: 'raw and packing material',
    otherHint: 'Wastage, free samples, stock-count differences and material returned by production.',
  },
  sfg: {
    key: 'sfg_store', title: 'SFG Store', what: 'loose pouches',
    otherHint: 'Wastage, free samples and stock-count differences.',
  },
  fg: {
    key: 'fg_store', title: 'FG Store', what: 'packed pouches',
    otherHint: 'Wastage, free samples and stock-count differences.',
  },
};

/** The store's own work. `task` is the link a waiting count hangs on; the first one allowed is the main action. */
const ACTIONS = {
  rm: [
    { to: '/plant/receiving', label: 'Receive delivery (GRN)', icon: Truck, desks: ['stores', 'purchase', 'management'], task: '/plant/receiving' },
    { to: '/plant/indents', label: 'Purchase indent', icon: ClipboardList, desks: ['stores', 'purchase', 'management'] },
    { to: '/plant/wastage', label: 'Wastage & samples', icon: Trash2, desks: ['stores', 'management'] },
    { to: '/plant/counts', label: 'Stock count', icon: ListChecks, desks: ['stores', 'management'], task: '/plant/counts' },
    // Beside Stock count (user, 2026-12-15); the badge shows batches waiting.
    { to: '/plant/material-requests', label: 'Material for production', icon: Factory, desks: ['stores', 'management'], task: '/plant/material-requests' },
  ],
  sfg: [
    { to: '/plant/packing', label: 'Packing into boxes', icon: PackagePlus, desks: ['production', 'management'] },
    { to: '/plant/wastage', label: 'Wastage & samples', icon: Trash2, desks: ['stores', 'management'] },
    { to: '/plant/counts', label: 'Stock count', icon: ListChecks, desks: ['stores', 'management'], task: '/plant/counts' },
  ],
  fg: [
    { to: '/plant/dispatch', label: 'Dispatch', icon: Send, desks: ['stores', 'management'], task: '/plant/dispatch' },
    { to: '/plant/wastage', label: 'Wastage & samples', icon: Trash2, desks: ['stores', 'management'] },
    { to: '/plant/counts', label: 'Stock count', icon: ListChecks, desks: ['stores', 'management'], task: '/plant/counts' },
  ],
};

const iso = (d) => d.toISOString().slice(0, 10);
// Lower-case a column name for a sentence, keeping store names (RM / SFG / FG) in capitals.
const lower = (s) => s.toLowerCase().replace(/\b(rm|sfg|fg|qc)\b/g, (w) => w.toUpperCase());
/** Monday of the week a day ('YYYY-MM-DD') falls in. */
const weekStart = (day) => {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return iso(d);
};

const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'custom', label: 'Other dates' },
];

const FILTERS = {
  short: { label: 'short for all approved production', test: (r) => r.shortAll > 0 },
  low: { label: 'below their minimum level', test: (r) => r.low },
  stock: { label: 'in stock', test: (r) => r.closing > 0 },
};

/** Who may raise a wastage note (the server checks the same desks). */
const WASTAGE_DESKS = ['stores', 'production', 'qc', 'management'];

/**
 * The batches in a store that have expired or expire within the warning
 * window, expired first. Nothing is written off by itself: an expired batch
 * stays here until someone puts it on a wastage note.
 */
function expiryRows(stockRows, warnDays) {
  const out = [];
  for (const r of stockRows || []) {
    for (const l of r.lots || []) {
      if (!l.expiryDate || !(l.qty > 0)) continue;
      const days = daysUntil(l.expiryDate);
      if (days === null || days > warnDays) continue;
      out.push({ item: r.item, location: r.location, lot: l, days, expired: Boolean(l.expired ?? days < 0) });
    }
  }
  return out.sort((a, b) => a.days - b.days || a.item.name.localeCompare(b.item.name));
}

/** A figure cell: a dash for nothing, so the eye finds the lines that moved. */
function Qty({ value, tone, sign = false, className }) {
  const n = Number(value) || 0;
  return (
    <TableCell className={cn('whitespace-nowrap text-right tabular-nums', !n && 'text-muted-foreground/60', n && tone, className)}>
      {n ? `${sign && n > 0 ? '+' : ''}${fmtQty(n)}` : '—'}
    </TableCell>
  );
}

export default function PlantStore() {
  const { key } = useParams();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const store = STORES[key];
  const today = todayIst();

  const [period, setPeriod] = useState('today');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState(null);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState('');
  const [tasks, setTasks] = useState(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [reload, setReload] = useState(0);
  // The batches now in the store, for the near-expiry list (stock now, not the period).
  const [expiryError, setExpiryError] = useState('');
  const [held, setHeld] = useState(null);
  const [warnDays, setWarnDays] = useState(30);

  const range = useMemo(() => {
    if (period === 'today') return { from: today, to: today };
    if (period === 'week') return { from: weekStart(today), to: today };
    if (period === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
    return from && to ? (from <= to ? { from, to } : { from: to, to: from }) : null;
  }, [period, from, to, today]);

  // A new store starts on its own clean view (or the near-expiry list, when a link asks for it).
  useEffect(() => {
    setRows(null); setHeld(null); setSearch(''); setFilter(params.get('view') === 'expiry' ? 'expiry' : ''); setShowAll(false); setError('');
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!store) return undefined;
    let live = true;
    setExpiryError('');
    setHeld(null);
    api.get('/pms/stock', { params: { location: store.key } })
      .then((res) => { if (live) { setHeld(res.data.data); setWarnDays(res.data.meta?.expiryWarnDays ?? 30); } })
      .catch((err) => { if (live) setExpiryError(apiError(err)); });
    return () => { live = false; };
  }, [store, reload]);

  useEffect(() => {
    setRows(null);
    setError('');
    if (!store || !range) return undefined;
    let live = true;
    api.get('/pms/stock/status', { params: { store: store.key, from: range.from, to: range.to } })
      .then((res) => { if (live) { setRows(res.data.data); setMeta(res.data.meta); setError(''); } })
      .catch((err) => {
        if (!live) return;
        const message = apiError(err);
        setError(message);
        toast.error(message);
      });
    return () => { live = false; };
  }, [store, range, reload]);

  // What is waiting on this user, to hang a count on the store's work.
  useEffect(() => {
    let live = true;
    setTasks(null);
    api.get('/pms/overview')
      .then((res) => { if (live) setTasks(res.data.data.tasks); })
      .catch(() => { if (live) setTasks(false); });
    return () => { live = false; };
  }, [key, reload]);

  if (!store) return <Navigate to="/plant/store/rm" replace />;

  const waitingOn = (path) => (tasks || []).filter((t) => t.to.split('?')[0] === path).reduce((s, t) => s + t.count, 0);
  const actions = ACTIONS[key].filter((a) => hasDesk(user, ...a.desks));
  const showWaiting = Boolean(meta?.showWaiting);
  // The short list looks at all approved production; the plain table at today only.
  const forAll = filter === 'short';
  const all = rows || [];
  const count = (f) => all.filter(FILTERS[f].test).length;

  const q = search.trim().toLowerCase();
  const shown = all.filter((r) => {
    if (q && !`${r.item.name} ${r.item.code}`.toLowerCase().includes(q)) return false;
    if (filter && FILTERS[filter]) return FILTERS[filter].test(r);
    return showAll || q || r.opening || r.closing || r.moved || r.waiting;
  });
  const hidden = all.length - shown.length;
  const oneDay = range && range.from === range.to;
  const periodText = range ? (oneDay ? formatDate(range.from) : `${formatDate(range.from)} to ${formatDate(range.to)}`) : '';
  const toggle = (f) => {
    setFilter((v) => (v === f ? '' : f));
    setSearch('');
    if (params.get('view')) setParams({}, { replace: true });
  };
  const nearExpiry = expiryRows(held, warnDays);
  const expiredCount = nearExpiry.filter((x) => x.expired).length;
  const soonCount = nearExpiry.length - expiredCount;
  const canWaste = hasDesk(user, ...WASTAGE_DESKS);
  // Per item, for the table's Near expiry column: what is expired, what expires soon.
  const expiryOf = new Map();
  for (const x of nearExpiry) {
    const e = expiryOf.get(x.item._id) || { expired: 0, soon: 0 };
    if (x.expired) e.expired += x.lot.qty;
    else e.soon += x.lot.qty;
    expiryOf.set(x.item._id, e);
  }
  // From the table to that item's batches on the Near expiry tab.
  const openExpiry = (item) => { setFilter('expiry'); setSearch(item.name); };
  const expiryShown = nearExpiry.filter((x) => !q || `${x.item.name} ${x.item.code} ${x.lot.lotNo}`.toLowerCase().includes(q));

  // The first row's tabs set the period of the stock table; picking one also
  // leaves the near-expiry batch list (opened from the table's Near expiry column).
  const pickTab = (v) => {
    setPeriod(v);
    if (filter === 'expiry') { setFilter(''); setSearch(''); }
    if (params.get('view')) setParams({}, { replace: true });
  };

  // What needs the store keeper first — each tile opens the work or narrows the table.
  const tiles = [];
  if (key === 'rm') {
    const deliveries = waitingOn('/plant/receiving');
    tiles.push({ icon: Truck, label: 'Deliveries to receive', value: tasks ? deliveries : "—", loadingOwn: tasks === null, tone: deliveries ? 'warning' : 'muted', hint: !tasks ? 'Open deliveries' : deliveries ? 'On their way' : 'Nothing on its way', to: '/plant/receiving' });
    if (showWaiting) tiles.push({ icon: TriangleAlert, label: 'Short for all production', value: count('short'), tone: count('short') ? 'destructive' : 'muted', hint: count('short') ? 'Raise an indent' : 'Enough for the plan', filter: 'short' });
  }
  if (key === 'fg') {
    const orders = waitingOn('/plant/dispatch');
    tiles.push({ icon: Send, label: 'Orders to dispatch', value: tasks ? orders : "—", loadingOwn: tasks === null, tone: orders ? 'warning' : 'muted', hint: !tasks ? 'Open dispatch' : orders ? 'Waiting to be sent' : 'No order waiting', to: '/plant/dispatch' });
  }
  tiles.push({ icon: TriangleAlert, label: 'Below minimum level', value: count('low'), tone: count('low') ? 'warning' : 'muted', hint: count('low') ? 'Click to see' : 'All above minimum', filter: 'low' });
  tiles.push({ icon: CalendarClock, label: 'Expiry alerts', value: expiryError ? '—' : nearExpiry.length,
    loadingOwn: !held && !expiryError, tone: expiredCount ? 'destructive' : soonCount ? 'warning' : 'muted',
    hint: expiryError ? 'Unavailable' : expiredCount ? expiredCount + ' expired' : 'Within ' + warnDays + ' days', filter: 'expiry' });
  tiles.push({ icon: key === 'rm' ? Boxes : PackageCheck, label: 'Items in stock', value: count('stock'), tone: 'primary', hint: 'In this store now', filter: 'stock' });

  return (
    <div className="space-y-5">
      <PageHeader title={store.title} />

      {/* ---- the first row: the period, finding an item, and the store's work ---- */}
      <div className="pms-store-controls workspace-toolbar print:hidden">
        <Segmented aria-label="Period" className="w-full sm:w-[28rem] [&_button]:whitespace-nowrap" value={period} onChange={pickTab} options={PERIODS} />
        {period === 'custom' && filter !== 'expiry' && (
          <div className="flex items-center gap-2 text-sm">
            <Input type="date" aria-label="From" className="h-10 w-40" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            <span className="text-muted-foreground">to</span>
            <Input type="date" aria-label="To" className="h-10 w-40" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </div>
        )}
        <div className="relative min-w-[13rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Find an item" placeholder={filter === 'expiry' ? 'Item, code or batch' : 'Item name or code'} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {(actions.length > 0 || (periodText && filter !== 'expiry')) && (
          <div className="flex basis-full flex-wrap items-center gap-2 border-t pt-3">
            {actions.map(({ to: path, label, icon: Icon, task }, i) => {
              const n = task ? waitingOn(task) : 0;
              return (
                <Button key={path} asChild variant={i === 0 ? 'default' : 'outline'} className="h-10">
                  <Link to={path} state={{ back: { to: `/plant/store/${key}`, label: store.title } }}>
                    <Icon className="h-4 w-4" /> {label}
                    {n > 0 && (
                      <span className={cn('ml-0.5 rounded-full px-1.5 text-xs font-bold tabular-nums', i === 0 ? 'bg-white/25' : 'bg-primary text-primary-foreground')} aria-label={`${n} waiting`}>{n}</span>
                    )}
                  </Link>
                </Button>
              );
            })}
            {periodText && filter !== 'expiry' && <span className="ml-auto text-xs text-muted-foreground">{periodText}</span>}
          </div>
        )}
      </div>

      {/* ---- what needs the store keeper ---- */}
      <div className={cn('grid gap-3', tiles.length >= 5 ? 'grid-cols-2 md:grid-cols-3 xl:grid-cols-5' : tiles.length >= 4 ? 'grid-cols-2 xl:grid-cols-4' : 'grid-cols-2 md:grid-cols-3')}>
        {tiles.map((t) => (
          <StatTile
            key={t.label}
            icon={t.icon}
            tone={t.tone}
            label={t.label}
            value={'loadingOwn' in t ? (t.loadingOwn ? '' : t.value) : rows || t.to ? t.value : ''}
            loading={'loadingOwn' in t ? t.loadingOwn : !rows && !t.to}
            hint={t.hint}
            to={t.to}
            onClick={t.filter ? () => toggle(t.filter) : undefined}
            compact
            className={cn(filter && t.filter === filter && 'border-primary ring-2 ring-primary/30')}
          />
        ))}
      </div>

      {tasks === false && key !== 'sfg' && (
        <p role="alert" className="text-sm text-destructive">Waiting counts unavailable. <button type="button" className="font-semibold underline" onClick={() => setReload((n) => n + 1)}>Retry</button></p>
      )}
      {expiryError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          Expiry data unavailable. {expiryError}
          <Button variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>Try again</Button>
          {filter === 'expiry' && <Button variant="outline" size="sm" onClick={() => pickTab(period)}>Back to all items</Button>}
        </div>
      )}
      {filter === 'expiry' && held && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            Batches in the {store.title} that have <span className="font-semibold">expired or expire within {warnDays} days</span> · {expiryShown.length}
            {expiredCount > 0 && <span className="font-semibold text-red-700 dark:text-red-400"> · {expiredCount} expired</span>}
          </span>
          <Button variant="outline" size="sm" onClick={() => { setSearch(''); pickTab(period); }}><X className="h-3.5 w-3.5" /> Back to all items</Button>
        </div>
      )}
      {filter && filter !== 'expiry' && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Showing only items <span className="font-semibold">{FILTERS[filter].label}</span> · {shown.length}</span>
          <Button variant="outline" size="sm" onClick={() => setFilter('')}><X className="h-3.5 w-3.5" /> Show all</Button>
        </div>
      )}

      {filter === 'expiry' ? (
        !expiryError && <ExpiryList rows={expiryShown} loading={!held} storeKey={key} storeTitle={store.title} canWaste={canWaste} warnDays={warnDays} searching={Boolean(q)} />
      ) : (
      <Card className="overflow-hidden">
        {!range ? <p role="status" className="p-6 text-sm">Choose both dates to see stock movements.</p> : error && !rows ? (
          <EmptyState icon={Boxes} title={`Could not load the ${store.title}`} description={error}>
            <Button variant="outline" onClick={() => setReload((n) => n + 1)}><RefreshCw className="h-4 w-4" /> Try again</Button>
          </EmptyState>
        ) : !rows ? (
          <div className="space-y-3 p-4">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : shown.length === 0 ? (
          <EmptyState
            icon={q || filter ? Search : Boxes}
            title={q || filter ? 'No matching item' : `Nothing in the ${store.title} for this period`}
            description={q ? 'Try another name or code.' : filter ? 'Nothing is in this list right now.' : 'Items show here once they have stock or an entry in the period.'}
          >
            {(q || filter) && <Button variant="outline" onClick={() => { setSearch(''); setFilter(''); }}>Clear</Button>}
          </EmptyState>
        ) : (
          <Table className="plant-store-table">
            <TableHeader>
              <TableRow className="[&>th]:whitespace-nowrap">
                <TableHead className="min-w-[13rem] pl-5">Item</TableHead>
                <TableHead className="text-right">Closing</TableHead>
                <TableHead className="text-right">Opening</TableHead>
                <TableHead className="text-right">{meta.inLabel}</TableHead>
                <TableHead className="text-right">{meta.outLabel}</TableHead>
                <TableHead className="text-right">Other ±</TableHead>
                <TableHead className="text-right">Near expiry</TableHead>
                {showWaiting && <TableHead className="text-right">For {forAll && 'all '}production{!forAll && <span className="block">today</span>}</TableHead>}
                {showWaiting && <TableHead className="text-right">{forAll ? 'Short' : <>Estimated<span className="block">closing</span></>}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.item._id}>
                  <TableCell className="pl-5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{r.item.name}</span>
                      {key === 'rm' && <TypeChip type={r.item.type} />}
                      {r.low && <LowChip />}
                    </div>
                    <p className="whitespace-nowrap text-xs text-muted-foreground">
                      <span className="font-mono">{r.item.code}</span> · in {r.item.unit}
                      {r.item.minLevel > 0 ? ` · minimum ${fmtQty(r.item.minLevel)}` : ''}
                    </p>
                  </TableCell>
                  <TableCell className="whitespace-nowrap pr-5 text-right text-base font-bold tabular-nums">
                    {fmtQty(r.closing)} <span className="text-xs font-normal text-muted-foreground">{r.item.unit}</span>
                  </TableCell>
                  <Qty value={r.opening} />
                  <Qty value={r.received} tone="text-emerald-700 dark:text-emerald-400" />
                  <Qty value={r.issued} tone="text-sky-700 dark:text-sky-400" />
                  <Qty value={r.other} sign tone={r.other < 0 ? 'text-red-700 dark:text-red-400' : undefined} />
                  {expiryError ? <TableCell className="text-right text-xs text-destructive">Unavailable</TableCell> :
                    <NearExpiryCell e={expiryOf.get(r.item._id)} loading={!held} onOpen={() => openExpiry(r.item)} />}
                  {showWaiting && <Qty value={forAll ? r.waitingAll : r.waiting} tone="text-amber-700 dark:text-amber-400" />}
                  {showWaiting && forAll && (
                    <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums text-red-700 dark:text-red-400">
                      <TriangleAlert className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />{fmtQty(r.shortAll)}
                    </TableCell>
                  )}
                  {showWaiting && !forAll && (
                    <TableCell className={cn('whitespace-nowrap text-right tabular-nums', r.estimated < 0 && 'font-semibold text-red-700 dark:text-red-400')}>
                      {r.estimated < 0 && <TriangleAlert className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />}
                      {fmtQty(r.estimated)}
                      {r.estimated < 0 && <span className="block text-[11px] font-medium">short</span>}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      )}

      {rows && filter !== 'expiry' && (
        <div className="flex flex-wrap items-start justify-between gap-3 text-sm text-muted-foreground">
          <details className="max-w-3xl space-y-2">
            <summary className="cursor-pointer font-medium text-foreground">How stock is calculated</summary>
            <p>{store.title} · {store.what} · {periodText}. <span className="font-semibold text-foreground">Closing</span> = opening + {lower(meta.inLabel)} − {lower(meta.outLabel)} + other.</p>
            <p><span className="font-semibold text-foreground">Other</span>: {store.otherHint}{key === 'rm' ? ' A delivery counts as received once QC has passed it.' : ''}</p>
            <p><span className="font-semibold text-foreground">Near expiry</span>: stock in the store now whose batch has expired, or expires within {warnDays} days. Select a quantity to see its batches.</p>
            {showWaiting && (
              <p>
                <span className="font-semibold text-foreground">For production</span>: what production will still take from this store today, {formatDate(meta.waitingTo)}: the material asked for and not given yet, and the rest of today&rsquo;s plan
                {meta.planNumbers.length ? ` (plan ${meta.planNumbers.join(', ')})` : ' — no approved plan for this month yet'}. <span className="font-semibold text-foreground">Estimated closing</span> = closing − expired stock − for production. <span className="font-semibold text-foreground">Short for all production</span>: what this store does not have for all approved production from today to {formatDate(meta.allTo)}.
              </p>
            )}
          </details>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 print:hidden">
            {!filter && (hidden > 0 || showAll) && !q && (
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => setShowAll((v) => !v)}>
                {showAll ? 'Hide items with no stock' : `Show ${hidden} more item${hidden === 1 ? '' : 's'} with no stock`}
              </button>
            )}
            <Link to={`/plant/stock?place=${store.key}`} className="font-medium text-primary hover:underline">Batch-wise stock and expiry</Link>
            <Link to="/plant/stock?view=ledger" className="font-medium text-primary hover:underline">All stock entries</Link>
          </div>
        </div>
      )}
    </div>
  );
}

/** The table's Near expiry cell: expired (red) and expiring soon (amber), now; a dash for neither. */
function NearExpiryCell({ e, loading, onOpen }) {
  if (loading) return <TableCell className="text-right"><Skeleton className="ml-auto h-4 w-10" /></TableCell>;
  if (!e || (!e.expired && !e.soon)) return <TableCell className="text-right text-muted-foreground/60">—</TableCell>;
  return (
    <TableCell className="whitespace-nowrap text-right">
      <button type="button" onClick={onOpen} className="rounded text-right tabular-nums leading-tight hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="See the batches">
        {e.expired > 0 && <span className="block font-semibold text-red-700 dark:text-red-400">{fmtQty(e.expired)} expired</span>}
        {e.soon > 0 && <span className="block text-amber-700 dark:text-amber-400">{fmtQty(e.soon)} soon</span>}
      </button>
    </TableCell>
  );
}

/**
 * The near-expiry list: one line per batch, expired first. An expired batch
 * has one way out — "Put in wastage" opens a wastage note with the batch
 * filled in, and the person checks it and posts it. Nothing goes by itself.
 */
function ExpiryList({ rows, loading, storeKey, storeTitle, canWaste, warnDays, searching }) {
  if (loading) {
    return <Card className="space-y-3 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</Card>;
  }
  if (!rows.length) {
    return (
      <Card>
        <EmptyState
          icon={searching ? Search : CalendarClock}
          title={searching ? 'No matching batch' : 'Nothing near expiry'}
          description={searching ? 'Try another name, code or batch number.' : `No batch in the ${storeTitle} has expired or expires in the next ${warnDays} days.`}
        />
      </Card>
    );
  }
  const back = { to: `/plant/store/${storeKey}?view=expiry`, label: `${storeTitle} · near expiry` };
  return (
    <Card className="overflow-hidden">
      <Table>
        <TableHeader>
          <TableRow className="[&>th]:whitespace-nowrap">
            <TableHead className="min-w-[14rem] pl-5">Item</TableHead>
            <TableHead>Batch</TableHead>
            <TableHead>Expiry date</TableHead>
            <TableHead className="text-right">Quantity</TableHead>
            <TableHead className="pr-5 text-right"><span className="sr-only">What to do</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((x) => (
            <TableRow key={`${x.item._id}-${x.lot._id}`} className={cn(x.expired && 'bg-red-50/60 dark:bg-red-950/20')}>
              <TableCell className="pl-5">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{x.item.name}</span>
                  {storeKey === 'rm' && <TypeChip type={x.item.type} />}
                </div>
                <p className="text-xs text-muted-foreground"><span className="font-mono">{x.item.code}</span></p>
              </TableCell>
              <TableCell className="whitespace-nowrap font-mono text-sm">{x.lot.lotNo}</TableCell>
              <TableCell className="whitespace-nowrap">
                <span className="mr-2 tabular-nums">{formatDate(x.lot.expiryDate)}</span>
                <ExpiryChip date={x.lot.expiryDate} warnDays={warnDays} />
              </TableCell>
              <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">
                {fmtQty(x.lot.qty)} <span className="text-xs font-normal text-muted-foreground">{x.item.unit}</span>
              </TableCell>
              <TableCell className="whitespace-nowrap pr-5 text-right">
                {x.expired ? (
                  canWaste ? (
                    <Button asChild variant="outline" size="sm" className="h-9 border-red-300 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400">
                      <Link
                        to={`/plant/wastage/new?kind=wastage&item=${x.item._id}&from=${x.location}&lot=${x.lot._id}&qty=${x.lot.qty}&reason=Expired`}
                        state={{ back }}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Put in wastage
                      </Link>
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">Ask the store to put it in wastage</span>
                  )
                ) : (
                  <span className="text-xs font-medium text-amber-700 dark:text-amber-400">Use this first</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="border-t px-5 py-3 text-xs text-muted-foreground">
        Expired stock stays in the store and cannot be used, packed or dispatched. It leaves only when someone puts it on a wastage note.
      </p>
    </Card>
  );
}
