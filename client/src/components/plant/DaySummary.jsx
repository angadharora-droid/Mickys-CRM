import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { fmtQty } from '@/lib/plant';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip, TypeChip } from '@/components/plant/PlantBits';
import { Info } from 'lucide-react';

/**
 * One production day to read, on one page (user, 2026-12-19): everything that
 * was made and how, without the boxes of the sheet it is filled in on.
 */

const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const r3 = (n) => Math.round(n * 1000) / 1000;
const sum = (list, of) => r3(list.reduce((s, x) => s + (num(of(x)) || 0), 0));
const dash = <span className="text-muted-foreground">—</span>;
const pct = (n) => `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const sizeText = (kg) => (kg >= 1 ? `${fmtQty(kg)} kg` : `${fmtQty(Math.round(kg * 1000))} g`);
const some = (list) => [...new Set(list.map((x) => String(x || '').trim()).filter(Boolean))].join(', ');
const minutes = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; };
const hours = (mins) => [mins >= 60 && `${Math.floor(mins / 60)} hr`, mins % 60 > 0 && `${mins % 60} min`].filter(Boolean).join(' ');

/** The meters read once a day: today's reading less the previous one is what was used. */
export const METERS = [['kwh', 'prevKwh', 'KWH'], ['kvarh', 'prevKvarh', 'KVARH'], ['kvah', 'prevKvah', 'KVAH']];
export const meterUsed = (power, [now, before]) => {
  const a = num(power?.[now]);
  const b = num(power?.[before]);
  // Sheets from before the previous reading was asked for have the day's units typed in.
  if (a === null || b === null) return now === 'kwh' ? num(power?.perDay) : null;
  return r3(a - b);
};

/** One row per batch out of the sheet's lines, which are one per pouch size. */
function batchRows(lines, details) {
  const groups = new Map();
  lines.forEach((l, i) => {
    const key = l.batchNo || `line-${i}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  });
  return [...groups].map(([key, list]) => {
    const d = details.find((x) => x.number === list[0].batchNo);
    const filled = list.map((l) => ({ ...l, kg: num(l.pouchQty) !== null && num(l.pouchKg) !== null ? r3(num(l.pouchQty) * num(l.pouchKg)) : null }));
    const weighed = filled.filter((l) => l.kg !== null && num(l.kettleKg) !== null);
    return {
      key,
      d,
      number: list[0].batchNo,
      name: d?.name || some(list.map((l) => l.product)) || 'Not named',
      sizes: filled.filter((l) => num(l.pouchQty) > 0),
      kg: sum(filled, (l) => l.kg),
      looseKg: d?.looseKg || 0,
      kettle: list.some((l) => num(l.kettleKg) !== null) ? sum(list, (l) => l.kettleKg) : null,
      loss: weighed.length ? r3(sum(weighed, (l) => l.kettleKg) - sum(weighed, (l) => l.kg)) : null,
      weighedKg: sum(weighed, (l) => l.kettleKg),
      wastage: d ? d.rejected : sum(list, (l) => l.pouchWastage),
      sample: d?.sample || 0,
      lot: some(list.map((l) => l.lot)),
      by: [
        [some(list.map((l) => l.machine)), some(list.map((l) => (l.machineStart && l.machineEnd ? `${l.machineStart} to ${l.machineEnd}` : ''))), list.some((l) => l.runTime) && `ran ${some(list.map((l) => l.runTime))}`].filter(Boolean).join(', '),
        list.some((l) => l.machineOperator) && `Machine: ${some(list.map((l) => l.machineOperator))}`,
        list.some((l) => l.kettleOperator) && `Kettle: ${some(list.map((l) => l.kettleOperator))}`,
      ].filter(Boolean),
    };
  });
}

const Tile = ({ label, value, sub }) => (
  <div className="rounded-xl border bg-card px-4 py-3">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
    <p className="min-h-4 text-xs tabular-nums text-muted-foreground">{sub}</p>
  </div>
);

function Part({ title, description, long, children }) {
  return (
    <Card className={cn('overflow-hidden', !long && 'break-inside-avoid')}>
      <CardHeader className="px-4 pb-3 pt-4">
        <CardTitle className="text-lg">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="border-t p-0">{children}</CardContent>
    </Card>
  );
}

