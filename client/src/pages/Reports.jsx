import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import StatTile from '@/components/shared/StatTile';
import TableSkeleton from '@/components/shared/TableSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Download, FileSpreadsheet, Loader2 } from 'lucide-react';

const ALL_EXECS = '__all__';
const PREVIEW_CAP = 300;

const dayStr = (d) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time

/** Date presets — "Daily" views are just Today / Yesterday. */
const PRESETS = [
  { value: 'today', label: 'Today (daily)' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'custom', label: 'Custom range' },
];

function presetRange(preset) {
  const now = new Date();
  switch (preset) {
    case 'today': return [dayStr(now), dayStr(now)];
    case 'yesterday': {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      return [dayStr(y), dayStr(y)];
    }
    case 'last7': return [dayStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)), dayStr(now)];
    case 'last30': return [dayStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29)), dayStr(now)];
    case 'thisMonth': return [dayStr(new Date(now.getFullYear(), now.getMonth(), 1)), dayStr(now)];
    case 'lastMonth': {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0);
      return [dayStr(start), dayStr(end)];
    }
    default: return null;
  }
}

function cellValue(col, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (col.type === 'date') return formatDate(value);
  if (col.type === 'datetime') return formatDateTime(value);
  if (col.type === 'day') return formatDate(`${value}T00:00:00`);
  return String(value);
}

const STATUS_TONES = {
  Overdue: 'bg-destructive/10 text-destructive',
  'Due today': 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  Open: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  Closed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  Done: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  Cleared: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  Failed: 'bg-destructive/10 text-destructive',
};

/** The headline numbers' tones (as the server and summarize() name them) → the stat tile's tones. */
const TILE_TONES = {
  default: 'muted',
  sky: 'info',
  amber: 'warning',
  red: 'destructive',
  green: 'success',
};

