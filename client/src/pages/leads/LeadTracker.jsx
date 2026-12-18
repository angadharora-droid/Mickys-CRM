import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { LEAD_STATUSES, STATUS_LABELS, STAGE_LABELS, ROLE_LABELS, CHART_COLORS, CHART_TOOLTIP_STYLE } from '@/lib/constants';
import { formatDate, cn } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import StatusBadge from '@/components/shared/StatusBadge';
import StageBadge from '@/components/shared/StageBadge';
import ScoreBadge from '@/components/shared/ScoreBadge';
import Pagination from '@/components/shared/Pagination';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import StatTile from '@/components/shared/StatTile';
import TableSkeleton from '@/components/shared/TableSkeleton';
import { Segmented } from '@/components/plant/PlantBits';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { Download, Eye, Loader2, Users, FilterX, Contact, CalendarDays } from 'lucide-react';

const ALL = '__all__';

// Short headers for the per-status count columns (full labels are too wide).
const STATUS_COLS = [
  ['new', 'New'],
  ['kit_selected', 'Kit'],
  ['rates_confirmed', 'Rates'],
  ['generated', 'Generated'],
  ['delivered', 'Delivered'],
];

// Funnel stage counts + score-card points per owner, shown beside the statuses.
const STAGE_COLS = [
  ['live', 'Live'],
  ['clients', 'Clients'],
  ['turnedDown', 'Turned down'],
  ['points', 'Points'],
];

const DATE_PRESETS = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['month', 'This month'],
  ['all', 'All time'],
];

// Local YYYY-MM-DD (avoids the UTC shift of toISOString for date inputs).
const isoDay = (d) => {
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d - off).toISOString().slice(0, 10);
};

// "2026-06-15" -> "15 Jun" for chart axis labels.
const formatDay = (s) => {
  const [y, m, d] = s.split('-');
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
};

const excelCell = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const excelXmlCell = (value) => {
  const isNumber = typeof value === 'number' && Number.isFinite(value);
  return `<Cell><Data ss:Type="${isNumber ? 'Number' : 'String'}">${excelCell(value)}</Data></Cell>`;
};

const excelXmlRow = (row, styleId = '') =>
  `<Row${styleId ? ` ss:StyleID="${styleId}"` : ''}>${row.map(excelXmlCell).join('')}</Row>`;

const excelWorksheet = (name, rows) => `
  <Worksheet ss:Name="${excelCell(name)}">
    <Table>${rows.join('')}</Table>
  </Worksheet>`;

const downloadTextFile = (filename, text, type = 'application/vnd.ms-excel;charset=utf-8;') => {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

/** The lead's single internal note — newest legacy note, else the shared field. */
const internalNoteText = (lead) => {
  const latest = [...(lead.notes || [])]
    .sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt))[0];
  return latest?.text || lead.internalNotes || '';
};

/** Full per-lead column set for the detailed report sheet. */
const DETAIL_COLUMNS = [
  ['Reference no', (l) => l.refNumber],
  ['Client', (l) => l.businessName],
  ['Contact person', (l) => l.contactPerson],
  ['Mobile', (l) => l.mobileNumber],
  ['Business type', (l) => l.businessType],
  ['City', (l) => l.city],
  ['Owner', (l) => l.assignedExecId?.name || ''],
  ['Funnel stage', (l) => STAGE_LABELS[l.stage] || 'New'],
  ['Score', (l) => l.score || 0],
  ['Action point', (l) => l.actionPoint],
  ['Internal note', (l) => internalNoteText(l)],
  ['Follow-up note', (l) => l.followUp?.note],
  ['Follow-up date', (l) => (l.followUp?.date ? formatDate(l.followUp.date) : '')],
];

