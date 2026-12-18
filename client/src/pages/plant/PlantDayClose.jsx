import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowRight, CheckCircle2, ChevronRight, Lock, LockOpen, RefreshCw, TriangleAlert,
} from 'lucide-react';
import api, { apiError } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { DESK_LABELS, DOC_LABELS, fmtPaperDate } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import NoteDialog from '@/components/plant/NoteDialog';
import LoadError from '@/components/plant/LoadError';
import { Chip, Field } from '@/components/plant/PlantBits';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** "15 Dec 2026" for a 'YYYY-MM-DD' day. */
const dayText = (day) => (day ? fmtPaperDate(`${day}T00:00:00.000Z`) : '');
const papers = (n) => `${n} paper${n === 1 ? '' : 's'}`;
const back = (day) => ({ back: { to: `/plant/day-close?day=${day}`, label: 'Close the Day' } });

/**
 * Close the plant for the day. Management closes a day once its production
 * work is finished — material given, batches posted, batch reports and the
 * Daily Production Report filled — and from then on nothing can be dated on
 * that day: no stock moves, batch, packing, wastage or production report.
 * Work of the other desks (indents, orders, deliveries in QC…) is listed as
 * carried to the next day. A closed day can be reopened by management.
 * Every plant desk can open the sheet and see what holds the close up.
 */
export default function PlantDayClose() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [meta, setMeta] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [closing, setClosing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [busy, setBusy] = useState(false);
  const day = params.get('day') || '';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/pms/day-close', { params: { day: day || undefined } });
      setData(res.data.data);
      setMeta(res.data.meta || {});
      setError('');
    } catch (err) {
      const message = apiError(err);
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [day]);
  useEffect(() => { load(); }, [load]);

  const pickDay = (value) => setParams(value ? { day: value } : {}, { replace: true });

  const closeDay = async (note) => {
    setBusy(true);
    try {
      const res = await api.post('/pms/day-close', { day: data.day, note });
      toast.success(res.data.message);
      setClosing(false);
      load();
    } catch (err) {
      toast.error(apiError(err));
      setClosing(false);
      load();
    } finally {
      setBusy(false);
    }
  };

  const reopenDay = async (note) => {
    setBusy(true);
    try {
      const res = await api.post('/pms/day-close/reopen', { day: data.day, note });
      toast.success(res.data.message);
      setReopening(false);
      load();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const canClose = Boolean(meta.canClose);
  const isToday = data && data.day === data.today;
  const which = data ? (isToday ? `today (${dayText(data.day)})` : dayText(data.day)) : '';
  const alsoCloses = data && !data.isClosed && data.from && data.from < data.day;

  return (
    <div>
      <PageHeader title="Close the Day">
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : ''} /> Refresh
        </Button>
      </PageHeader>

      {loading && !data ? (
        <div className="space-y-4">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !data && error ? (
        <LoadError what="the day close" error={error} onRetry={load} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Day" htmlFor="close-day" className="w-48">
              <Input
                id="close-day"
                type="date"
                className="h-11 sm:h-10"
                value={data.day}
                max={data.today}
                min={data.goLiveDate || undefined}
                onChange={(e) => pickDay(e.target.value)}
              />
            </Field>
            {!isToday && (
              <Button variant="ghost" className="h-11 sm:h-10" onClick={() => pickDay('')}>Back to today</Button>
            )}
            <p className="pb-2 text-sm text-muted-foreground">
              {data.closedUpTo ? <>The plant is closed up to <strong className="text-foreground">{dayText(data.closedUpTo)}</strong>.</> : 'No day has been closed yet.'}
            </p>
          </div>

          {!data.goLiveDate ? (
            <Card className="p-6 text-sm text-muted-foreground">
              The plant is not live yet. Days can be closed once the opening stock is posted.
            </Card>
          ) : data.isClosed ? (
            <ClosedCard data={data} which={which} canReopen={canClose} onReopen={() => setReopening(true)} />
          ) : (
            <>
              <OpenCard data={data} which={which} canClose={canClose} alsoCloses={alsoCloses} onClose={() => setClosing(true)} />
              {data.blockers.length > 0 && <Blockers data={data} />}
            </>
          )}

          {data.goLiveDate && (
            <div className="grid gap-4 md:grid-cols-2">
              <Summary data={data} />
              <Carried data={data} />
            </div>
          )}

          {data.history.length > 0 && <History rows={data.history} onPick={pickDay} current={data.day} />}
        </div>
      )}

      <NoteDialog
        open={closing}
        onOpenChange={(v) => !v && setClosing(false)}
        title={data ? `Close the plant for ${which}?` : ''}
        description={data
          ? `Nothing more can be entered for ${alsoCloses ? `${dayText(data.from)} to ${dayText(data.day)}` : 'this day'} — no stock moves, batches, packing, wastage or production report. Management can reopen it if something was missed.`
          : ''}
        label="Note (optional)"
        placeholder="e.g. All batches posted, boiler shut 7:30 pm"
        confirmLabel="Close the day"
        loading={busy}
        onConfirm={closeDay}
      />
      <NoteDialog
        open={reopening}
        onOpenChange={(v) => !v && setReopening(false)}
        title={data ? `Reopen ${dayText(data.day)}?` : ''}
        description={data && data.closedUpTo > data.day
          ? `Entries can be dated on this day again. Every closed day after it (up to ${dayText(data.closedUpTo)}) opens too — close them again once the missed entries are in.`
          : 'Entries can be dated on this day again. Close it again once the missed entries are in.'}
        label="What was missed"
        placeholder="e.g. Evening delivery of onions not entered"
        required
        confirmLabel="Reopen the day"
        variant="destructive"
        loading={busy}
        onConfirm={reopenDay}
      />
    </div>
  );
}

function OpenCard({ data, which, canClose, alsoCloses, onClose }) {
  const ready = data.blockers.length === 0;
  const waiting = data.blockers.reduce((s, b) => s + b.count, 0);
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            The plant is open for {which}
            {ready ? <Chip tone="good" icon={CheckCircle2}>Ready to close</Chip> : <Chip tone="warn" icon={TriangleAlert}>{waiting} to finish first</Chip>}
          </CardTitle>
          <CardDescription className="mt-1">
            {ready
              ? 'Production work is finished. Closing locks the day: nothing more can be dated on it.'
              : 'Production work below is still open. The day can be closed once each one is finished or cancelled.'}
            {alsoCloses && ` The days before it that are still open, from ${dayText(data.from)}, close with it.`}
          </CardDescription>
        </div>
        {canClose && (
          <Button onClick={onClose} disabled={!ready} className="h-11 sm:h-10">
            <Lock className="h-4 w-4" /> Close the day
          </Button>
        )}
      </CardHeader>
    </Card>
  );
}

