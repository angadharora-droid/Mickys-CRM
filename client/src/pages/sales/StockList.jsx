import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import useAutoRefresh from '@/lib/useAutoRefresh';
import { formatCurrency, formatDate, formatDateTime } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import Pagination from '@/components/shared/Pagination';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import TableSkeleton from '@/components/shared/TableSkeleton';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Search, Boxes, Upload, Loader2, CalendarDays, Truck, Users } from 'lucide-react';

const ALL = '__all__';
const AVAILABILITY_FILTERS = ['in', 'available', 'short'];

/**
 * The product code Tally sends for an item (its alias, e.g. SFG-006-250),
 * shown under the name wherever items are listed. Nothing is shown for an
 * item without one — the "Without code" filter is the list to work through.
 */
const CodeLine = ({ code }) =>
  code ? <p className="font-mono text-xs text-muted-foreground mt-0.5">{code}</p> : null;

/**
 * Cancelled orders never hold stock, so only these three ever reach the
 * drill-down. Same colours as the Sales Orders list, so a status reads
 * identically on both screens.
 */
const STATUS_STYLES = {
  open: 'bg-amber-100 text-amber-800 border-amber-200',
  confirmed: 'bg-sky-100 text-sky-800 border-sky-200',
  closed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
};

const STATUS_LABELS = { open: 'Open', confirmed: 'Confirmed', closed: 'Closed' };

/** "12.5 KG" style display: trim trailing zeros, keep the unit. */
const qty = (n, unit) => {
  const num = Number(n || 0);
  const s = Number.isInteger(num) ? num.toLocaleString('en-IN') : num.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  return unit ? `${s} ${unit}` : s;
};

/**
 * Available is the figure a salesperson promises against: red once it goes
 * negative (already oversold), amber at exactly zero (the next order oversells).
 */
const availableClass = (n) => (n < 0 ? 'text-red-600' : n === 0 ? 'text-amber-600' : '');

