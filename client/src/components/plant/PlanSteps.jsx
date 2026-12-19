import { Fragment, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { fmtMoney, fmtQty } from '@/lib/plant';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Chip, TypeChip } from '@/components/plant/PlantBits';
import { shortDay, standing } from '@/components/plant/PlanDays';
import { Check, TriangleAlert } from 'lucide-react';

/**
 * Making a monthly plan, one question at a time (user, 2026-12-19: "people
 * will get confused"): what to make, which day, then check and send. Each step
 * is a screen of its own and shows only what is needed to answer it.
 */

const kgText = (n) => fmtQty(n, 'kg');
const plural = (n, word) => `${fmtQty(n)} ${word}${Number(n) === 1 ? '' : 's'}`;
const sizeText = (grams) => (grams >= 1000 ? `${fmtQty(grams / 1000)} kg` : grams > 0 ? `${fmtQty(grams)} g` : 'Pouch');
const dash = <span className="text-muted-foreground">—</span>;

/** The three steps across the top: where the planner is, and what each holds so far. */
export function PlanSteps({ step, steps, onStep }) {
  return (
    <ol className="mb-4 grid gap-2 sm:grid-cols-3" aria-label="Steps of the plan">
      {steps.map((s, i) => {
        const n = i + 1;
        const here = n === step;
        return (
          <li key={s.title}>
            <button
              type="button" disabled={s.disabled && !here} aria-current={here ? 'step' : undefined} onClick={() => !here && onStep(n)}
              className={cn(
                'flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
                here ? 'border-primary bg-primary/5' : 'bg-card hover:border-primary/40'
              )}
            >
              <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold', here ? 'bg-primary text-primary-foreground' : s.done ? 'bg-emerald-600 text-white' : 'bg-muted text-muted-foreground')}>
                {s.done && !here ? <Check className="h-4 w-4" aria-label="done" /> : n}
              </span>
              <span className="min-w-0">
                <span className={cn('block text-sm font-semibold', here && 'text-primary')}>{s.title}</span>
                <span className="block truncate text-xs tabular-nums text-muted-foreground">{s.hint}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Step 1: what to make
// ---------------------------------------------------------------------------

/** Kilos to cook for the pouches typed for one product, its loss included. */
export function kilosOf(recipe, items, make) {
  const filled = items.reduce((s, p) => s + ((Number(make[p.item._id]) || 0) * p.packGrams) / 1000, 0);
  const keep = 1 - Math.min(Math.max(recipe.expectedWastagePct || 0, 0), 99) / 100;
  return Math.ceil(filled / keep - 1e-9);
}

/** The products that can be planned, each with its pouch sizes, biggest first. */
export function productLines(doc) {
  const of = new Map();
  for (const p of doc.products) {
    if (!p.item || !p.bomRoot) continue;
    if (!of.has(p.bomRoot)) of.set(p.bomRoot, []);
    of.get(p.bomRoot).push(p);
  }
  return doc.recipes
    .filter((r) => of.has(r.bomRoot))
    .map((r) => ({ recipe: r, items: of.get(r.bomRoot).sort((a, b) => b.packGrams - a.packGrams) }));
}

/** What one product sells, holds and is asked for, size by size: shown while its boxes are being filled in. */
function ProductFigures({ doc, line }) {
  if (!line) {
    return (
      <p className="px-5 py-8 text-center text-sm text-muted-foreground">Press a box to see here what that product sells and what is in stock.</p>
    );
  }
  const { recipe, items } = line;
  const rows = [
    { label: 'Sells in a month', of: (p) => p.avgQty, always: true },
    { label: 'Open orders', of: (p) => p.openQty },
    { label: 'To keep in stock', of: (p) => p.safety },
    { label: 'Other recipes use', of: (p) => p.forCooking },
    { label: 'In stock now', of: (p) => p.stock, always: true },
  ].filter((r) => r.always || items.some((p) => r.of(p) > 0));
  return (
    <>
      <div className="border-b px-5 py-4">
        <p className="font-semibold leading-snug">{recipe.name}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">In pouches. Monthly sale is the average of {doc.historyLabels.join(', ')}.</p>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="px-5 py-2 text-left font-medium"><span className="sr-only">Figure</span></th>
            {items.map((p) => <th key={p.item._id} scope="col" className="whitespace-nowrap px-1 py-2 text-right font-medium last:pr-4">{sizeText(p.packGrams)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-t">
              <th scope="row" className="px-5 py-2 text-left text-xs font-normal leading-tight">{r.label}</th>
              {items.map((p) => <td key={p.item._id} className="px-1 py-2 text-right tabular-nums last:pr-4">{r.of(p) ? fmtQty(r.of(p)) : dash}</td>)}
            </tr>
          ))}
          <tr className="border-t bg-muted/40 font-semibold">
            <th scope="row" className="px-5 py-2 text-left text-xs leading-tight">Suggested to make</th>
            {items.map((p) => <td key={p.item._id} className="px-1 py-2 text-right tabular-nums last:pr-4">{p.suggestedMake ? fmtQty(p.suggestedMake) : dash}</td>)}
          </tr>
        </tbody>
      </table>
      <p className="border-t px-5 py-3 text-xs text-muted-foreground">The suggestion only tops the stock up to what is needed. What to make is for you to decide.</p>
    </>
  );
}

/** One line per product, one box per pouch size. Nothing is filled in beforehand. */
export function WhatToMake({ doc, make, onType, locked }) {
  const [at, setAt] = useState('');
  const [search, setSearch] = useState('');
  const grid = useRef(null);
  const lines = useMemo(() => productLines(doc), [doc]);
  // A column for each size two or more products come in; a size of its own is named beside its box.
  const sizes = useMemo(() => {
    const count = new Map();
    for (const l of lines) for (const p of l.items) if (p.packGrams > 0) count.set(p.packGrams, (count.get(p.packGrams) || 0) + 1);
    return [...count].filter(([, n]) => n > 1).map(([g]) => g).sort((a, b) => b - a).slice(0, 5);
  }, [lines]);
  const odd = (p) => !sizes.includes(p.packGrams);
  const anyOdd = lines.some((l) => l.items.some(odd));
  const noRecipe = doc.products.filter((p) => p.item && !p.bomRoot);
  const q = search.trim().toLowerCase();
  const shown = lines.filter((l) => !q || l.recipe.name.toLowerCase().includes(q) || l.items.some((p) => p.item.name.toLowerCase().includes(q)));

  /** Enter and the arrows walk down and up a column, as in a spreadsheet. */
  const walk = (e) => {
    const by = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const boxes = [...grid.current.querySelectorAll(`input[data-size="${e.currentTarget.dataset.size}"]`)];
    const next = boxes[boxes.indexOf(e.currentTarget) + by];
    if (next) { next.focus(); next.select(); }
  };
  const box = (p, named) => {
    const value = make[p.item._id] ?? '';
    return (
      <div key={p.item._id} className="ml-auto w-20">
        <Input
          value={value} inputMode="numeric" autoComplete="off" maxLength={8} readOnly={locked} data-size={named ? 'odd' : p.packGrams}
          aria-label={`${p.item.name}, pouches to make`} onKeyDown={walk} onFocus={() => setAt(p.bomRoot)}
          onChange={(e) => onType(p.item._id, e.target.value.replace(/\D/g, ''))}
          className={cn('h-10 text-right tabular-nums', Number(value) > 0 && 'border-primary bg-primary/5 font-semibold')}
        />
        <p className="mt-0.5 text-right text-[11px] tabular-nums text-muted-foreground">{named ? `${sizeText(p.packGrams)} · ` : ''}{fmtQty(p.stock)} in stock</p>
      </div>
    );
  };

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_17rem] 2xl:grid-cols-[minmax(0,1fr)_20rem]">
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
          <div>
            <CardTitle>How many pouches do you want made?</CardTitle>
            <CardDescription className="mt-1">Type the number under the pouch size. Leave a box empty for none.</CardDescription>
          </div>
          <Input type="search" className="h-10 w-full sm:w-52" value={search} placeholder="Find a product" aria-label="Find a product" onChange={(e) => setSearch(e.target.value)} />
        </CardHeader>
        <CardContent className="p-0">
          {lines.length === 0 ? (
            <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">No recipe is approved yet, so nothing can be planned. <Link to="/plant/recipes" className="font-medium text-primary hover:underline">Open Recipes</Link></p>
          ) : shown.length === 0 ? (
            <p className="border-t px-6 py-8 text-center text-sm text-muted-foreground">No product matches your search.</p>
          ) : (
            <div ref={grid} className="border-t [&>div]:overflow-visible [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10 [&_thead_th]:bg-muted">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    {sizes.map((g) => <TableHead key={g} className="text-right">{sizeText(g)}</TableHead>)}
                    {anyOdd && <TableHead className="text-right">Other size</TableHead>}
                    <TableHead className="text-right">Kilos to cook</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((l) => {
                    const kg = kilosOf(l.recipe, l.items, make);
                    return (
                      <TableRow key={l.recipe.bomRoot} className={cn(at === l.recipe.bomRoot && 'bg-primary/5 hover:bg-primary/5')}>
                        <TableCell className="font-medium leading-snug">{l.recipe.name}</TableCell>
                        {sizes.map((g) => <TableCell key={g} className="px-2 py-2 align-top">{l.items.filter((p) => p.packGrams === g).map((p) => box(p))}</TableCell>)}
                        {anyOdd && <TableCell className="px-2 py-2 align-top">{l.items.filter(odd).map((p) => box(p, true))}</TableCell>}
                        <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">{kg > 0 ? kgText(kg) : dash}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {noRecipe.length > 0 && (
            <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
              Not on this list, because no recipe is approved for {noRecipe.length === 1 ? 'it' : 'them'}: {noRecipe.slice(0, 6).map((p) => p.item.name).join(', ')}{noRecipe.length > 6 ? ` and ${noRecipe.length - 6} more` : ''}.
            </p>
          )}
        </CardContent>
      </Card>
      <Card className="order-first overflow-hidden xl:sticky xl:top-4 xl:order-none"><ProductFigures doc={doc} line={lines.find((l) => l.recipe.bomRoot === at)} /></Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 3: the plan on one page
// ---------------------------------------------------------------------------

/** The whole plan to read through: what is made and when, and what is bought for it. */
export function PlanCheck({ doc, meta, onPlace }) {
  const [all, setAll] = useState(false);
  const progress = doc.progress || { recipes: {} };
  const showMade = Object.keys(progress.recipes).length > 0;
  const showCost = Boolean(meta?.showCost);
  const stand = standing(doc);
  const rows = stand.filter((r) => r.kg > 0).sort((a, b) => b.kg - a.kg);
  const toPlace = rows.filter((r) => r.left > 0.1);
  const over = stand.filter((r) => r.left < -0.1);
  const items = new Map(productLines(doc).map((l) => [l.recipe.bomRoot, l]));
  const toBuy = doc.materials.filter((m) => m.toBuy > 0);
  const list = all ? doc.materials : toBuy;
  const checks = [
    ...(toPlace.length ? [{
      key: 'place',
      text: `${kgText(Math.round(toPlace.reduce((s, r) => s + r.left, 0)))} is not on a day yet: ${toPlace.map((r) => r.name).join(', ')}.`,
      act: onPlace ? <Button variant="link" className="h-auto p-0 font-semibold" onClick={onPlace}>Put it on a day</Button> : null,
    }] : []),
    ...over.map((r) => ({ key: r.root, text: `The days hold ${kgText(-r.left)} more of ${r.name} than the plan.` })),
    ...doc.warnings.map((w) => ({ key: w, text: w.endsWith('.') ? w : `${w}.` })),
  ];
  const pouches = (root) => {
    const l = items.get(root);
    if (!l) return [];
    // On older plans the kilos could be typed apart: what they fill is what is made.
    return l.items.map((p) => ({ key: p.item._id, size: p.packGrams, qty: l.recipe.kgSet ? p.planned : p.toMake })).filter((p) => p.qty > 0);
  };

  return (
    <div className="space-y-4">
      {checks.length > 0 && doc.status !== 'cancelled' && (
        <Card className="overflow-hidden border-amber-300 dark:border-amber-800">
          <p className="flex items-center gap-2 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200 sm:px-6"><TriangleAlert className="h-4 w-4 shrink-0" /> {plural(checks.length, 'thing')} to check</p>
          <ul className="divide-y">{checks.map((c) => <li key={c.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-sm sm:px-6"><span className="min-w-0 flex-1">{c.text}</span>{c.act}</li>)}</ul>
        </Card>
      )}

      <Card className="overflow-hidden">
        <CardHeader className="pb-3">
          <CardTitle>What is made</CardTitle>
          <CardDescription>{rows.length ? `${plural(rows.length, 'product')}, ${kgText(doc.totals.kg)} to cook.` : 'Nothing is to be made yet.'}</CardDescription>
        </CardHeader>
        {rows.length > 0 && (
          <CardContent className="border-t p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Pouches</TableHead>
                  <TableHead className="text-right">Kilos to cook</TableHead>
                  <TableHead>Day</TableHead>
                  {showMade && <TableHead className="text-right">Made so far</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const sizes = pouches(r.root);
                  const made = progress.recipes[r.root]?.madeKg || 0;
                  return (
                    <TableRow key={r.root}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="tabular-nums">
                        {sizes.length ? sizes.map((s, i) => <Fragment key={s.key}>{i > 0 && ', '}<span className="whitespace-nowrap">{fmtQty(s.qty)} × {sizeText(s.size)}</span></Fragment>)
                          : <span className="text-muted-foreground">For other recipes</span>}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{kgText(r.kg)}</TableCell>
                      <TableCell>{r.days.length ? r.days.map((d) => shortDay(d.date)).join(', ') : <Chip tone="warn">No day yet</Chip>}</TableCell>
                      {showMade && <TableCell className="text-right tabular-nums">{made > 0 ? kgText(made) : dash}</TableCell>}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        )}
      </Card>

      {doc.materials.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
            <div>
              <CardTitle>What to buy</CardTitle>
              <CardDescription className="mt-1">
                {toBuy.length
                  ? `${plural(toBuy.length, 'item')}${showCost && doc.totals.toBuyValue > 0 ? `, about ${fmtMoney(doc.totals.toBuyValue)}` : ''}.${['draft', 'pending'].includes(doc.status) ? ' It goes to purchase when management approves the plan.' : ''}`
                  : 'Nothing. Everything is in the plant or on its way.'}
              </CardDescription>
            </div>
            {doc.materials.length > toBuy.length && <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)}>{all ? 'Show only what to buy' : `Show all ${doc.materials.length} materials`}</Button>}
          </CardHeader>
          {list.length > 0 && (
            <CardContent className="border-t p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Material</TableHead>
                    <TableHead className="text-right">Needed</TableHead>
                    <TableHead className="text-right">In the plant</TableHead>
                    <TableHead className="text-right">On its way</TableHead>
                    <TableHead className="text-right">To buy</TableHead>
                    {showCost && <TableHead className="text-right">Cost, about</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((m) => {
                    const here = m.inStore + m.onFloor + m.inQc;
                    const coming = m.onOrder + m.onIndent;
                    return (
                      <TableRow key={m.item?._id}>
                        <TableCell><span className="font-medium">{m.item?.name}</span> <TypeChip type={m.item?.type} className="ml-1" /></TableCell>
                        <TableCell className="text-right tabular-nums">{fmtQty(m.need, m.item?.unit)}</TableCell>
                        <TableCell className="text-right tabular-nums">{here ? fmtQty(here, m.item?.unit) : dash}</TableCell>
                        <TableCell className="text-right tabular-nums">{coming ? fmtQty(coming, m.item?.unit) : dash}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {m.toBuy > 0 ? <span className="font-semibold text-primary">{fmtQty(m.toBuy, m.item?.unit)}</span>
                            : m.madeHere ? <Chip tone="violet">Made here</Chip>
                              : <Chip tone="good" icon={Check}>Enough</Chip>}
                        </TableCell>
                        {showCost && <TableCell className="text-right tabular-nums text-muted-foreground">{m.value > 0 ? fmtMoney(m.value) : '—'}</TableCell>}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          )}
        </Card>
      )}
    </div>
  );
}
