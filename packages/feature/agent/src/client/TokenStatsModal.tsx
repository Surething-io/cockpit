'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useEscToClose, useTheme } from '@cockpit/shared-ui';
import { loadClaudeStats } from './effect/agentClient';
import { formatModelLabel } from './modelLabel';

interface TokenStatsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// Claude API official pricing ($/MTok) — 2026.12.
// Pricing only: model colors are derived separately (see assignColors) so a new
// model never has to be added here just to get a distinct color.
// Cache read is 0.1x base input and cache write (5m) is 1.25x on every model
// EXCEPT Fable/Mythos 5.1 (reads 0.025x) and Opus/Sonnet 5.5 and 5.6 (reads 0.05x) — the rows
// you cannot derive from the input price, and the reason neither family
// fallback below can be trusted for a 5.1-and-later id.
// Haiku 5.5 is the one tiered model: prompts over 100K tokens bill at 5x. The
// stats only carry lifetime totals per model, not per-request prompt sizes, so
// its row is the base tier and its cost here is a lower bound. The haiku
// fallback (Haiku 4.5 prices) would overstate it 10x.
const MODEL_PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-fable-5-1':  { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.50 },
  'claude-mythos-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.50 },
  'claude-fable-5':    { input: 10, output: 50, cacheRead: 1.00, cacheWrite: 12.50 },
  'claude-mythos-5':   { input: 10, output: 50, cacheRead: 1.00, cacheWrite: 12.50 },
  'claude-opus-5-6':   { input: 4,  output: 20, cacheRead: 0.20, cacheWrite: 5.00 },
  'claude-opus-5-5':   { input: 4,  output: 20, cacheRead: 0.20, cacheWrite: 5.00 },
  'claude-opus-5':     { input: 5,  output: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  'claude-opus-4-8':   { input: 5,  output: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  'claude-opus-4-7':   { input: 5,  output: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  'claude-opus-4-6':   { input: 5,  output: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  'claude-opus-4-5':   { input: 5,  output: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  'claude-sonnet-5-6': { input: 2,  output: 10, cacheRead: 0.10, cacheWrite: 2.50 },
  'claude-sonnet-5-5': { input: 2,  output: 10, cacheRead: 0.10, cacheWrite: 2.50 },
  'claude-sonnet-5':   { input: 2,  output: 10, cacheRead: 0.20, cacheWrite: 2.50 },
  'claude-sonnet-4-6': { input: 3,  output: 15, cacheRead: 0.30, cacheWrite: 3.75 },
  'claude-sonnet-4-5': { input: 3,  output: 15, cacheRead: 0.30, cacheWrite: 3.75 },
  'claude-haiku-5-5':  { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-haiku-4-5':  { input: 1,  output: 5,  cacheRead: 0.10, cacheWrite: 1.25 },
};

const DEFAULT_PRICING = { input: 3, output: 15, cacheRead: 0.30, cacheWrite: 3.75 };

function getPricing(modelId: string) {
  // Transcripts carry whatever id the API echoed back, which for older models is
  // date-suffixed (`claude-opus-4-5-20251101`). Key the table on the undated id
  // so both spellings hit the same row instead of silently falling through.
  const base = modelId.replace(/-\d{8}$/, '');
  const exact = MODEL_PRICING[base];
  if (exact) return exact;
  const lower = base.toLowerCase();
  if (lower.includes('fable') || lower.includes('mythos')) return { input: 10, output: 50, cacheRead: 1.00, cacheWrite: 12.50 };
  if (lower.includes('opus')) return { input: 5, output: 25, cacheRead: 0.50, cacheWrite: 6.25 };
  if (lower.includes('haiku')) return { input: 1, output: 5, cacheRead: 0.10, cacheWrite: 1.25 };
  return DEFAULT_PRICING;  // sonnet and anything unknown
}

// Categorical palette: no model-family semantics, just 8 hues validated as a set
// (see the dataviz skill's validate_palette.js — lightness band, chroma floor,
// colorblind separation, contrast vs surface). The dark column is the same eight
// hues re-stepped for a dark surface, not a separate palette.
//
// Do not extend this list to fit more models. Eight is the documented ceiling —
// a 9th hue is indistinguishable from an existing one under CVD and fails every
// check. Past eight, colors repeat and the legend carries identity.
const MODEL_PALETTE = {
  light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#4a3aa7', '#e34948'],
  dark:  ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'],
};

// Activity-trend series (chart + legend share these).
//
// Split per theme like MODEL_PALETTE above, and drawn from the same validated
// hues rather than raw blue-500/green-500: those two were one fixed pair for
// both themes, so the series that reads as a clean blue on the dark chart came
// out noticeably hot against a white one. `rgb` is kept as a triple because
// the hour heatmap below washes the messages hue across an alpha ramp.
const ACTIVITY_COLORS = {
  light: { messages: '#2a78d6', toolCalls: '#1baf7a', messagesRgb: '42, 120, 214' },
  dark: { messages: '#3987e5', toolCalls: '#199e70', messagesRgb: '57, 135, 229' },
};

// Hues are handed out in palette order, never hashed into arbitrary slots: the
// palette is only validated for *adjacent* slots, so slots 1..N are guaranteed
// distinguishable while an arbitrary subset is not (slot 2 vs slot 8 is normal-
// vision dE 7.1, well under the floor of 15).
//
// `orderedIds` must therefore be append-only — see the first-seen ordering at the
// call site — so a newly seen model takes the next free slot instead of
// repainting the models already on screen.
function assignColors(orderedIds: string[], mode: 'light' | 'dark'): Record<string, string> {
  const palette = MODEL_PALETTE[mode];
  const map: Record<string, string> = {};
  orderedIds.forEach((id, i) => { map[id] = palette[i % palette.length]; });
  return map;
}

function calcCost(modelId: string, usage: ModelUsage): number {
  const p = getPricing(modelId);
  const M = 1_000_000;
  return (
    (usage.inputTokens / M) * p.input +
    (usage.outputTokens / M) * p.output +
    (usage.cacheReadInputTokens / M) * p.cacheRead +
    (usage.cacheCreationInputTokens / M) * p.cacheWrite
  );
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtCost(n: number): string {
  if (n >= 1000) return `$${n.toFixed(0)}`;
  if (n >= 100) return `$${n.toFixed(1)}`;
  return `$${n.toFixed(2)}`;
}

interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  webSearchRequests: number;
  costUSD: number;
  contextWindow: number;
}

interface DailyActivity {
  date: string;
  messageCount: number;
  sessionCount: number;
  toolCallCount: number;
}

interface DailyModelTokens {
  date: string;
  tokensByModel: Record<string, number>;
}

interface StatsData {
  modelUsage?: Record<string, ModelUsage>;
  dailyActivity?: DailyActivity[];
  dailyModelTokens?: DailyModelTokens[];
  hourCounts?: Record<string, number>;
  totalSessions?: number;
  totalMessages?: number;
  longestSession?: { duration: number };
  firstSessionDate?: string;
}

type TimeRange = 'day' | 'week' | 'month';

// ─── Aggregation utilities ───

/** Aggregate by week, returns { label: 'MM-DD', ... } */
function aggregateByWeek(dailyActivity: DailyActivity[], dailyModelTokens: DailyModelTokens[]) {
  const weekMap = new Map<string, { label: string; messages: number; sessions: number; tools: number; tokensByModel: Record<string, number> }>();

  for (const d of dailyActivity) {
    const dt = new Date(d.date);
    const weekStart = new Date(dt);
    weekStart.setDate(dt.getDate() - dt.getDay()); // Sunday start
    const key = weekStart.toISOString().slice(0, 10);
    const label = key.slice(5);
    if (!weekMap.has(key)) weekMap.set(key, { label, messages: 0, sessions: 0, tools: 0, tokensByModel: {} });
    const w = weekMap.get(key)!;
    w.messages += d.messageCount;
    w.sessions += d.sessionCount;
    w.tools += d.toolCallCount;
  }

  for (const d of dailyModelTokens) {
    const dt = new Date(d.date);
    const weekStart = new Date(dt);
    weekStart.setDate(dt.getDate() - dt.getDay());
    const key = weekStart.toISOString().slice(0, 10);
    if (!weekMap.has(key)) weekMap.set(key, { label: key.slice(5), messages: 0, sessions: 0, tools: 0, tokensByModel: {} });
    const w = weekMap.get(key)!;
    for (const [model, tokens] of Object.entries(d.tokensByModel)) {
      w.tokensByModel[model] = (w.tokensByModel[model] || 0) + tokens;
    }
  }

  return Array.from(weekMap.values()).sort((a, b) => a.label.localeCompare(b.label));
}

function aggregateByMonth(dailyActivity: DailyActivity[], dailyModelTokens: DailyModelTokens[]) {
  const monthMap = new Map<string, { label: string; messages: number; sessions: number; tools: number; tokensByModel: Record<string, number> }>();

  for (const d of dailyActivity) {
    const key = d.date.slice(0, 7); // YYYY-MM
    const label = key;
    if (!monthMap.has(key)) monthMap.set(key, { label, messages: 0, sessions: 0, tools: 0, tokensByModel: {} });
    const m = monthMap.get(key)!;
    m.messages += d.messageCount;
    m.sessions += d.sessionCount;
    m.tools += d.toolCallCount;
  }

  for (const d of dailyModelTokens) {
    const key = d.date.slice(0, 7);
    if (!monthMap.has(key)) monthMap.set(key, { label: key, messages: 0, sessions: 0, tools: 0, tokensByModel: {} });
    const m = monthMap.get(key)!;
    for (const [model, tokens] of Object.entries(d.tokensByModel)) {
      m.tokensByModel[model] = (m.tokensByModel[model] || 0) + tokens;
    }
  }

  return Array.from(monthMap.values()).sort((a, b) => a.label.localeCompare(b.label));
}

// ─── Canvas bar chart ───

interface BarChartData {
  labels: string[];
  // `id` identifies a model dataset for legend filtering; absent on the
  // activity-trend series, which has no model behind it.
  datasets: { id?: string; label: string; data: number[]; color: string }[];
}

function BarChart({ data, height = 200, formatValue = fmtTokens }: { data: BarChartData; height?: number; formatValue?: (n: number) => string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<{ x: number; y: number; content: string } | null>(null);
  const barsRef = useRef<{ x: number; y: number; w: number; h: number; label: string; value: number; dataset: string; color: string }[]>([]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    const width = rect.width;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const { labels, datasets } = data;
    if (labels.length === 0) return;

    const paddingLeft = 50;
    const paddingRight = 12;
    const paddingTop = 8;
    const paddingBottom = 28;
    const chartW = width - paddingLeft - paddingRight;
    const chartH = height - paddingTop - paddingBottom;

    // Compute total max per group (stacked)
    const groupTotals = labels.map((_, i) => datasets.reduce((s, ds) => s + ds.data[i], 0));
    const maxVal = Math.max(1, ...groupTotals);

    // Y-axis ticks
    const niceMax = getNiceMax(maxVal);
    const tickCount = 4;
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('color') || '#888';
    ctx.font = '10px ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= tickCount; i++) {
      const val = (niceMax / tickCount) * i;
      const y = paddingTop + chartH - (val / niceMax) * chartH;
      ctx.fillText(formatValue(val), paddingLeft - 6, y);
      // grid line
      // --line-2, not --border: the semantic border token stores a bare HSL
      // triple ("240 12% 89.5%") for `hsl(var(--x))` composition, which is not
      // a valid strokeStyle — assigning it is a silent no-op, so these grid
      // lines used to paint in the default black in both themes. The --line-*
      // tokens are complete rgba() colors and can be handed to canvas as-is.
      ctx.strokeStyle = getCssVar(canvas, '--line-2') || '#333';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(paddingLeft, y);
      ctx.lineTo(paddingLeft + chartW, y);
      ctx.stroke();
    }

    // Bars
    const groupW = chartW / labels.length;
    const barW = Math.max(4, Math.min(groupW * 0.6, 32));
    const bars: typeof barsRef.current = [];

    labels.forEach((label, i) => {
      const x = paddingLeft + i * groupW + (groupW - barW) / 2;
      let cumY = 0;

      datasets.forEach(ds => {
        const val = ds.data[i];
        if (val <= 0) return;
        // Floor at 1px: a model with 0.15% share renders sub-pixel on a stack
        // whose top series is 1000x bigger, so it would silently vanish. Costs at
        // most (datasets - 1) px of stacking error across the whole column.
        const barH = Math.max(1, (val / niceMax) * chartH);
        const y = paddingTop + chartH - cumY - barH;

        ctx.fillStyle = ds.color;
        roundRect(ctx, x, y, barW, barH, 2);

        bars.push({ x, y, w: barW, h: barH, label, value: val, dataset: ds.label, color: ds.color });
        cumY += barH;
      });

      // X label
      ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('color') || '#888';
      ctx.font = '9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      // Show every Nth label when there are too many
      const step = labels.length > 20 ? Math.ceil(labels.length / 15) : 1;
      if (i % step === 0) {
        ctx.fillText(label, x + barW / 2, paddingTop + chartH + 6);
      }
    });

    barsRef.current = bars;
  }, [data, height, formatValue]);

  useEffect(() => {
    draw();
    const obs = new ResizeObserver(() => draw());
    if (containerRef.current) obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, [draw]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // Find bar under mouse
    const hit = barsRef.current.find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      setTooltip({ x: e.clientX - rect.left, y: hit.y - 4, content: `${hit.dataset}: ${formatValue(hit.value)}` });
    } else {
      setTooltip(null);
    }
  }, [formatValue]);

  return (
    <div ref={containerRef} className="relative w-full text-muted-foreground">
      <canvas
        ref={canvasRef}
        className="w-full"
        style={{ height }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setTooltip(null)}
      />
      {tooltip && (
        <div
          className="absolute pointer-events-none bg-popover text-popover-foreground text-[10px] px-2 py-1 rounded shadow-lv2 border border-border whitespace-nowrap z-10"
          style={{ left: tooltip.x, top: tooltip.y, transform: 'translate(-50%, -100%)' }}
        >
          {tooltip.content}
        </div>
      )}
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (h < 1) return;
  r = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.fill();
}

function getNiceMax(val: number): number {
  if (val <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / mag;
  if (norm <= 1) return mag;
  if (norm <= 2) return 2 * mag;
  if (norm <= 5) return 5 * mag;
  return 10 * mag;
}

function getCssVar(el: HTMLElement, name: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

// ─── Hourly activity heatmap bar ───

function HourHeatmap({ hourCounts }: { hourCounts: Record<string, number> }) {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const activity = ACTIVITY_COLORS[resolvedTheme];
  const max = Math.max(1, ...Object.values(hourCounts));
  const hours = Array.from({ length: 24 }, (_, i) => i);

  return (
    <div>
      <h3 className="text-xs font-medium text-muted-foreground mb-2">{t('tokenStats.activeHours')}</h3>
      <div className="flex gap-[2px] items-end h-16">
        {hours.map(h => {
          const count = hourCounts[String(h)] || 0;
          const ratio = count / max;
          return (
            <div key={h} className="flex-1 flex flex-col items-center gap-0.5" title={t('tokenStats.hourSessions', { h, count })}>
              <div
                className="w-full rounded-sm transition-all"
                style={{
                  height: `${Math.max(2, ratio * 48)}px`,
                  // Bare var() is correct here — --muted is a fill token and
                  // holds a complete rgba(). (It briefly needed an hsl()
                  // wrapper, back when fills were solid HSL triples; before
                  // that it had no wrapper at all and these bars were
                  // invisible. Surface tokens still need the wrapper.)
                  backgroundColor: ratio > 0
                    ? `rgba(${activity.messagesRgb}, ${0.2 + ratio * 0.8})`
                    : 'var(--muted)',
                }}
              />
              {h % 3 === 0 && (
                <span className="text-[8px] text-muted-foreground">{h}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Main component ───

export function TokenStatsModal({ isOpen, onClose }: TokenStatsModalProps) {
  const { t } = useTranslation();
  const [stats, setStats] = useState<StatsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [timeRange, setTimeRange] = useState<TimeRange>('day');
  const [tokenChartMode, setTokenChartMode] = useState<'tokens' | 'cost'>('tokens');
  const [focusedModel, setFocusedModel] = useState<string | null>(null);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    if (!isOpen) return;
    queueMicrotask(() => setLoading(true));
    BrowserRuntime.runPromiseExit(loadClaudeStats()).then((exit) => {
      if (exit._tag === 'Success') {
        const data = exit.value as { error?: unknown } & Record<string, unknown>;
        if (!data.error) queueMicrotask(() => setStats(data as unknown as StatsData));
      }
      queueMicrotask(() => setLoading(false));
    });
  }, [isOpen]);

  // One color allocation for every model we know about, shared by the charts,
  // the legend and the breakdown table.
  const modelColors = useMemo(() => {
    const ids = Object.keys(stats?.modelUsage || {}).filter(id => !id.startsWith('<'));
    // Order by first appearance so the sequence only ever grows at the end: a
    // model released later always sorts after the ones already in use, and so
    // takes a fresh slot rather than shifting everyone's color.
    const firstSeen = new Map<string, string>();
    for (const day of stats?.dailyModelTokens || []) {
      for (const [id, tokens] of Object.entries(day.tokensByModel)) {
        const prev = firstSeen.get(id);
        if (tokens > 0 && (!prev || day.date < prev)) firstSeen.set(id, day.date);
      }
    }
    const ordered = [...ids].sort((a, b) =>
      (firstSeen.get(a) ?? '￿').localeCompare(firstSeen.get(b) ?? '￿') || a.localeCompare(b));
    return assignColors(ordered, resolvedTheme);
  }, [stats, resolvedTheme]);

  // Model cost breakdown table
  const modelRows = useMemo(() => {
    if (!stats?.modelUsage) return [];
    return Object.entries(stats.modelUsage)
      .filter(([id]) => !id.startsWith('<'))  // skip <synthetic> etc.
      .map(([id, usage]) => ({
        id,
        label: formatModelLabel(id),
        color: modelColors[id],
        usage,
        cost: calcCost(id, usage),
        totalTokens: usage.inputTokens + usage.outputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens,
      }))
      .sort((a, b) => b.cost - a.cost);
  }, [stats, modelColors]);

  const totalCost = useMemo(() => modelRows.reduce((s, r) => s + r.cost, 0), [modelRows]);

  // All encountered model IDs (sorted by cost)
  const allModelIds = useMemo(() => modelRows.map(r => r.id), [modelRows]);

  // Average $/token per model (based on total usage ratio)
  const costPerToken = useMemo(() => {
    const map: Record<string, number> = {};
    for (const r of modelRows) {
      map[r.id] = r.totalTokens > 0 ? r.cost / r.totalTokens : 0;
    }
    return map;
  }, [modelRows]);

  // Activity trend and token trend (aggregated by timeRange)
  const { activityChart, tokenChart, costChart } = useMemo(() => {
    const daily = stats?.dailyActivity || [];
    const dailyTokens = stats?.dailyModelTokens || [];

    if (timeRange === 'day') {
      // Day view — last 60 days
      const slicedActivity = daily.slice(-60);
      const slicedTokens = dailyTokens.slice(-60);
      const labels = slicedActivity.map(d => d.date.slice(5)); // MM-DD

      const activityChart: BarChartData = {
        labels,
        datasets: [
          { label: t('tokenStats.messages'), data: slicedActivity.map(d => d.messageCount), color: ACTIVITY_COLORS[resolvedTheme].messages },
          { label: t('tokenStats.toolCalls'), data: slicedActivity.map(d => d.toolCallCount), color: ACTIVITY_COLORS[resolvedTheme].toolCalls },
        ],
      };

      // Token chart: stacked by model
      const tokenLabels = slicedTokens.map(d => d.date.slice(5));
      const tokenChart: BarChartData = {
        labels: tokenLabels,
        datasets: allModelIds.map(id => ({
          id,
          label: formatModelLabel(id),
          data: slicedTokens.map(d => d.tokensByModel[id] || 0),
          color: modelColors[id],
        })),
      };

      // Cost chart: tokens * avg $/token per model
      const costChart: BarChartData = {
        labels: tokenLabels,
        datasets: allModelIds.map(id => ({
          id,
          label: formatModelLabel(id),
          data: slicedTokens.map(d => (d.tokensByModel[id] || 0) * (costPerToken[id] || 0)),
          color: modelColors[id],
        })),
      };

      return { activityChart, tokenChart, costChart };
    }

    if (timeRange === 'week') {
      const weeks = aggregateByWeek(daily, dailyTokens);
      const labels = weeks.map(w => w.label);

      const activityChart: BarChartData = {
        labels,
        datasets: [
          { label: t('tokenStats.messages'), data: weeks.map(w => w.messages), color: ACTIVITY_COLORS[resolvedTheme].messages },
          { label: t('tokenStats.toolCalls'), data: weeks.map(w => w.tools), color: ACTIVITY_COLORS[resolvedTheme].toolCalls },
        ],
      };

      const tokenChart: BarChartData = {
        labels,
        datasets: allModelIds.map(id => ({
          id,
          label: formatModelLabel(id),
          data: weeks.map(w => w.tokensByModel[id] || 0),
          color: modelColors[id],
        })),
      };

      const costChart: BarChartData = {
        labels,
        datasets: allModelIds.map(id => ({
          id,
          label: formatModelLabel(id),
          data: weeks.map(w => (w.tokensByModel[id] || 0) * (costPerToken[id] || 0)),
          color: modelColors[id],
        })),
      };

      return { activityChart, tokenChart, costChart };
    }

    // month
    const months = aggregateByMonth(daily, dailyTokens);
    const labels = months.map(m => m.label);

    const activityChart: BarChartData = {
      labels,
      datasets: [
        { label: t('tokenStats.messages'), data: months.map(m => m.messages), color: ACTIVITY_COLORS[resolvedTheme].messages },
        { label: t('tokenStats.toolCalls'), data: months.map(m => m.tools), color: ACTIVITY_COLORS[resolvedTheme].toolCalls },
      ],
    };

    const tokenChart: BarChartData = {
      labels,
      datasets: allModelIds.map(id => ({
        id,
        label: formatModelLabel(id),
        data: months.map(m => m.tokensByModel[id] || 0),
        color: modelColors[id],
      })),
    };

    const costChart: BarChartData = {
      labels,
      datasets: allModelIds.map(id => ({
        id,
        label: formatModelLabel(id),
        data: months.map(m => (m.tokensByModel[id] || 0) * (costPerToken[id] || 0)),
        color: modelColors[id],
      })),
    };

    return { activityChart, tokenChart, costChart };
  }, [stats, timeRange, allModelIds, costPerToken, modelColors, t]);

  // Drop a stale focus if that model is gone from the current stats.
  const activeModel = focusedModel && modelColors[focusedModel] ? focusedModel : null;

  // Legend click narrows the by-model chart to a single model; clicking the
  // same entry again restores the full stack.
  const byModelChart = useMemo(() => {
    const chart = tokenChartMode === 'tokens' ? tokenChart : costChart;
    if (!activeModel) return chart;
    return { ...chart, datasets: chart.datasets.filter(ds => ds.id === activeModel) };
  }, [tokenChart, costChart, tokenChartMode, activeModel]);

  // ESC to close (blurs the trigger so it doesn't keep a stuck focus ring)
  useEscToClose(onClose, isOpen);

  if (!isOpen) return null;

  const rangeButtons: { key: TimeRange; label: string }[] = [
    { key: 'day', label: t('tokenStats.day') },
    { key: 'week', label: t('tokenStats.week') },
    { key: 'month', label: t('tokenStats.month') },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-scrim" onClick={onClose} />
      <div className="relative bg-card rounded-xl shadow-lv3 w-full max-w-4xl mx-4 max-h-[90dvh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-medium text-foreground">{t('tokenStats.title')}</h2>
            {/* Time range toggle */}
            <div className="flex bg-muted rounded-md p-0.5">
              {rangeButtons.map(b => (
                <button
                  key={b.key}
                  className={`px-2.5 py-0.5 text-[11px] rounded transition-colors ${
                    timeRange === b.key
                      ? 'bg-background text-foreground shadow-lv1'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                  onClick={() => setTimeRange(b.key)}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-hover rounded transition-colors">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {loading ? (
            <div className="text-center text-muted-foreground py-12">{t('common.loading')}</div>
          ) : !stats ? (
            <div className="text-center text-muted-foreground py-12">{t('tokenStats.notFound')}</div>
          ) : (
            <>
              {/* A: Overview cards */}
              <div className="grid grid-cols-5 gap-3">
                <StatCard label={t('tokenStats.totalSessions')} value={String(stats.totalSessions ?? 0)} />
                <StatCard label={t('tokenStats.totalMessages')} value={fmtTokens(stats.totalMessages ?? 0)} />
                <StatCard label={t('tokenStats.equivalentApiCost')} value={fmtCost(totalCost)} highlight />
                <StatCard
                  label={t('tokenStats.longestSession')}
                  value={stats.longestSession ? formatDuration(stats.longestSession.duration) : '-'}
                />
                <StatCard
                  label={t('tokenStats.firstUse')}
                  value={stats.firstSessionDate ? stats.firstSessionDate.slice(0, 10) : '-'}
                />
              </div>

              {/* B: Activity trend chart */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-medium text-muted-foreground">{t('tokenStats.activityTrend')}</h3>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="flex items-center gap-1">
                      <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: ACTIVITY_COLORS[resolvedTheme].messages }} />
                      {t('tokenStats.messages')}
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: ACTIVITY_COLORS[resolvedTheme].toolCalls }} />
                      {t('tokenStats.toolCalls')}
                    </span>
                  </div>
                </div>
                <div className="border border-border rounded-lg p-3 bg-muted/20">
                  <BarChart data={activityChart} height={180} />
                </div>
              </div>

              {/* C: Token usage / cost chart (stacked by model) */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-medium text-muted-foreground">{t('tokenStats.byModel')}</h3>
                    <div className="flex bg-muted rounded-md p-0.5">
                      <button
                        className={`px-2.5 py-0.5 text-[11px] rounded transition-colors ${
                          tokenChartMode === 'tokens'
                            ? 'bg-background text-foreground shadow-lv1'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                        onClick={() => setTokenChartMode('tokens')}
                      >{t('tokenStats.tokenUsage')}</button>
                      <button
                        className={`px-2.5 py-0.5 text-[11px] rounded transition-colors ${
                          tokenChartMode === 'cost'
                            ? 'bg-background text-foreground shadow-lv1'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                        onClick={() => setTokenChartMode('cost')}
                      >{t('tokenStats.equivalentCost')}</button>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-[10px] flex-wrap">
                    {modelRows.map(r => (
                      <button
                        key={r.id}
                        onClick={() => setFocusedModel(activeModel === r.id ? null : r.id)}
                        className={`flex items-center gap-1 rounded-sm transition-opacity hover:opacity-100 ${
                          activeModel && activeModel !== r.id ? 'opacity-40' : ''
                        }`}
                      >
                        <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: r.color }} />
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="border border-border rounded-lg p-3 bg-muted/20">
                  <BarChart
                    data={byModelChart}
                    height={180}
                    formatValue={tokenChartMode === 'tokens' ? fmtTokens : fmtCost}
                  />
                </div>
              </div>

              {/* D: Model cost breakdown table */}
              <div>
                <h3 className="text-xs font-medium text-muted-foreground mb-2">{t('tokenStats.modelCostDetail')}</h3>
                <div className="border border-border rounded-lg overflow-hidden">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-muted/50 text-muted-foreground">
                        <th className="text-left px-3 py-2 font-medium">{t('tokenStats.model')}</th>
                        <th className="text-right px-3 py-2 font-medium">Input</th>
                        <th className="text-right px-3 py-2 font-medium">Output</th>
                        <th className="text-right px-3 py-2 font-medium">Cache Read</th>
                        <th className="text-right px-3 py-2 font-medium">Cache Write</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.share')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.equivalentCost')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {modelRows.map(row => (
                        <tr key={row.id} className="border-t border-border">
                          <td className="px-3 py-2 font-mono text-foreground">
                            <span className="inline-flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: row.color }} />
                              {row.label}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(row.usage.inputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(row.usage.outputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(row.usage.cacheReadInputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(row.usage.cacheCreationInputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">
                            {totalCost > 0 ? `${((row.cost / totalCost) * 100).toFixed(1)}%` : '-'}
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-foreground">{fmtCost(row.cost)}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-border bg-muted/30">
                        <td className="px-3 py-2 font-medium text-foreground">{t('tokenStats.total')}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(modelRows.reduce((s, r) => s + r.usage.inputTokens, 0))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(modelRows.reduce((s, r) => s + r.usage.outputTokens, 0))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(modelRows.reduce((s, r) => s + r.usage.cacheReadInputTokens, 0))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(modelRows.reduce((s, r) => s + r.usage.cacheCreationInputTokens, 0))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">100%</td>
                        <td className="px-3 py-2 text-right font-bold text-foreground">{fmtCost(totalCost)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* E: Active hour heatmap bar */}
              {stats.hourCounts && Object.keys(stats.hourCounts).length > 0 && (
                <div className="border border-border rounded-lg p-3 bg-muted/20">
                  <HourHeatmap hourCounts={stats.hourCounts} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="bg-muted/30 rounded-lg px-3 py-2.5">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className={`text-sm font-semibold mt-0.5 ${highlight ? 'text-brand' : 'text-foreground'}`}>{value}</div>
    </div>
  );
}

function formatDuration(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