/** "2026-08-14" -> "Fri, 14 Aug 2026" */
const dateLabel = (d) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/** Day-wise opening/closing register built from the daily sync snapshots. */
function DailyView() {
  const [data, setData] = useState(null); // { date, dates, items }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const fetchDaily = useCallback(async (date, { silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get('/stock/daily', { params: date ? { date } : {} });
      setData(res.data.data);
      setError('');
    } catch (err) {
      if (!silent) {
        setError(apiError(err));
        toast.error(apiError(err));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { fetchDaily(); }, [fetchDaily]);
  // Re-reads the day on screen.
  useAutoRefresh((opts) => fetchDaily(data?.date, opts));

  if (loading && !data) return <Card><TableSkeleton rows={10} /></Card>;

  // A failed first load is not "no history yet".
  if (error && !data) return <LoadError what="the day-wise stock" error={error} onRetry={() => fetchDaily()} />;

  if (!data?.date) {
    return (
      <Card>
        <EmptyState
          icon={CalendarDays}
          title="No day-wise history yet"
          description="It builds up automatically — one snapshot per day, taken from each day's Tally sync. Check back after tomorrow's sync."
        />
      </Card>
    );
  }

  const q = search.trim().toLowerCase();
  const items = data.items.filter(
    (i) =>
      !q ||
      i.name.toLowerCase().includes(q) ||
      (i.code || '').toLowerCase().includes(q) ||
      (i.group || '').toLowerCase().includes(q)
  );
  const provisional = items.some((i) => !i.settled);

  return (
    <>
      <div className="workspace-toolbar mb-4">
        <Select value={data.date} onValueChange={(v) => fetchDaily(v)}>
          <SelectTrigger className="w-full sm:w-64" aria-label="Day"><SelectValue placeholder="Date" /></SelectTrigger>
          <SelectContent>
            {data.dates.map((d) => <SelectItem key={d} value={d}>{dateLabel(d)}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search items or codes"
            placeholder="Search items or codes…"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <Card>
        {loading ? (
          <TableSkeleton rows={10} />
        ) : items.length === 0 ? (
          <EmptyState icon={CalendarDays} title="No matching items" description="Try a different search." />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead className="hidden md:table-cell">Group</TableHead>
                  <TableHead className="text-right">Opening</TableHead>
                  <TableHead className="text-right">Closing</TableHead>
                  <TableHead className="text-right hidden sm:table-cell">Change</TableHead>
                  <TableHead className="text-right hidden lg:table-cell">Closing value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const delta = item.closingQty - item.openingQty;
                  return (
                    <TableRow key={item.name}>
                      <TableCell>
                        <p className="font-medium leading-tight">{item.name}</p>
                        <CodeLine code={item.code} />
                        <p className="text-xs text-muted-foreground md:hidden mt-0.5">{item.group || 'Ungrouped'}</p>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <Badge variant="secondary">{item.group || 'Ungrouped'}</Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {qty(item.openingQty, item.baseUnits)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-semibold">
                        {qty(item.closingQty, item.baseUnits)}{!item.settled && ' *'}
                      </TableCell>
                      <TableCell className={`text-right tabular-nums hidden sm:table-cell ${delta > 0 ? 'text-emerald-600' : delta < 0 ? 'text-red-600' : 'text-muted-foreground'}`}>
                        {delta > 0 ? '+' : ''}{qty(delta, item.baseUnits)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums hidden lg:table-cell">
                        {formatCurrency(item.closingValue)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {provisional && (
              <p className="px-4 py-3 text-xs text-muted-foreground border-t">
                * Closing is as of the day's last sync — it settles with the next morning's sync from Tally.
              </p>
            )}
          </>
        )}
      </Card>
    </>
  );
}

/**
 * Vendors (Sundry Creditors) / customers (Sundry Debtors) mirrored from
 * Tally — same shape, so one view serves both tabs.
 */
function LedgerView({ endpoint, icon, singular, plural, tallyGroup }) {
  const Icon = icon;
  const [ledgers, setLedgers] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const fetchLedgers = useCallback(({ silent = false } = {}) => {
    api.get(endpoint)
      .then((res) => { setLedgers(res.data.data); setError(''); })
      .catch((err) => {
        // A failed background refresh keeps the list on screen.
        if (silent) return;
        toast.error(apiError(err));
        setError(apiError(err));
      });
  }, [endpoint]);

  useEffect(() => { fetchLedgers(); }, [fetchLedgers]);
  // New ledgers created in Tally arrive with its 10-minute push.
  useAutoRefresh(fetchLedgers);

  // A failed load is not "none synced yet".
  if (ledgers === null && error) {
    return <LoadError what={`the ${plural}`} error={error} onRetry={() => { setError(''); fetchLedgers(); }} />;
  }
  if (ledgers === null) return <Card><TableSkeleton rows={10} /></Card>;

  if (ledgers.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={Icon}
          title={`No ${plural} synced yet`}
          description={`${plural[0].toUpperCase()}${plural.slice(1)} come from the ledgers under ${tallyGroup} in Tally. Load the updated mickys-stock.tdl on the Tally PC, then sync again to bring them in.`}
        />
      </Card>
    );
  }

  const q = search.trim().toLowerCase();
  const filtered = ledgers.filter(
    (l) => !q || l.name.toLowerCase().includes(q) || (l.group || '').toLowerCase().includes(q)
  );

  return (
    <>
      <div className="workspace-toolbar mb-4">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label={`Search ${plural}`}
            placeholder={`Search ${plural}…`}
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <p className="text-sm text-muted-foreground">
          {ledgers.length.toLocaleString('en-IN')} {plural} in Tally
        </p>
      </div>

      <Card>
        {filtered.length === 0 ? (
          <EmptyState icon={Icon} title={`No matching ${plural}`} description="Try a different search." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{singular}</TableHead>
                <TableHead className="hidden sm:table-cell">Group</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((l) => (
                <TableRow key={l._id}>
                  <TableCell>
                    <p className="font-medium leading-tight">{l.name}</p>
                    <p className="text-xs text-muted-foreground sm:hidden mt-0.5">{l.group || '—'}</p>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Badge variant="secondary">{l.group || '—'}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

/**
 * The orders holding one item, oldest first. Opened from a stock row that
 * shows an on-order quantity; the quantities listed here always add up to that
 * figure, because the server answers both from the same reserving rule.
 */
function ReservationsDialog({ item, onClose }) {
  const [data, setData] = useState(null);

  useEffect(() => {
    if (!item) return undefined;
    let live = true;
    setData(null);
    api.get('/stock/reservations', { params: { name: item.name } })
      .then((res) => { if (live) setData(res.data.data); })
      .catch((err) => { toast.error(apiError(err)); onClose(); });
    return () => { live = false; };
  }, [item, onClose]);

  const units = data?.item?.baseUnits ?? item?.baseUnits;

  return (
    <Dialog open={Boolean(item)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-base pr-6">{item?.name}</DialogTitle>
          <DialogDescription>
            {item?.code ? <span className="font-mono">{item.code}</span> : null}
            {item?.code ? ' · ' : ''}Sales orders holding this item
          </DialogDescription>
        </DialogHeader>

        {!data ? (
          <TableSkeleton rows={4} />
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 rounded-xl bg-muted p-3 text-center">
              <div>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">In Tally</p>
                <p className="mt-0.5 font-semibold tabular-nums">{qty(data.item.closingQty, units)}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">On order</p>
                <p className="mt-0.5 font-semibold tabular-nums text-amber-600">{qty(data.item.reservedQty, units)}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Available</p>
                <p className={`mt-0.5 font-semibold tabular-nums ${availableClass(data.item.availableQty)}`}>
                  {qty(data.item.availableQty, units)}
                </p>
              </div>
            </div>

            {data.orders.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                No orders are holding this item any more.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead className="hidden sm:table-cell">Status</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.orders.map((o) => (
                    <TableRow key={o._id}>
                      <TableCell>
                        <p className="font-medium leading-tight">{o.number}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {o.customerName} · {formatDate(o.createdAt)}
                        </p>
                        <Badge variant="outline" className={`border mt-1 sm:hidden ${STATUS_STYLES[o.status] || ''}`}>
                          {STATUS_LABELS[o.status] || o.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <Badge variant="outline" className={`border ${STATUS_STYLES[o.status] || ''}`}>
                          {STATUS_LABELS[o.status] || o.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-semibold">{qty(o.qty, units)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}

            <p className="text-xs text-muted-foreground">
              A closed order keeps holding stock until Tally has been synced after the invoice was raised,
              so the same goods are never promised twice.
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function StockList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState([]);
  const [meta, setMeta] = useState(null);
  const [groups, setGroups] = useState([]);
  const [lastSync, setLastSync] = useState(null);
  const [orphans, setOrphans] = useState(null);
  const [codedCount, setCodedCount] = useState(null); // items carrying a product code
  const [codeFilter, setCodeFilter] = useState(ALL); // ALL | 'true' | 'false'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState(ALL);
  // ALL | 'in' | 'available' | 'short'; seeded from the URL so the overview
  // dashboard can link straight to the short items.
  const [stockFilter, setStockFilter] = useState(() => {
    const from = searchParams.get('availability');
    return AVAILABILITY_FILTERS.includes(from) ? from : ALL;
  });
  const [reserveItem, setReserveItem] = useState(null);
  const [view, setView] = useState('live');
  const fileRef = useRef(null);

  const closeReservations = useCallback(() => setReserveItem(null), []);

  const changeStockFilter = (value) => {
    setStockFilter(value);
    setPage(1);
    setSearchParams(value === ALL ? {} : { availability: value }, { replace: true });
  };

  const fetchMetaData = useCallback(async () => {
    try {
      const [groupsRes, summaryRes] = await Promise.all([
        api.get('/stock/groups'),
        api.get('/stock/summary'),
      ]);
      setGroups(groupsRes.data.data);
      setLastSync(summaryRes.data.data.lastSync);
      setOrphans(summaryRes.data.data.orphanReservations);
      setCodedCount(summaryRes.data.data.totals?.codedItems ?? null);
    } catch {
      // Non-fatal: the list itself still loads.
    }
  }, []);

  const fetchItems = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const params = { page, limit: 20 };
      if (search) params.search = search;
      if (group !== ALL) params.group = group;
      // 'in' keeps using the original inStock param so the plain closing-qty
      // filter behaves exactly as it always has.
      if (stockFilter === 'in') params.inStock = 'true';
      else if (stockFilter !== ALL) params.availability = stockFilter;
      if (codeFilter !== ALL) params.coded = codeFilter;
      const { data } = await api.get('/stock', { params });
      setItems(data.data);
      setMeta(data.meta);
      setError('');
    } catch (err) {
      if (!silent) {
        setError(apiError(err));
        toast.error(apiError(err));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [page, search, group, stockFilter, codeFilter]);

  useEffect(() => {
    fetchMetaData();
  }, [fetchMetaData]);

  useEffect(() => {
    const t = setTimeout(fetchItems, search ? 350 : 0);
    return () => clearTimeout(t);
  }, [fetchItems, search]);
  useAutoRefresh((opts) => {
    fetchItems(opts);
    fetchMetaData();
  });

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file
    if (!file) return;
    setUploading(true);
    try {
      const xml = await file.text();
      const { data } = await api.post('/stock/sync', { xml });
      toast.success(data.message);
      setPage(1);
      await Promise.all([fetchItems(), fetchMetaData()]);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setUploading(false);
    }
  };

  const filtered = Boolean(search) || group !== ALL || stockFilter !== ALL || codeFilter !== ALL;

  return (
    <div>
      <PageHeader title="Stock from Tally" />

      <Tabs value={view} onValueChange={setView}>
        {/* The first row: which list, when Tally last synced, and the upload. */}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <TabsList>
            <TabsTrigger value="live">Live stock</TabsTrigger>
            <TabsTrigger value="daily">Day-wise</TabsTrigger>
            <TabsTrigger value="vendors">Vendors</TabsTrigger>
            <TabsTrigger value="customers">Customers</TabsTrigger>
          </TabsList>
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            {lastSync
              ? `Last synced ${formatDateTime(lastSync.at)} · ${lastSync.itemCount} items (${lastSync.source === 'push' ? 'Tally push' : 'manual upload'})` +
                (codedCount != null ? ` · product codes on ${codedCount}` : '')
              : 'Upload the Mickys Stock Export XML from Tally to bring your inventory in'}
          </p>
          <input ref={fileRef} type="file" accept=".xml,text/xml,application/xml" className="hidden" onChange={handleUpload} />
          <Button onClick={() => fileRef.current?.click()} disabled={uploading}>
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {uploading ? 'Syncing…' : 'Upload Tally XML'}
          </Button>
        </div>

        <TabsContent value="live" className="mt-0">
          <div className="workspace-toolbar mb-4">
            <div className="relative min-w-[14rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Search items or codes"
                placeholder="Search items or codes…"
                className="pl-9"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              />
            </div>
            <Select value={group} onValueChange={(v) => { setGroup(v); setPage(1); }}>
              <SelectTrigger className="w-full sm:w-48" aria-label="Group"><SelectValue placeholder="Group" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All groups</SelectItem>
                {groups.map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={stockFilter} onValueChange={changeStockFilter}>
              <SelectTrigger className="w-full sm:w-44" aria-label="Availability"><SelectValue placeholder="Availability" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All items</SelectItem>
                <SelectItem value="in">In stock only</SelectItem>
                <SelectItem value="available">Available to sell</SelectItem>
                <SelectItem value="short">Short (oversold)</SelectItem>
              </SelectContent>
            </Select>
            <Select value={codeFilter} onValueChange={(v) => { setCodeFilter(v); setPage(1); }}>
              <SelectTrigger className="w-full sm:w-48" aria-label="Product code"><SelectValue placeholder="Product code" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Coded or not</SelectItem>
                <SelectItem value="true">With product code</SelectItem>
                <SelectItem value="false">Without product code</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Card className="overflow-hidden">
            {loading ? (
              <TableSkeleton rows={10} />
            ) : error ? (
              <LoadError bare what="the stock list" error={error} onRetry={() => fetchItems()} />
            ) : items.length === 0 ? (
              <EmptyState
                icon={filtered ? Search : Boxes}
                title={meta?.total === 0 && !filtered ? 'No stock data yet' : 'No matching items'}
                description={
                  meta?.total === 0 && !filtered
                    ? 'Export the report from Tally (Mickys Stock Export → Alt+E → XML) and upload the file here.'
                    : 'Try a different search or filter.'
                }
              >
                {filtered && (
                  <Button
                    variant="outline"
                    onClick={() => { setSearch(''); setGroup(ALL); setCodeFilter(ALL); changeStockFilter(ALL); }}
                  >
                    Clear filters
                  </Button>
                )}
              </EmptyState>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Item</TableHead>
                      <TableHead className="hidden md:table-cell">Group</TableHead>
                      <TableHead className="text-right hidden xl:table-cell">Opening</TableHead>
                      <TableHead className="text-right hidden lg:table-cell">Inward</TableHead>
                      <TableHead className="text-right hidden lg:table-cell">Outward</TableHead>
                      <TableHead className="text-right">Closing</TableHead>
                      <TableHead className="text-right hidden sm:table-cell">On order</TableHead>
                      <TableHead className="text-right">Available</TableHead>
                      <TableHead className="text-right hidden xl:table-cell">Rate</TableHead>
                      <TableHead className="text-right hidden md:table-cell">Value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => {
                      const held = item.reservedQty > 0;
                      return (
                        <TableRow
                          key={item._id}
                          className={held ? 'cursor-pointer' : undefined}
                          title={held ? 'See which orders are holding this item' : undefined}
                          onClick={held ? () => setReserveItem(item) : undefined}
                        >
                          <TableCell>
                            <p className="font-medium leading-tight">{item.name}</p>
                            <CodeLine code={item.code} />
                            <p className="text-xs text-muted-foreground md:hidden mt-0.5">{item.group || 'Ungrouped'}</p>
                            {held && (
                              <p className="text-xs text-amber-600 sm:hidden mt-0.5">
                                {qty(item.reservedQty, item.baseUnits)} on order
                              </p>
                            )}
                          </TableCell>
                          <TableCell className="hidden md:table-cell">
                            <Badge variant="secondary">{item.group || 'Ungrouped'}</Badge>
                          </TableCell>
                          <TableCell className="text-right tabular-nums hidden xl:table-cell">
                            {qty(item.openingQty, item.baseUnits)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums hidden lg:table-cell">
                            {qty(item.inwardQty, item.baseUnits)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums hidden lg:table-cell">
                            {qty(item.outwardQty, item.baseUnits)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums text-muted-foreground">
                            {qty(item.closingQty, item.baseUnits)}
                          </TableCell>
                          <TableCell className={`text-right tabular-nums hidden sm:table-cell ${held ? 'text-amber-600' : 'text-muted-foreground'}`}>
                            {qty(item.reservedQty, item.baseUnits)}
                          </TableCell>
                          <TableCell className={`text-right tabular-nums font-semibold ${availableClass(item.availableQty)}`}>
                            {qty(item.availableQty, item.baseUnits)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums hidden xl:table-cell">
                            {item.closingRate
                              ? `${formatCurrency(item.closingRate)}${item.baseUnits ? `/${item.baseUnits}` : ''}`
                              : '—'}
                          </TableCell>
                          <TableCell className="text-right tabular-nums hidden md:table-cell">
                            {formatCurrency(item.closingValue)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <div className="px-4 py-3 text-xs text-muted-foreground border-t space-y-1">
                  <p>
                    Closing is what Tally holds. On order is what is already promised on sales orders that have not
                    reached Tally yet. Available = Closing − On order, so it is what you can still sell today; a red
                    figure means more has been sold than there is stock for. Tap any row with an on-order quantity to
                    see which orders are holding it.
                  </p>
                  <p>
                    The product code under an item&rsquo;s name is its alias in Tally (Stock Item → alias, e.g.
                    SFG-006-250). Add or correct it there and the next sync brings it in; use the &ldquo;Without
                    product code&rdquo; filter to see which items still need one.
                  </p>
                  {orphans?.items > 0 && (
                    <p>
                      {orphans.items} item{orphans.items === 1 ? '' : 's'} on order ({qty(orphans.qty)} in total) are no
                      longer in Tally&rsquo;s stock list — renamed or removed there — so they cannot be shown above.
                    </p>
                  )}
                </div>
                <Pagination meta={meta} onPageChange={setPage} />
              </>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="daily" className="mt-0">
          <DailyView />
        </TabsContent>

        <TabsContent value="vendors" className="mt-0">
          <LedgerView
            endpoint="/stock/vendors"
            icon={Truck}
            singular="Vendor"
            plural="vendors"
            tallyGroup="Sundry Creditors"
          />
        </TabsContent>

        <TabsContent value="customers" className="mt-0">
          <LedgerView
            endpoint="/stock/customers"
            icon={Users}
            singular="Customer"
            plural="customers"
            tallyGroup="Sundry Debtors"
          />
        </TabsContent>
      </Tabs>

      <ReservationsDialog item={reserveItem} onClose={closeReservations} />
    </div>
  );
}
