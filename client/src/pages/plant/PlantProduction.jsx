import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { fmtQty, isAhead } from '@/lib/plant';
import PageHeader from '@/components/plant/PlantHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip } from '@/components/plant/PlantBits';
import { StartBatchDialog } from '@/pages/plant/PlantBatches';
import LoadError from '@/components/plant/LoadError';
import { ArrowRight, CalendarRange, Check, ChevronRight, ClipboardPen, Clock, Flame, Hourglass, PackageCheck, Play, Warehouse } from 'lucide-react';

const kgText = (n) => fmtQty(n, 'kg');
const longDay = (day) => new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * The production desk's first screen. There is no free "start a batch"
 * button: the screen shows the kilos the plan asks for today (and what is left
 * over from earlier days), and a batch is started by choosing it from that
 * list — all the kilos in one go. Starting a batch asks the RM store for its material; the batch waits
 * until the store gives it, then it is on the go and listed to carry on with.
 * Tomorrow's list is there only to ask for the material one day before; what
 * the store gives waits in the Day Store and the batch is finished on its day.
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
  const next = meta?.tomorrow || null; // tomorrow's list; null when no approved plan covers it
  const nextPlanned = (next?.targets || []).filter((t) => t.kg > 0);
  const nextHeld = next?.today && next.today.status !== 'approved' ? next.today : null;
  const inProgress = drafts.filter((b) => !isAhead(b.date));
  const ready = drafts.filter((b) => isAhead(b.date));
  const held = board?.today && board.today.status !== 'approved' ? board.today : null; // today's plan, not approved yet

  return (
    <div>
      <PageHeader title="Production">
        <Button asChild variant="outline" size="sm">
          <Link to="/plant/floor"><Warehouse /> Day Store</Link>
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
            {held && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200 sm:px-6">
                <p className="flex min-w-0 flex-1 items-start gap-2">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    <span className="font-semibold">{held.status === 'returned' ? 'Management sent today’s plan back for changes.' : 'Today’s plan is waiting for management to approve it.'}</span>{' '}
                    {kgText(held.kg)} can be started after that.
                  </span>
                </p>
                <Button asChild variant="outline" size="sm"><Link to={`/plant/plan/${board._id}?view=day&date=${board.date}`}>Open today&rsquo;s plan</Link></Button>
              </div>
            )}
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
            ) : planned.length === 0 ? held ? null : (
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

          {/* ---- tomorrow: only its material is asked for, a day ahead ---- */}
          {next && (nextHeld || nextPlanned.length > 0) && (
            <Card className="overflow-hidden">
              <CardHeader className="pb-3">
                <CardTitle>Get material ready for tomorrow</CardTitle>
                <p className="text-sm font-medium text-primary dark:text-amber-200">{longDay(next.date)}</p>
                <CardDescription>Ask the RM store today. The material waits in the Day Store, and the batch is made and finished tomorrow.</CardDescription>
              </CardHeader>
              {nextHeld && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200 sm:px-6">
                  <p className="flex min-w-0 flex-1 items-start gap-2">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      <span className="font-semibold">{nextHeld.status === 'returned' ? 'Management sent tomorrow’s plan back for changes.' : 'Tomorrow’s plan is waiting for management to approve it.'}</span>{' '}
                      Material for {kgText(nextHeld.kg)} can be asked for after that.
                    </span>
                  </p>
                  <Button asChild variant="outline" size="sm"><Link to={`/plant/plan/${next._id}?view=day&date=${next.date}`}>Open tomorrow&rsquo;s plan</Link></Button>
                </div>
              )}
              {nextPlanned.length > 0 && (
                <CardContent className="border-t p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Product</TableHead>
                        <TableHead className="text-right">Planned tomorrow</TableHead>
                        <TableHead className="text-right">Material asked for</TableHead>
                        <TableHead className="w-64 text-right">To ask</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {nextPlanned.map((t) => (
                        <TableRow key={t.bomRoot}>
                          <TableCell>
                            <p className="text-base font-semibold">{t.name}</p>
                            {t.loose && <p className="text-xs text-muted-foreground">Used in other recipes — make it first</p>}
                          </TableCell>
                          <TableCell className="text-right text-base font-semibold tabular-nums">{kgText(t.kg)}</TableCell>
                          <TableCell className="text-right tabular-nums">{t.startedKg > 0 ? kgText(t.startedKg) : <span className="text-muted-foreground/60">—</span>}</TableCell>
                          <TableCell className="text-right">
                            {t.leftKg > 0 ? (
                              canStart ? (
                                <Button variant="outline" onClick={() => setAsking({ ...t, date: next.date })} disabled={!t.bom}>
                                  <PackageCheck className="h-4 w-4" /> Ask material for {kgText(t.leftKg)}
                                </Button>
                              ) : (
                                <Chip tone="warn" icon={Clock}>{kgText(t.leftKg)} to ask</Chip>
                              )
                            ) : (
                              <Chip tone="good" icon={Check}>All asked for</Chip>
                            )}
                            {!t.bom && <p className="mt-1 text-xs text-destructive">Its recipe is not approved</p>}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              )}
              {ready.length > 0 && (
                <div className="border-t px-4 py-3 text-sm sm:px-6">
                  <p className="font-medium">Material is in the Day Store for</p>
                  <ul className="mt-1.5 flex flex-wrap gap-2">
                    {ready.map((b) => (
                      <li key={b._id}>
                        <Link to={`/plant/batches/${b._id}`} className="inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 hover:bg-muted/40">
                          <span className="font-mono font-semibold">{b.number}</span>
                          <span className="text-muted-foreground">{b.bomName} · {fmtQty(b.plannedKg, 'kg')}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          )}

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
                            {b.bomName} · {fmtQty(b.plannedKg, 'kg')} · {isAhead(b.date) ? 'for tomorrow · ' : ''}asked {formatDate(b.createdAt || b.date)}{b.startIndent?.number ? ` on ${b.startIndent.number}` : ''}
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
              <Chip>{inProgress.length} in progress</Chip>
            </CardHeader>
            <CardContent className="border-t p-0">
              {inProgress.length === 0 ? (
                <p className="px-6 py-8 text-center text-sm text-muted-foreground">No batch is in progress.</p>
              ) : (
                <ul className="divide-y">
                  {inProgress.map((b) => (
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
        date={asking?.date || meta?.date}
      />
      <StartBatchDialog open={unplanned} onOpenChange={setUnplanned} />
    </div>
  );
}
