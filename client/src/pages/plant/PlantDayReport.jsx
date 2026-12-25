import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { fmtQty, runTime, todayIst } from '@/lib/plant';
import SectionLinks from '@/components/plant/SectionLinks';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ActionBar, BackLink, Chip, Field } from '@/components/plant/PlantBits';
import LoadError, { RecordError } from '@/components/plant/LoadError';
import DaySummary, { METERS, StillMaking, meterUsed } from '@/components/plant/DaySummary';
import { ChevronRight, FileSpreadsheet, Loader2, Pencil, Plus, Printer, Trash2 } from 'lucide-react';

/**
 * Daily Production Report: the plant's sheet for one production day, laid
 * out like the Excel sheet it replaces. Production lines start from the day's
 * finished batches; everything else is typed by the shift executive. A day
 * opens as a summary to read; the sheet to fill in is one press away.
 */

const dayLabel = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const r3 = (n) => Math.round(n * 1000) / 1000;
const pctText = (n) => (n === null || n === undefined ? '—' : `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`);
const minutes = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};
const hhmm = (mins) => `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;

// ---------------------------------------------------------------------------
// The list of days
// ---------------------------------------------------------------------------

export default function PlantDayReports() {
  const navigate = useNavigate();
  const today = todayIst();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [rows, setRows] = useState(null);
  const [meta, setMeta] = useState(null);
  const [pickDay, setPickDay] = useState(today);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setRows(null);
    api.get('/pms/day-reports', { params: { month } })
      .then((res) => { if (!live) return; setRows(res.data.data); setMeta(res.data.meta); setError(''); })
      .catch((err) => { if (!live) return; setError(apiError(err)); setRows([]); });
    return () => { live = false; };
  }, [month, reload]);

  return (
    <div>
      <PageHeader title="Daily Production Report" description="One sheet per production day: what was made, losses, retort cycles, boiler, manpower, power and breakdowns.">
        <Button asChild><Link to={`/plant/day-report/${today}`}><FileSpreadsheet className="h-4 w-4" /> Today&rsquo;s report</Link></Button>
      </PageHeader>

      <Card className="mb-4">
        <CardContent className="flex flex-wrap items-end gap-4 p-4 sm:p-5">
          <Field label="Month" htmlFor="dpr-month">
            <Input id="dpr-month" type="month" className="h-10 w-48" value={month} max={today.slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </Field>
          <Field label="Open the report of" htmlFor="dpr-day">
            <div className="flex gap-2">
              <Input id="dpr-day" type="date" className="h-10 w-48" value={pickDay} max={today} onChange={(e) => setPickDay(e.target.value)} />
              <Button variant="outline" className="h-10" disabled={!pickDay || pickDay > today} onClick={() => navigate(`/plant/day-report/${pickDay}`)}>Open</Button>
            </div>
          </Field>
        </CardContent>
      </Card>

      {!rows ? (
        <Skeleton className="h-64 w-full" />
      ) : rows.length === 0 && error ? (
        <LoadError what="the daily reports" error={error} onRetry={() => setReload((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <Card><EmptyState icon={FileSpreadsheet} title="No production this month" description="A day shows here once a batch is started on it or its report is saved." /></Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">Date</TableHead>
                <TableHead className="text-right">Batches finished</TableHead>
                <TableHead>Report</TableHead>
                <TableHead className="text-right">Kettle output</TableHead>
                <TableHead className="text-right">Kg filled</TableHead>
                <TableHead className="text-right">Product loss</TableHead>
                <TableHead className="text-right">Breakdown</TableHead>
                <TableHead className="pr-6" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.date} className="cursor-pointer" onClick={() => navigate(`/plant/day-report/${r.date}`)}>
                  <TableCell className="pl-6 font-medium"><Link className="text-primary hover:underline" to={`/plant/day-report/${r.date}`} onClick={(e) => e.stopPropagation()}>{dayLabel(r.date)}</Link></TableCell>
                  <TableCell className="text-right tabular-nums">{r.batches || '—'}{r.making > 0 && <span className="block text-xs text-muted-foreground">{r.making} in production</span>}</TableCell>
                  <TableCell>
                    {r.report
                      ? <span className="text-sm">{[r.report.shift && `Shift ${r.report.shift}`, r.report.executive].filter(Boolean).join(' · ') || 'Saved'}<span className="block text-xs text-muted-foreground">by {r.report.updatedBy || 'someone'}</span></span>
                      : r.batches ? <Chip tone="warn">Not filled yet</Chip> : <Chip>Production not finished</Chip>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.report?.totals.kettleKg ? fmtQty(r.report.totals.kettleKg, 'kg') : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.report?.totals.totalKg ? fmtQty(r.report.totals.totalKg, 'kg') : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.report?.totals.kettleKg ? <>{fmtQty(r.report.totals.lossKg, 'kg')} <span className="text-xs text-muted-foreground">({pctText(r.report.totals.lossPct)})</span></> : '—'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.report?.totals.breakdownMinutes ? hhmm(r.report.totals.breakdownMinutes) : '—'}</TableCell>
                  <TableCell className="pr-6 text-right"><ChevronRight className="ml-auto h-4 w-4 text-muted-foreground" /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {meta && !meta.canEdit && <p className="mt-3 text-xs text-muted-foreground">You can read these reports; production fills them in.</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One day's sheet
// ---------------------------------------------------------------------------

/** A sheet cell: an input on screen, plain text on paper. */
function Cell({ value, onChange, type = 'text', className, list, placeholder, readOnly, align, label, width }) {
  return (
    <>
      <input
        type={type === 'number' ? 'number' : 'text'}
        inputMode={type === 'number' ? 'decimal' : type === 'time' ? 'numeric' : undefined}
        step="any"
        size={1}
        min={type === 'number' ? 0 : undefined}
        aria-label={label}
        list={list}
        value={value ?? ''}
        placeholder={placeholder}
        readOnly={readOnly}
        onWheel={(e) => e.currentTarget.blur()}
        onChange={(e) => onChange(type === 'number' ? (e.target.value === '' ? null : e.target.value) : e.target.value)}
        className={cn(
          'h-9 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm shadow-soft placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/20 read-only:bg-muted/50 print:hidden',
          (align === 'right' || type === 'number') && 'text-right tabular-nums',
          width,
          className
        )}
      />
      <span className={cn('hidden print:inline', (align === 'right' || type === 'number') && 'tabular-nums')}>{value ?? ''}</span>
    </>
  );
}

const sections = [
  ['production', 'Production'],
  ['summary', 'Product loss'],
  ['retort', 'Retort'],
  ['boiler', 'Boiler'],
  ['power', 'Power'],
  ['manpower', 'Manpower'],
  ['breakdown', 'Breakdowns'],
];

function Section({ id, title, description, onAdd, addLabel, children, canEdit }) {
  return (
    <Card className="break-inside-avoid print:border-0 print:shadow-none">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3 print:px-0 print:pb-1">
        <div>
          <CardTitle id={id} tabIndex={-1} className="text-lg print:text-base">{title}</CardTitle>
          {description && <CardDescription className="print:hidden">{description}</CardDescription>}
        </div>
        {onAdd && canEdit && (
          <Button type="button" variant="outline" size="sm" className="h-9 print:hidden" onClick={onAdd}><Plus className="h-4 w-4" /> {addLabel}</Button>
        )}
      </CardHeader>
      <CardContent className="overflow-x-auto p-0 print:overflow-visible">{children}</CardContent>
    </Card>
  );
}

const TH = 'h-auto py-2 px-1.5 text-[11px] leading-tight tracking-[0.04em] whitespace-normal align-bottom';
const TD = 'px-1.5 py-1.5 align-middle';

function RemoveButton({ onClick, canEdit }) {
  if (!canEdit) return null;
  return (
    <Button type="button" variant="ghost" className="h-9 w-9 px-0 text-muted-foreground hover:text-destructive print:hidden" aria-label="Remove this row" onClick={onClick}>
      <Trash2 className="h-4 w-4" />
    </Button>
  );
}

const blank = {
  line: () => ({ batch: null, machine: '', product: '', batchNo: '', pouchKg: null, kettleKg: null, batches: '', pouchQty: null, machineStart: '', machineEnd: '', runTime: '', machineOperator: '', kettleOperator: '', pouchWastage: null, lot: '' }),
  retort: () => ({ retort: '', cycleNo: '', product: '', batchNo: '', pouchKg: null, start: '', end: '', pouches: null }),
  boiler: () => ({ start: '', stop: '', briquetKg: null, operator: '' }),
  manpower: () => ({ section: '', count: null, shift: '', activities: '' }),
  breakdown: () => ({ shift: '', machine: '', hours: '', details: '' }),
};

export function DayReportForm() {
  const { date } = useParams();
  const [params, setParams] = useSearchParams();
  const [rep, setRep] = useState(null);
  const [info, setInfo] = useState(null);
  const [meta, setMeta] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [recordError, setRecordError] = useState('');
  const load = useCallback(async () => {
    setRecordError('');
    try {
      const res = await api.get(`/pms/day-reports/${date}`);
      setRep(res.data.data.report);
      setInfo(res.data.data);
      setMeta(res.data.meta);
      setDirty(false);
    } catch (err) {
      setRecordError(apiError(err));
    }
  }, [date]);
  useEffect(() => { setRep(null); load(); }, [load]);

  // Closing the browser with figures typed and not saved asks first.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const canEdit = Boolean(meta?.canEdit);
  const filling = canEdit && params.get('fill') === '1';
  const show = (fill) => {
    setParams(fill ? { fill: '1' } : {});
    document.querySelector('main')?.scrollTo({ top: 0 });
  };
  /** A meter reading. Units used follow from the two readings, so they are not typed. */
  const setReading = (k, v) => set({ power: { ...rep.power, [k]: v, ...(['kwh', 'prevKwh'].includes(k) && { perDay: null }) } });
  const set = (patch) => { setRep((r) => ({ ...r, ...patch })); setDirty(true); };
  const setRow = (list, i, patch) => { setRep((r) => ({ ...r, [list]: r[list].map((x, j) => (j === i ? { ...x, ...patch } : x)) })); setDirty(true); };
  const addRow = (list, row) => { setRep((r) => ({ ...r, [list]: [...r[list], row] })); setDirty(true); };
  const dropRow = (list, i) => { setRep((r) => ({ ...r, [list]: r[list].filter((_, j) => j !== i) })); setDirty(true); };

  /** kg filled and loss of each line, worked out as it is typed. */
  const worked = useMemo(() => (rep?.lines || []).map((l) => {
    const pouchQty = num(l.pouchQty);
    const pouchKg = num(l.pouchKg);
    const kettle = num(l.kettleKg);
    const total = pouchQty !== null && pouchKg !== null ? r3(pouchQty * pouchKg) : null;
    const loss = total !== null && kettle !== null ? r3(kettle - total) : null;
    return { total, loss, pct: loss !== null && kettle > 0 ? (loss / kettle) * 100 : null };
  }), [rep?.lines]);
  const totals = useMemo(() => {
    if (!rep) return null;
    const lines = rep.lines.map((l, i) => ({ ...l, ...worked[i] }));
    const counted = lines.filter((l) => l.loss !== null);
    const kettle = counted.reduce((s, l) => s + num(l.kettleKg), 0);
    const loss = counted.reduce((s, l) => s + l.loss, 0);
    return {
      kettle: lines.reduce((s, l) => s + (num(l.kettleKg) || 0), 0),
      pouches: lines.reduce((s, l) => s + (num(l.pouchQty) || 0), 0),
      total: lines.reduce((s, l) => s + (l.total || 0), 0),
      wastage: lines.reduce((s, l) => s + (num(l.pouchWastage) || 0), 0),
      loss,
      pct: kettle > 0 ? (loss / kettle) * 100 : null,
      retortPouches: rep.retort.reduce((s, r) => s + (num(r.pouches) || 0), 0),
      briquets: rep.boiler.reduce((s, r) => s + (num(r.briquetKg) || 0), 0),
      manpower: rep.manpower.reduce((s, r) => s + (num(r.count) || 0), 0),
      breakdown: rep.breakdowns.reduce((s, r) => s + minutes(r.hours), 0),
    };
  }, [rep, worked]);

  const badTime = (t) => t && !/^\d{1,2}:\d{2}$/.test(t);

  const save = async () => {
    const times = [
      ...rep.lines.flatMap((l) => [l.machineStart, l.machineEnd]), ...rep.retort.flatMap((r) => [r.start, r.end]),
      ...rep.boiler.flatMap((b) => [b.start, b.stop]), ...rep.breakdowns.map((b) => b.hours),
    ];
    if (times.some(badTime)) {
      toast.error('Write times as hours:minutes, for example 6:30');
      return;
    }
    const less = METERS.find((m) => meterUsed(rep.power, m) < 0);
    if (less) {
      toast.error(`Power: today's ${less[2]} reading is less than the previous day's. Check both readings.`);
      document.getElementById('power')?.scrollIntoView({ block: 'center' });
      return;
    }
    setBusy(true);
    try {
      const body = {
        shift: rep.shift, executive: rep.executive, note: rep.note || '',
        lines: rep.lines.map(({ plannedKg, totalKg, lossKg, lossPct, ...l }) => l),
        retort: rep.retort, boiler: rep.boiler, manpower: rep.manpower, power: rep.power, breakdowns: rep.breakdowns,
      };
      const res = await api.put(`/pms/day-reports/${date}`, body);
      toast.success(res.data.message);
      await load();
      show(false);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  if (recordError) return <RecordError to="/plant/day-report" label="Daily production reports" error={recordError} onRetry={load} />;
  if (!rep) {
    return <div className="space-y-4"><Skeleton className="h-10 w-80" /><Skeleton className="h-64 w-full" /><Skeleton className="h-40 w-full" /></div>;
  }

  const ro = !canEdit;
  const hints = meta.hints;

  if (!filling) {
    const about = [dayLabel(date), rep.shift && `Shift ${rep.shift}`, rep.executive && `Shift executive ${rep.executive}`, info.exists ? `saved by ${rep.updatedBy?.name || 'someone'}` : 'not saved yet'];
    return (
      <div className="print:text-[11px]">
        <div className="print:hidden"><BackLink to="/plant/day-report">All days</BackLink></div>
        <PageHeader showTitle title="Daily Production Report" description={about.filter(Boolean).join(' · ')}>
          <Button type="button" variant="outline" className="print:hidden" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
          {canEdit && <Button type="button" className="print:hidden" onClick={() => show(true)}><Pencil className="h-4 w-4" /> {info.exists ? 'Change the report' : 'Fill in the report'}</Button>}
        </PageHeader>
        {dirty && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 print:hidden">
            <p>What you typed is not saved yet.</p>
            <Button size="sm" disabled={busy} onClick={save}>Save it</Button>
          </div>
        )}
        <DaySummary rep={rep} info={info} canEdit={canEdit} onFill={() => show(true)} />
      </div>
    );
  }

  return (
    <div className="print:text-[11px]">
      <div className="print:hidden"><BackLink to={`/plant/day-report/${date}`}>Summary of the day</BackLink></div>
      <PageHeader showTitle title="Fill in the production report" description={dayLabel(date)} />
      <SectionLinks sections={sections} />

      <datalist id="dpr-machines">{hints.machines.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="dpr-operators">{hints.operators.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="dpr-executives">{hints.executives.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="dpr-shifts">{hints.shifts.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="dpr-sections">{hints.sections.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="dpr-retorts">{(hints.retorts || []).map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="dpr-batches">{info.batches.map((b) => <option key={b._id} value={b.number}>{b.bomName}</option>)}</datalist>

      <div className="space-y-4">
        <Card className="print:border-0 print:shadow-none">
          <CardContent className="flex flex-wrap items-end gap-4 p-4 sm:p-5 print:p-0">
            <Field label="Date"><p className="flex h-10 items-center font-medium">{formatDate(date)}</p></Field>
            <Field label="Shift" htmlFor="dpr-shift">
              <div className="w-32"><Cell label="Shift" list="dpr-shifts" placeholder="G" value={rep.shift} readOnly={ro} onChange={(v) => set({ shift: v })} /></div>
            </Field>
            <Field label="Shift executive" htmlFor="dpr-exec">
              <div className="w-64"><Cell label="Shift executive" list="dpr-executives" value={rep.executive} readOnly={ro} onChange={(v) => set({ executive: v })} /></div>
            </Field>
            <p className="ml-auto text-xs text-muted-foreground print:hidden">
              {info.exists ? `Last saved by ${rep.updatedBy?.name || 'someone'} on ${new Date(rep.updatedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Not saved yet. The lines below come from the batches finished on this day.'}
            </p>
          </CardContent>
        </Card>

        <StillMaking making={info.making} />

        {info.missing.length > 0 && canEdit && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 print:hidden">
            <p>{[...new Set(info.missing.map((l) => l.batchNo))].join(', ')} {new Set(info.missing.map((l) => l.batchNo)).size === 1 ? 'was' : 'were'} finished after this report was saved.</p>
            <Button size="sm" variant="outline" onClick={() => { set({ lines: [...rep.lines, ...info.missing], retort: [...rep.retort, ...(info.missingRetort || [])] }); setInfo((x) => ({ ...x, missing: [], missingRetort: [] })); }}>Add to the report</Button>
          </div>
        )}

        <Section id="production" title="Production" description="One line per product filled, from the batches finished on this day. Kettle output is weighed on the floor." onAdd={() => addRow('lines', blank.line())} addLabel="Add a line" canEdit={canEdit}>
          <Table className="table-fixed print:min-w-0 min-w-[1240px]">
            <TableHeader>
              <TableRow>
                <TableHead className={cn(TH, 'w-[11%] pl-4')}>M/c</TableHead>
                <TableHead className={cn(TH, 'w-[14%]')}>Production (SKU)</TableHead>
                <TableHead className={cn(TH, 'w-[9%]')}>Batch no.</TableHead>
                <TableHead className={cn(TH, 'w-[6%] text-right')}>Pouch wt. (kg)</TableHead>
                <TableHead className={cn(TH, 'w-[7%] text-right')}>Kettle output (kg)</TableHead>
                <TableHead className={cn(TH, 'w-[5%] text-right')}>Batches</TableHead>
                <TableHead className={cn(TH, 'w-[6%] text-right')}>Pouch qty</TableHead>
                <TableHead className={cn(TH, 'w-[6%]')}>M/c start</TableHead>
                <TableHead className={cn(TH, 'w-[6%]')}>M/c end</TableHead>
                <TableHead className={cn(TH, 'w-[5%] text-right')}>M/c ran</TableHead>
                <TableHead className={cn(TH, 'w-[8%]')}>M/c operator</TableHead>
                <TableHead className={cn(TH, 'w-[8%]')}>Kettle operator</TableHead>
                <TableHead className={cn(TH, 'w-[6%] text-right')}>Pouch wastage</TableHead>
                <TableHead className={cn(TH, 'w-[4%] pr-4')} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.lines.length === 0 && (
                <TableRow><TableCell colSpan={14} className="py-8 text-center text-muted-foreground">{info.making?.length ? 'No batch is finished yet.' : 'No batch was made on this day. Add a line to write one in.'}</TableCell></TableRow>
              )}
              {rep.lines.map((l, i) => (
                <TableRow key={i}>
                  <TableCell className={cn(TD, 'pl-4')}><Cell label="Machine" list="dpr-machines" value={l.machine} readOnly={ro} onChange={(v) => setRow('lines', i, { machine: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Product" value={l.product} readOnly={ro} onChange={(v) => setRow('lines', i, { product: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Batch no." list="dpr-batches" value={l.batchNo} readOnly={ro} onChange={(v) => setRow('lines', i, { batchNo: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Pouch weight" type="number" value={l.pouchKg} readOnly={ro} onChange={(v) => setRow('lines', i, { pouchKg: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Kettle output" type="number" value={l.kettleKg} readOnly={ro} placeholder={l.plannedKg ? `plan ${l.plannedKg}` : ''} onChange={(v) => setRow('lines', i, { kettleKg: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Batches" align="right" value={l.batches} readOnly={ro} onChange={(v) => setRow('lines', i, { batches: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Pouch qty" type="number" value={l.pouchQty} readOnly={ro} onChange={(v) => setRow('lines', i, { pouchQty: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Machine start" type="time" placeholder="hh:mm" value={l.machineStart} readOnly={ro} className={badTime(l.machineStart) && 'border-destructive'} onChange={(v) => setRow('lines', i, { machineStart: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Machine end" type="time" placeholder="hh:mm" value={l.machineEnd} readOnly={ro} className={badTime(l.machineEnd) && 'border-destructive'} onChange={(v) => setRow('lines', i, { machineEnd: v })} /></TableCell>
                  <TableCell className={cn(TD, 'text-right tabular-nums')}>{runTime(l.machineStart, l.machineEnd) || l.runTime || '—'}</TableCell>
                  <TableCell className={TD}><Cell label="Machine operator" list="dpr-operators" value={l.machineOperator} readOnly={ro} onChange={(v) => setRow('lines', i, { machineOperator: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Kettle operator" list="dpr-operators" value={l.kettleOperator} readOnly={ro} onChange={(v) => setRow('lines', i, { kettleOperator: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Pouch wastage" type="number" value={l.pouchWastage} readOnly={ro} onChange={(v) => setRow('lines', i, { pouchWastage: v })} /></TableCell>
                  <TableCell className={cn(TD, 'pr-4')}><RemoveButton canEdit={canEdit} onClick={() => dropRow('lines', i)} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>

        <Section id="summary" title="Product loss" description="Worked out from the lines above: total qty = pouch qty × pouch weight; product loss = kettle output − total qty.">
          <Table className="table-fixed print:min-w-0 min-w-[760px]">
            <TableHeader>
              <TableRow>
                <TableHead className={cn(TH, 'w-[13%] pl-4')}>Batch no.</TableHead>
                <TableHead className={cn(TH, 'w-[25%]')}>Production (SKU)</TableHead>
                <TableHead className={cn(TH, 'w-[10%]')}>Lot</TableHead>
                <TableHead className={cn(TH, 'w-[13%] text-right')}>Kettle output (kg)</TableHead>
                <TableHead className={cn(TH, 'w-[13%] text-right')}>Total qty (kg)</TableHead>
                <TableHead className={cn(TH, 'w-[13%] text-right')}>Product loss (kg)</TableHead>
                <TableHead className={cn(TH, 'w-[13%] pr-4 text-right')}>% of product wastage</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.lines.length === 0 && <TableRow><TableCell colSpan={7} className="py-6 text-center text-muted-foreground">Nothing to sum up yet.</TableCell></TableRow>}
              {rep.lines.map((l, i) => {
                const w = worked[i];
                return (
                  <TableRow key={i}>
                    <TableCell className={cn(TD, 'pl-4 font-mono text-sm')}>{l.batchNo || '—'}</TableCell>
                    <TableCell className={cn(TD, 'truncate')}>{l.product || '—'}</TableCell>
                    <TableCell className={TD}><Cell label="Lot" value={l.lot} readOnly={ro} onChange={(v) => setRow('lines', i, { lot: v })} /></TableCell>
                    <TableCell className={cn(TD, 'text-right tabular-nums')}>{num(l.kettleKg) !== null ? fmtQty(num(l.kettleKg)) : <span className="text-xs text-muted-foreground">enter above</span>}</TableCell>
                    <TableCell className={cn(TD, 'text-right tabular-nums')}>{w.total !== null ? fmtQty(w.total) : '—'}</TableCell>
                    <TableCell className={cn(TD, 'text-right tabular-nums')}>{w.loss !== null ? fmtQty(w.loss) : '—'}</TableCell>
                    <TableCell className={cn(TD, 'pr-4 text-right font-semibold tabular-nums', w.pct > 5 && 'text-destructive')}>{pctText(w.pct)}</TableCell>
                  </TableRow>
                );
              })}
              {rep.lines.length > 0 && (
                <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
                  <TableCell className={cn(TD, 'pl-4')} colSpan={3}>Total · {fmtQty(totals.pouches)} pouches · {fmtQty(totals.wastage)} pouch wastage</TableCell>
                  <TableCell className={cn(TD, 'text-right tabular-nums')}>{fmtQty(r3(totals.kettle))}</TableCell>
                  <TableCell className={cn(TD, 'text-right tabular-nums')}>{fmtQty(r3(totals.total))}</TableCell>
                  <TableCell className={cn(TD, 'text-right tabular-nums')}>{fmtQty(r3(totals.loss))}</TableCell>
                  <TableCell className={cn(TD, 'pr-4 text-right tabular-nums')}>{pctText(totals.pct)}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Section>

        <Section id="retort" title="Retort cycle details" description="Starts from the retort picked on each batch and the cycles on its batch report." onAdd={() => addRow('retort', { ...blank.retort(), cycleNo: String(rep.retort.length + 1) })} addLabel="Add a cycle" canEdit={canEdit}>
          <Table className="min-w-[1000px] print:min-w-0">
            <TableHeader>
              <TableRow>
                <TableHead className={cn(TH, 'pl-4')}>Retort</TableHead>
                <TableHead className={TH}>Cycle no.</TableHead>
                <TableHead className={TH}>SKU</TableHead>
                <TableHead className={TH}>Batch no.</TableHead>
                <TableHead className={cn(TH, 'text-right')}>Pouch weight (kg)</TableHead>
                <TableHead className={TH}>Cycle start</TableHead>
                <TableHead className={TH}>Cycle end</TableHead>
                <TableHead className={cn(TH, 'text-right')}>Total pouches / cycle</TableHead>
                <TableHead className={cn(TH, 'w-10 pr-4')} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.retort.length === 0 && <TableRow><TableCell colSpan={9} className="py-6 text-center text-muted-foreground">No retort cycle written yet.</TableCell></TableRow>}
              {rep.retort.map((r, i) => (
                <TableRow key={i}>
                  <TableCell className={cn(TD, 'pl-4')}><Cell label="Retort" list="dpr-retorts" width="w-28" value={r.retort} readOnly={ro} onChange={(v) => setRow('retort', i, { retort: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Cycle no." width="w-16" value={r.cycleNo} readOnly={ro} onChange={(v) => setRow('retort', i, { cycleNo: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="SKU" width="w-48" value={r.product} readOnly={ro} onChange={(v) => setRow('retort', i, { product: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Batch no." list="dpr-batches" width="w-28" value={r.batchNo} readOnly={ro} onChange={(v) => setRow('retort', i, { batchNo: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Pouch weight" type="number" width="w-24" value={r.pouchKg} readOnly={ro} onChange={(v) => setRow('retort', i, { pouchKg: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Cycle start" type="time" width="w-24" placeholder="hh:mm" value={r.start} readOnly={ro} className={badTime(r.start) && 'border-destructive'} onChange={(v) => setRow('retort', i, { start: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Cycle end" type="time" width="w-24" placeholder="hh:mm" value={r.end} readOnly={ro} className={badTime(r.end) && 'border-destructive'} onChange={(v) => setRow('retort', i, { end: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Pouches" type="number" width="w-28" value={r.pouches} readOnly={ro} onChange={(v) => setRow('retort', i, { pouches: v })} /></TableCell>
                  <TableCell className={cn(TD, 'pr-4')}><RemoveButton canEdit={canEdit} onClick={() => dropRow('retort', i)} /></TableCell>
                </TableRow>
              ))}
              {rep.retort.length > 1 && (
                <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
                  <TableCell className={cn(TD, 'pl-4')} colSpan={7}>Total</TableCell>
                  <TableCell className={cn(TD, 'text-right tabular-nums')}>{fmtQty(totals.retortPouches)}</TableCell>
                  <TableCell className={TD} />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Section>

        <div className="grid gap-4 print:grid-cols-2">
          <Section id="boiler" title="Boiler briquet consumption" onAdd={() => addRow('boiler', blank.boiler())} addLabel="Add a row" canEdit={canEdit}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={cn(TH, 'pl-4')}>Start</TableHead>
                  <TableHead className={TH}>Stop</TableHead>
                  <TableHead className={cn(TH, 'text-right')}>Briquets used (kg)</TableHead>
                  <TableHead className={TH}>Boiler operator</TableHead>
                  <TableHead className={cn(TH, 'w-10 pr-4')} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rep.boiler.map((r, i) => (
                  <TableRow key={i}>
                    <TableCell className={cn(TD, 'pl-4')}><Cell label="Start" type="time" placeholder="hh:mm" value={r.start} readOnly={ro} className={badTime(r.start) && 'border-destructive'} onChange={(v) => setRow('boiler', i, { start: v })} /></TableCell>
                    <TableCell className={TD}><Cell label="Stop" type="time" placeholder="hh:mm" value={r.stop} readOnly={ro} className={badTime(r.stop) && 'border-destructive'} onChange={(v) => setRow('boiler', i, { stop: v })} /></TableCell>
                    <TableCell className={TD}><Cell label="Briquets used" type="number" value={r.briquetKg} readOnly={ro} onChange={(v) => setRow('boiler', i, { briquetKg: v })} /></TableCell>
                    <TableCell className={TD}><Cell label="Boiler operator" list="dpr-operators" value={r.operator} readOnly={ro} onChange={(v) => setRow('boiler', i, { operator: v })} /></TableCell>
                    <TableCell className={cn(TD, 'pr-4')}><RemoveButton canEdit={canEdit} onClick={() => dropRow('boiler', i)} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>

          <Section id="power" title="Power consumption" description="Write the previous day's meter reading and today's. The units used are worked out.">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className={cn(TH, 'pl-4')}>Meter reading</TableHead>
                  <TableHead className={cn(TH, 'text-right')}>KWH</TableHead>
                  <TableHead className={cn(TH, 'text-right')}>KVARH</TableHead>
                  <TableHead className={cn(TH, 'text-right')}>KVAH</TableHead>
                  <TableHead className={cn(TH, 'text-right')}>PF inst.</TableHead>
                  <TableHead className={cn(TH, 'pr-4 text-right')}>PF common</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell className={cn(TD, 'pl-4')}>
                    <span className="font-medium">Previous day</span>
                    {info.readOn && <span className="block text-xs text-muted-foreground print:hidden">last read on {formatDate(info.readOn)}</span>}
                  </TableCell>
                  {METERS.map(([, k, label]) => (
                    <TableCell key={k} className={TD}><Cell label={`${label}, previous day`} type="number" value={rep.power?.[k]} readOnly={ro} onChange={(v) => setReading(k, v)} /></TableCell>
                  ))}
                  <TableCell className={TD} colSpan={2} />
                </TableRow>
                <TableRow>
                  <TableCell className={cn(TD, 'pl-4 font-medium')}>Today</TableCell>
                  {METERS.map((m) => (
                    <TableCell key={m[0]} className={TD}><Cell label={`${m[2]}, today`} type="number" value={rep.power?.[m[0]]} readOnly={ro} className={meterUsed(rep.power, m) < 0 && 'border-destructive'} onChange={(v) => setReading(m[0], v)} /></TableCell>
                  ))}
                  {[['pfInst', 'PF inst.'], ['pfCommon', 'PF common']].map(([k, label], i) => (
                    <TableCell key={k} className={cn(TD, i === 1 && 'pr-4')}><Cell label={label} type="number" value={rep.power?.[k]} readOnly={ro} onChange={(v) => setReading(k, v)} /></TableCell>
                  ))}
                </TableRow>
                <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
                  <TableCell className={cn(TD, 'pl-4')}>Used today</TableCell>
                  {METERS.map((m) => {
                    const used = meterUsed(rep.power, m);
                    return (
                      <TableCell key={m[0]} className={cn(TD, 'h-11 pr-3.5 text-right tabular-nums', used < 0 && 'text-destructive')}>
                        {used === null ? '—' : used < 0 ? 'Less than before' : fmtQty(used)}
                      </TableCell>
                    );
                  })}
                  <TableCell className={TD} colSpan={2} />
                </TableRow>
              </TableBody>
            </Table>
          </Section>
        </div>

        <Section id="manpower" title="Manpower details" onAdd={() => addRow('manpower', blank.manpower())} addLabel="Add a section" canEdit={canEdit}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={cn(TH, 'pl-4')}>Section</TableHead>
                <TableHead className={cn(TH, 'text-right')}>Manpower</TableHead>
                <TableHead className={TH}>Shift</TableHead>
                <TableHead className={TH}>Activities</TableHead>
                <TableHead className={cn(TH, 'w-10 pr-4')} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.manpower.map((r, i) => (
                <TableRow key={i}>
                  <TableCell className={cn(TD, 'pl-4')}><Cell label="Section" list="dpr-sections" width="w-52" value={r.section} readOnly={ro} onChange={(v) => setRow('manpower', i, { section: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Manpower" type="number" width="w-24" value={r.count} readOnly={ro} onChange={(v) => setRow('manpower', i, { count: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Shift" list="dpr-shifts" width="w-24" value={r.shift} readOnly={ro} onChange={(v) => setRow('manpower', i, { shift: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Activities" value={r.activities} readOnly={ro} onChange={(v) => setRow('manpower', i, { activities: v })} /></TableCell>
                  <TableCell className={cn(TD, 'pr-4')}><RemoveButton canEdit={canEdit} onClick={() => dropRow('manpower', i)} /></TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
                <TableCell className={cn(TD, 'pl-4')}>Total</TableCell>
                <TableCell className={cn(TD, 'text-right tabular-nums')}>{fmtQty(totals.manpower)}</TableCell>
                <TableCell className={TD} colSpan={3} />
              </TableRow>
            </TableBody>
          </Table>
        </Section>

        <Section id="breakdown" title="Breakdown details" onAdd={() => addRow('breakdowns', blank.breakdown())} addLabel="Add a breakdown" canEdit={canEdit}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={cn(TH, 'pl-4')}>Shift</TableHead>
                <TableHead className={TH}>Machine</TableHead>
                <TableHead className={TH}>Time (hr)</TableHead>
                <TableHead className={TH}>Breakdown details</TableHead>
                <TableHead className={cn(TH, 'w-10 pr-4')} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.breakdowns.length === 0 && <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">No breakdown.</TableCell></TableRow>}
              {rep.breakdowns.map((r, i) => (
                <TableRow key={i}>
                  <TableCell className={cn(TD, 'pl-4')}><Cell label="Shift" list="dpr-shifts" width="w-20" value={r.shift} readOnly={ro} onChange={(v) => setRow('breakdowns', i, { shift: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Machine" list="dpr-machines" width="w-40" value={r.machine} readOnly={ro} onChange={(v) => setRow('breakdowns', i, { machine: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Time" type="time" width="w-20" placeholder="hh:mm" value={r.hours} readOnly={ro} className={badTime(r.hours) && 'border-destructive'} onChange={(v) => setRow('breakdowns', i, { hours: v })} /></TableCell>
                  <TableCell className={TD}><Cell label="Details" value={r.details} readOnly={ro} onChange={(v) => setRow('breakdowns', i, { details: v })} /></TableCell>
                  <TableCell className={cn(TD, 'pr-4')}><RemoveButton canEdit={canEdit} onClick={() => dropRow('breakdowns', i)} /></TableCell>
                </TableRow>
              ))}
              {totals.breakdown > 0 && (
                <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
                  <TableCell className={cn(TD, 'pl-4')} colSpan={2}>Total down time</TableCell>
                  <TableCell className={cn(TD, 'tabular-nums')}>{hhmm(totals.breakdown)}</TableCell>
                  <TableCell className={TD} colSpan={2} />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Section>

        <Card className="print:border-0 print:shadow-none">
          <CardContent className="p-4 sm:p-5 print:p-0">
            <Field label="Remarks" htmlFor="dpr-note">
              <Cell label="Remarks" value={rep.note} readOnly={ro} onChange={(v) => set({ note: v })} />
            </Field>
          </CardContent>
        </Card>
      </div>

      {canEdit && (
        <ActionBar note={dirty ? 'You have changes that are not saved yet.' : 'Times are hours:minutes, for example 6:30.'} className="print:hidden">
          <Button type="button" variant="outline" disabled={busy} onClick={() => show(false)}>Back to the summary</Button>
          <Button type="button" disabled={busy} onClick={save}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Save report
          </Button>
        </ActionBar>
      )}
    </div>
  );
}