/** Headline numbers per report, computed from the full (uncapped) row set. */
function summarize(type, report) {
  if (!report) return [];
  const rows = report.rows || [];
  const t = report.totals || {};
  const count = (fn) => rows.filter(fn).length;
  const uniq = (key) => new Set(rows.map((r) => r[key]).filter(Boolean)).size;
  switch (type) {
    case 'visits':
      return [
        { label: 'Field visits', value: count((r) => r.visitType !== 'Call'), tone: 'sky' },
        { label: 'Calls', value: count((r) => r.visitType === 'Call') },
        { label: 'Businesses', value: uniq('refNumber') },
        { label: 'Cities', value: uniq('city') },
        {
          label: 'Days in field',
          value: new Set(rows.filter((r) => r.visitType !== 'Call').map((r) => String(r.visitDate).slice(0, 10))).size,
        },
      ];
    case 'leads':
      return [
        { label: 'Leads', value: rows.length, tone: 'sky' },
        { label: 'Visited', value: count((r) => r.visits > 0) },
        { label: 'Kit generated', value: count((r) => Boolean(r.generatedAt)) },
        { label: 'Delivered', value: count((r) => r.delivered === 'Yes'), tone: 'green' },
      ];
    case 'enquiries':
      return [
        { label: 'Enquiries', value: rows.length, tone: 'sky' },
        { label: 'With notes', value: count((r) => Boolean(r.internalNotes)) },
        { label: 'Contacted', value: count((r) => r.interactions > 0) },
        { label: 'Live', value: count((r) => r.stage === 'Live'), tone: 'amber' },
        { label: 'Clients made', value: count((r) => r.stage === 'Client made'), tone: 'green' },
        { label: 'Turned down', value: count((r) => r.stage === 'Turned down'), tone: 'red' },
      ];
    case 'conversions':
      // Computed on the server — the rate needs the period's enquiry count.
      return report.summary || [];
    case 'feedback': {
      const rated = rows.filter((r) => r.rating);
      return [
        { label: 'Feedback taken', value: rows.length, tone: 'sky' },
        { label: 'On leads', value: count((r) => r.feedbackOn === 'Lead') },
        { label: 'On orders', value: count((r) => r.feedbackOn === 'Sales order') },
        { label: 'Businesses', value: uniq('refNumber') },
        {
          label: 'Avg rating',
          value: rated.length ? Math.round((rated.reduce((s, r) => s + r.rating, 0) / rated.length) * 10) / 10 : '—',
          tone: 'amber',
        },
        { label: 'Would reorder', value: count((r) => r.wouldReorder === 'Yes'), tone: 'green' },
      ];
    }
    case 'follow-ups':
      return [
        { label: 'Open', value: count((r) => r.status === 'Open'), tone: 'sky' },
        { label: 'Due today', value: count((r) => r.status === 'Due today'), tone: 'amber' },
        { label: 'Overdue', value: count((r) => r.status === 'Overdue'), tone: 'red' },
        { label: 'Closed', value: count((r) => r.status === 'Closed'), tone: 'green' },
      ];
    case 'action-points':
      return [
        { label: 'Open', value: count((r) => r.status === 'Open'), tone: 'sky' },
        { label: 'Cleared', value: count((r) => r.status === 'Cleared'), tone: 'green' },
      ];
    case 'kits':
      return [
        { label: 'Kits', value: rows.length, tone: 'sky' },
        { label: 'Delivered', value: count((r) => r.delivered === 'Yes'), tone: 'green' },
        { label: 'Emails sent', value: rows.reduce((s, r) => s + (r.emailsSent || 0), 0) },
      ];
    case 'emails':
      return [
        { label: 'Sent', value: count((r) => r.status === 'Sent'), tone: 'green' },
        { label: 'Failed', value: count((r) => r.status === 'Failed'), tone: 'red' },
        { label: 'Businesses', value: uniq('refNumber') },
      ];
    case 'instructions':
      return [
        { label: 'Given', value: rows.length, tone: 'sky' },
        { label: 'Open', value: count((r) => r.status === 'Open'), tone: 'amber' },
        { label: 'Done', value: count((r) => r.status === 'Done'), tone: 'green' },
      ];
    case 'exec-performance':
      return [
        { label: 'Leads added', value: t.leadsAdded ?? 0, tone: 'sky' },
        { label: 'Field visits', value: t.visits ?? 0 },
        { label: 'Calls', value: t.calls ?? 0 },
        { label: 'Kits generated', value: t.kitsGenerated ?? 0 },
        { label: 'Kits delivered', value: t.kitsDelivered ?? 0, tone: 'green' },
        { label: 'Follow-ups closed', value: t.followUpsClosed ?? 0 },
        { label: 'Overdue', value: t.overdueFollowUps ?? 0, tone: 'red' },
      ];
    case 'lead-scores':
      return [
        { label: 'Leads', value: rows.length, tone: 'sky' },
        { label: 'Total points', value: t.score ?? 0 },
        { label: 'Avg score', value: rows.length ? Math.round(((t.score ?? 0) / rows.length) * 10) / 10 : 0 },
        { label: 'Live', value: count((r) => r.stage === 'Live') },
        { label: 'Clients made', value: count((r) => r.stage === 'Client made'), tone: 'green' },
        { label: 'Turned down', value: count((r) => r.stage === 'Turned down'), tone: 'red' },
      ];
    case 'daily-summary':
      return [
        { label: 'New leads', value: t.newLeads ?? 0, tone: 'sky' },
        { label: 'Field visits', value: t.visits ?? 0 },
        { label: 'Calls', value: t.calls ?? 0 },
        { label: 'Kits generated', value: t.kitsGenerated ?? 0 },
        { label: 'Kits delivered', value: t.kitsDelivered ?? 0, tone: 'green' },
        { label: 'Follow-ups closed', value: t.followUpsClosed ?? 0 },
        { label: 'Emails', value: t.emailsSent ?? 0 },
      ];
    default:
      return [];
  }
}

