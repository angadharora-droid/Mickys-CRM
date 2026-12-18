import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { DOC_LABELS, LOCATION_LABELS, STOCK_LOCATIONS, fmtMoney, fmtPaperDate, fmtQty, locationLabel } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import TableSkeleton from '@/components/shared/TableSkeleton';
import Pagination from '@/components/shared/Pagination';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Chip, ExpiryChip, FilterChip, LowChip, MoveRoute, Segmented, TypeChip } from '@/components/plant/PlantBits';
import ItemCardDialog from '@/components/plant/ItemCardDialog';
import LoadError from '@/components/plant/LoadError';
import { Boxes, CalendarClock, ChevronRight, ScrollText, RefreshCw, Search, TriangleAlert, X } from 'lucide-react';

const POLL_MS = 60 * 1000;

/** The batch of a row that runs out first (only batches still holding stock). */
const nearestExpiry = (row, expiry) =>
  row.lots
    .filter((l) => l.expiryDate && l.qty > 0 && (expiry !== 'soon' || !l.expired))
    .map((l) => l.expiryDate)
    .sort()[0] || null;

const batchCount = (row) => row.lots.filter((l) => l.lotNo && l.qty > 0).length;

/** Search box with a clear button; 44px tall on a phone. */
function SearchBox({ value, onChange, placeholder, className }) {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        className="h-11 pl-9 pr-9 sm:h-10 [&::-webkit-search-cancel-button]:hidden"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange('')}
          className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stock: what each place holds right now
// ---------------------------------------------------------------------------

