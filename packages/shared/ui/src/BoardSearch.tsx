'use client';

import { useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

interface BoardSearchProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** For a board that focuses the input when it opens. */
  inputRef?: RefObject<HTMLInputElement | null>;
}

/**
 * The search box of a list-and-detail board: full width at the top of the left
 * column, directly above the list it filters. Render it as a sibling ABOVE the
 * scrolling list, never inside it, so the list's sticky group headers stop at
 * its divider. The column itself is `flex flex-col`, the list `flex-1 min-h-0`.
 */
export function BoardSearch({ value, onChange, placeholder, inputRef }: BoardSearchProps) {
  const { t } = useTranslation();
  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  return (
    <div className="p-3 flex-shrink-0 border-b border-border">
      <div className="relative">
        <input
          ref={ref}
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className="w-full px-2 py-1 pr-6 text-xs border border-border rounded bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"
        />
        {value && (
          <button
            type="button"
            onClick={() => { onChange(''); ref.current?.focus(); }}
            className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-foreground-subtle hover:text-foreground rounded-sm transition-colors"
            title={t('fileBrowser.clear')}
            aria-label={t('fileBrowser.clear')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
