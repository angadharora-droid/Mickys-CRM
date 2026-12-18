import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight, CalendarClock, Check, CheckCircle2, ChevronDown,
  ChevronRight, ClipboardList, Factory, PackageCheck, PackageMinus, PackageX,
  Plus, RefreshCw, Send, ShoppingCart, Truck, FlaskConical, FileCheck2, Lock,
} from 'lucide-react';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/lib/utils';
import { DOC_LABELS, fmtMoney, fmtPaperDate, fmtQty, hasDesk } from '@/lib/plant';
import { usePlantView } from '@/lib/plantView';
import { plantItemVisible } from '@/components/layout/plantNav';
import StatCard from '@/components/shared/StatCard';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table';
import { Chip, MoveRoute } from '@/components/plant/PlantBits';
import LoadError from '@/components/plant/LoadError';
import { TodayTarget } from '@/pages/plant/PlantPlan';

const POLL_MS = 60 * 1000;
const actions = [
  { label: 'New indent', to: '/plant/indents/new', icon: ClipboardList, desks: ['stores', 'production', 'planning', 'purchase', 'management'] },
  { label: 'New purchase order', to: '/plant/purchase-orders/new', icon: ShoppingCart, desks: ['purchase', 'management'] },
  { label: 'Receive goods', to: '/plant/receiving/new', icon: Truck, desks: ['stores', 'management'] },
  { label: 'Check deliveries', to: '/plant/qc', icon: FlaskConical, desks: ['qc', 'management'] },
  { label: 'Review purchase papers', to: '/plant/papers', icon: FileCheck2, desks: ['accounts', 'purchase', 'management'] },
  { label: 'Open production', to: '/plant/production', icon: Factory, desks: ['production', 'planning', 'management'] },
  { label: 'Pack boxes', to: '/plant/packing/new', icon: PackageCheck, desks: ['production', 'management'] },
  { label: 'New dispatch', to: '/plant/dispatch/new', icon: Send, desks: ['stores', 'management'] },
];