function ClosedCard({ data, which, canReopen, onReopen }) {
  const r = data.record;
  const covered = r?.from && r.from < r.day;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            The plant is closed for {which}
            <Chip tone="good" icon={Lock}>Closed</Chip>
          </CardTitle>
          <CardDescription className="mt-1">
            {r?.closedBy?.name ? `Closed by ${r.closedBy.name}` : 'Closed'}
            {r?.closedAt ? ` on ${formatDateTime(r.closedAt)}` : ''}
            {covered ? ` — together with ${dayText(r.from)} to ${dayText(r.day)}` : ''}.
            {' '}Nothing more can be dated on this day.
          </CardDescription>
          {r?.note && <p className="mt-2 text-sm">“{r.note}”</p>}
        </div>
        {canReopen && (
          <Button variant="outline" onClick={onReopen} className="h-11 sm:h-10">
            <LockOpen className="h-4 w-4" /> Reopen the day
          </Button>
        )}
      </CardHeader>
    </Card>
  );
}

function Blockers({ data }) {
  return (
    <Card className="overflow-hidden">
      <h2 className="pms-panel-title">Finish these before closing</h2>
      <ul className="divide-y">
        {data.blockers.map((b) => (
          <li key={b.key} className="px-4 py-4 sm:px-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  <span className="grid h-7 min-w-7 place-items-center rounded-md bg-amber-500/15 px-1.5 text-sm text-amber-800 dark:text-amber-300">{b.count}</span>
                  {b.label}
                  <Chip>{DESK_LABELS[b.desk] || b.desk}</Chip>
                </p>
                <p className="mt-1 text-sm text-muted-foreground">{b.hint}</p>
              </div>
              <Button asChild variant="outline" size="sm" className="shrink-0">
                <Link to={b.to} state={back(data.day)}>Open <ArrowRight className="h-4 w-4" /></Link>
              </Button>
            </div>
            <ul className="mt-3 flex flex-wrap gap-2">
              {b.rows.slice(0, 12).map((row) => (
                <li key={row._id}>
                  <Link
                    to={row.to}
                    state={back(data.day)}
                    className="inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm hover:bg-muted"
                  >
                    {b.key !== 'day_reports' && <span className="font-mono text-xs">{row.number}</span>}
                    <span>{b.key === 'day_reports' ? row.number : row.name}</span>
                    {b.key !== 'day_reports' && row.date !== data.day && <span className="text-xs text-muted-foreground">{dayText(row.date)}</span>}
                  </Link>
                </li>
              ))}
              {b.rows.length > 12 && <li className="self-center text-sm text-muted-foreground">and {b.rows.length - 12} more</li>}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Summary({ data }) {
  const total = data.summary.reduce((s, r) => s + r.papers, 0);
  const span = data.from && data.from < data.day ? `${dayText(data.from)} to ${dayText(data.day)}` : 'this day';
  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="pms-panel-title">
        <h2>What moved stock {data.from && data.from < data.day ? 'in these days' : 'this day'}</h2>
        <Link to="/plant/stock?view=ledger">Open ledger <ArrowRight /></Link>
      </div>
      {total === 0 ? (
        <p className="px-6 py-8 text-center text-sm text-muted-foreground">No stock moved on {span}.</p>
      ) : (
        <Table aria-label="Papers posted">
          <TableHeader>
            <TableRow><TableHead>Paper</TableHead><TableHead className="text-right">Posted</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {data.summary.map((r) => (
              <TableRow key={r.docType}>
                <TableCell className="font-medium">{DOC_LABELS[r.docType] || r.docType}</TableCell>
                <TableCell className="text-right tabular-nums">{papers(r.papers)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

function Carried({ data }) {
  const title = data.isClosed ? 'Carried to the next day' : 'Still open on other desks';
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden">
      <h2 className="pms-panel-title">{title}</h2>
      {data.carried.length === 0 ? (
        <div className="m-auto flex flex-col items-center gap-2 p-8 text-center text-sm">
          <CheckCircle2 className="h-7 w-7 text-emerald-600" />
          <p className="font-semibold">Nothing else is open</p>
        </div>
      ) : (
        <>
          {!data.isClosed && (
            <p className="px-5 pt-3 text-xs text-muted-foreground">These run over days — they do not stop the close and carry on tomorrow.</p>
          )}
          <ul className="divide-y">
            {data.carried.map((t) => {
              const body = (
                <>
                  <span className="grid h-9 min-w-9 place-items-center rounded-lg bg-primary/10 px-2 font-semibold text-primary dark:text-foreground">{t.count}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{t.label}</span>
                    {t.desk && <span className="block text-xs text-muted-foreground">{DESK_LABELS[t.desk] || t.desk}</span>}
                  </span>
                </>
              );
              return (
                <li key={t.key}>
                  {t.to && !data.isClosed ? (
                    <Link className="flex items-center gap-3 px-5 py-3 hover:bg-muted" to={t.to} state={back(data.day)}>
                      {body}
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </Link>
                  ) : (
                    <div className="flex items-center gap-3 px-5 py-3">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}

function History({ rows, onPick, current }) {
  return (
    <Card className="overflow-hidden">
      <h2 className="pms-panel-title">Days closed</h2>
      <Table aria-label="Days closed">
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Closed by</TableHead>
            <TableHead className="hidden md:table-cell">Note</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r._id} className={r.day === current ? 'bg-muted/60' : undefined}>
              <TableCell className="whitespace-nowrap">
                <button type="button" className="font-medium hover:underline" onClick={() => onPick(r.day)}>{dayText(r.day)}</button>
                {r.from && r.from < r.day && <span className="block text-xs text-muted-foreground">from {dayText(r.from)}</span>}
              </TableCell>
              <TableCell>
                {r.status === 'closed'
                  ? <Chip tone="good" icon={Lock}>Closed</Chip>
                  : <Chip tone="warn" icon={LockOpen}>Reopened</Chip>}
              </TableCell>
              <TableCell className="text-sm">
                {r.status === 'closed'
                  ? <>{r.closedBy?.name || '—'}<span className="block text-xs text-muted-foreground">{r.closedAt ? formatDateTime(r.closedAt) : ''}</span></>
                  : <>{r.reopenedBy?.name || '—'}<span className="block text-xs text-muted-foreground">reopened {r.reopenedAt ? formatDateTime(r.reopenedAt) : ''}</span></>}
              </TableCell>
              <TableCell className="hidden max-w-80 text-sm text-muted-foreground md:table-cell">
                {r.status === 'closed' ? r.note || '—' : r.reopenNote || '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
