import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import api, { apiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import LoadError from '@/components/shared/LoadError';
import TableSkeleton from '@/components/shared/TableSkeleton';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { badgeVariants } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, Mail, Building2, Send, ScrollText, Rss, Plus, Pencil, Trash2, RefreshCw, ExternalLink, Trophy } from 'lucide-react';
import { SCORE_RULES } from '@/lib/constants';

/** A small labelled group of fields inside a settings card. */
function Section({ label, children, className }) {
  return (
    <section className={cn('space-y-3', className)}>
      <p className="eyebrow">{label}</p>
      {children}
    </section>
  );
}

/** The save row at the foot of a settings card. */
function CardActions({ children }) {
  return <div className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-4">{children}</div>;
}

/** A tick box with its words beside it, the whole row clickable. */
function CheckRow({ id, checked, onChange, label, hint }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
      <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <span className="text-sm">
        <span className="font-medium">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

export default function Settings() {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  // ---------- Meta Ads lead sheets ----------
  const [metaSheets, setMetaSheets] = useState([]);
  const [sheetsLoading, setSheetsLoading] = useState(true);
  const [sheetsError, setSheetsError] = useState('');
  const [sheetDialogOpen, setSheetDialogOpen] = useState(false);
  const [editingSheet, setEditingSheet] = useState(null);
  const [sheetForm, setSheetForm] = useState({ label: '', url: '', enabled: true });
  const [savingSheet, setSavingSheet] = useState(false);
  const [deletingSheet, setDeletingSheet] = useState(null);
  const [syncing, setSyncing] = useState(false);

  const fetchMetaSheets = useCallback(async () => {
    try {
      const { data } = await api.get('/settings/meta-sheets');
      setMetaSheets(data.data);
      setSheetsError('');
    } catch (err) {
      setSheetsError(apiError(err));
    } finally {
      setSheetsLoading(false);
    }
  }, []);

  const fetchSettings = useCallback(() => {
    setLoading(true);
    api.get('/settings')
      .then((res) => { setSettings(res.data.data); setLoadError(''); })
      .catch((err) => setLoadError(apiError(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchSettings();
    fetchMetaSheets();
  }, [fetchSettings, fetchMetaSheets]);

  const openCreateSheet = () => {
    setEditingSheet(null);
    setSheetForm({ label: '', url: '', enabled: true });
    setSheetDialogOpen(true);
  };
  const openEditSheet = (s) => {
    setEditingSheet(s);
    setSheetForm({ label: s.label || '', url: s.url || '', enabled: s.enabled !== false });
    setSheetDialogOpen(true);
  };

  const saveSheet = async () => {
    if (!sheetForm.url.trim()) { toast.error('Paste the Google Sheet link'); return; }
    setSavingSheet(true);
    try {
      if (editingSheet) {
        const { data } = await api.put(`/settings/meta-sheets/${editingSheet._id}`, sheetForm);
        setMetaSheets((list) => list.map((s) => (s._id === editingSheet._id ? data.data : s)));
        toast.success('Sheet updated');
      } else {
        const { data } = await api.post('/settings/meta-sheets', sheetForm);
        setMetaSheets((list) => [...list, data.data]);
        toast.success('Sheet added — it will be picked up on the next sync');
      }
      setSheetDialogOpen(false);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSavingSheet(false);
    }
  };

  const deleteSheet = async () => {
    setSavingSheet(true);
    try {
      await api.delete(`/settings/meta-sheets/${deletingSheet._id}`);
      setMetaSheets((list) => list.filter((s) => s._id !== deletingSheet._id));
      toast.success('Sheet removed');
      setDeletingSheet(null);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSavingSheet(false);
    }
  };

  const toggleSheetEnabled = async (s) => {
    try {
      const { data } = await api.put(`/settings/meta-sheets/${s._id}`, { enabled: !s.enabled });
      setMetaSheets((list) => list.map((x) => (x._id === s._id ? data.data : x)));
    } catch (err) {
      toast.error(apiError(err));
    }
  };

  const syncSheetsNow = async () => {
    setSyncing(true);
    try {
      const { data } = await api.post('/settings/meta-sheets/sync-now');
      const sheetCount = data.data.bySource?.length ?? 0;
      toast.success(`${data.data.imported} new lead(s) imported from ${sheetCount} sheet${sheetCount === 1 ? '' : 's'}`);
      fetchMetaSheets();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSyncing(false);
    }
  };

  const setEmail = (key, value) => setSettings((s) => ({ ...s, email: { ...s.email, [key]: value } }));
  const setCompany = (key, value) => setSettings((s) => ({ ...s, company: { ...s.company, [key]: value } }));
  const setKit = (key, value) => setSettings((s) => ({ ...s, kit: { ...s.kit, [key]: value } }));
  const setScorePoints = (key, value) =>
    setSettings((s) => ({ ...s, leadScore: { ...s.leadScore, points: { ...(s.leadScore?.points || {}), [key]: value } } }));
  const setScoreField = (key, value) => setSettings((s) => ({ ...s, leadScore: { ...s.leadScore, [key]: value } }));

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await api.put('/settings', {
        email: { ...settings.email, port: Number(settings.email.port) || 587 },
        company: settings.company,
        kit: settings.kit,
      });
      setSettings(data.data);
      toast.success('Settings saved');
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  // The score weights are saved on their own: changing them recomputes every
  // lead's stored score, which the server reports back in the message.
  const saveScore = async () => {
    setSaving(true);
    try {
      const points = Object.fromEntries(
        SCORE_RULES.map((r) => [r.key, Number(settings.leadScore?.points?.[r.key] ?? r.defaultPoints) || 0])
      );
      const { data } = await api.put('/settings', {
        leadScore: { points, callsRequired: Number(settings.leadScore?.callsRequired) || 2 },
      });
      setSettings(data.data);
      toast.success(data.message || 'Score card saved');
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  const scoreRules = settings?.leadScore?.rules?.length ? settings.leadScore.rules : SCORE_RULES;
  const scoreScale = scoreRules
    .filter((r) => !r.perEvent)
    .reduce((sum, r) => sum + (Number(settings?.leadScore?.points?.[r.key] ?? r.defaultPoints) || 0), 0);

  const sendTest = async () => {
    setTesting(true);
    try {
      const { data } = await api.post('/settings/test-email');
      toast.success(data.message);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl space-y-4" aria-busy="true">
        <PageHeader title="Settings" />
        <Skeleton className="h-10 w-full max-w-xl" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="max-w-4xl">
        <PageHeader title="Settings" />
        <LoadError what="the settings" error={loadError} onRetry={fetchSettings} />
      </div>
    );
  }

  const saveLabel = saving ? 'Saving…' : 'Save settings';

  return (
    <div className="max-w-4xl">
      <PageHeader title="Settings" />

      <Tabs defaultValue="email">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="email"><Mail className="h-4 w-4 mr-1.5" /> Email</TabsTrigger>
          <TabsTrigger value="company"><Building2 className="h-4 w-4 mr-1.5" /> Company</TabsTrigger>
          <TabsTrigger value="kit"><ScrollText className="h-4 w-4 mr-1.5" /> Kit Defaults</TabsTrigger>
          <TabsTrigger value="score"><Trophy className="h-4 w-4 mr-1.5" /> Lead Score</TabsTrigger>
          <TabsTrigger value="meta"><Rss className="h-4 w-4 mr-1.5" /> Meta Ads</TabsTrigger>
        </TabsList>

        <TabsContent value="score" className="mt-4">
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-base">Lead Score Card</CardTitle>
              <CardDescription>
                Points a lead earns at each milestone. Every milestone counts once (repeat orders count per order).
                Saving recalculates the score of every lead.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <Section label="Points per milestone">
                <div className="grid gap-3 sm:grid-cols-2">
                  {scoreRules.map((r, i) => {
                    const hint = SCORE_RULES.find((x) => x.key === r.key)?.hint;
                    return (
                      <div key={r.key} className="flex items-center gap-3 rounded-lg border p-3">
                        <div className="min-w-0 flex-1">
                          <Label htmlFor={`score-${r.key}`} className="flex items-baseline gap-1.5">
                            <span className="text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
                            {r.label}
                            {r.perEvent && <span className="text-xs font-normal text-muted-foreground">(per order)</span>}
                          </Label>
                          {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Input
                            id={`score-${r.key}`}
                            type="number" min={0} max={1000} className="w-20 text-right"
                            value={settings.leadScore?.points?.[r.key] ?? r.defaultPoints}
                            onChange={(e) => setScorePoints(r.key, e.target.value)}
                          />
                          <span className="text-xs text-muted-foreground">pts</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Section>
              <Section label="Calls">
                <div className="flex flex-wrap items-end gap-4 rounded-lg border bg-muted/30 p-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="calls-required">Calls needed for "Calls done"</Label>
                    <Input
                      id="calls-required" type="number" min={1} max={20} className="w-24"
                      value={settings.leadScore?.callsRequired ?? 2}
                      onChange={(e) => setScoreField('callsRequired', e.target.value)}
                    />
                  </div>
                  <p className="pb-2 text-sm text-muted-foreground">
                    Maximum score before repeat orders: <span className="font-semibold text-foreground">{scoreScale}</span> points
                  </p>
                </div>
              </Section>
            </CardContent>
            <CardActions>
              <Button onClick={saveScore} disabled={saving}>{saving ? 'Saving…' : 'Save score card'}</Button>
            </CardActions>
          </Card>
        </TabsContent>

        <TabsContent value="email" className="mt-4">
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-base">SMTP Configuration</CardTitle>
              <CardDescription>
                Used to email generated sales kits (ZIP attached) to clients, presented as the assigned exec.
                For Gmail, use an App Password.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <CheckRow
                id="emailEnabled"
                checked={settings.email?.enabled ?? true}
                onChange={(v) => setEmail('enabled', v)}
                label="Enable email sending"
              />
              <Section label="Mail server">
                <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
                  <div className="space-y-2">
                    <Label htmlFor="smtp-host">SMTP host</Label>
                    <Input id="smtp-host" placeholder="smtp.gmail.com" value={settings.email?.host || ''} onChange={(e) => setEmail('host', e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="smtp-port">Port</Label>
                    <Input id="smtp-port" type="number" value={settings.email?.port ?? 587} onChange={(e) => setEmail('port', e.target.value)} />
                  </div>
                </div>
                <CheckRow
                  id="smtp-secure"
                  checked={settings.email?.secure || false}
                  onChange={(v) => setEmail('secure', v)}
                  label="Secure (TLS)"
                  hint="Usually ticked for port 465 and left off for port 587."
                />
              </Section>
              <Section label="Sign-in">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="smtp-user">SMTP user</Label>
                    <Input id="smtp-user" placeholder="sales@mickys.com" value={settings.email?.user || ''} onChange={(e) => setEmail('user', e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="smtp-pass">SMTP password</Label>
                    <Input id="smtp-pass" type="password" value={settings.email?.pass || ''} onChange={(e) => setEmail('pass', e.target.value)} />
                  </div>
                </div>
              </Section>
              <Section label="Sending">
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="smtp-from">From address</Label>
                    <Input id="smtp-from" placeholder='"Micky&apos;s Sales" <no-reply@mickys.com>' value={settings.email?.from || ''} onChange={(e) => setEmail('from', e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="smtp-kit-inbox">Kit inbox (BCC'd on every kit email)</Label>
                    <Input id="smtp-kit-inbox" type="email" placeholder="sales@mickys.com" value={settings.email?.kitInbox || ''} onChange={(e) => setEmail('kitInbox', e.target.value)} />
                    <p className="text-xs text-muted-foreground">A copy of every kit emailed to a client is BCC'd here for your records.</p>
                  </div>
                </div>
              </Section>
            </CardContent>
            <CardActions>
              <Button variant="outline" onClick={sendTest} disabled={testing}>
                {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send test email
              </Button>
              <Button onClick={save} disabled={saving}>{saveLabel}</Button>
            </CardActions>
          </Card>
        </TabsContent>

        <TabsContent value="company" className="mt-4">
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-base">Company Details</CardTitle>
              <CardDescription>Shown on the header of generated kit PDFs.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <Section label="Name and tax">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2"><Label htmlFor="co-name">Company name</Label><Input id="co-name" value={settings.company?.name || ''} onChange={(e) => setCompany('name', e.target.value)} /></div>
                  <div className="space-y-2"><Label htmlFor="co-gst">GST number</Label><Input id="co-gst" value={settings.company?.gstNumber || ''} onChange={(e) => setCompany('gstNumber', e.target.value)} /></div>
                </div>
              </Section>
              <Section label="Contact">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2"><Label htmlFor="co-phone">Phone</Label><Input id="co-phone" value={settings.company?.phone || ''} onChange={(e) => setCompany('phone', e.target.value)} /></div>
                  <div className="space-y-2"><Label htmlFor="co-email">Email</Label><Input id="co-email" value={settings.company?.email || ''} onChange={(e) => setCompany('email', e.target.value)} /></div>
                  <div className="space-y-2 sm:col-span-2"><Label htmlFor="co-address">Address</Label><Input id="co-address" value={settings.company?.address || ''} onChange={(e) => setCompany('address', e.target.value)} /></div>
                </div>
              </Section>
            </CardContent>
            <CardActions>
              <Button onClick={save} disabled={saving}>{saveLabel}</Button>
            </CardActions>
          </Card>
        </TabsContent>

        <TabsContent value="kit" className="mt-4">
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-base">Kit Defaults</CardTitle>
              <CardDescription>Default commercial terms merged into term sheets and quotations (execs can override per lead).</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <Section label="Payment">
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="kit-payment">Default payment terms</Label>
                    <Textarea id="kit-payment" rows={2} value={settings.kit?.defaultPaymentTerms || ''} onChange={(e) => setKit('defaultPaymentTerms', e.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="kit-credit">Default credit period</Label>
                    <Input id="kit-credit" className="sm:max-w-sm" value={settings.kit?.defaultCreditPeriod || ''} onChange={(e) => setKit('defaultCreditPeriod', e.target.value)} />
                  </div>
                </div>
              </Section>
              <Section label="Terms">
                <div className="space-y-2">
                  <Label htmlFor="kit-terms">Terms &amp; Conditions</Label>
                  <Textarea id="kit-terms" rows={5} value={settings.kit?.termsAndConditions || ''} onChange={(e) => setKit('termsAndConditions', e.target.value)} />
                </div>
              </Section>
            </CardContent>
            <CardActions>
              <Button onClick={save} disabled={saving}>{saveLabel}</Button>
            </CardActions>
          </Card>
        </TabsContent>

        <TabsContent value="meta" className="mt-4">
          <Card className="overflow-hidden">
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-4">
              <div className="min-w-0 flex-1 space-y-1.5">
                <CardTitle className="text-base">Meta Ads lead sheets</CardTitle>
                <CardDescription>
                  Leads from every Facebook/Instagram lead-ad form land in a Google Sheet. Add each form&rsquo;s
                  sheet link below — every sheet marked Active is checked automatically, and new rows become
                  leads in the CRM. Each sheet must be shared as &ldquo;Anyone with the link&rdquo; (Viewer).
                </CardDescription>
              </div>
              <div className="flex gap-2 shrink-0">
                <Button variant="outline" size="sm" onClick={syncSheetsNow} disabled={syncing}>
                  <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} /> Sync now
                </Button>
                <Button size="sm" onClick={openCreateSheet}><Plus className="h-4 w-4" /> Add sheet</Button>
              </div>
            </CardHeader>
            <div className="border-t">
              {sheetsLoading ? (
                <TableSkeleton rows={3} />
              ) : sheetsError ? (
                <LoadError
                  bare
                  what="the Meta Ads sheets"
                  error={sheetsError}
                  onRetry={() => { setSheetsLoading(true); fetchMetaSheets(); }}
                />
              ) : metaSheets.length === 0 ? (
                <EmptyState
                  icon={Rss}
                  title="No sheets configured yet"
                  description="Paste a Google Sheet link below to start pulling in leads from a Meta Ads form."
                >
                  <Button variant="outline" onClick={openCreateSheet}><Plus className="h-4 w-4" /> Add sheet</Button>
                </EmptyState>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-6">Sheet</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Last sync</TableHead>
                      <TableHead className="w-24 pr-6"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {metaSheets.map((s) => {
                      const active = s.enabled !== false;
                      return (
                        <TableRow key={s._id}>
                          <TableCell className="pl-6">
                            <p className="font-medium">{s.label || s.sheetId}</p>
                            {s.url && (
                              <a href={s.url} target="_blank" rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary truncate max-w-xs">
                                <span className="truncate">{s.url}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            )}
                          </TableCell>
                          <TableCell>
                            <button
                              type="button"
                              className={cn(
                                badgeVariants({ variant: active ? 'secondary' : 'outline' }),
                                'cursor-pointer select-none font-medium'
                              )}
                              onClick={() => toggleSheetEnabled(s)}
                              title="Click to toggle"
                              aria-label={`${active ? 'Active' : 'Disabled'} — click to ${active ? 'disable' : 'make active'}`}
                            >
                              {active ? 'Active' : 'Disabled'}
                            </button>
                          </TableCell>
                          <TableCell className="text-sm">
                            {s.lastError ? (
                              <p className="text-destructive" title={s.lastError}>Failed: {s.lastError}</p>
                            ) : s.lastSyncAt ? (
                              <>
                                <p>{s.lastResult}</p>
                                <p className="text-xs text-muted-foreground">
                                  {new Date(s.lastSyncAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                                </p>
                              </>
                            ) : (
                              <span className="text-muted-foreground">Never synced</span>
                            )}
                          </TableCell>
                          <TableCell className="pr-6">
                            <div className="flex gap-1 justify-end">
                              <Button
                                variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                aria-label={`Edit ${s.label || 'sheet'}`} title="Edit"
                                onClick={() => openEditSheet(s)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                aria-label={`Remove ${s.label || 'sheet'}`} title="Remove"
                                onClick={() => setDeletingSheet(s)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </div>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ---------- Add/edit sheet dialog ---------- */}
      <Dialog open={sheetDialogOpen} onOpenChange={setSheetDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingSheet ? 'Edit sheet' : 'Add Meta Ads sheet'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sheet-label">Label</Label>
              <Input
                id="sheet-label"
                placeholder="e.g. Distributor form, QSR campaign"
                value={sheetForm.label}
                onChange={(e) => setSheetForm((f) => ({ ...f, label: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">Shown in this list and, when more than one sheet is configured, noted on each imported lead.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="sheet-url">Google Sheet link *</Label>
              <Input
                id="sheet-url"
                placeholder="https://docs.google.com/spreadsheets/d/…/edit"
                value={sheetForm.url}
                onChange={(e) => setSheetForm((f) => ({ ...f, url: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Paste the sheet&rsquo;s address-bar URL. It must be shared as Share → General access →
                &ldquo;Anyone with the link&rdquo; (Viewer) so the sync can read it without signing in.
              </p>
            </div>
            <CheckRow
              id="sheetEnabled"
              checked={sheetForm.enabled}
              onChange={(v) => setSheetForm((f) => ({ ...f, enabled: v }))}
              label="Active (included in automatic sync)"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSheetDialogOpen(false)} disabled={savingSheet}>Cancel</Button>
            <Button onClick={saveSheet} disabled={savingSheet}>
              {savingSheet ? 'Saving…' : editingSheet ? 'Save changes' : 'Add sheet'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deletingSheet)}
        onOpenChange={(o) => !o && setDeletingSheet(null)}
        title={`Remove "${deletingSheet?.label || deletingSheet?.sheetId}"?`}
        description="This sheet will no longer be checked for new leads. Leads already imported from it are unaffected."
        confirmLabel="Remove"
        loading={savingSheet}
        onConfirm={deleteSheet}
      />
    </div>
  );
}
