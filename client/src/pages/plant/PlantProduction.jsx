import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { fmtQty } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip } from '@/components/plant/PlantBits';
import { StartBatchDialog } from '@/pages/plant/PlantBatches';
import LoadError from '@/components/plant/LoadError';
import { ArrowRight, CalendarRange, Check, ChevronRight, ClipboardPen, Clock, Factory, Flame, Hourglass, Play } from 'lucide-react';

const kgText = (n) => fmtQty(n, 'kg');
const longDay = (day) => new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * The production desk's first screen. There is no free "start a batch"
 * button: the screen shows the kilos the plan asks for today (and what is left
 * over from earlier days), and a batch is started by choosing it from that
 * list — all the kilos in one go. Starting a batch asks the RM store for its material; the batch waits
 * until the store gives it, then it is on the go and listed to carry on with.
 */
export default function PlantProduction() {
  const [board, setBoard] = useState(null);
  const [meta, setMeta] = useState(null);
  const [drafts, setDrafts] = useState([]);
  const [waiting, setWaiting] = useState([]);
  const [toReport, setToReport] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(null); // the planned line about to be started
  const [unplanned, setUnplanned] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, d, w, rep] = await Promise.all([
        api.get('/pms/plans/today'),
        api.get('/pms/batches', { params: { status: 'draft', limit: 50 } }),
        api.get('/pms/batches', { params: { status: 'requested', limit: 50 } }),
        api.get('/pms/batches', { params: { status: 'report', limit: 50 } }),
      ]);
      setBoard(t.data.data);
      setMeta(t.data.meta);
      setDrafts(d.data.data);
      setWaiting(w.data.data);
      setToReport(rep.data.data);
      setError('');
    } catch (err) {
      const message = apiError(err);
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const targets = board?.targets || [];
  const planned = targets.filter((t) => t.kg > 0 || t.leftKg > 0);
  const canStart = Boolean(meta?.canStart);

  return (
    <div>
      <PageHeader title="Production">
        <Button asChild variant="outline" size="sm">
          <Link to="/plant/floor"><Factory /> Material on the floor</Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to="/plant/batches">All batches <ArrowRight /></Link>
        </Button>
      </PageHeader>

      {loading && !meta ? (
        <div className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : !meta && error ? (
        <LoadError what="today’s production" error={error} onRetry={load} />
      ) : (
        <div className="space-y-6">
          {/* ---- planned today: a batch is started from here ---- */}
          <Card className="overflow-hidden">
            <CardHeader className="pb-3">
              <CardTitle>Planned for today</CardTitle>
              {meta && <p className="text-sm font-medium text-primary dark:text-amber-200">{longDay(meta.date)}{board && ` · Plan ${board.number}`}</p>}
              <CardDescription>{canStart ? 'Press a product to make it. What is planned is made in one go, as one batch.' : 'Batch status from the approved production plan.'}</CardDescription>
            </CardHeader>
            {!board ? (
              <div className="border-t">
                <EmptyState
                  icon={CalendarRange}
                  title="There is no approved plan for this month"
                  description="Production works from the monthly plan. Once it is approved, what to make today shows here."
                >
                  <Button asChild variant="outline"><Link to="/plant/plan">Open Monthly Plan</Link></Button>
                </EmptyState>
              </div>
            ) : planned.length === 0 ? (
              <div className="border-t">
                <EmptyState icon={Check} title="Nothing is planned for today" description="Nothing is planned for today and nothing is left over from earlier days." />
              </div>
            ) : (
              <CardContent className="border-t p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead className="text-right">Planned today</TableHead>
                      <TableHead className="text-right">Carried over</TableHead>
                      <TableHead className="text-right">Started</TableHead>
                      <TableHead className="text-right">Finished</TableHead>
                      <TableHead className="w-56 text-right">To make</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {planned.map((t) => {
                      const can = canStart && t.leftKg > 0 && t.bom;
                      return (
                        <TableRow
                          key={t.bomRoot}
                          className={cn(can && 'cursor-pointer hover:bg-accent/40')}
                          onClick={can ? () => setAsking(t) : undefined}
                        >
                          <TableCell>
                            <p className="text-base font-semibold">{t.name}</p>
                            {t.loose && <p className="text-xs text-muted-foreground">Used in other recipes — make it first</p>}
                          </TableCell>
                          <TableCell className="text-right text-base font-semibold tabular-nums">{t.kg > 0 ? kgText(t.kg) : '—'}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {t.carriedKg > 0 ? <Chip tone="warn" icon={Clock}>{kgText(t.carriedKg)}</Chip> : <span className="text-muted-foreground/60">—</span>}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{t.startedKg > 0 ? kgText(t.startedKg) : <span className="text-muted-foreground/60">—</span>}</TableCell>
                          <TableCell className="text-right tabular-nums">{t.postedKg > 0 ? kgText(t.postedKg) : <span className="text-muted-foreground/60">—</span>}</TableCell>
                          <TableCell className="text-right">
                            {t.leftKg > 0 ? (
                              canStart ? (
                                <Button onClick={(e) => { e.stopPropagation(); setAsking(t); }} disabled={!t.bom}>
                                  <Play className="h-4 w-4" /> Make {kgText(t.leftKg)}
                                </Button>
                              ) : (
                                <Chip tone="warn" icon={Clock}>{kgText(t.leftKg)} to start</Chip>
                              )
                            ) : (
                              <Chip tone="good" icon={Check}>All started</Chip>
                            )}
                            {!t.bom && <p className="mt-1 text-xs text-destructive">Its recipe is not approved</p>}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            )}
          </Card>

          {/* ---- asked for, the RM store has not given the material yet ---- */}
          {waiting.length > 0 && (
            <Card className="overflow-hidden border-amber-300/60">
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
                <div>
                  <CardTitle>Waiting for the RM store</CardTitle>
                  <CardDescription>The material has been asked for. A batch can start only after the store gives it.</CardDescription>
                </div>
                <Chip tone="warn" icon={Hourglass}>{waiting.length} waiting</Chip>
              </CardHeader>
              <CardContent className="border-t p-0">
                <ul className="divide-y">
                  {waiting.map((b) => (
                    <li key={b._id}>
                      <Link
                        to={`/plant/batches/${b._id}`}
                        className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                      >
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400">
                          <Hourglass className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-mono text-sm font-semibold">{b.number}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {b.bomName} · {fmtQty(b.plannedKg, 'kg')} · asked {formatDate(b.createdAt || b.date)}{b.startIndent?.number ? ` on ${b.startIndent.number}` : ''}
                          </p>
                        </div>
                        <span className="hidden text-sm font-medium text-muted-foreground sm:block">Waiting for the store</span>
                        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {/* ---- on the go ---- */}
          <Card className="overflow-hidden">
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
              <div>
                <CardTitle>Batches in progress</CardTitle>
                <CardDescription>Open a batch to record materials used and pouches filled.</CardDescription>
              </div>
              <Chip>{drafts.length} in progress</Chip>
            </CardHeader>
            <CardContent className="border-t p-0">
              {drafts.length === 0 ? (
                <p className="px-6 py-8 text-center text-sm text-muted-foreground">No batch is in progress.</p>
              ) : (
                <ul className="divide-y">
                  {drafts.map((b) => (
                    <li key={b._id}>
                      <Link
                        to={`/plant/batches/${b._id}`}
                        className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                      >
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400">
                          <Flame className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-mono text-sm font-semibold">{b.number}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {b.bomName} · {fmtQty(b.plannedKg, 'kg')} · {formatDate(b.date)}{b.createdBy?.name ? ` · started by ${b.createdBy.name}` : ''}
                          </p>
                        </div>
                        <span className="hidden text-sm font-medium text-primary sm:block">Open form</span>
                        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {/* ---- posted, the batch report still to fill ---- */}
          {toReport.length > 0 && (
            <Card className="overflow-hidden">
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
                <div>
                  <CardTitle>Batch reports to fill</CardTitle>
                  <CardDescription>Posted batches — write the kettle output, machine, operators and retort cycles. They go onto the Daily Production Report.</CardDescription>
                </div>
                <Chip tone="warn" icon={ClipboardPen}>{toReport.length} to fill</Chip>
              </CardHeader>
              <CardContent className="border-t p-0">
                <ul className="divide-y">
                  {toReport.map((b) => (
                    <li key={b._id}>
                      <Link
                        to={`/plant/batches/${b._id}#batch-report`}
                        className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                      >
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400">
                          <ClipboardPen className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-mono text-sm font-semibold">{b.number}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {b.bomName} · {fmtQty(b.plannedKg, 'kg')} · {formatDate(b.date)}{b.retort ? ` · ${b.retort}` : ''}
                          </p>
                        </div>
                        <span className="hidden text-sm font-medium text-primary sm:block">Fill report</span>
                        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {meta?.canStartUnplanned && (
            <p className="text-sm text-muted-foreground">
              Need a batch that is not on the plan?{' '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => setUnplanned(true)}>
                Start a batch outside the plan
              </button>{' '}
              — only the production head and management can.
            </p>
          )}
        </div>
      )}

      <StartBatchDialog
        open={Boolean(asking)}
        onOpenChange={(v) => !v && setAsking(null)}
        planned={asking ? { bom: asking.bom, name: asking.name, leftKg: asking.leftKg } : null}
        anyKg={Boolean(meta?.canStartUnplanned)}
        date={meta?.date}
      />
      <StartBatchDialog open={unplanned} onOpenChange={setUnplanned} />
    </div>
  );
}