export default function LeadTracker() {
  const navigate = useNavigate();

  const [owners, setOwners] = useState([]);
  const [daily, setDaily] = useState([]);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState('');

  const [leads, setLeads] = useState([]);
  const [meta, setMeta] = useState(null);
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [leadsError, setLeadsError] = useState('');
  const [reportLoading, setReportLoading] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [reportLeads, setReportLeads] = useState([]);
  const [page, setPage] = useState(1);
  const [ownerId, setOwnerId] = useState(ALL);
  const [status, setStatus] = useState(ALL);

  // Creation-date range (YYYY-MM-DD); empty = all time.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const fetchSummary = useCallback(async () => {
    setSummaryLoading(true);
    try {
      const params = {};
      if (from) params.from = from;
      if (to) params.to = to;
      const { data } = await api.get('/dashboard/lead-tracker', { params });
      setOwners(data.data.owners || []);
      setDaily(data.data.daily || []);
      setSummaryError('');
    } catch (err) {
      // Shown in place of the chart and the owner table, never as "no leads".
      setSummaryError(apiError(err));
    } finally {
      setSummaryLoading(false);
    }
  }, [from, to]);

  useEffect(() => { fetchSummary(); }, [fetchSummary]);

  const fetchLeads = useCallback(async () => {
    setLeadsLoading(true);
    try {
      const params = { page, limit: 100 };
      if (ownerId !== ALL) params.execId = ownerId;
      if (status !== ALL) params.status = status;
      if (from) params.createdFrom = from;
      if (to) params.createdTo = to;
      const { data } = await api.get('/leads', { params });
      setLeads(data.data);
      setMeta(data.meta);
      setLeadsError('');
    } catch (err) {
      setLeadsError(apiError(err));
    } finally {
      setLeadsLoading(false);
    }
  }, [page, ownerId, status, from, to]);

  useEffect(() => { fetchLeads(); }, [fetchLeads]);

  const totalLeads = useMemo(() => owners.reduce((a, c) => a + c.total, 0), [owners]);
  const hasFilter = ownerId !== ALL || status !== ALL;
  const rangeLabel = from || to ? `${from || 'Start'} to ${to || 'Today'}` : 'All time';
  const summaryFailed = Boolean(summaryError) && !summaryLoading;

  // Which quick range the dates match, so its button shows as chosen ('' = dates typed by hand).
  const activePreset = (() => {
    if (!from && !to) return 'all';
    const now = new Date();
    const today = isoDay(now);
    if (to !== today) return '';
    const back = (n) => { const d = new Date(now); d.setDate(d.getDate() - n); return isoDay(d); };
    if (from === today) return 'today';
    if (from === back(6)) return '7d';
    if (from === back(29)) return '30d';
    if (from === isoDay(new Date(now.getFullYear(), now.getMonth(), 1))) return 'month';
    return '';
  })();

  const selectOwner = (id) => {
    setOwnerId((cur) => (cur === id ? ALL : id));
    setPage(1);
  };

  const applyPreset = (preset) => {
    const today = new Date();
    if (preset === 'all') { setFrom(''); setTo(''); }
    else if (preset === 'today') { setFrom(isoDay(today)); setTo(isoDay(today)); }
    else if (preset === '7d') { const d = new Date(today); d.setDate(d.getDate() - 6); setFrom(isoDay(d)); setTo(isoDay(today)); }
    else if (preset === '30d') { const d = new Date(today); d.setDate(d.getDate() - 29); setFrom(isoDay(d)); setTo(isoDay(today)); }
    else if (preset === 'month') { setFrom(isoDay(new Date(today.getFullYear(), today.getMonth(), 1))); setTo(isoDay(today)); }
    setPage(1);
  };

  const fetchReportLeads = async () => {
    const all = [];
    let nextPage = 1;
    let hasNext = true;

    while (hasNext) {
      const params = { page: nextPage, limit: 100 };
      if (ownerId !== ALL) params.execId = ownerId;
      if (status !== ALL) params.status = status;
      if (from) params.createdFrom = from;
      if (to) params.createdTo = to;
      const { data } = await api.get('/leads', { params });
      all.push(...(data.data || []));
      hasNext = Boolean(data.meta?.hasNext);
      nextPage += 1;
    }

    return all;
  };

  const buildExcelReport = (details) => {
    const metaRows = [
      excelXmlRow(['Lead Tracker Report'], 'Title'),
      excelXmlRow(['Date range', rangeLabel]),
      excelXmlRow(['Owner filter', ownerId === ALL ? 'All owners' : owners.find((c) => c.ownerId === ownerId)?.name || ownerId]),
      excelXmlRow(['Status filter', status === ALL ? 'All statuses' : STATUS_LABELS[status] || status]),
      excelXmlRow([]),
    ];

    const ownerRows = [
      ...metaRows,
      excelXmlRow(['Owner', 'Role', 'Total', 'New', 'Kit', 'Rates', 'Generated', 'Delivered', 'Live', 'Clients made', 'Turned down', 'Score points', 'First created', 'Last created'], 'Header'),
      ...owners.map((c) => excelXmlRow([
        c.name,
        ROLE_LABELS[c.role] || c.role || '',
        c.total,
        c.new,
        c.kit_selected,
        c.rates_confirmed,
        c.generated,
        c.delivered,
        c.live || 0,
        c.clients || 0,
        c.turnedDown || 0,
        c.points || 0,
        formatDate(c.firstAt),
        formatDate(c.lastAt),
      ])),
    ];
    const dailyRows = [
      ...metaRows,
      excelXmlRow(['Date', 'Leads', 'Kits'], 'Header'),
      ...daily.map((d) => excelXmlRow([d.date, d.leads, d.kits])),
    ];
    const detailRows = [
      ...metaRows,
      excelXmlRow(DETAIL_COLUMNS.map(([label]) => label), 'Header'),
      ...details.map((lead) => excelXmlRow(DETAIL_COLUMNS.map(([, get]) => get(lead)))),
    ];

    return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook
  xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="16" ss:Color="#7f0f16" /></Style>
    <Style ss:ID="Header">
      <Font ss:Bold="1" ss:Color="#ffffff" />
      <Interior ss:Color="#7f0f16" ss:Pattern="Solid" />
    </Style>
  </Styles>
  ${excelWorksheet('Leads by owner', ownerRows)}
  ${excelWorksheet('Leads created per day', dailyRows)}
  ${excelWorksheet('Lead details', detailRows)}
</Workbook>`;
  };

  const previewReport = async () => {
    setReportLoading('preview');
    try {
      const details = await fetchReportLeads();
      setReportLeads(details);
      setPreviewOpen(true);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setReportLoading('');
    }
  };

  const downloadReport = async () => {
    setReportLoading('download');
    try {
      const details = await fetchReportLeads();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadTextFile(`lead-tracker-report-${stamp}.xls`, buildExcelReport(details));
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setReportLoading('');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Lead Tracker" />

      {/* First row: the period (a quick range or two dates) and the report. */}
      <div className="workspace-toolbar">
        <Segmented
          aria-label="Period"
          className="w-full sm:w-[29rem] [&_button]:whitespace-nowrap"
          value={activePreset}
          onChange={applyPreset}
          options={DATE_PRESETS.map(([value, label]) => ({ value, label }))}
        />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Input type="date" aria-label="From" title="From" value={from} max={to || undefined} className="w-[140px]"
            onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          <span className="text-muted-foreground">to</span>
          <Input type="date" aria-label="To" title="To" value={to} min={from || undefined} className="w-[140px]"
            onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <Button type="button" variant="outline" onClick={previewReport} disabled={Boolean(reportLoading)}>
            {reportLoading === 'preview' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
            Preview
          </Button>
          <Button type="button" onClick={downloadReport} disabled={Boolean(reportLoading)}>
            {reportLoading === 'download' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download report
          </Button>
        </div>
      </div>

      {summaryFailed && (
        <LoadError what="the lead counts" error={summaryError} onRetry={fetchSummary} />
      )}

      {/* Leads created per day */}
      {!summaryFailed && (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-muted-foreground" /> Leads created per day
          </CardTitle>
        </CardHeader>
        <CardContent className="h-64">
          {summaryLoading ? (
            <div className="h-full w-full animate-pulse rounded-md bg-muted" />
          ) : daily.length === 0 ? (
            <EmptyState icon={CalendarDays} title="No leads in this range" description="Adjust the date range to see daily activity." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={daily.map((d) => ({ ...d, label: formatDay(d.date) }))}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
                <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} interval="preserveStartEnd" />
                <YAxis fontSize={11} allowDecimals={false} tickLine={false} axisLine={false} width={28} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Bar dataKey="leads" fill={CHART_COLORS[0]} name="Leads" radius={[4, 4, 0, 0]} maxBarSize={48} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>
      )}

      {/* Per-owner summary */}
      {!summaryFailed && (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Users className="h-4 w-4 text-muted-foreground" /> Leads by owner
            {!summaryLoading && (
              <span className="text-sm font-normal text-muted-foreground">· {totalLeads} leads total</span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {summaryLoading ? (
            <TableSkeleton />
          ) : owners.length === 0 ? (
            <EmptyState icon={Contact} title="No leads yet" description="Leads will be tracked here by their current owner." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Owner</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    {STATUS_COLS.map(([k, label]) => (
                      <TableHead key={k} className="text-right whitespace-nowrap">{label}</TableHead>
                    ))}
                    {STAGE_COLS.map(([k, label]) => (
                      <TableHead key={k} className={cn('text-right whitespace-nowrap', k === 'live' && 'border-l')}>{label}</TableHead>
                    ))}
                    <TableHead className="whitespace-nowrap">Last created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {owners.map((c) => {
                    const selected = ownerId === c.ownerId;
                    return (
                      <TableRow
                        key={c.ownerId || 'unknown'}
                        className={cn('cursor-pointer', selected && 'bg-primary/5')}
                        aria-selected={selected}
                        onClick={() => c.ownerId && selectOwner(c.ownerId)}
                      >
                        <TableCell>
                          <span className="font-medium">{c.name}</span>
                          {c.role && <Badge variant="outline" className="ml-2 text-[10px]">{ROLE_LABELS[c.role] || c.role}</Badge>}
                          {selected && <span className="ml-2 text-xs font-medium text-primary">· shown below</span>}
                        </TableCell>
                        <TableCell className="text-right font-semibold">{c.total}</TableCell>
                        {STATUS_COLS.map(([k]) => (
                          <TableCell key={k} className={cn('text-right tabular-nums', !c[k] && 'text-muted-foreground/50')}>
                            {c[k]}
                          </TableCell>
                        ))}
                        {STAGE_COLS.map(([k]) => (
                          <TableCell
                            key={k}
                            className={cn(
                              'text-right tabular-nums',
                              k === 'live' && 'border-l',
                              k === 'points' && 'font-semibold',
                              k === 'clients' && c[k] && 'text-emerald-700 dark:text-emerald-400',
                              !c[k] && 'text-muted-foreground/50'
                            )}
                          >
                            {(c[k] || 0).toLocaleString('en-IN')}
                          </TableCell>
                        ))}
                        <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(c.lastAt)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {!summaryLoading && owners.length > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">Tip: click an owner to filter the detailed leads below.</p>
          )}
        </CardContent>
      </Card>
      )}

      {/* Detailed leads with status + dates */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-semibold">Lead details</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 mb-4">
            <Select value={ownerId} onValueChange={(v) => { setOwnerId(v); setPage(1); }}>
              <SelectTrigger aria-label="Owner"><SelectValue placeholder="Owner" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All owners</SelectItem>
                {owners.filter((c) => c.ownerId).map((c) => (
                  <SelectItem key={c.ownerId} value={c.ownerId}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
              <SelectTrigger aria-label="Status"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All statuses</SelectItem>
                {LEAD_STATUSES.map((s) => <SelectItem key={s} value={s}>{STATUS_LABELS[s]}</SelectItem>)}
              </SelectContent>
            </Select>
            {hasFilter && (
              <Button variant="ghost" className="justify-self-start" onClick={() => { setOwnerId(ALL); setStatus(ALL); setPage(1); }}>
                <FilterX className="h-4 w-4" /> Clear
              </Button>
            )}
          </div>

          {leadsLoading ? (
            <TableSkeleton />
          ) : leadsError ? (
            <LoadError bare what="the lead details" error={leadsError} onRetry={fetchLeads} />
          ) : leads.length === 0 ? (
            <EmptyState icon={Contact} title="No leads found" description={hasFilter ? 'Try adjusting the filters.' : 'No leads have been created yet.'} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="hidden sm:table-cell">Reference</TableHead>
                      <TableHead>Client</TableHead>
                      <TableHead className="hidden md:table-cell">Owner</TableHead>
                      <TableHead className="hidden md:table-cell">Funnel</TableHead>
                      <TableHead className="hidden md:table-cell">Score</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="hidden sm:table-cell whitespace-nowrap">Lead date</TableHead>
                      <TableHead className="hidden lg:table-cell whitespace-nowrap">Created</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {leads.map((lead) => (
                      <TableRow key={lead._id} className="cursor-pointer" onClick={() => navigate(`/leads/${lead._id}`)}>
                        <TableCell className="hidden sm:table-cell font-mono text-xs font-semibold text-primary whitespace-nowrap">{lead.refNumber}</TableCell>
                        <TableCell>
                          <p className="font-medium leading-tight">{lead.businessName}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">{lead.contactPerson} · {lead.city}</p>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">{lead.assignedExecId?.name || '—'}</TableCell>
                        <TableCell className="hidden md:table-cell"><StageBadge stage={lead.stage} /></TableCell>
                        <TableCell className="hidden md:table-cell"><ScoreBadge score={lead.score || 0} /></TableCell>
                        <TableCell><StatusBadge status={lead.status} /></TableCell>
                        <TableCell className="hidden sm:table-cell whitespace-nowrap text-muted-foreground">{formatDate(lead.leadDate)}</TableCell>
                        <TableCell className="hidden lg:table-cell whitespace-nowrap text-muted-foreground">{formatDate(lead.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Pagination meta={meta} onPageChange={setPage} />
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>Lead Tracker Report</DialogTitle>
            <DialogDescription>
              {rangeLabel} · {reportLeads.length} detailed lead{reportLeads.length === 1 ? '' : 's'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <StatTile icon={Contact} label="Total leads" value={totalLeads} />
              <StatTile icon={Users} label="Owners" value={owners.length} tone="info" />
              <StatTile icon={FilterX} label="Filtered details" value={reportLeads.length} tone="muted" />
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold">Leads by owner</h3>
              <div className="max-h-64 overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Owner</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      {STATUS_COLS.map(([k, label]) => <TableHead key={k} className="text-right">{label}</TableHead>)}
                      {STAGE_COLS.map(([k, label]) => <TableHead key={k} className="text-right whitespace-nowrap">{label}</TableHead>)}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {owners.map((c) => (
                      <TableRow key={c.ownerId || c.name}>
                        <TableCell>{c.name}</TableCell>
                        <TableCell className="text-right font-semibold">{c.total}</TableCell>
                        {STATUS_COLS.map(([k]) => <TableCell key={k} className="text-right tabular-nums">{c[k]}</TableCell>)}
                        {STAGE_COLS.map(([k]) => <TableCell key={k} className="text-right tabular-nums">{c[k] || 0}</TableCell>)}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold">Lead details</h3>
              <div className="max-h-80 overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Reference</TableHead>
                      <TableHead>Client</TableHead>
                      <TableHead>Owner</TableHead>
                      <TableHead>Funnel</TableHead>
                      <TableHead className="text-right">Score</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Created</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {reportLeads.map((lead) => (
                      <TableRow key={lead._id}>
                        <TableCell className="font-mono text-xs">{lead.refNumber}</TableCell>
                        <TableCell>
                          <p className="font-medium">{lead.businessName}</p>
                          <p className="text-xs text-muted-foreground">{lead.contactPerson} · {lead.city}</p>
                        </TableCell>
                        <TableCell>{lead.assignedExecId?.name || '-'}</TableCell>
                        <TableCell>{STAGE_LABELS[lead.stage] || 'New'}</TableCell>
                        <TableCell className="text-right tabular-nums">{lead.score || 0}</TableCell>
                        <TableCell>{STATUS_LABELS[lead.status] || lead.status}</TableCell>
                        <TableCell>{formatDate(lead.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>

            <div className="flex justify-end">
              <Button type="button" onClick={downloadReport} disabled={Boolean(reportLoading)}>
                {reportLoading === 'download' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                Download report
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
