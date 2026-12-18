import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import {
  CIF_DEFAULT_FROM_PORT, CIF_LOAD_LABELS, CIF_LOAD_OPTIONS, canEnterCifRates,
} from '@/lib/constants';
import { CUR_SYMBOL, EXPORT_CURRENCIES, currencyDecimals } from '@/lib/currencies';
import { cn, formatDateTime } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import StatTile from '@/components/shared/StatTile';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import TableSkeleton from '@/components/shared/TableSkeleton';
import Pagination from '@/components/shared/Pagination';
import PortCombobox, { usePorts } from '@/components/shared/PortCombobox';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Anchor, Clock, Info, Loader2, Plus, RefreshCw, Search, ShieldCheck, Ship } from 'lucide-react';

// Requests are time-sensitive (a sales executive is waiting on each one), so
// the queue re-reads every minute while the page is open.
const POLL_MS = 60 * 1000;

const fmtMoney = (n, cur) =>
  `${CUR_SYMBOL[cur] || `${cur} `}${Number(n || 0).toLocaleString(cur === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: currencyDecimals(cur),
    maximumFractionDigits: currencyDecimals(cur),
  })}`;

/** "31 h left" / "45 min left" until a rate lapses. */
export function timeLeft(until) {
  const ms = new Date(until).getTime() - Date.now();
  if (!(ms > 0)) return 'expired';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${Math.max(mins, 1)} min left`;
  const hours = Math.floor(mins / 60);
  return `${hours} h left`;
}

/** "2 h" / "3 days" a request has been waiting. */
function waitingFor(since) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 60000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

const routeText = (r) => `${r.fromPort} → ${r.toPort}`;

/** Who asked, and from which lead. */
function Requesters({ requests }) {
  if (!requests?.length) return <span className="text-muted-foreground">Entered by the rate desk</span>;
  return (
    <div className="space-y-0.5">
      {requests.map((r, i) => (
        <p key={`${r.by?._id || i}-${r.leadRef}`} className="text-sm">
          {r.by?.name || 'Sales executive'}
          {r.leadRef && <span className="text-xs text-muted-foreground"> · {r.leadRef}</span>}
        </p>
      ))}
    </div>
  );
}

const NO_PORTS = { indian: [], overseas: [] };
const EMPTY_FORM = { fromPort: CIF_DEFAULT_FROM_PORT, toPort: '', loadOption: 'ft20', amount: '', currency: 'USD', note: '' };

/**
 * The rate entry form. With `source` (a waiting request, or a rate being
 * renewed) the route is fixed. So it is with `route` ({ fromPort, toPort,
 * loadOption }) — the route a lead's export step is on, when nobody has asked
 * for it yet. With neither, the rate user picks a route to add a rate before
 * anyone has asked.
 */
export function RateDialog({ open, source, route = null, ports = NO_PORTS, validHours, onClose, onSaved }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [last, setLast] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLast(null);
    // What this route was last quoted at, for reference while entering.
    const fetchLast = (r) =>
      api.get('/cif-rates/lookup', { params: { fromPort: r.fromPort, toPort: r.toPort, loadOption: r.loadOption } })
        .then((res) => setLast(res.data.data.last))
        .catch(() => {});
    if (!source) {
      setForm(route ? { ...EMPTY_FORM, ...route } : EMPTY_FORM);
      if (route) fetchLast(route);
      return;
    }
    setForm({
      fromPort: source.fromPort,
      toPort: source.toPort,
      loadOption: source.loadOption,
      amount: source.status === 'quoted' ? String(source.amount) : '',
      currency: source.status === 'quoted' ? source.currency : 'USD',
      note: '',
    });
    if (source.status === 'pending') fetchLast(source);
  }, [open, source, route?.fromPort, route?.toPort, route?.loadOption]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const validUntil = new Date(Date.now() + validHours * 60 * 60 * 1000);
  // The route is given (a request, a rate being renewed, or a lead's route).
  const fixed = source || route;
  const ready = Number(form.amount) > 0 && (fixed || form.toPort.trim().length >= 2);

  const submit = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/cif-rates', {
        ...(source
          ? { rateId: source._id }
          : { fromPort: form.fromPort.trim(), toPort: form.toPort.trim(), loadOption: form.loadOption }),
        amount: form.amount,
        currency: form.currency,
        note: form.note.trim(),
      });
      toast.success(data.message);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const title = !fixed ? 'Add a CIF rate' : source?.status === 'quoted' ? 'Enter a new rate for this route' : 'Enter the CIF rate';

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className="max-w-lg max-h-[92dvh] overflow-y-auto"
        // Adding a route: the first field is a port dropdown, and focusing it
        // on open would drop its list over the form before anything is read.
        onOpenAutoFocus={fixed ? undefined : (e) => { e.preventDefault(); e.currentTarget.focus(); }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {fixed
              ? `${routeText(fixed)} · ${CIF_LOAD_LABELS[fixed.loadOption]}`
              : 'For a route nobody has asked for yet — it is ready the moment a sales executive needs it.'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          {!fixed && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="rate-from">From port (India) *</Label>
                <PortCombobox
                  id="rate-from"
                  kind="Indian port"
                  options={ports.indian}
                  placeholder="Select the Indian port…"
                  value={form.fromPort}
                  onChange={(v) => setForm((f) => ({ ...f, fromPort: v }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rate-to">To port (outside India) *</Label>
                <PortCombobox
                  id="rate-to"
                  kind="destination port"
                  options={ports.overseas}
                  placeholder="Search port or country…"
                  value={form.toPort}
                  onChange={(v) => setForm((f) => ({ ...f, toPort: v }))}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Load option *</Label>
                <Select value={form.loadOption} onValueChange={(v) => setForm((f) => ({ ...f, loadOption: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CIF_LOAD_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="rate-amount">Freight + insurance *</Label>
            <Input
              id="rate-amount"
              type="number" min="0" step="any" inputMode="decimal"
              placeholder="Total for the shipment"
              value={form.amount}
              onChange={set('amount')}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Currency *</Label>
            <Select value={form.currency} onValueChange={(v) => setForm((f) => ({ ...f, currency: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {EXPORT_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="rate-note">Note for the sales team</Label>
            <Textarea id="rate-note" rows={2} maxLength={300} placeholder="Forwarder, sailing, anything they should know (optional)" value={form.note} onChange={set('note')} />
          </div>
        </div>

        {source?.status === 'pending' && (
          <div className="rounded-lg border bg-muted/30 p-3 text-sm">
            <p className="eyebrow mb-1">Waiting on this rate</p>
            <Requesters requests={source.requests} />
            {last && (
              <p className="mt-2 text-xs text-muted-foreground">
                Last rate for this route: {fmtMoney(last.amount, last.currency)}, entered {formatDateTime(last.quotedAt)}
                {last.quotedBy?.name ? ` by ${last.quotedBy.name}` : ''}.
              </p>
            )}
          </div>
        )}
        {!source && route && last && (
          <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
            Last rate for this route: {fmtMoney(last.amount, last.currency)}, entered {formatDateTime(last.quotedAt)}
            {last.quotedBy?.name ? ` by ${last.quotedBy.name}` : ''}.
          </p>
        )}

        <p className="text-xs text-muted-foreground">
          Enter the amount in the currency the forwarder quoted — the kit converts it to the quote currency at the
          day&rsquo;s exchange rate. The rate is valid for {validHours} hours: until {formatDateTime(validUntil)}.
          {source?.status === 'quoted' && ' It replaces the rate now in force for this route.'}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={!ready || busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            Save rate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The CIF rate desk: routes the sales team is waiting on, the rates in force
 * (48 hours each) and the history. Only the CIF rate user can enter a rate;
 * admins see the same screen read-only unless the desk is ticked on their own
 * account.
 */
export default function CifRates() {
  const { user } = useAuth();
  const canEnter = canEnterCifRates(user);
  const [tab, setTab] = useState('pending');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const ports = usePorts();
  // null = closed · { source } = answering / renewing a row · { source: null } = a new route
  const [dialog, setDialog] = useState(null);

  const fetchRates = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const params = { tab, page, limit: 20 };
      if (search) params.search = search;
      const { data } = await api.get('/cif-rates', { params });
      setRows(data.data);
      setMeta(data.meta);
      setLoadError('');
    } catch (err) {
      // A failed background re-read keeps what is on screen; a failed load
      // shows the error in place of the list (never as "nobody is waiting").
      if (!silent) setLoadError(apiError(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [tab, page, search]);

  useEffect(() => {
    const t = setTimeout(fetchRates, search ? 350 : 0);
    return () => clearTimeout(t);
  }, [fetchRates, search]);

  // Keep the queue current without a reload; held while the form is open so
  // the row being answered doesn't shift underneath it.
  const dialogOpen = useRef(false);
  dialogOpen.current = Boolean(dialog);
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden && !dialogOpen.current) fetchRates({ silent: true });
    }, POLL_MS);
    return () => clearInterval(t);
  }, [fetchRates]);

  const counts = meta?.counts || {};
  const validHours = meta?.validHours || 48;
  const pickTab = (v) => { setTab(v); setPage(1); };

  // The three queues as figures; each one opens its own list.
  const tiles = [
    { key: 'pending', label: 'Waiting for a rate', value: counts.pending, hint: 'Routes a sales executive has asked for', icon: Clock, tone: counts.pending == null ? 'muted' : counts.pending > 0 ? 'warning' : 'success' },
    { key: 'live', label: 'Rates in force', value: counts.live, hint: `Usable on a CIF kit · each valid ${validHours} h`, icon: Ship, tone: 'primary' },
    { key: 'history', label: 'Expired or replaced', value: counts.history, hint: 'Kept as the rate history', icon: Anchor, tone: 'muted' },
  ];

  return (
    <div className="space-y-4">
      <PageHeader title="CIF Rates" />

      {/* ---- first row: which list, finding a port, and the desk's actions ---- */}
      <div className="workspace-toolbar">
        <Tabs value={tab} onValueChange={pickTab}>
          <TabsList aria-label="Which rates" className="h-auto flex-wrap">
            <TabsTrigger value="pending">Waiting{counts.pending != null ? ` (${counts.pending})` : ''}</TabsTrigger>
            <TabsTrigger value="live">In force{counts.live != null ? ` (${counts.live})` : ''}</TabsTrigger>
            <TabsTrigger value="history">History{counts.history != null ? ` (${counts.history})` : ''}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input type="search" aria-label="Search a port" placeholder="Search a port…" className="pl-9" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => fetchRates()}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
          {canEnter && (
            <Button onClick={() => setDialog({ source: null })}>
              <Plus className="h-4 w-4" /> Add rate
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {tiles.map((t) => (
          <StatTile
            key={t.key}
            icon={t.icon}
            tone={t.tone}
            label={t.label}
            value={t.value ?? '—'}
            hint={t.hint}
            onClick={() => pickTab(t.key)}
            className={cn(tab === t.key && 'border-primary/50 ring-2 ring-primary/20')}
          />
        ))}
      </div>

      {!canEnter && (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertDescription>
            You can see the requests and the rates, but only the CIF rate user can enter a rate. An admin chooses who
            that is under Users, by ticking &ldquo;CIF Rate Desk&rdquo; on the account.
          </AlertDescription>
        </Alert>
      )}

      <Card className="overflow-hidden">
        {loading ? (
          <TableSkeleton rows={5} />
        ) : loadError ? (
          <LoadError bare what="the CIF rates" error={loadError} onRetry={() => fetchRates()} />
        ) : rows.length === 0 ? (
          search ? (
            <EmptyState icon={Search} title="No matching route" description="Try another port or country.">
              <Button variant="outline" onClick={() => { setSearch(''); setPage(1); }}>Clear search</Button>
            </EmptyState>
          ) : (
            <EmptyState
              icon={Anchor}
              title={tab === 'pending' ? 'Nobody is waiting for a rate' : tab === 'live' ? 'No rates in force' : 'No history yet'}
              description={
                tab === 'pending'
                  ? 'A route appears here the moment a sales executive asks for its CIF rate.'
                  : tab === 'live'
                    ? `Rates entered in the last ${validHours} hours show here until they lapse.`
                    : 'Rates move here once they expire or are replaced.'
              }
            />
          )
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Route</TableHead>
                  <TableHead className="hidden sm:table-cell">Load option</TableHead>
                  {tab !== 'pending' && <TableHead className="text-right">Freight + insurance</TableHead>}
                  <TableHead className="hidden md:table-cell">{tab === 'pending' ? 'Asked by' : 'Entered'}</TableHead>
                  <TableHead>{tab === 'pending' ? 'Waiting' : tab === 'live' ? 'Valid until' : 'Ended'}</TableHead>
                  {canEnter && <TableHead className="pr-5 text-right">Action</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const firstAsk = r.requests?.[0]?.at || r.createdAt;
                  const soon = tab === 'live' && new Date(r.validUntil).getTime() - Date.now() < 6 * 60 * 60 * 1000;
                  return (
                    <TableRow key={r._id}>
                      <TableCell className="pl-5">
                        <p className="font-medium">{routeText(r)}</p>
                        <p className="text-xs text-muted-foreground sm:hidden">{CIF_LOAD_LABELS[r.loadOption]}</p>
                        {r.note && <p className="text-xs text-muted-foreground mt-0.5 max-w-[280px]">{r.note}</p>}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell whitespace-nowrap">{CIF_LOAD_LABELS[r.loadOption]}</TableCell>
                      {tab !== 'pending' && (
                        <TableCell className="text-right tabular-nums font-medium whitespace-nowrap">{fmtMoney(r.amount, r.currency)}</TableCell>
                      )}
                      <TableCell className="hidden md:table-cell">
                        {tab === 'pending' ? (
                          <Requesters requests={r.requests} />
                        ) : (
                          <>
                            <p className="text-sm">{r.quotedBy?.name || '—'}</p>
                            <p className="text-xs text-muted-foreground">{formatDateTime(r.quotedAt)}</p>
                          </>
                        )}
                      </TableCell>
                      <TableCell>
                        {tab === 'pending' ? (
                          <>
                            <p className="text-sm font-medium text-amber-700 dark:text-amber-400">{waitingFor(firstAsk)}</p>
                            <p className="text-xs text-muted-foreground">since {formatDateTime(firstAsk)}</p>
                            <div className="md:hidden mt-1"><Requesters requests={r.requests} /></div>
                          </>
                        ) : tab === 'live' ? (
                          <>
                            <p className="text-sm">{formatDateTime(r.validUntil)}</p>
                            <p className={cn('text-xs', soon ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-muted-foreground')}>{timeLeft(r.validUntil)}</p>
                          </>
                        ) : (
                          <>
                            <Badge variant="outline">{r.supersededAt ? 'Replaced' : 'Expired'}</Badge>
                            <p className="text-xs text-muted-foreground mt-1">{formatDateTime(r.supersededAt || r.validUntil)}</p>
                          </>
                        )}
                      </TableCell>
                      {canEnter && (
                        <TableCell className="pr-5 text-right">
                          <Button size="sm" variant="outline" onClick={() => setDialog({ source: r })}>
                            {tab === 'pending' ? 'Enter rate' : tab === 'live' ? 'Update' : 'New rate'}
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>

      <RateDialog
        open={Boolean(dialog)}
        source={dialog?.source || null}
        ports={ports}
        validHours={validHours}
        onClose={() => setDialog(null)}
        onSaved={() => {
          fetchRates();
          ports.refresh(); // a port typed for the first time is a choice from now on
        }}
      />
    </div>
  );
}
