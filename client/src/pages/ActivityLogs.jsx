import { Fragment, useCallback, useEffect, useState } from 'react';
import api, { apiError } from '@/lib/api';
import { ROLE_LABELS } from '@/lib/constants';
import { formatDateTime } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import Pagination from '@/components/shared/Pagination';
import EmptyState from '@/components/shared/EmptyState';
import TableSkeleton from '@/components/shared/TableSkeleton';
import LoadError from '@/components/shared/LoadError';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronRight, Search, ScrollText, X } from 'lucide-react';

const ALL = '__all__';
const ENTITIES = ['User', 'Customer', 'Product', 'PurchaseOrder', 'Setting'];

export default function ActivityLogs() {
  const [logs, setLogs] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [entity, setEntity] = useState(ALL);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [expandedRows, setExpandedRows] = useState({});

  const toggleRow = (id) => {
    setExpandedRows((current) => ({ ...current, [id]: !current[id] }));
  };

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = { page, limit: 20 };
      if (search) params.search = search;
      if (entity !== ALL) params.entity = entity;
      if (dateFrom) params.dateFrom = dateFrom;
      if (dateTo) params.dateTo = dateTo;
      const { data } = await api.get('/activity-logs', { params });
      setLogs(data.data);
      setMeta(data.meta);
      setLoadError('');
    } catch (err) {
      setLoadError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [page, search, entity, dateFrom, dateTo]);

  useEffect(() => {
    const t = setTimeout(fetchLogs, search ? 350 : 0);
    return () => clearTimeout(t);
  }, [fetchLogs, search]);

  const filtered = Boolean(search || dateFrom || dateTo) || entity !== ALL;
  const clearFilters = () => { setSearch(''); setEntity(ALL); setDateFrom(''); setDateTo(''); setPage(1); };

  return (
    <div className="space-y-4">
      <PageHeader title="Activity Logs" />

      {/* ---- first row: finding an entry ---- */}
      <div className="workspace-toolbar">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search details"
            placeholder="Search details…"
            className="pl-9"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <Select value={entity} onValueChange={(v) => { setEntity(v); setPage(1); }}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Entity"><SelectValue placeholder="Entity" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All entities</SelectItem>
            {ENTITIES.map((e) => <SelectItem key={e} value={e}>{e}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">From</span>
          <Input type="date" aria-label="From date" className="w-40" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} />
          <span className="text-muted-foreground">to</span>
          <Input type="date" aria-label="To date" className="w-40" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} />
        </div>
        {filtered && (
          <Button variant="ghost" onClick={clearFilters}>
            <X className="h-4 w-4" /> Clear
          </Button>
        )}
      </div>

      <Card className="overflow-hidden">
        {loading ? (
          <TableSkeleton rows={10} />
        ) : loadError ? (
          <LoadError bare what="the activity logs" error={loadError} onRetry={fetchLogs} />
        ) : logs.length === 0 ? (
          filtered ? (
            <EmptyState icon={Search} title="No matching entry" description="Try other words, another entity or other dates.">
              <Button variant="outline" onClick={clearFilters}>Clear filters</Button>
            </EmptyState>
          ) : (
            <EmptyState icon={ScrollText} title="No activity logs" />
          )
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 px-2 md:hidden" />
                  <TableHead className="pl-5">When</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead className="hidden sm:table-cell">Entity</TableHead>
                  <TableHead className="hidden md:table-cell">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.map((log) => {
                  const isExpanded = !!expandedRows[log._id];
                  const ExpandIcon = isExpanded ? ChevronDown : ChevronRight;

                  return (
                    <Fragment key={log._id}>
                      <TableRow>
                        <TableCell className="px-2 md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            aria-label={isExpanded ? 'Hide log details' : 'Show log details'}
                            aria-expanded={isExpanded}
                            onClick={() => toggleRow(log._id)}
                          >
                            <ExpandIcon className="h-4 w-4" />
                          </Button>
                        </TableCell>
                        <TableCell className="whitespace-nowrap pl-5 text-xs text-muted-foreground">{formatDateTime(log.timestamp)}</TableCell>
                        <TableCell>
                          <p className="whitespace-nowrap font-medium text-sm">{log.userId?.name || 'System'}</p>
                          <p className="text-xs text-muted-foreground">{ROLE_LABELS[log.userId?.role] || ''}</p>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="font-mono text-[11px] font-medium text-muted-foreground">{log.action}</Badge>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell text-sm">{log.entity}</TableCell>
                        <TableCell className="hidden md:table-cell text-sm text-muted-foreground">{log.details}</TableCell>
                      </TableRow>
                      {isExpanded && (
                        <TableRow className="bg-muted/25 hover:bg-muted/25 md:hidden">
                          <TableCell colSpan={6} className="px-4 py-3">
                            <dl className="grid gap-3 text-sm sm:grid-cols-2">
                              <div>
                                <dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Entity</dt>
                                <dd className="mt-1 font-medium">{log.entity}</dd>
                              </div>
                              <div>
                                <dt className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Details</dt>
                                <dd className="mt-1 text-muted-foreground">{log.details || '—'}</dd>
                              </div>
                            </dl>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
            <Pagination meta={meta} onPageChange={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}
