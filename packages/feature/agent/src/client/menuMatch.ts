/**
 * Search ranking for MenuSelect filters. Case-insensitive. Lower ranks sort first:
 *   0  a word starts with the query                  ("shang" → Asia/Shanghai, "york")
 *   1  a name segment starts with the query's first  ("shg" → Shanghai, "ny" → New_York)
 *      letter and holds the rest in order
 *   2  the query appears inside a word               ("ngha")
 * null means no match. Letters scattered across segments ("Asia/Hong_Kong" for
 * "shg") are not a match: in a list of 400 zones that is noise, not recall.
 */
export function matchRank(text: string, query: string): number | null {
  const t = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const at = t.indexOf(q);
  if (at === 0 || (at > 0 && /[\s/_\-.(]/.test(t[at - 1]))) return 0;
  if (t.split(/[\s/]+/).some(segment => segment[0] === q[0] && inOrder(segment, q))) return 1;
  return at > 0 ? 2 : null;
}

function inOrder(text: string, query: string): boolean {
  let i = 0;
  for (const ch of text) if (ch === query[i] && ++i === query.length) return true;
  return false;
}

/**
 * "utc+8", "UTC 8", "gmt-3:30", "+0530", "-5" → "utc+8" / "utc-3:30" / "utc+5:30" / "utc-5";
 * anything else → null. Matches the offset spelling the time zone labels lead with.
 */
export function offsetQuery(query: string): string | null {
  const match = /^(?:(?:utc|gmt)\s*([+-]?)|([+-]))\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(query.trim());
  if (!match) return null;
  const sign = match[1] || match[2] || '+';
  const minutes = match[4] && match[4] !== '00' ? `:${match[4]}` : '';
  return `utc${Number(match[3]) === 0 ? '+' : sign}${Number(match[3])}${minutes}`;
}

/**
 * Rank of a label that starts with its offset ("UTC+5:30 Asia/Kolkata") for an
 * offset query: 0 for the same offset, 1 for a half-hour variant of the queried
 * hour ("utc+5" → UTC+5:30, UTC+5:45), null otherwise.
 */
export function offsetRank(label: string, offset: string): number | null {
  const token = label.split(' ')[0].toLowerCase();
  if (token === offset) return 0;
  return !offset.includes(':') && token.startsWith(offset + ':') ? 1 : null;
}
