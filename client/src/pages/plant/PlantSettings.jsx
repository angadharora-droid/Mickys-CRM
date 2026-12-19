import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { dayInput } from '@/lib/plant';
import SectionLinks from '@/components/plant/SectionLinks';
import PageHeader from '@/components/plant/PlantHeader';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { ActionBar, Field, NumberField } from '@/components/plant/PlantBits';
import LoadError from '@/components/plant/LoadError';
import { ClipboardCheck, Info, Loader2 } from 'lucide-react';

const sections = [
  ['limits', 'Approvals'],
  ['cost', 'Costing'],
  ['production', 'Production'],
  ['stock', 'Stock'],
  ['dispatch', 'Dispatch'],
  ['plan', 'Planning'],
];

const BLANK = {
  goLiveDate: '', indentAbove: '', poAbove: '', rateTolerancePct: '', wastageAbove: '', sampleAbove: '', recountPct: '', makingCostPerKg: '', expiryWarnDays: '', maxCookKg: '',
  dispatchLink: false, planFeedsDayEnd: false, shifts: '', lines: '', retorts: '',
};
/** The fields typed as numbers (the rest are a date, two lists and two switches). */
const NUMBER_KEYS = ['indentAbove', 'poAbove', 'rateTolerancePct', 'wastageAbove', 'sampleAbove', 'recountPct', 'makingCostPerKg', 'expiryWarnDays', 'maxCookKg'];
/** "Day, Night" as typed → ['Day', 'Night'], with blanks and repeats dropped. */
const toList = (text) => {
  const names = String(text || '').split(',').map((s) => s.trim()).filter(Boolean);
  return names.filter((name, i) => names.findIndex((n) => n.toLowerCase() === name.toLowerCase()) === i);
};

/** Stored settings as the form holds them (numbers as typed text). */
const toForm = (pms) => ({
  goLiveDate: pms.goLiveDate ? dayInput(pms.goLiveDate) : '',
  indentAbove: pms.approvals?.indentAbove ?? 0,
  poAbove: pms.approvals?.poAbove ?? 0,
  rateTolerancePct: pms.approvals?.rateTolerancePct ?? 0,
  wastageAbove: pms.approvals?.wastageAbove ?? 0,
  sampleAbove: pms.approvals?.sampleAbove ?? 0,
  recountPct: pms.approvals?.recountPct ?? 0,
  makingCostPerKg: pms.makingCostPerKg ?? 0,
  expiryWarnDays: pms.expiryWarnDays ?? 30,
  maxCookKg: pms.maxCookKg ?? 0,
  dispatchLink: Boolean(pms.dispatchLink),
  planFeedsDayEnd: Boolean(pms.planFeedsDayEnd),
  shifts: (pms.shifts || []).join(', '),
  lines: (pms.lines || []).join(', '),
  retorts: (pms.retorts || []).join(', '),
});

const LIMITS = { rateTolerancePct: 100, recountPct: 100, expiryWarnDays: 730, maxCookKg: 100000 };

/**
 * The plant's own rules: what waits for management's approval, what a batch
 * costs to make beyond its material, and when a batch is flagged for expiry.
 */