/** A short list: what on the left, how much on the right, with its total. */
function ShortList({ rows, total }) {
  return (
    <ul className="divide-y">
      {rows.map((r, i) => (
        <li key={i} className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm">
          <span className="min-w-0"><span className="font-medium">{r.what}</span>{r.more && <span className="text-muted-foreground"> · {r.more}</span>}</span>
          <span className="shrink-0 tabular-nums">{r.value}</span>
        </li>
      ))}
      {total && <li className="flex justify-between bg-muted/30 px-4 py-2.5 text-sm font-semibold"><span>Total</span><span className="tabular-nums">{total}</span></li>}
    </ul>
  );
}

/** The batches still being made: named, so nobody looks for them on the report. */
export function StillMaking({ making }) {
  if (!making?.length) return null;
  const one = making.length === 1;
  return (
    <Alert className="print:hidden">
      <Info className="h-4 w-4" />
      <AlertDescription>
        Still in production:{' '}
        {making.map((b, i) => <span key={b._id}>{i > 0 && ', '}<Link to={`/plant/batches/${b._id}`} className="font-medium text-primary hover:underline">{b.number}</Link> ({b.bomName})</span>)}.
        {one ? ' It comes' : ' They come'} onto this report once {one ? 'it is' : 'they are'} posted.
      </AlertDescription>
    </Alert>
  );
}