function QuickActions({ user }) {
  const view = usePlantView(user);
  const available = actions.filter((item) => plantItemVisible(user, item, view));
  if (!available.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button><Plus className="h-4 w-4" />Quick actions<ChevronDown className="h-4 w-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {available.map(({ to, label, icon: Icon }) => (
          <DropdownMenuItem key={to} asChild>
            <Link to={to} className="min-h-11 gap-3"><Icon className="h-4 w-4" />{label}</Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SetupChecklist({ setup, user }) {
  const steps = [
    {
      key: 'items', title: 'Add the items',
      text: 'Raw material, packing material, loose pouches (SFG) and boxes (FG). Paste them from Excel in one go.',
      done: setup.items > 0, doneText: `${setup.items} item${setup.items === 1 ? '' : 's'} on the list`,
      to: '/plant/items', cta: 'Open Items', can: hasDesk(user, 'purchase', 'planning', 'management'),
    },
    {
      key: 'vendors', title: 'Add vendors and their rates',
      text: 'Pick each vendor from the Tally list and enter the agreed rate of every item they supply.',
      done: setup.vendors > 0 && setup.rates > 0, doneText: `${setup.vendors} vendor${setup.vendors === 1 ? '' : 's'}, ${setup.rates} rate${setup.rates === 1 ? '' : 's'} in force`,
      to: '/plant/vendors', cta: 'Open Vendors & Rates', can: hasDesk(user, 'purchase', 'management'),
    },
    {
      key: 'recipes', title: 'Enter the recipes',
      text: 'Set the batch size, ingredients and pouch sizes for each product.',
      done: setup.recipes > 0, doneText: `${setup.recipes} recipe${setup.recipes === 1 ? '' : 's'} in use`,
      to: '/plant/recipes', cta: 'Open Recipes', can: hasDesk(user, 'production', 'planning', 'management'),
    },
    {
      key: 'opening', title: 'Post the opening stock',
      text: 'Count all three stores on the go-live day and post the count. From then on stock only moves.',
      done: setup.openingPosted > 0, doneText: `${setup.openingPosted} count sheet${setup.openingPosted === 1 ? '' : 's'} posted`,
      to: '/plant/opening', cta: 'Enter opening stock', can: hasDesk(user, 'stores', 'management'),
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;
  const next = steps.find((s) => !s.done);

  return (
    <details className="group overflow-hidden rounded-xl border bg-card" open={doneCount === 0}>
      <summary className="flex cursor-pointer items-center gap-4 p-4 text-sm">
        <span className="font-semibold">Plant setup</span>
        <span className="text-muted-foreground">{doneCount} of {steps.length} complete</span>
        <progress className="pms-progress h-2 w-28" aria-label="Plant setup" max={steps.length} value={doneCount} />
        <ChevronDown className="ml-auto h-4 w-4 group-open:rotate-180" />
      </summary>
        <ol className="divide-y border-t">
          {steps.map((s, i) => (
            <li key={s.key} className={cn('flex items-start gap-3 px-4 py-3 sm:px-6', s === next && 'bg-accent/40')}>
              <span
                className={cn(
                  'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
                  s.done ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : s === next ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                )}
              >
                {s.done ? <Check className="h-4 w-4" aria-label="Done" /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className={cn('font-medium', s.done && 'text-muted-foreground')}>{s.title}</p>
                <p className="text-sm text-muted-foreground">{s.done ? s.doneText : s.text}</p>
              </div>
              {s.can && (
                <Button asChild size="sm" variant={s === next ? 'default' : 'outline'} className="shrink-0">
                  <Link to={s.to}>{s.done ? 'Open' : s === next ? s.cta : 'Open'}</Link>
                </Button>
              )}
            </li>
          ))}
        </ol>
    </details>
  );
}

function Metrics({ tasks, alerts }) {
  const focusWork = () => {
    const target = document.getElementById('plant-tasks');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  };
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      <StatCard title="Pending tasks" icon={ClipboardList} value={tasks.reduce((sum, task) => sum + task.count, 0)} onClick={focusWork} />
      <StatCard title="Below minimum level" icon={PackageMinus} tone="warning" value={alerts.low} to="/plant/stock?low=1" />
      <StatCard title="Batches expiring soon" icon={CalendarClock} tone="gold" value={alerts.expiring} to="/plant/stock?expiry=soon" />
      <StatCard title="Batches past expiry" icon={PackageX} tone="danger" value={alerts.expired} to="/plant/stock?expiry=expired" />
    </div>
  );
}

function Tasks({ tasks }) {
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden">
      <h2 className="pms-panel-title" tabIndex={-1} id="plant-tasks">Waiting on you</h2>
      {tasks.length ? (
        <ul className="max-h-[20rem] divide-y overflow-y-auto">
          {tasks.map((t) => (
            <li key={t.key}>
              <Link className="flex items-center gap-3 px-5 py-3 hover:bg-muted"
                to={t.to} state={{ back: { to: '/plant', label: 'Home' } }}>
                <span className="grid h-9 min-w-9 place-items-center rounded-lg bg-primary/10 px-2 font-semibold text-primary dark:text-foreground">{t.count}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{t.label}</span>
                  <span className="block text-xs leading-5 text-muted-foreground">{t.hint}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="m-auto flex flex-col items-center gap-2 p-8 text-center text-sm">
          <CheckCircle2 className="h-7 w-7 text-emerald-600" />
          <p className="font-semibold">All caught up</p>
          <p className="text-muted-foreground">New tasks for your desk will appear here.</p>
        </div>
      )}
    </Card>
  );
}

function Locations({ places, showCost }) {
  const max = Math.max(1, ...places.map((p) => p.items));
  return (
    <Card className="min-w-0">
      <div className="pms-panel-title">
        <h2>Stock by location</h2>
        <Link to="/plant/stock">View stock <ArrowRight /></Link>
      </div>
      <ul className="px-2 py-2">
        {places.map((place) => (
          <li key={place.key}>
            <Link to={'/plant/stock?place=' + place.key} className="block rounded-lg px-3 py-2 hover:bg-muted">
              <span className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="font-medium">{place.label}</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {showCost && place.value > 0 && <span className="mr-3">{fmtMoney(place.value)}</span>}
                  <strong className="text-sm text-foreground">{place.items}</strong> {place.items === 1 ? 'item' : 'items'}
                </span>
              </span>
              <span className="block h-1.5 rounded-full bg-muted" aria-hidden>
                <span className="pms-level block h-full rounded-full" style={{ width: (100 * place.items / max) + '%' }} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Recent({ entries }) {
  return (
    <Card className="overflow-hidden">
      <div className="pms-panel-title">
        <h2>Latest stock entries</h2>
        <Link to="/plant/stock?view=ledger">Open ledger <ArrowRight /></Link>
      </div>
      {entries.length === 0 ? (
        <p className="px-6 py-8 text-center text-sm text-muted-foreground">No stock movements recorded yet.</p>
      ) : (
        <Table aria-label="Latest stock entries">
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead><TableHead>Item</TableHead><TableHead>Document</TableHead>
              <TableHead>Movement</TableHead><TableHead className="text-right">Quantity</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((m) => (
              <TableRow key={m._id}>
                <TableCell className="whitespace-nowrap text-muted-foreground">{fmtPaperDate(m.date)}</TableCell>
                <TableCell className="min-w-36 font-medium">{m.itemName} {m.reversal && <Chip tone="bad">Reversal</Chip>}</TableCell>
                <TableCell><span className="whitespace-nowrap font-mono text-xs">{m.docNo}</span>
                  <span className="block text-xs text-muted-foreground">{DOC_LABELS[m.docType]}</span>
                </TableCell>
                <TableCell><MoveRoute from={m.from} to={m.to} /></TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{fmtQty(m.qty, m.unit)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

export default function PlantOverview() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updated, setUpdated] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get('/pms/overview');
      setData(res.data.data);
      setUpdated(new Date());
      setError('');
    } catch (err) {
      setError(apiError(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => !document.hidden && load({ silent: true }), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const live = Boolean(data?.setup.goLiveDate);
  const closedToday = live && Boolean(data?.day?.todayClosed);
  return (
    <div>
      <h1 className="sr-only">Plant overview</h1>
      <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
        {data && <span className="mr-auto flex items-center gap-2 text-sm text-muted-foreground">
          <span className={cn('h-2 w-2 rounded-full', error ? 'bg-destructive' : closedToday ? 'bg-muted-foreground' : live ? 'bg-emerald-600' : 'bg-gold')} />
          {closedToday ? 'Plant closed for today' : live ? 'Plant live' : 'Setup in progress'} · Updated {updated?.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
        </span>}
        <Button variant="outline" disabled={loading} onClick={() => load()}>
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} /> Refresh
        </Button>
        {live && !closedToday && hasDesk(user, 'management') && (
          <Button variant="outline" asChild>
            <Link to="/plant/day-close"><Lock className="h-4 w-4" /> Close the day</Link>
          </Button>
        )}
        <QuickActions user={user} />
      </div>
      {closedToday && (
        <Link
          to="/plant/day-close"
          className="mb-4 flex items-center gap-3 rounded-xl border bg-muted/60 px-4 py-3 text-sm hover:bg-muted"
        >
          <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <strong>The plant is closed for today.</strong>{' '}
            Nothing more can be entered for today — new entries can be made from tomorrow. Management can reopen the day if something was missed.
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Link>
      )}
      {loading && !data ? (
        <div className="space-y-4" role="status" aria-label="Loading overview">
          <Skeleton className="h-28 w-full" /><Skeleton className="h-72 w-full" />
        </div>
      ) : data ? (
        <div className="space-y-5">
          {error && <p role="alert" className="text-sm text-destructive">Refresh failed. Showing the last available figures. {error}</p>}
          <Metrics tasks={data.tasks} alerts={data.alerts} />
          <SetupChecklist setup={data.setup} user={user} />
          <div className="grid gap-4 md:grid-cols-2">
            <Tasks tasks={data.tasks} />
            <Locations places={data.places} showCost={data.showCost} />
          </div>
          {hasDesk(user, 'production', 'planning', 'management') && <TodayTarget updated={updated} />}
          <Recent entries={data.recent} />
        </div>
      ) : (
        <LoadError what="the plant overview" error={error} onRetry={() => load()} />
      )}
    </div>
  );
}
