'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { isImeKey, Portal } from '@cockpit/shared-ui';
import { matchRank } from './menuMatch';
import { ENGINE_MENU_CLASS, ENGINE_MENU_ROW_SELECTED, EngineCheck, useKeepMenuInViewport } from './engineAccents';

export interface MenuOption<V extends string> {
  value: V;
  label: string;
  icon?: ReactNode;
}

/**
 * A form select drawn with the same menu shell, rows and ✓ slot as the engine
 * pickers, instead of the OS popup a native <select> opens. The trigger takes
 * the caller's field classes so it lines up with the inputs beside it.
 */
/** Default search: the better of the label's and the value's rank (see menuMatch). */
const defaultRank = (option: MenuOption<string>, query: string): number | null => {
  const ranks = [matchRank(option.label, query), matchRank(option.value, query)].filter((r): r is number => r !== null);
  return ranks.length ? Math.min(...ranks) : null;
};

export function MenuSelect<V extends string>({ value, options, onChange, className = '', ariaLabel, searchable, searchPlaceholder, rank = defaultRank }: {
  value: V;
  options: MenuOption<V>[];
  onChange: (value: V) => void;
  className?: string;
  ariaLabel?: string;
  /** Long lists (time zones): a filter box on top and a short scrolling list. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Search rank of one option (lower first, null hides it); defaults to fuzzy label/value. */
  rank?: (option: MenuOption<V>, query: string) => number | null;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useKeepMenuInViewport(menuRef, open, pos.left);

  const toggle = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, left: r.left, width: r.width });
    setQuery('');
    setOpen(o => !o);
  };

  // Open upwards when the menu would run off the bottom of the window, and
  // bring the current choice into view in a long list (e.g. time zones).
  useLayoutEffect(() => {
    const list = searchable ? listRef.current : menuRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (open && list && row) list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
    const menu = menuRef.current?.getBoundingClientRect();
    const button = buttonRef.current?.getBoundingClientRect();
    if (!open || !menu || !button || menu.bottom <= window.innerHeight - 8) return;
    setPos(p => ({ ...p, top: Math.max(8, button.top - 4 - menu.height) }));
  }, [open, searchable]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    // Capture, so Escape closes only the menu and not the dialog it sits in.
    const escape = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key !== 'Escape' || isImeKey(e)) return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const current = options.find(o => o.value === value);
  const shown = useMemo(() => {
    if (!query.trim()) return options;
    return options
      .map((option, index) => ({ option, index, score: rank(option, query) }))
      .filter((r): r is { option: MenuOption<V>; index: number; score: number } => r.score !== null)
      .sort((a, b) => a.score - b.score || a.index - b.index)
      .map(r => r.option);
  }, [options, query, rank]);
  const choose = (next: V) => { onChange(next); setOpen(false); };
  return (
    <>
      <button ref={buttonRef} type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
        onClick={toggle} className={`flex items-center gap-2 text-left ${className}`}>
        {current?.icon}
        <span className="flex-1 min-w-0 truncate">{current?.label}</span>
        <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
      </button>
      {open && <Portal>
        <div ref={menuRef} className={ENGINE_MENU_CLASS}
          style={{ top: pos.top, left: pos.left, minWidth: pos.width }}>
          {searchable && (
            <div className="px-2 pb-2">
              <input autoFocus value={query} placeholder={searchPlaceholder} aria-label={searchPlaceholder ?? ariaLabel}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !isImeKey(e) && shown[0]) { e.preventDefault(); choose(shown[0].value); } }}
                className="w-full px-2 py-1 text-xs rounded border border-border bg-card text-foreground focus:outline-none focus:border-brand" />
            </div>
          )}
          <div ref={listRef} role="listbox" aria-label={ariaLabel}
            className={searchable ? 'max-h-64 overflow-y-auto' : undefined}>
            {shown.map(o => {
              const selected = o.value === value;
              return (
                <button key={o.value} type="button" role="option" aria-selected={selected}
                  onClick={() => choose(o.value)}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs text-foreground hover:bg-hover whitespace-nowrap ${selected ? ENGINE_MENU_ROW_SELECTED : ''}`}>
                  <EngineCheck selected={selected} />
                  {o.icon}
                  {o.label}
                </button>
              );
            })}
            {!shown.length && <div className="px-3 py-1.5 text-xs text-muted-foreground">—</div>}
          </div>
        </div>
      </Portal>}
    </>
  );
}
