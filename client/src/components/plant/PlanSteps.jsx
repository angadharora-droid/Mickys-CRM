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

/** The products that can be planned, each with the pouches it is filled into: none where they are not in use or another recipe fills them. */
export function productLines(doc) {
  const of = new Map();
  for (const p of doc.products) {
    if (!p.item || !p.bomRoot) continue;
    if (!of.has(p.bomRoot)) of.set(p.bomRoot, []);
    of.get(p.bomRoot).push(p);
  }
  return doc.recipes.filter((r) => of.has(r.bomRoot) || !r.loose).map((r) => ({ recipe: r, items: of.get(r.bomRoot) || [] }));
}

/** A figure kept in pouches, over all the sizes of a product, in whole kilos. */
const inKg = (items, of) => Math.round(items.reduce((s, p) => s + ((of(p) || 0) * p.packGrams) / 1000, 0));

/**
 * One line per product and one box: the kilos to make. Pouch sizes are not
 * asked for here; production fills them in while the batch is made (user,
 * 2026-12-19). Nothing is filled in beforehand, the suggestion only stands beside.
 */
export function WhatToMake({ doc, make, onType, locked }) {
  const [at, setAt] = useState('');
  const [search, setSearch] = useState('');
  const grid = useRef(null);
  const lines = useMemo(() => productLines(doc).map(({ recipe, items }) => ({
    root: recipe.bomRoot,
    name: recipe.name,
    find: [recipe.name, ...items.map((p) => p.item.name)].join(' ').toLowerCase(),
    stock: inKg(items, (p) => p.stock),
    keep: inKg(items, (p) => p.safety),
    sells: inKg(items, (p) => p.avgQty),
    ordered: inKg(items, (p) => p.openQty),
    used: inKg(items, (p) => p.forCooking),
    suggested: recipe.suggestedKg,
    noPouch: items.length === 0,
  })), [doc]);
  const noRecipe = doc.products.filter((p) => p.item && !p.bomRoot);
  const q = search.trim().toLowerCase();
  const shown = lines.filter((l) => !q || l.find.includes(q));

  /** Enter and the arrows walk down and up the boxes, as in a spreadsheet. */
  const walk = (e) => {
    const by = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const boxes = [...grid.current.querySelectorAll('input')];
    const next = boxes[boxes.indexOf(e.currentTarget) + by];
    if (next) { next.focus(); next.select(); }
  };
  const figure = (kg, note) => (
    <>
      {kg > 0 ? kgText(kg) : dash}
      {note && <span className="block text-xs text-muted-foreground">{note}</span>}
    </>
  );

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
        <div>
          <CardTitle>How many kilos do you want made?</CardTitle>
          <CardDescription className="mt-1">Type the kilos of each product. Leave the box empty for none. Pouch sizes are filled in later, during production.</CardDescription>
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
                  <TableHead className="text-right">Sells in a month</TableHead>
                  <TableHead className="text-right">In stock</TableHead>
                  <TableHead className="text-right">Suggested</TableHead>
                  <TableHead className="w-44 text-right">Kilos to make</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((l) => {
                  const value = make[l.root] ?? '';
                  return (
                    <TableRow key={l.root} className={cn(at === l.root && 'bg-primary/5 hover:bg-primary/5')}>
                      <TableCell className="font-medium leading-snug">
                        {l.name}
                        {l.used > 0 && <span className="block text-xs font-normal text-muted-foreground">Other recipes on this plan use {kgText(l.used)}</span>}
                        {l.noPouch && <span className="block text-xs font-normal text-amber-700 dark:text-amber-400">Its pouch size is not in use, or another recipe fills the same pouch. Sales and stock are not shown.</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{figure(l.sells, l.ordered > 0 && `+ ${kgText(l.ordered)} on order`)}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{figure(l.stock, l.keep > 0 && `keep ${kgText(l.keep)}`)}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{figure(l.suggested)}</TableCell>
                      <TableCell className="py-2">
                        <div className="ml-auto flex w-32 items-center gap-2">
                          <Input
                            value={value} inputMode="numeric" autoComplete="off" maxLength={7} readOnly={locked} aria-label={`${l.name}, kilos to make`}
                            onKeyDown={walk} onFocus={() => setAt(l.root)} onChange={(e) => onType(l.root, e.target.value.replace(/\D/g, ''))}
                            className={cn('h-10 text-right tabular-nums', Number(value) > 0 && 'border-primary bg-primary/5 font-semibold')}
                          />
                          <span className="text-sm text-muted-foreground" aria-hidden="true">kg</span>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        {lines.length > 0 && (
          <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
            Sells in a month is the average of {doc.historyLabels.join(', ')}. The suggestion is what each pouch size is short of for that, for open orders and for what to keep in stock. What to make is for you to decide.
          </p>
        )}
        {noRecipe.length > 0 && (
          <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-6">
            Not on this list, because no recipe is approved for {noRecipe.length === 1 ? 'it' : 'them'}: {noRecipe.slice(0, 6).map((p) => p.item.name).join(', ')}{noRecipe.length > 6 ? ` and ${noRecipe.length - 6} more` : ''}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Step 3: the plan on one page
// ---------------------------------------------------------------------------

/**
 * The empty pouches the products can go into. Which size is filled is settled
 * in production, so the plan cannot say how many to buy; it shows what is there.
 */
function EmptyPouches({ rows }) {
  const [all, setAll] = useState(false);
  const here = (m) => m.inStore + m.onFloor + m.inQc;
  const coming = (m) => m.onOrder + m.onIndent;
  const none = rows.filter((m) => here(m) + coming(m) <= 0);
  const list = all ? rows : none;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-3">
        <div>
          <CardTitle>Empty pouches</CardTitle>
          <CardDescription className="mt-1">
            Not in the buying list, because the pouch size is chosen in production. {none.length ? `${plural(none.length, 'kind')} of pouch for these products ${none.length === 1 ? 'has' : 'have'} none in the plant or on the way.` : 'Every kind these products use is in the plant or on its way.'}
          </CardDescription>
        </div>
        {rows.length > none.length && <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)}>{all ? (none.length ? 'Show only those with none' : 'Hide the pouches') : `Show all ${rows.length} pouches`}</Button>}
      </CardHeader>
      {list.length > 0 && (
        <CardContent className="border-t p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Empty pouch</TableHead>
                <TableHead>Filled with</TableHead>
                <TableHead className="text-right">In the plant</TableHead>
                <TableHead className="text-right">On its way</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((m) => (
                <TableRow key={m.item._id}>
                  <TableCell className="font-medium">{m.item.name}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{m.fills?.length ? m.fills.map((f) => <span key={f} className="block">{f}</span>) : dash}</TableCell>
                  <TableCell className="text-right tabular-nums">{here(m) > 0 ? fmtQty(here(m), m.item.unit) : coming(m) > 0 ? dash : <Chip tone="warn">None</Chip>}</TableCell>
                  <TableCell className="text-right tabular-nums">{coming(m) > 0 ? fmtQty(coming(m), m.item.unit) : dash}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      )}
    </Card>
  );
}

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
  const materials = doc.materials.filter((m) => !m.pouch);
  const pouchRows = doc.materials.filter((m) => m.pouch && m.item);
  const toBuy = materials.filter((m) => m.toBuy > 0);
  const list = all ? materials : toBuy;
  const checks = [
    ...(toPlace.length ? [{
      key: 'place',
      text: `${kgText(Math.round(toPlace.reduce((s, r) => s + r.left, 0)))} is not on a day yet: ${toPlace.map((r) => r.name).join(', ')}.`,
      act: onPlace ? <Button variant="link" className="h-auto p-0 font-semibold" onClick={onPlace}>Put it on a day</Button> : null,
    }] : []),
    ...over.map((r) => ({ key: r.root, text: `The days hold ${kgText(-r.left)} more of ${r.name} than the plan.` })),
    ...doc.warnings.map((w) => ({ key: w, text: w.endsWith('.') ? w : `${w}.` })),
  ];
  // Only plans made before 2026-12-19 were made in pouches. Where the kilos
  // were typed apart, what they fill is what is made.
  const pouches = (root) => {
    const l = items.get(root);
    if (!l) return [];
    return l.items.map((p) => ({ key: p.item._id, size: p.packGrams, qty: l.recipe.kgSet ? p.planned : p.toMake })).filter((p) => p.qty > 0).sort((x, y) => y.size - x.size);
  };
  const showPouches = rows.some((r) => pouches(r.root).length > 0);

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
                  {showPouches && <TableHead>Pouches</TableHead>}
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
                      <TableCell className="font-medium">
                        {r.name}
                        {!items.has(r.root) && <span className="block text-xs font-normal text-muted-foreground">For other recipes on this plan</span>}
                      </TableCell>
                      {showPouches && (
                        <TableCell className="tabular-nums">
                          {sizes.length ? sizes.map((s, i) => <Fragment key={s.key}>{i > 0 && ', '}<span className="whitespace-nowrap">{fmtQty(s.qty)} × {sizeText(s.size)}</span></Fragment>) : dash}
                        </TableCell>
                      )}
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

      {materials.length > 0 && (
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
            {materials.length > toBuy.length && <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)}>{all ? 'Show only what to buy' : `Show all ${materials.length} materials`}</Button>}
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

      {pouchRows.length > 0 && doc.status !== 'cancelled' && <EmptyPouches rows={pouchRows} />}
    </div>
  );
}