export default function PlantSettings() {
  const [form, setForm] = useState(BLANK);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const [dirty, setDirty] = useState(false);
  const [feedsWasOn, setFeedsWasOn] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    setLoading(true);
    api.get('/pms/settings')
      .then((res) => { setForm(toForm(res.data.data)); setFeedsWasOn(Boolean(res.data.data.planFeedsDayEnd)); setCanEdit(Boolean(res.data.meta?.canEdit)); setError(''); })
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
    setDirty(true);
  };

  const validate = () => {
    const found = {};
    for (const key of NUMBER_KEYS) {
      const n = Number(form[key]);
      if (form[key] !== '' && (Number.isNaN(n) || n < 0)) found[key] = 'Enter zero or more';
      else if (LIMITS[key] && n > LIMITS[key]) found[key] = `At most ${LIMITS[key]}`;
    }
    if (form.expiryWarnDays !== '' && !Number.isInteger(Number(form.expiryWarnDays))) found.expiryWarnDays = 'Whole days only';
    for (const key of ['shifts', 'lines', 'retorts']) {
      const list = toList(form[key]);
      if (list.length > 12) found[key] = 'At most 12 names';
      else if (list.some((name) => name.length > 40)) found[key] = 'Keep each name under 40 letters';
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`pms-${first}`)?.focus();
      toast.error('Check the fields marked in red.');
      return false;
    }
    return true;
  };

  const onSave = async () => {
    if (!validate()) return;
    setSaving(true);
    const num = (v) => (v === '' ? 0 : Number(v));
    try {
      const res = await api.put('/pms/settings', {
        goLiveDate: form.goLiveDate || '',
        approvals: {
          indentAbove: num(form.indentAbove),
          poAbove: num(form.poAbove),
          rateTolerancePct: num(form.rateTolerancePct),
          wastageAbove: num(form.wastageAbove),
          sampleAbove: num(form.sampleAbove),
          recountPct: num(form.recountPct),
        },
        makingCostPerKg: num(form.makingCostPerKg),
        expiryWarnDays: num(form.expiryWarnDays),
        maxCookKg: num(form.maxCookKg),
        dispatchLink: Boolean(form.dispatchLink),
        planFeedsDayEnd: Boolean(form.planFeedsDayEnd),
        shifts: toList(form.shifts),
        lines: toList(form.lines),
        retorts: toList(form.retorts),
      });
      setForm(toForm(res.data.data));
      setDirty(false);
      toast.success(res.data.message);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Plant Settings" />
        <LoadError what="the plant settings" error={error} onRetry={() => setReload((n) => n + 1)} />
      </div>
    );
  }

  const off = !canEdit;
  const everyPo = Number(form.poAbove) === 0;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Plant Settings">
        <Button asChild variant="outline"><Link to="/plant/opening"><ClipboardCheck className="h-4 w-4" /> Opening stock</Link></Button>
      </PageHeader>

      <SectionLinks sections={sections} />
      {off && (
        <Alert className="mb-4">
          <Info className="h-4 w-4" />
          <AlertDescription>Only management can change these. You can read them here.</AlertDescription>
        </Alert>
      )}

      <div className="space-y-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle id="limits" tabIndex={-1}>Approval limits</CardTitle>
            <CardDescription>
              Management reviews entries above these limits in the dashboard task list.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Purchase order above" htmlFor="pms-poAbove" error={errors.poAbove}
                hint={everyPo ? 'At 0, every purchase order waits for approval.' : 'Each purchase order worth more than this (before GST) waits for management. Up to it, it goes to the vendor straight away. Purchase indents always wait for management.'}
              >
                <NumberField id="pms-poAbove" prefix="₹" value={form.poAbove} onChange={set('poAbove')} disabled={off} aria-invalid={Boolean(errors.poAbove)} />
              </Field>
              <Field
                label="Wastage note above" htmlFor="pms-wastageAbove" error={errors.wastageAbove}
                hint="Wastage worth more than this waits for approval before it leaves stock."
              >
                <NumberField id="pms-wastageAbove" prefix="₹" value={form.wastageAbove} onChange={set('wastageAbove')} disabled={off} aria-invalid={Boolean(errors.wastageAbove)} />
              </Field>
              <Field
                label="Free sample note above" htmlFor="pms-sampleAbove" error={errors.sampleAbove}
                hint="Free samples worth more than this wait for approval."
              >
                <NumberField id="pms-sampleAbove" prefix="₹" value={form.sampleAbove} onChange={set('sampleAbove')} disabled={off} aria-invalid={Boolean(errors.sampleAbove)} />
              </Field>
              <Field
                label="Stock count difference that asks for a recount" htmlFor="pms-recountPct" error={errors.recountPct}
                hint="When the count differs from the book by more than this, the item is counted again before the difference is posted."
              >
                <NumberField id="pms-recountPct" unit="%" value={form.recountPct} onChange={set('recountPct')} disabled={off} aria-invalid={Boolean(errors.recountPct)} />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle id="cost" tabIndex={-1}>Production cost</CardTitle>
            <CardDescription>A batch is costed on the raw and packing material it used. Add a making cost once there is a figure to trust.</CardDescription>
          </CardHeader>
          <CardContent>
            <Field
              className="sm:max-w-xs" label="Making cost per kg of output" htmlFor="pms-makingCostPerKg" error={errors.makingCostPerKg}
              hint="Labour, gas and power. Leave 0 to cost batches on material only."
            >
              <NumberField id="pms-makingCostPerKg" prefix="₹" unit="/kg" value={form.makingCostPerKg} onChange={set('makingCostPerKg')} disabled={off} aria-invalid={Boolean(errors.makingCostPerKg)} />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle id="production" tabIndex={-1}>Production form</CardTitle>
            <CardDescription>What the floor picks from when it starts a batch. Every posted form waits for the production head (planning desk) to sign it off.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Shifts" htmlFor="pms-shifts" error={errors.shifts} hint="Names with a comma between them. Leave empty to take the shift off the form.">
                <Input id="pms-shifts" className="h-11 sm:h-10" value={form.shifts} onChange={set('shifts')} disabled={off} placeholder="Day, Night" autoComplete="off" aria-invalid={Boolean(errors.shifts)} />
              </Field>
              <Field label="Lines" htmlFor="pms-lines" error={errors.lines} hint="The filling lines or kettles a batch can run on. Leave empty to take the line off the form.">
                <Input id="pms-lines" className="h-11 sm:h-10" value={form.lines} onChange={set('lines')} disabled={off} placeholder="Line 1, Line 2" autoComplete="off" aria-invalid={Boolean(errors.lines)} />
              </Field>
              <Field label="Retorts" htmlFor="pms-retorts" error={errors.retorts} hint="The retorts a batch can go into — picked on the batch form while the batch is being made. Leave empty to take it off the form.">
                <Input id="pms-retorts" className="h-11 sm:h-10" value={form.retorts} onChange={set('retorts')} disabled={off} placeholder="Retort 1, Retort 2" autoComplete="off" aria-invalid={Boolean(errors.retorts)} />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle id="stock" tabIndex={-1}>Stock</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Flag a batch this many days before expiry" htmlFor="pms-expiryWarnDays" error={errors.expiryWarnDays}
                hint="Batches inside this window show as “expiring soon” on the stock screen and the overview."
              >
                <NumberField id="pms-expiryWarnDays" unit="days" step="1" value={form.expiryWarnDays} onChange={set('expiryWarnDays')} disabled={off} aria-invalid={Boolean(errors.expiryWarnDays)} />
              </Field>
              <Field
                label="Go-live date" htmlFor="pms-goLiveDate"
                hint="Set by itself when the first opening stock is posted. Stock figures start from this day."
              >
                <Input id="pms-goLiveDate" type="date" className="h-11 sm:h-10" value={form.goLiveDate} onChange={set('goLiveDate')} disabled={off} />
              </Field>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader className="pb-3">
          <CardTitle id="dispatch" tabIndex={-1}>Dispatch</CardTitle>
          <CardDescription>
            The FG store can always enter a dispatch by hand. Switch this on to have the Dispatch screen list the sales orders the CRM has invoiced, so the store sends against the order.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <label htmlFor="pms-dispatchLink" className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-input p-3 has-[:disabled]:cursor-not-allowed">
            <Checkbox
              id="pms-dispatchLink" className="mt-0.5 h-5 w-5" checked={form.dispatchLink} disabled={off}
              onCheckedChange={(v) => { setForm((f) => ({ ...f, dispatchLink: v === true })); setDirty(true); }}
            />
            <span className="text-sm">
              <span className="font-medium">Show invoiced sales orders on the Dispatch screen</span>
              <span className="mt-0.5 block text-muted-foreground">
                A sales order line is matched to a plant item by the item&rsquo;s Tally name, so fill that in on the FG and SFG items first. Lines with no match are shown for the store to pick by hand. Nothing changes on the sales order itself.
              </span>
            </span>
          </label>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader className="pb-3">
          <CardTitle id="plan" tabIndex={-1}>Monthly plan</CardTitle>
          <CardDescription>The plan is made in kilos: each product is cooked in one go, on the day it is planned for. Pouch sizes are filled in during production.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field
            className="sm:max-w-sm" label="Most kilos of one product cooked in a day" htmlFor="pms-maxCookKg" error={errors.maxCookKg}
            hint="Used when planning asks for the days to be spread. 0 = no limit: each product goes on one day, in one go."
          >
            <NumberField id="pms-maxCookKg" unit="kg" value={form.maxCookKg} onChange={set('maxCookKg')} disabled={off} aria-invalid={Boolean(errors.maxCookKg)} />
          </Field>
          {feedsWasOn && (
            <label htmlFor="pms-planFeedsDayEnd" className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-input p-3 has-[:disabled]:cursor-not-allowed">
              <Checkbox
                id="pms-planFeedsDayEnd" className="mt-0.5 h-5 w-5" checked={form.planFeedsDayEnd} disabled={off}
                onCheckedChange={(v) => { setForm((f) => ({ ...f, planFeedsDayEnd: v === true })); setDirty(true); }}
              />
              <span className="text-sm">
                <span className="font-medium">Write the daily plan as planned production on the Day End Report</span>
                <span className="mt-0.5 block text-muted-foreground">
                  Only plans made earlier, in pouches, can fill it in. Plans are made in kilos now and the pouch sizes are decided in production, so the planned figure is typed on the report. This can be switched off.
                </span>
              </span>
            </label>
          )}
        </CardContent>
      </Card>

      {canEdit && (
        <ActionBar note={dirty ? 'You have changes that are not saved yet.' : undefined}>
          <Button type="button" disabled={saving || !dirty} onClick={onSave}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save settings
          </Button>
        </ActionBar>
      )}
    </div>
  );
}