function WhatWasMade({ rows, making }) {
  if (!rows.length) return <p className="px-6 py-8 text-center text-sm text-muted-foreground">{making.length ? 'No batch is finished yet.' : 'No batch was made on this day.'}</p>;
  const weighed = sum(rows, (r) => r.weighedKg);
  const kettle = sum(rows, (r) => r.kettle);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Batch</TableHead>
          <TableHead>Pouches filled</TableHead>
          <TableHead className="text-right">Rejected</TableHead>
          <TableHead className="text-right">Kettle output</TableHead>
          <TableHead className="text-right">Filled</TableHead>
          <TableHead className="text-right">Loss</TableHead>
          <TableHead>Made by</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const lossPct = r.loss !== null && r.weighedKg > 0 ? (r.loss / r.weighedKg) * 100 : null;
          const more = [r.d?.shift && `${r.d.shift} shift`, r.d?.line, r.lot && `lot ${r.lot}`].filter(Boolean);
          return (
            <TableRow key={r.key} className="[&>td]:align-top">
              <TableCell>
                <p className="font-medium leading-snug">{r.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {r.d ? <Link to={`/plant/batches/${r.d._id}`} className="font-mono text-primary hover:underline">{r.number}</Link> : <span className="font-mono">{r.number}</span>}
                  {more.map((x) => ` · ${x}`).join('')}
                </p>
              </TableCell>
              <TableCell className="tabular-nums">
                {r.sizes.map((l, i) => <span key={i} className="block whitespace-nowrap">{fmtQty(num(l.pouchQty))}{num(l.pouchKg) > 0 && ` × ${sizeText(num(l.pouchKg))}`}</span>)}
                {r.looseKg > 0 && <span className="block">{fmtQty(r.looseKg, 'kg')} kept loose</span>}
                {!r.sizes.length && !r.looseKg && dash}
                {r.sample > 0 && <span className="block text-xs text-muted-foreground">{fmtQty(r.sample)} of them for QC</span>}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {r.wastage > 0 ? fmtQty(r.wastage) : dash}
                {r.d?.reasons && <span className="block text-xs text-muted-foreground">{r.d.reasons}</span>}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {r.kettle !== null ? fmtQty(r.kettle, 'kg')
                  : r.d && !r.d.reportFilled ? <Link to={`/plant/batches/${r.d._id}#batch-report`} className="text-xs font-medium text-primary hover:underline">Batch report not filled</Link> : dash}
              </TableCell>
              <TableCell className="text-right tabular-nums">{r.kg > 0 ? fmtQty(r.kg, 'kg') : dash}</TableCell>
              <TableCell className={cn('text-right tabular-nums', lossPct > 5 && 'text-destructive')}>
                {r.loss !== null ? <>{fmtQty(r.loss, 'kg')}{lossPct !== null && <span className="block text-xs">{pct(lossPct)}</span>}</> : dash}
              </TableCell>
              <TableCell className="text-sm">{r.by.length ? r.by.map((x) => <span key={x} className="block">{x}</span>) : dash}</TableCell>
            </TableRow>
          );
        })}
        {rows.length > 1 && (
          <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
            <TableCell>Total</TableCell>
            <TableCell className="tabular-nums">{fmtQty(rows.reduce((s, r) => s + sum(r.sizes, (l) => l.pouchQty), 0))} pouches</TableCell>
            <TableCell className="text-right tabular-nums">{fmtQty(sum(rows, (r) => r.wastage))}</TableCell>
            <TableCell className="text-right tabular-nums">{kettle > 0 ? fmtQty(kettle, 'kg') : dash}</TableCell>
            <TableCell className="text-right tabular-nums">{fmtQty(sum(rows, (r) => r.kg), 'kg')}</TableCell>
            <TableCell className="text-right tabular-nums">{weighed > 0 ? fmtQty(sum(rows, (r) => r.loss), 'kg') : dash}</TableCell>
            <TableCell />
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

function RetortCycles({ cycles }) {
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Retort</TableHead><TableHead>Product</TableHead><TableHead>Time</TableHead><TableHead className="text-right">Pouches</TableHead></TableRow></TableHeader>
      <TableBody>
        {cycles.map((r, i) => (
          <TableRow key={i}>
            <TableCell className="py-2 font-medium">{r.retort || 'Retort'}{r.cycleNo && <span className="block text-xs font-normal text-muted-foreground">cycle {r.cycleNo}</span>}</TableCell>
            <TableCell className="py-2">{r.product || dash}{r.batchNo && <span className="block font-mono text-xs text-muted-foreground">{r.batchNo}</span>}</TableCell>
            <TableCell className="whitespace-nowrap py-2 tabular-nums">{r.start || r.end ? `${r.start || '?'} to ${r.end || '?'}` : dash}</TableCell>
            <TableCell className="py-2 text-right tabular-nums">{num(r.pouches) !== null ? fmtQty(num(r.pouches)) : dash}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PowerReadings({ power }) {
  const row = (label, of, className) => (
    <TableRow className={className}>
      <TableCell className="py-2">{label}</TableCell>
      {METERS.map((m) => { const v = of(m); return <TableCell key={m[0]} className="py-2 text-right tabular-nums">{v !== null && v >= 0 ? fmtQty(v) : dash}</TableCell>; })}
    </TableRow>
  );
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Meter reading</TableHead>{METERS.map(([k, , label]) => <TableHead key={k} className="text-right">{label}</TableHead>)}</TableRow></TableHeader>
      <TableBody>
        {row('Previous day', ([, before]) => num(power[before]))}
        {row('Today', ([now]) => num(power[now]))}
        {row('Used today', (m) => meterUsed(power, m), 'bg-muted/30 font-semibold hover:bg-muted/30')}
      </TableBody>
    </Table>
  );
}

export default function DaySummary({ rep, info, canEdit, onFill }) {
  // A finished batch counts even where the saved sheet does not have it yet.
  const lines = [...rep.lines, ...(info.missing || [])];
  const cycles = [...rep.retort, ...(info.missingRetort || [])].filter((r) => r.retort || r.cycleNo || r.start || r.end || num(r.pouches) !== null);
  const rows = batchRows(lines, info.details || []);
  const making = info.making || [];
  const material = info.material || [];
  const boiler = rep.boiler.filter((b) => b.start || b.stop || num(b.briquetKg) !== null);
  const people = rep.manpower.filter((m) => num(m.count) !== null);
  const stops = rep.breakdowns;
  const power = rep.power || {};
  const units = meterUsed(power, METERS[0]);
  const hasPower = units !== null || METERS.some(([k]) => num(power[k]) !== null);

  const kettle = sum(rows, (r) => r.kettle);
  const filledKg = sum(rows, (r) => r.kg);
  const looseKg = sum(rows, (r) => r.looseKg);
  const pouches = sum(lines, (l) => l.pouchQty);
  const weighed = sum(rows, (r) => r.weighedKg);
  const loss = sum(rows, (r) => r.loss);
  const down = stops.reduce((s, b) => s + minutes(b.hours), 0);
  const noReport = rows.filter((r) => r.d && !r.d.reportFilled).length;
  const empty = [!boiler.length && 'boiler', !hasPower && 'power', !people.length && 'manpower'].filter(Boolean);
  const factors = [num(power.pfInst) !== null && `PF inst. ${power.pfInst}`, num(power.pfCommon) !== null && `PF common ${power.pfCommon}`].filter(Boolean).join(' · ');

  return (
    // Printed smaller, so that a day fits on a page or two of A4.
    <div className="space-y-4 print:[zoom:0.7]">
      <StillMaking making={making} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6 print:grid-cols-6">
        <Tile label="Batches finished" value={fmtQty(rows.length)} sub={making.length ? `${making.length} still in production` : ''} />
        <Tile label="Kettle output" value={kettle > 0 ? fmtQty(kettle, 'kg') : '—'} sub={noReport ? `${noReport} batch report${noReport === 1 ? '' : 's'} to fill` : ''} />
        <Tile label="Filled in pouches" value={filledKg > 0 ? fmtQty(filledKg, 'kg') : '—'} sub={[pouches > 0 && `${fmtQty(pouches)} pouches`, looseKg > 0 && `${fmtQty(looseKg, 'kg')} kept loose`].filter(Boolean).join(' · ')} />
        <Tile label="Product loss" value={weighed > 0 ? fmtQty(loss, 'kg') : '—'} sub={weighed > 0 ? `${pct((loss / weighed) * 100)} of the kettle output` : ''} />
        <Tile label="Power used" value={units >= 0 && units !== null ? fmtQty(units) : '—'} sub={units === null ? '' : units < 0 ? 'Check the two readings' : 'units (KWH)'} />
        <Tile label="Breakdown" value={down ? hours(down) : stops.length ? 'Yes' : 'None'} sub={stops.length > 1 ? `${stops.length} times` : ''} />
      </div>

      <Part title="What was made" long><WhatWasMade rows={rows} making={making} /></Part>

      {empty.length > 0 && rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 print:hidden">
          <p>Not filled in yet: {empty.join(', ')}.</p>
          {canEdit && <Button size="sm" variant="outline" onClick={onFill}>Fill it in</Button>}
        </div>
      )}

      <div className={cn('grid items-start gap-4', material.length > 0 && 'xl:grid-cols-2 print:grid-cols-2')}>
        {material.length > 0 && (
          <Part title="Material used" long description="By all the batches finished on this day.">
            <Table>
              <TableHeader><TableRow><TableHead>Material</TableHead><TableHead className="text-right">Used</TableHead></TableRow></TableHeader>
              <TableBody>
                {material.map((m) => (
                  <TableRow key={m._id}>
                    <TableCell className="py-2"><span className="font-medium">{m.name}</span> <TypeChip type={m.type} className="ml-1" /></TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{fmtQty(m.qty, m.unit)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Part>
        )}
        <div className="space-y-4">
          {cycles.length > 0 && <Part title="Retort cycles"><RetortCycles cycles={cycles} /></Part>}
          {hasPower && <Part title="Power" description={factors}><PowerReadings power={power} /></Part>}
          {boiler.length > 0 && (
            <Part title="Boiler">
              <ShortList
                rows={boiler.map((b) => ({ what: b.start || b.stop ? `${b.start || '?'} to ${b.stop || '?'}` : 'Boiler', more: b.operator, value: num(b.briquetKg) !== null ? `${fmtQty(num(b.briquetKg), 'kg')} briquets` : dash }))}
                total={boiler.length > 1 ? `${fmtQty(sum(boiler, (b) => b.briquetKg), 'kg')} briquets` : ''}
              />
            </Part>
          )}
          {people.length > 0 && (
            <Part title="Manpower">
              <ShortList
                rows={people.map((m) => ({ what: m.section || 'Section', more: [m.shift && `shift ${m.shift}`, m.activities].filter(Boolean).join(', '), value: fmtQty(num(m.count)) }))}
                total={fmtQty(sum(people, (m) => m.count))}
              />
            </Part>
          )}
          {stops.length > 0 && (
            <Part title="Breakdowns">
              <ShortList rows={stops.map((b) => ({ what: b.machine || 'Machine', more: [b.shift && `shift ${b.shift}`, b.details].filter(Boolean).join(', '), value: <Chip tone="warn">{minutes(b.hours) ? hours(minutes(b.hours)) : 'Time not written'}</Chip> }))} />
            </Part>
          )}
        </div>
      </div>

      {rep.note && <Part title="Remarks"><p className="whitespace-pre-wrap px-4 py-3 text-sm">{rep.note}</p></Part>}
    </div>
  );
}
