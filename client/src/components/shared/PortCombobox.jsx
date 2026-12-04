import { useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Anchor, ChevronDown, Plus } from 'lucide-react';

// One fetch per session, shared by the export step and the CIF Rates screen.
let portsPromise = null;
function loadPorts() {
  if (!portsPromise) {
    portsPromise = api
      .get('/cif-rates/ports')
      .then((res) => res.data.data)
      .catch(() => {
        portsPromise = null; // allow a retry on the next mount
        return { indian: [], overseas: [] };
      });
  }
  return portsPromise;
}

/**
 * The two port lists behind a CIF route: Indian ports of loading and
 * destination ports outside India (server config/ports.js, plus any port a
 * rate was already asked for). `refresh` re-reads them after a new port is
 * used, so it shows up as a choice.
 */
export function usePorts(enabled = true) {
  const [ports, setPorts] = useState({ indian: [], overseas: [] });
  useEffect(() => {
    if (!enabled) return undefined;
    let mounted = true;
    loadPorts().then((p) => mounted && setPorts(p));
    return () => { mounted = false; };
  }, [enabled]);
  const refresh = () => {
    portsPromise = null;
    return loadPorts().then((p) => { setPorts(p); return p; });
  };
  return { ...ports, refresh };
}

// Same key the server matches ports on: case, spacing and punctuation never
// make two entries for one port.
const portKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const titleCase = (s) => {
  const t = tidy(s);
  return t !== t.toLowerCase() && t !== t.toUpperCase()
    ? t
    : t.toLowerCase().replace(/(^|[\s\-/(])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase());
};

const ADD = Symbol('use-typed-port');

/**
 * Searchable port dropdown. `options` is one of the two port lists
 * ({ name, region, aliases, search }); typing filters by port, its other names
 * ("JNPT" is Nhava Sheva), state / country, or the city the port serves
 * ("Dubai" finds Jebel Ali). Free text reverts on blur, so a route always
 * carries a listed spelling — a port that is not on the list is used through
 * the explicit "Use …" row at the bottom.
 */
export default function PortCombobox({ id, value, onChange, options = [], disabled, placeholder = 'Select port…', kind = 'port' }) {
  const [text, setText] = useState(value || '');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  // Follow external value changes (lead reloaded, form reset).
  useEffect(() => { setText(value || ''); }, [value]);

  const indexed = useMemo(
    () =>
      options.map((p) => {
        const aliases = p.aliases || [];
        const search = p.search || '';
        return {
          ...p,
          key: portKey(p.name),
          // Other names for the same port: typing one selects the port.
          aliasKeys: aliases.map(portKey),
          // State / country and the cities the port serves: they find the
          // port, but are not ports themselves.
          hintKeys: [p.region, search, ...search.split(/\s+/)].map(portKey).filter((k) => k.length >= 3),
          hay: portKey(`${p.name} ${aliases.join(' ')} ${p.region || ''} ${search}`),
        };
      }),
    [options]
  );

  const filtered = useMemo(() => {
    const q = portKey(text);
    // Showing the committed value: present the whole list, so reopening the
    // field lets the user switch port instead of seeing a single self-match.
    if (!q || q === portKey(value)) return indexed;
    const starts = [];
    const contains = [];
    indexed.forEach((p) => {
      if (p.key.startsWith(q)) starts.push(p);
      else if (p.hay.includes(q)) contains.push(p);
    });
    return [...starts, ...contains];
  }, [indexed, text, value]);

  const exact = (s) => {
    const k = portKey(s);
    return indexed.find((p) => p.key === k) || indexed.find((p) => p.aliasKeys.includes(k));
  };
  // "Use …" is for a port that really is missing. A city or country the listed
  // ports already answer to ("Dubai", "UAE") is not offered as a new port —
  // that would split one route's rates across two names.
  // Nor is the start of a listed port's name ("Sing" while Singapore is right
  // there) — the row appears once the typed name stops matching the list.
  const typedKey = portKey(text);
  const isHint = indexed.some((p) => p.hintKeys.includes(typedKey));
  const isStartOfListed = indexed.some(
    (p) => p.key.startsWith(typedKey) || p.aliasKeys.some((a) => a.startsWith(typedKey))
  );
  const canAdd = typedKey.length >= 3 && !isStartOfListed && !isHint && typedKey !== portKey(value);
  const rows = canAdd ? [...filtered, ADD] : filtered;

  const commit = (name) => {
    onChange(name);
    setText(name);
    setOpen(false);
  };

  // Only a listed port (or an explicit "Use …") is committed. Leaving the
  // field with a full name typed, or with text only one port answers to
  // ("Dubai" → Jebel Ali), picks that port; anything else falls back to the
  // last chosen port.
  const onBlur = () => {
    setOpen(false);
    if (!tidy(text) || typedKey === portKey(value)) { setText(value || ''); return; }
    const match = exact(text) || (typedKey.length >= 3 && filtered.length === 1 ? filtered[0] : null);
    if (match) commit(match.name);
    else setText(value || '');
  };

  const choose = (row) => commit(row === ADD ? titleCase(text) : row.name);

  const onKeyDown = (e) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { setOpen(true); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(h + 1, rows.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[highlight]) choose(rows[highlight]);
    } else if (e.key === 'Escape') { setOpen(false); setText(value || ''); }
  };

  // Clicks inside the dropdown must not blur the input (blur reverts the text).
  const keepFocus = (e) => e.preventDefault();

  return (
    <div className="relative">
      <div className="relative">
        <Input
          id={id}
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          className="pr-8"
          onChange={(e) => { setText(e.target.value); setOpen(true); setHighlight(0); }}
          onFocus={(e) => { setOpen(true); e.target.select(); }}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
        />
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      </div>
      {open && !disabled && rows.length > 0 && (
        <div className="absolute z-20 mt-1 max-h-64 w-full min-w-[15rem] overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-lg">
          {rows.map((p, i) =>
            p === ADD ? (
              <button
                key="__add"
                type="button"
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-3 py-1.5 text-left text-sm text-primary hover:bg-muted focus:bg-muted focus:outline-none',
                  filtered.length > 0 && 'mt-1 border-t pt-2',
                  i === highlight && 'bg-muted'
                )}
                onMouseDown={keepFocus}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => choose(ADD)}
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                Use “{titleCase(text)}” — {kind} not on the list
              </button>
            ) : (
              <button
                key={p.name}
                type="button"
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-3 py-1.5 text-left text-sm hover:bg-muted focus:bg-muted focus:outline-none',
                  i === highlight && 'bg-muted',
                  p.key === portKey(value) && 'font-medium text-primary'
                )}
                onMouseDown={keepFocus}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => choose(p)}
              >
                <Anchor className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.region && <span className="shrink-0 text-xs font-normal text-muted-foreground">{p.region}</span>}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}
