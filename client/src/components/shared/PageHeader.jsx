/**
 * Page heading, by the owner's rules (the same as the CP Leads CRM): no
 * visible title or description on a working page — the top bar already
 * names it — so the title is for screen readers and the page's actions sit
 * in its first row. A record page (one lead, one customer, one order) opts
 * in with `showTitle` to show what it is.
 */
export default function PageHeader({ title, description, children, showTitle = false }) {
  if (showTitle) {
    return (
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold leading-tight tracking-tight">{title}</h1>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
      </div>
    );
  }
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {children && <div className="mb-4 flex flex-wrap items-center justify-end gap-2 print:hidden">{children}</div>}
    </>
  );
}