function StockView({ params, setParam, reloadKey }) {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const search = params.get('q') || '';
  const [cardItem, setCardItem] = useState(null);

  const place = STOCK_LOCATIONS.includes(params.get('place')) ? params.get('place') : 'all';
  const lowOnly = params.get('low') === '1';
  const expiry = params.get('expiry');
  const expiryOnly = ['1', 'soon', 'expired'].includes(expiry);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get('/pms/stock');
      setRows(res.data.data);
      setMeta(res.data.meta);
      setError('');
    } catch (err) {
      setError(apiError(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, reloadKey]);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && load({ silent: true }), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const showCost = Boolean(meta?.showCost);
  const warnDays = meta?.expiryWarnDays ?? 30;

  // The whole plant is read once; the chips and the search only narrow it, so
  // every filter answers at once and each chip can carry its own count.
  const counts = useMemo(() => {
    const c = { all: 0 };
    for (const r of rows) {
      c.all += 1;
      c[r.location] = (c[r.location] || 0) + 1;
    }
    return c;
  }, [rows]);
  const lowCount = useMemo(() => rows.filter((r) => r.low).length, [rows]);
  const soonCount = rows.filter((r) => r.expiring > 0).length;
  const expiredCount = rows.filter((r) => r.expired > 0).length;
  const expiryCount = useMemo(() => rows.filter((r) => r.expiring > 0 || r.expired > 0).length, [rows]);

  const shown = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      if (place !== 'all' && r.location !== place) return false;
      if (lowOnly && !r.low) return false;
      if (expiry === 'soon' && !r.expiring) return false;
      if (expiry === 'expired' && !r.expired) return false;
      if (expiryOnly && !(r.expiring > 0 || r.expired > 0)) return false;
      if (!terms.length) return true;
      const hay = `${r.item.name} ${r.item.code} ${r.item.category || ''} ${r.lots.map((l) => l.lotNo).join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [rows, place, lowOnly, expiryOnly, expiry, search]);

  const shownValue = showCost ? shown.reduce((s, r) => s + (r.value || 0), 0) : 0;
  const filtered = place !== 'all' || lowOnly || expiryOnly || search.trim();
  const clearAll = () => {
    setParam({ place: null, low: null, expiry: null, q: null });
  };

  return (
    <>
      <Card className="pms-filter-box mb-4 space-y-3 p-4">
        <SearchBox value={search} onChange={(value) => setParam({ q: value })} placeholder="Search item, code or batch no." />
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="group" aria-label="Filter by place">
          <span className="pms-filter-label">Location</span>
          <FilterChip className="shrink-0" active={place === 'all'} onClick={() => setParam({ place: null })} count={counts.all}>
            Everywhere
          </FilterChip>
          {STOCK_LOCATIONS.map((key) => (
            <FilterChip key={key} className="shrink-0" active={place === key} onClick={() => setParam({ place: place === key ? null : key })} count={counts[key] || 0}>
              {LOCATION_LABELS[key]}
            </FilterChip>
          ))}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show only">
          <span className="pms-filter-label">Alerts</span>
          <FilterChip active={lowOnly} onClick={() => setParam({ low: lowOnly ? null : true })} count={lowCount}>
            <TriangleAlert className="h-3.5 w-3.5" /> Below minimum
          </FilterChip>
          <FilterChip active={expiry === '1'} onClick={() => setParam({ expiry: expiry === '1' ? null : true })} count={expiryCount}>
            <CalendarClock className="h-3.5 w-3.5" /> All expiry alerts
          </FilterChip>
          <FilterChip active={expiry === 'soon'} onClick={() => setParam({ expiry: expiry === 'soon' ? null : 'soon' })} count={soonCount}>Expiring soon</FilterChip>
          <FilterChip active={expiry === 'expired'} onClick={() => setParam({ expiry: expiry === 'expired' ? null : 'expired' })} count={expiredCount}>Expired</FilterChip>
        </div>
      </Card>

      {!loading && error && rows.length > 0 && (
        <p className="mb-3 text-sm text-destructive" role="alert">Refresh failed. Showing the last available stock. {error}</p>
      )}
      {!loading && rows.length > 0 && (
        <p className="mb-2 px-1 text-sm text-muted-foreground" aria-live="polite">
          <span className="font-semibold text-foreground">{shown.length}</span> line{shown.length === 1 ? '' : 's'}
          {filtered ? ` of ${rows.length}` : ''}
          {showCost && <> · worth <span className="font-semibold tabular-nums text-foreground">{fmtMoney(shownValue)}</span></>}
          {filtered && (
            <button type="button" onClick={clearAll} className="ml-2 font-medium text-primary underline-offset-4 hover:underline">
              Clear filters
            </button>
          )}
        </p>
      )}

      <Card>
        {loading ? (
          <TableSkeleton rows={6} />
        ) : rows.length === 0 && error ? (
          <LoadError bare what="the stock" error={error} onRetry={() => load()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Boxes}
            title="No stock yet"
            description="Stock appears here once the opening stock is posted. Until then there is nothing to show — no figure is ever typed in by hand."
          />
        ) : shown.length === 0 ? (
          <EmptyState icon={Search} title="Nothing matches" description="No stock line fits these filters.">
            <Button variant="outline" onClick={clearAll}>Clear filters</Button>
          </EmptyState>
        ) : (
          <>
            {/* Phone: one tappable row per stock line */}
            <ul className="divide-y md:hidden">
              {shown.map((r) => {
                const exp = nearestExpiry(r, expiry);
                const n = batchCount(r);
                return (
                  <li key={`${r.item._id}-${r.location}`}>
                    <button
                      type="button"
                      onClick={() => setCardItem(r.item._id)}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/30 focus-visible:bg-accent/30 focus-visible:outline-none"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium leading-snug">{r.item.name}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="font-mono">{r.item.code}</span>
                          <span>{locationLabel(r.location)}</span>
                          {n > 0 && <span>{n} batch{n === 1 ? '' : 'es'}</span>}
                        </span>
                        {(r.low || r.expiring > 0 || r.expired > 0) && (
                          <span className="mt-1.5 flex flex-wrap gap-1.5">
                            {r.low && <LowChip />}
                            {(r.expiring > 0 || r.expired > 0) && <ExpiryChip date={exp} warnDays={warnDays} />}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className={cn('block font-semibold tabular-nums', !(r.qty > 0) && 'text-muted-foreground')}>{fmtQty(r.qty, r.item.unit)}</span>
                        {showCost && r.value > 0 && <span className="block text-xs tabular-nums text-muted-foreground">{fmtMoney(r.value)}</span>}
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Desktop: the same lines as a table */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead>Place</TableHead>
                    <TableHead>Batches</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead className="text-right">Minimum</TableHead>
                    {showCost && <TableHead className="text-right">Value</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((r) => {
                    const exp = nearestExpiry(r, expiry);
                    const n = batchCount(r);
                    return (
                      <TableRow key={`${r.item._id}-${r.location}`} className="cursor-pointer" onClick={() => setCardItem(r.item._id)}>
                        <TableCell>
                          <button type="button" className="text-left font-medium hover:text-primary focus-visible:underline focus-visible:outline-none" onClick={(e) => { e.stopPropagation(); setCardItem(r.item._id); }}>
                            {r.item.name}
                          </button>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span className="font-mono">{r.item.code}</span>
                            <TypeChip type={r.item.type} />
                            {r.low && <LowChip />}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{locationLabel(r.location)}</TableCell>
                        <TableCell>
                          {n === 0 ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              <span>{n} batch{n === 1 ? '' : 'es'}</span>
                              {r.expiring > 0 || r.expired > 0
                                ? <ExpiryChip date={exp} warnDays={warnDays} />
                                : exp && <span className="text-xs text-muted-foreground">first exp. {formatDate(exp)}</span>}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={cn('whitespace-nowrap text-right font-semibold tabular-nums', !(r.qty > 0) && 'text-muted-foreground')}>
                          {fmtQty(r.qty, r.item.unit)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">
                          {r.item.minLevel > 0 ? fmtQty(r.item.minLevel, r.item.unit) : '—'}
                        </TableCell>
                        {showCost && <TableCell className="whitespace-nowrap text-right tabular-nums">{r.value > 0 ? fmtMoney(r.value) : '—'}</TableCell>}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </Card>

      <ItemCardDialog itemId={cardItem} onClose={() => setCardItem(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Ledger: every entry that moved stock, newest first
// ---------------------------------------------------------------------------

function LedgerView({ reloadKey }) {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState({ search: '', docType: 'all', location: 'all', from: '', to: '' });
  const set = (patch) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };

  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    try {
      const params = { page, limit: 50 };
      if (filters.search.trim()) params.search = filters.search.trim();
      if (filters.docType !== 'all') params.docType = filters.docType;
      if (filters.location !== 'all') params.location = filters.location;
      if (filters.from) params.from = filters.from;
      if (filters.to) params.to = filters.to;
      const res = await api.get('/pms/stock/ledger', { params });
      if (current !== request.current) return;
      setRows(res.data.data);
      setMeta(res.data.meta);
      setError('');
    } catch (err) {
      if (current === request.current) setError(apiError(err));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [page, filters]);

  useEffect(() => {
    setLoading(true);
    const t = setTimeout(load, filters.search ? 350 : 0);
    return () => { clearTimeout(t); request.current++; };
  }, [load, filters.search, reloadKey]);

  const showCost = Boolean(meta?.showCost);
  const filtered = filters.search || filters.docType !== 'all' || filters.location !== 'all' || filters.from || filters.to;

  return (
    <>
      <Card className="mb-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_170px_190px_150px_150px]">
          <SearchBox className="sm:col-span-2 xl:col-span-1" value={filters.search} onChange={(v) => set({ search: v })} placeholder="Search paper no., item or batch" />
          <div className="space-y-1 lg:space-y-0">
            <Label className="text-xs text-muted-foreground xl:sr-only">Kind of entry</Label>
            <Select value={filters.docType} onValueChange={(v) => set({ docType: v })}>
              <SelectTrigger className="h-11 sm:h-10" aria-label="Kind of entry"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All entries</SelectItem>
                {Object.entries(DOC_LABELS).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 lg:space-y-0">
            <Label className="text-xs text-muted-foreground xl:sr-only">Place</Label>
            <Select value={filters.location} onValueChange={(v) => set({ location: v })}>
              <SelectTrigger className="h-11 sm:h-10" aria-label="Place"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any place</SelectItem>
                {STOCK_LOCATIONS.map((k) => <SelectItem key={k} value={k}>{LOCATION_LABELS[k]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 lg:space-y-0">
            <Label htmlFor="ledger-from" className="text-xs text-muted-foreground xl:sr-only">From date</Label>
            <Input id="ledger-from" type="date" className="h-11 sm:h-10" value={filters.from} max={filters.to || undefined} onChange={(e) => set({ from: e.target.value })} />
          </div>
          <div className="space-y-1 lg:space-y-0">
            <Label htmlFor="ledger-to" className="text-xs text-muted-foreground xl:sr-only">To date</Label>
            <Input id="ledger-to" type="date" className="h-11 sm:h-10" value={filters.to} min={filters.from || undefined} onChange={(e) => set({ to: e.target.value })} />
          </div>
        </div>
      </Card>

      <Card>
        {loading ? (
          <TableSkeleton rows={6} />
        ) : error ? (
          <LoadError bare what="the stock ledger" error={error} onRetry={load} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title={filtered ? 'No entry matches' : 'The ledger is empty'}
            description={filtered ? 'Try a wider date range or fewer filters.' : 'Every receipt, issue, production and dispatch entry is listed here once stock starts moving.'}
          >
            {filtered && (
              <Button variant="outline" onClick={() => set({ search: '', docType: 'all', location: 'all', from: '', to: '' })}>Clear filters</Button>
            )}
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y md:hidden">
              {rows.map((m) => (
                <li key={m._id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-medium leading-snug">{m.itemName}</p>
                    <MoveRoute from={m.from} to={m.to} className="text-xs" />
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <span className="font-mono font-semibold text-foreground">{m.docNo}</span> · {DOC_LABELS[m.docType] || m.docType}
                      {m.lotNo ? ` · batch ${m.lotNo}` : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">{fmtPaperDate(m.date)}{m.createdBy?.name ? ` · ${m.createdBy.name}` : ''}</p>
                    {m.reversal && <Chip tone="bad" className="mt-1">Reversal</Chip>}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-semibold tabular-nums">{fmtQty(m.qty, m.unit)}</p>
                    {showCost && m.value > 0 && <p className="text-xs tabular-nums text-muted-foreground">{fmtMoney(m.value)}</p>}
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Paper</TableHead>
                    <TableHead>Item</TableHead>
                    <TableHead>Moved</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    {showCost && <TableHead className="text-right">Value</TableHead>}
                    <TableHead className="hidden xl:table-cell">By</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((m) => (
                    <TableRow key={m._id}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{fmtPaperDate(m.date)}</TableCell>
                      <TableCell>
                        <p className="font-mono text-sm font-semibold">{m.docNo}</p>
                        <p className="text-xs text-muted-foreground">{DOC_LABELS[m.docType] || m.docType}</p>
                        {m.reversal && <Chip tone="bad" className="mt-1">Reversal</Chip>}
                      </TableCell>
                      <TableCell>
                        <p className="font-medium">{m.itemName}</p>
                        {m.lotNo && <p className="font-mono text-xs text-muted-foreground">batch {m.lotNo}</p>}
                      </TableCell>
                      <TableCell><MoveRoute from={m.from} to={m.to} /></TableCell>
                      <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">{fmtQty(m.qty, m.unit)}</TableCell>
                      {showCost && <TableCell className="whitespace-nowrap text-right tabular-nums">{m.value > 0 ? fmtMoney(m.value) : '—'}</TableCell>}
                      <TableCell className="hidden text-sm text-muted-foreground xl:table-cell">{m.createdBy?.name || '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>
    </>
  );
}

/**
 * Stock as the entries give it: what each place holds (by item and batch),
 * and the ledger of every entry behind those figures. The filters live in
 * the address so an alert on the overview opens straight onto its lines.
 */
export default function PlantStock() {
  const [params, setParams] = useSearchParams();
  const [reloadKey, setReloadKey] = useState(0);
  const view = params.get('view') === 'ledger' ? 'ledger' : 'stock';

  const setParam = useCallback((patch) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === '' || v === false) next.delete(k);
        else next.set(k, v === true ? '1' : String(v));
      }
      return next;
    }, { replace: true });
  }, [setParams]);

  return (
    <div>
      <PageHeader title="Stock & Ledger">
        <Button variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}><RefreshCw /> Refresh</Button>
      </PageHeader>

      <div className="pms-view-tabs">
      <Segmented
        aria-label="View"
        className="sm:max-w-xs"
        value={view}
        onChange={(v) => setParam({ view: v === 'ledger' ? 'ledger' : null })}
        options={[{ value: 'stock', label: 'In stock now' }, { value: 'ledger', label: 'Ledger' }]}
      />
      </div>

      {view === 'stock'
        ? <StockView params={params} setParam={setParam} reloadKey={reloadKey} />
        : <LedgerView reloadKey={reloadKey} />}
    </div>
  );
}