export default function Reports() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [catalog, setCatalog] = useState([]);
  const [type, setType] = useState('visits');
  const [preset, setPreset] = useState('last7');
  const [[from, to], setRange] = useState(() => presetRange('last7'));
  const [execId, setExecId] = useState(ALL_EXECS);
  const [execs, setExecs] = useState([]);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [downloading, setDownloading] = useState('');

  // Report catalog (types + labels) — the single source of truth is the server.
  useEffect(() => {
    api.get('/reports')
      .then(({ data }) => setCatalog(data.data))
      .catch((err) => toast.error(apiError(err)));
  }, []);

  // Admin-only: team list for the executive filter.
  useEffect(() => {
    if (!isAdmin) return;
    Promise.all([
      api.get('/users', { params: { role: 'admin', isActive: 'true', limit: 100 } }),
      api.get('/users', { params: { role: 'sales_exec', isActive: 'true', limit: 100 } }),
      api.get('/users', { params: { role: 'pr_manager', isActive: 'true', limit: 100 } }),
    ])
      .then((results) => setExecs(results.flatMap((r) => r.data.data)))
      .catch((err) => toast.error(apiError(err)));
  }, [isAdmin]);

  const query = useMemo(
    () => ({ from, to, ...(isAdmin && execId !== ALL_EXECS ? { execId } : {}) }),
    [from, to, execId, isAdmin]
  );

  const load = useCallback(async () => {
    if (!from || !to) return;
    setLoading(true);
    try {
      const { data } = await api.get(`/reports/${type}`, { params: query });
      setReport(data.data);
      setLoadError('');
    } catch (err) {
      // Never leave the previous report's rows on screen under the new title —
      // and say it failed, rather than "no records".
      setReport(null);
      setLoadError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [type, query, from, to]);

  useEffect(() => { load(); }, [load]);

  const applyPreset = (value) => {
    setPreset(value);
    const range = presetRange(value);
    if (range) setRange(range);
  };

  const setFrom = (v) => { setPreset('custom'); setRange(([, t]) => [v, t]); };
  const setTo = (v) => { setPreset('custom'); setRange(([f]) => [f, v]); };

  const downloadXlsx = async (key, url, params, filename) => {
    setDownloading(key);
    try {
      const res = await api.get(url, { params, responseType: 'blob' });
      const blobUrl = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      toast.success('Excel downloaded');
    } catch (err) {
      // Error bodies arrive as blobs on download requests — surface the real message.
      let message = apiError(err);
      if (err?.response?.data instanceof Blob) {
        try {
          const parsed = JSON.parse(await err.response.data.text());
          message = parsed.details?.[0] ? `${parsed.message}: ${parsed.details[0]}` : parsed.message || message;
        } catch { /* keep the generic message */ }
      }
      toast.error(message);
    } finally {
      setDownloading('');
    }
  };

  const downloadReport = () =>
    downloadXlsx('one', `/reports/${type}`, { ...query, format: 'xlsx' }, `mickys-${type}-report_${from}_to_${to}.xlsx`);

  const downloadAll = () =>
    downloadXlsx('all', '/reports/export/all', query, `mickys-all-reports_${from}_to_${to}.xlsx`);

  const active = catalog.find((c) => c.type === type);
  // Only trust a payload that matches the selected type — on a type switch there
  // is one pre-effect frame where `report` still holds the previous type's data.
  const current = report?.type === type ? report : null;
  const columns = current?.columns || [];
  const rows = current?.rows || [];
  const previewRows = rows.slice(0, PREVIEW_CAP);
  const chips = loading ? [] : summarize(type, current);

  // The visit report reads best day-by-day, so its preview is grouped by date.
  const groupKey = type === 'visits' ? 'visitDate' : null;
  const formatDayHeading = (d) =>
    new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

  let lastGroup = null;

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" />

      {/* First row: which report, the period, whose — and the downloads. */}
      <div className="workspace-toolbar">
        <div className={cn('grid w-full gap-3 sm:grid-cols-2', isAdmin ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}>
          <div className="space-y-1.5">
            <Label htmlFor="report-type">Report</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="report-type"><SelectValue placeholder="Select a report" /></SelectTrigger>
              <SelectContent>
                {(catalog.length ? catalog : [{ type: 'visits', label: 'Visit Report' }]).map((c) => (
                  <SelectItem key={c.type} value={c.type}>{c.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="report-period">Period</Label>
            <Select value={preset} onValueChange={applyPreset}>
              <SelectTrigger id="report-period"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PRESETS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="report-from">From</Label>
            <Input id="report-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="report-to">To</Label>
            <Input id="report-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </div>
          {isAdmin && (
            <div className="space-y-1.5">
              <Label htmlFor="report-exec">Executive</Label>
              <Select value={execId} onValueChange={setExecId}>
                <SelectTrigger id="report-exec"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_EXECS}>All executives</SelectItem>
                  {execs.map((e) => (
                    <SelectItem key={e._id} value={e._id}>{e.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <p className="min-w-[16rem] flex-1 text-xs text-muted-foreground">{active?.description || ''}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={downloadAll} disabled={Boolean(downloading) || !from || !to}>
            {downloading === 'all' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
            Download all (Excel)
          </Button>
          <Button onClick={downloadReport} disabled={Boolean(downloading) || loading || !from || !to}>
            {downloading === 'one' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download Excel
          </Button>
        </div>
      </div>

      {/* Headline numbers for the selected report & period — four a row at most */}
      {loading ? (
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <StatTile key={i} label="" value="" loading />)}
        </div>
      ) : chips.length > 0 && (
        // Five or six figures sit three a row (3 + 2, 3 + 3) rather than leave one alone on a second row.
        <div className={cn('grid grid-cols-2 gap-4 md:grid-cols-3', chips.length === 5 || chips.length === 6 ? 'xl:grid-cols-3' : 'xl:grid-cols-4')}>
          {chips.map((chip) => (
            <StatTile key={chip.label} label={chip.label} value={chip.value} tone={TILE_TONES[chip.tone] || 'muted'} />
          ))}
        </div>
      )}

      {/* Preview */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex flex-wrap items-center gap-2">
            {active?.label || 'Report'}
            {current && (
              <Badge variant="secondary">
                {current.meta.count} record{current.meta.count === 1 ? '' : 's'}
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <TableSkeleton rows={6} />
          ) : loadError ? (
            <LoadError bare what="this report" error={loadError} onRetry={load} />
          ) : !rows.length ? (
            <EmptyState
              icon={FileSpreadsheet}
              title="No records in this period"
              description="Try a wider date range or a different report."
            />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    {columns.map((c) => (
                      <TableHead key={c.key} className={cn('whitespace-nowrap', c.type === 'number' && 'text-right')}>
                        {c.header}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewRows.map((row, i) => {
                    const groupLabel = groupKey ? formatDayHeading(row[groupKey]) : null;
                    const showGroup = groupLabel && groupLabel !== lastGroup;
                    if (groupLabel) lastGroup = groupLabel;
                    return (
                      <Fragment key={i}>
                        {showGroup && (
                          <TableRow className="bg-muted/40 hover:bg-muted/40">
                            <TableCell colSpan={columns.length} className="py-2 text-xs font-semibold text-muted-foreground">
                              {groupLabel}
                            </TableCell>
                          </TableRow>
                        )}
                        <TableRow>
                          {columns.map((c) => {
                            const display = cellValue(c, row[c.key]);
                            const tone = c.key === 'status' ? STATUS_TONES[display] : null;
                            return (
                              <TableCell
                                key={c.key}
                                className={cn(
                                  'py-2.5 align-top text-sm',
                                  c.type === 'number' && 'text-right tabular-nums',
                                  c.wrap || ['note', 'closingNote', 'text', 'subject', 'attachments', 'address', 'internalNotes'].includes(c.key)
                                    ? 'min-w-[16rem] max-w-md whitespace-pre-wrap break-words'
                                    : 'whitespace-nowrap'
                                )}
                              >
                                {tone ? (
                                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', tone)}>{display}</span>
                                ) : (
                                  display
                                )}
                              </TableCell>
                            );
                          })}
                        </TableRow>
                      </Fragment>
                    );
                  })}
                </TableBody>
                {current?.totals && (
                  <TableFooter>
                    <TableRow>
                      {columns.map((c, i) => (
                        <TableCell key={c.key} className={cn('py-2.5 text-sm font-semibold', c.type === 'number' && 'text-right tabular-nums')}>
                          {i === 0 ? 'Total' : c.type === 'number' ? current.totals[c.key] ?? '' : ''}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableFooter>
                )}
              </Table>
              {rows.length > PREVIEW_CAP && (
                <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                  Showing the first {PREVIEW_CAP} of {rows.length} records — download the Excel file for the full data.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
