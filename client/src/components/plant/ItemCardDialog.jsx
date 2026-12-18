import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { DOC_LABELS, fmtMoney, fmtPaperDate, fmtQty, locationLabel } from '@/lib/plant';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Chip, ExpiryChip, LowChip, MoveRoute, TypeChip } from './PlantBits';

/**
 * The item card: where an item is right now (by place and batch), what it
 * costs, and the last papers that moved it. Opens from any stock or item row.
 */
export default function ItemCardDialog({ itemId, onClose }) {
  const [card, setCard] = useState(null);

  useEffect(() => {
    if (!itemId) return;
    setCard(null);
    api
      .get(`/pms/items/${itemId}`)
      .then((res) => setCard(res.data.data))
      .catch((err) => {
        toast.error(apiError(err));
        onClose();
      });
  }, [itemId]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = card?.item;
  const total = card?.stock.reduce((s, r) => s + r.qty, 0) || 0;
  const low = card?.stock.some((r) => r.low);

  return (
    <Dialog open={Boolean(itemId)} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
        {!item ? (
          <>
            <DialogHeader>
              <DialogTitle>Item</DialogTitle>
              <DialogDescription>Loading…</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="pr-6 leading-snug">{item.name}</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span className="font-mono text-xs">{item.code}</span>
                  <TypeChip type={item.type} />
                  {item.category && <span>{item.category}</span>}
                  {!item.isActive && <Chip tone="bad">Inactive</Chip>}
                </div>
              </DialogDescription>
            </DialogHeader>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">In the plant</p>
                <p className="mt-0.5 text-xl font-bold tabular-nums">{fmtQty(total, item.unit)}</p>
                {low && <div className="mt-1"><LowChip /></div>}
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Minimum level</p>
                <p className="mt-0.5 text-xl font-bold tabular-nums">{item.minLevel > 0 ? fmtQty(item.minLevel, item.unit) : '—'}</p>
              </div>
              {card.showCost && (
                <div className="col-span-2 rounded-lg border bg-muted/30 p-3 sm:col-span-1">
                  <p className="text-xs text-muted-foreground">{item.type === 'rm' || item.type === 'pm' ? 'Average cost' : 'Latest batch cost'}</p>
                  <p className="mt-0.5 text-xl font-bold tabular-nums">
                    {item.avgCost > 0 ? `${fmtMoney(item.avgCost, { paise: true })}/${item.unit}` : '—'}
                  </p>
                </div>
              )}
            </div>

            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Where it is</h3>
              {card.stock.filter((r) => r.qty !== 0).length === 0 ? (
                <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">None in the plant right now.</p>
              ) : (
                <div className="space-y-2">
                  {card.stock.filter((r) => r.qty !== 0).map((r) => (
                    <div key={r.location} className="rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="font-medium">{locationLabel(r.location)}</p>
                        <p className="font-semibold tabular-nums">{fmtQty(r.qty, item.unit)}</p>
                      </div>
                      {r.lots.some((l) => l.lotNo) && (
                        <ul className="mt-2 space-y-1.5 border-t pt-2">
                          {r.lots.map((l) => (
                            <li key={l._id || 'none'} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs">{l.lotNo || 'No batch'}</span>
                                {l.expiryDate && <span className="text-xs text-muted-foreground">exp. {formatDate(l.expiryDate)}</span>}
                                <ExpiryChip date={l.expiryDate} />
                              </span>
                              <span className="tabular-nums">{fmtQty(l.qty, item.unit)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {card.rates?.length > 0 && (
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Vendor rates in force</h3>
                <ul className="divide-y rounded-lg border">
                  {card.rates.map((r, i) => (
                    <li key={r._id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate">{r.vendor?.name}</span>
                      <span className="flex shrink-0 items-center gap-2">
                        {i === 0 && card.rates.length > 1 && <Chip tone="good">Lowest</Chip>}
                        <span className="font-semibold tabular-nums">{fmtMoney(r.rate, { paise: true })}/{item.unit}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Latest entries</h3>
              {card.moves.length === 0 ? (
                <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No stock entry has touched this item yet.</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {card.moves.map((m) => (
                    <li key={m._id} className="flex items-start justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm">
                          <span className="font-mono text-xs font-semibold">{m.docNo}</span>
                          <span className="text-muted-foreground"> · {DOC_LABELS[m.docType] || m.docType}</span>
                          {m.reversal && <Chip tone="bad" className="ml-2">Reversal</Chip>}
                        </p>
                        <MoveRoute from={m.from} to={m.to} className="text-xs" />
                        <p className="text-xs text-muted-foreground">
                          {fmtPaperDate(m.date)}{m.lotNo ? ` · batch ${m.lotNo}` : ''}{m.createdBy?.name ? ` · ${m.createdBy.name}` : ''}
                        </p>
                      </div>
                      <p className="shrink-0 text-sm font-semibold tabular-nums">{fmtQty(m.qty, m.unit)}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
