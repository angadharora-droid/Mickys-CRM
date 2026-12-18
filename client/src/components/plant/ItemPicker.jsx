import { useEffect, useId, useRef, useState } from 'react';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtQty } from '@/lib/plant';
import { Input } from '@/components/ui/input';
import { TypeChip } from './PlantBits';
import { ChevronDown, Loader2, X } from 'lucide-react';

/**
 * Searchable item dropdown fed by the plant item list. Typing searches the
 * name and the code on the server; opening it with nothing typed shows the
 * first items, so a short list can be picked without typing at all.
 *
 * `value` is the chosen item object ({ _id, name, code, unit… }) or null;
 * `onChange` gets the full option (or null when cleared). `types` limits the
 * list (['rm', 'pm']); `stockAt` adds what a place holds beside each name;
 * `exclude` hides items already on the form.
 *
 * Free text is never kept: leaving the field without choosing puts the last
 * chosen item back, so a line always carries a real item.
 */
export default function ItemPicker({
  id, value, onChange, types, stockAt, exclude = [], placeholder = 'Search item…', disabled, autoFocus, className, inputRef, reveal = false,
}) {
  const listId = useId();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [text, setText] = useState(value?.name || '');
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const seq = useRef(0);
  const listRef = useRef(null);
  const typeKey = (types || []).join(',');

  useEffect(() => { setText(value?.name || ''); }, [value?._id, value?.name]);

  useEffect(() => {
    if (!open) return undefined;
    // Showing the chosen item's own name: list everything, not a self-match.
    const q = text.trim() === (value?.name || '') ? '' : text.trim();
    const mine = ++seq.current;
    setFailed(false);
    setRows([]);
    setLoading(true);
    const t = setTimeout(() => {
      api
        .get('/pms/items/options', { params: { type: typeKey || undefined, search: q || undefined, stockAt, limit: 40 } })
        .then((res) => {
          if (mine !== seq.current) return;
          setRows(res.data.data);
          setHighlight(0);
        })
        .catch(() => { if (mine === seq.current) setFailed(true); })
        .finally(() => mine === seq.current && setLoading(false));
    }, q ? 200 : 0);
    return () => { clearTimeout(t); seq.current++; };
  }, [open, text, typeKey, stockAt, value?.name, retry]);

  const shown = rows.filter((r) => !exclude.includes(r._id) || r._id === value?._id);

  // Inside a dialog the list can open past the bottom edge, where it is cut
  // off: `reveal` scrolls the dialog just enough to show all of it.
  useEffect(() => {
    if (reveal && open) listRef.current?.scrollIntoView({ block: 'nearest' });
  }, [reveal, open, shown.length, loading]);

  useEffect(() => {
    if (open && shown.length) {
      const list = listRef.current;
      const option = list?.children[highlight];
      if (!option) return;
      if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
      if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
      }
    }
  }, [open, highlight, shown.length]);

  const choose = (row) => {
    onChange(row);
    setText(row.name);
    setOpen(false);
  };
  const clear = () => {
    onChange(null);
    setText('');
  };

  const onKeyDown = (e) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { e.preventDefault(); setOpen(true); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.max(0, Math.min(h + 1, shown.length - 1))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (failed) setRetry((n) => n + 1);
      else if (!loading && shown[highlight]) choose(shown[highlight]);
    } else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); setText(value?.name || ''); }
  };

  // Clicks inside the list must not blur the input (blur reverts the text).
  const keepFocus = (e) => e.preventDefault();

  return (
    <div className={cn('relative', className)}>
      <div className="relative">
        <Input
          id={id}
          ref={inputRef}
          value={text}
          disabled={disabled}
          autoFocus={autoFocus}
          placeholder={placeholder}
          className="h-11 sm:h-10 pr-9"
          onChange={(e) => { setText(e.target.value); setOpen(true); }}
          onClick={() => setOpen(true)}
          onFocus={(e) => { setOpen(true); e.target.select(); }}
          onBlur={() => { setOpen(false); setText(value?.name || ''); }}
          onKeyDown={onKeyDown}
          autoComplete="off"
          role="combobox"
          aria-label={id ? undefined : placeholder}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && shown[highlight] ? listId + '-' + highlight : undefined}
          aria-expanded={open && !disabled}
          aria-autocomplete="list"
        />
        {value && !disabled ? (
          <button
            type="button"
            aria-label="Clear item"
            className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            onMouseDown={keepFocus}
            onClick={clear}
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        )}
      </div>

      {open && !disabled && (
        <div
          ref={listRef}
          id={listId}
          aria-label="Matching items"
          aria-busy={loading}
          role="listbox"
          className="absolute z-30 mt-1 max-h-72 w-full min-w-[16rem] overflow-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lifted"
        >
          {loading && shown.length === 0 ? (
            <p className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Searching…
            </p>
          ) : failed ? (
            <button type="button" onMouseDown={keepFocus} onClick={() => setRetry((n) => n + 1)}
              className="w-full rounded-lg px-3 py-3 text-left text-sm text-destructive hover:bg-muted">
              Could not load items. Click or press Enter to retry.
            </button>
          ) : shown.length === 0 ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground">
              No item matches{text.trim() ? ` “${text.trim()}”` : ''}. Try a different name or code.
            </p>
          ) : (
            shown.map((r, i) => (
              <button
                key={r._id}
                type="button"
                id={listId + '-' + i}
                tabIndex={-1}
                role="option"
                aria-selected={r._id === value?._id}
                className={cn(
                  'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted focus:outline-none',
                  i === highlight && 'bg-muted',
                  r._id === value?._id && 'font-medium text-primary'
                )}
                onMouseDown={keepFocus}
                onMouseMove={() => setHighlight(i)}
                onClick={() => choose(r)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{r.name}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{r.code}</span>
                </span>
                {stockAt ? (
                  <span className={cn('shrink-0 text-xs tabular-nums', r.stock > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                    {fmtQty(r.stock, r.unit)}
                  </span>
                ) : (
                  <TypeChip type={r.type} />
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
