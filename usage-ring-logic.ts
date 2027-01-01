import { z } from "zod";

const status = z.enum(["ok", "not_installed", "unauthenticated", "expired", "error"]);
const usageWindow = z.object({
  label: z.string(),
  kind: z.string().nullable(),
  model: z.string().nullable(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
});
type UsageWindow = z.infer<typeof usageWindow>;

const usageSample = z.object({
  at: z.number().finite(),
  usedPercent: z.number().finite(),
});
export type UsageSample = z.infer<typeof usageSample>;

const provider = z.object({
  providerId: z.string(),
  status,
  message: z.string().nullable(),
  planLabel: z.string().nullable(),
  weekly: usageWindow.nullable(),
  scopedWeekly: z.array(usageWindow),
  other: z.array(usageWindow),
  history: z.array(usageSample),
});

export const weeklySnapshotSchema = z.object({
  fetchedAt: z.number().nullable(),
  error: z.string().nullable(),
  providers: z.array(provider),
  hiddenProviders: z.array(z.string()),
}).transform(({ fetchedAt, error, providers, hiddenProviders }) => {
  const hidden = new Set(hiddenProviders);
  return {
    fetchedAt,
    items: providers.filter((item) => item.status !== "not_installed" && !hidden.has(item.providerId)),
    error,
  };
});

export const weeklyRefreshSchema = z.object({ ok: z.boolean() });
export const hiddenProvidersSchema = z.object({ hiddenProviders: z.array(z.string()) });
export const trackerPreferencesSchema = z.object({ enabledProviderIds: z.array(z.string()) });
export const trackerUsageSchema = z.object({
  fetchedAt: z.string(),
  providers: z.array(z.object({
    id: z.string(),
    name: z.string(),
    status,
    message: z.string().nullable().optional(),
    planLabel: z.string().nullable().optional(),
    windows: z.array(usageWindow.omit({ model: true }).extend({
      kind: usageWindow.shape.kind.optional().transform((kind) => kind ?? null),
      usedPercent: z.number().nullable(),
    })),
  })),
});

export function usagePluginUnavailable(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error &&
    (error.code === "plugin_not_found" || error.code === "plugin_not_running");
}

const trackerProviderIds: Record<string, string> = {
  antigravity: "acp-antigravity",
  claudeCode: "claude-code",
  cursor: "acp-cursor",
  grok: "acp-grok",
  openCode: "acp-opencode",
};

export type RailUsageItem = Omit<z.infer<typeof provider>, "history"> & {
  history: UsageSample[] | null;
  name?: string;
};

export interface RailUsageSnapshot {
  items: RailUsageItem[];
  error: string | null;
}

// Older Weekly Usage snapshots put all Antigravity weeks in scopedWeekly
// and provide no corresponding history. Sample only distinct provider polls.
export function normalizeWeeklyUsage(
  snapshot: z.infer<typeof weeklySnapshotSchema>,
  previous?: RailUsageSnapshot,
): RailUsageSnapshot {
  const { fetchedAt, error } = snapshot;
  const items = snapshot.items.map((item) => {
    if (item.providerId !== "acp-antigravity" || item.weekly || item.status !== "ok") return item;
    const active = item.scopedWeekly.filter(w => (resetTime(w) ?? 0) > (fetchedAt ?? 0));
    const candidates = active.length ? active : [...item.scopedWeekly];
    const weekly = candidates.sort((a, b) =>
      b.usedPercent - a.usedPercent || (a.model ?? "").localeCompare(b.model ?? "")
    )[0];
    if (!weekly) return item;
    const prior = previous?.items.find(p => p.providerId === item.providerId);
    let history = prior?.weekly && prior.weekly.model === weekly.model &&
      prior.weekly.label === weekly.label && prior.weekly.resetsAt === weekly.resetsAt
      ? prior.history ?? [] : [];
    const last = history.at(-1);
    if (fetchedAt !== null && (!last || fetchedAt > last.at)) {
      if (last && weekly.usedPercent + 5 < last.usedPercent) history = [];
      const sample = { at: fetchedAt, usedPercent: weekly.usedPercent };
      history = [...history.filter(p => p.at >= fetchedAt - WEEK), sample].slice(-1024);
    }
    return { ...item, weekly, scopedWeekly: item.scopedWeekly.filter(w => w !== weekly), history };
  });
  return { items, error };
}

function isTrackerWeeklyWindow(window: UsageWindow) {
  return window.kind === "weekly" || /week|seven day|7 day|7-day/i.test(window.label);
}

export function normalizeTrackerUsage(
  usage: z.infer<typeof trackerUsageSchema>,
  preferences: z.infer<typeof trackerPreferencesSchema>,
): RailUsageSnapshot {
  const enabled = new Set(preferences.enabledProviderIds);
  return {
    error: null,
    items: usage.providers.flatMap((item) => {
      if (item.status === "not_installed" || !enabled.has(item.id)) return [];
      const windows = item.windows.flatMap((window) => window.usedPercent === null
        ? []
        : [{ ...window, usedPercent: window.usedPercent, model: null }]);
      const weeklyWindows = windows.filter(isTrackerWeeklyWindow);
      return [{
        providerId: Object.hasOwn(trackerProviderIds, item.id) ? trackerProviderIds[item.id] : item.id,
        name: item.name,
        status: item.status,
        message: item.message ?? null,
        planLabel: item.planLabel ?? null,
        weekly: weeklyWindows[0] ?? null,
        scopedWeekly: weeklyWindows.slice(1),
        other: windows.filter((window) => !isTrackerWeeklyWindow(window)),
        history: null,
      }];
    }),
  };
}

export const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

export function formatCompactDuration(ms: number) {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

export function resetTime(window: UsageWindow) {
  const reset = window.resetsAt === null ? NaN : Date.parse(window.resetsAt);
  return Number.isFinite(reset) ? reset : null;
}

export function paceLabels(delta: number) {
  const magnitude = Number(Math.abs(delta).toFixed(1));
  const unit = magnitude === 1 ? "pt" : "pts";
  const crossed = (magnitude === 5 || magnitude === 10) && delta > magnitude;
  return {
    summary: magnitude === 0 ? "On pace"
      : `${crossed ? ">" : ""}${magnitude} ${unit} ${delta < 0 ? "behind" : "ahead of"} pace`,
    balance: `${crossed ? "<" : ""}${magnitude === 0 ? "" : delta < 0 ? "+" : "−"}${magnitude} ${unit}`,
  };
}

export function usageRing(item: RailUsageItem, now: number) {
  if (item.status !== "ok") return { window: null, value: "!", tone: null, status: item.message ?? {
    unauthenticated: "Sign in to see usage.",
    expired: "Provider sign-in expired.",
    error: "Provider usage could not be loaded.",
    not_installed: "Provider is not installed.",
  }[item.status] };

  const window = item.weekly ?? item.other.reduce<UsageWindow | null>(
    (highest, candidate) => highest === null || candidate.usedPercent > highest.usedPercent ? candidate : highest,
    null,
  );
  if (window === null) return { window, value: "—", tone: null, status: "No usage limit reported." };

  const used = clampPercent(window.usedPercent);
  const remaining = 100 - used;
  const reset = resetTime(window);
  const countdown = reset === null ? null : formatCompactDuration(reset - now);
  const weeklyTimeLeft = item.weekly !== null && reset !== null && reset > now ? reset - now : null;
  const expectedRemaining = weeklyTimeLeft === null ? null : clampPercent(100 * weeklyTimeLeft / WEEK);
  const elapsed = expectedRemaining === null ? null : (100 - expectedRemaining) / 100;
  const delta = expectedRemaining === null ? null : expectedRemaining - remaining;
  const pace = delta === null ? "Pace unavailable" : delta > 10 ? "Well ahead of pace"
    : delta > 5 ? "Ahead of pace" : delta < -5 ? "Under pace" : "On pace";
  // Keep the absolute usage fallback only when there is no weekly clock.
  const tone: "healthy" | "warning" | "critical" = delta === null
    ? used >= 90 ? "critical" : used >= 75 ? "warning" : "healthy"
    : delta > 10 ? "critical" : delta > 5 ? "warning" : "healthy";

  const projected = elapsed !== null && elapsed >= 0.02 ? used / elapsed : null;
  return {
    window, value: String(Math.round(remaining)), used, remaining, reset, countdown, tone, pace,
    expectedRemaining, delta,
    projected,
    earlyBy: projected !== null && projected > 100 ? WEEK * (1 - 100 / projected) : null,
    dailyBudget: weeklyTimeLeft === null ? null : remaining / Math.max(weeklyTimeLeft / DAY, 1 / 24),
  };
}

function point(percentage: number, radius: number) {
  const angle = (135 + 270 * clampPercent(percentage) / 100) * Math.PI / 180;
  return { x: 25 + radius * Math.cos(angle), y: 25 + radius * Math.sin(angle) };
}

export function ringArc(percentage: number) {
  if (percentage <= 0) return null;
  const start = point(0, 22);
  const end = point(percentage, 22);
  return `M ${start.x} ${start.y} A 22 22 0 ${percentage > 200 / 3 ? 1 : 0} 1 ${end.x} ${end.y}`;
}

export function paceTick(percentage: number) {
  const start = point(percentage, 19.5);
  const end = point(percentage, 24.5);
  return { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
}

const HISTORY_WIDTH = 280;
const HISTORY_HEIGHT = 100;

export type UsageHistoryGraph =
  | { kind: "hidden" }
  | { kind: "unavailable"; reason: string }
  | { kind: "collecting"; message: string }
  | {
      kind: "ready";
      start: number;
      reset: number;
      width: number;
      height: number;
      nowX: number;
      points: { at: number; x: number; y: number }[];
      path: string;
      estimate: string;
      gaps: string;
      area: string;
      lastDay: number | null;
    };

export function usageHistoryGraph(item: RailUsageItem, now: number): UsageHistoryGraph {
  if (item.status !== "ok" || item.weekly === null) return { kind: "hidden" };
  const antigravity = item.providerId === "acp-antigravity";
  if (!antigravity && item.history === null) return { kind: "unavailable", reason: "Usage history unavailable." };

  const reset = resetTime(item.weekly);
  if (reset === null) return { kind: "unavailable", reason: "Usage history unavailable (reset time unknown)." };

  const start = reset - WEEK;
  const end = Math.min(now, reset);
  const interpolate = antigravity && start <= now && now < reset;
  const points = (item.history ?? [])
    .filter((sample) => sample.at >= start && sample.at <= end)
    .sort((a, b) => a.at - b.at);
  if (interpolate && points.length === 0) {
    points.push({ at: now, usedPercent: item.weekly.usedPercent });
  }
  if (!interpolate && points.length < 2) return { kind: "collecting", message: "Collecting usage history…" };

  const x = (at: number) => ((at - start) / WEEK) * HISTORY_WIDTH;
  // Remaining quota falls from 100% at the top to 0% at the bottom.
  const samples = points.map(({ at, usedPercent }) => ({ at, x: x(at), y: clampPercent(usedPercent) }));
  const first = samples[0];
  const last = samples[samples.length - 1];
  const move = (sample: typeof first) => `${sample.x.toFixed(1)},${sample.y.toFixed(1)}`;
  // Keep the full-allowance assumption out of measured samples and daily stats.
  const estimate = interpolate && first.at > start ? `M0,0 L${move(first)}` : "";
  let path = `M${move(first)}`;
  let gaps = "";
  let area = path;
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1];
    const current = samples[i];
    const line = ` L${move(current)}`;
    // Weekly Usage normally samples every ten minutes.
    if (current.at - previous.at > 30 * MINUTE) {
      gaps += `M${move(previous)}${line}`;
      path += ` M${move(current)}`;
    } else {
      path += line;
    }
    area += line;
  }
  area += ` V${HISTORY_HEIGHT} H${first.x} Z`;
  const yesterday = [...samples].reverse().find(sample => sample.at <= now - DAY);
  const lastDay = yesterday && now - DAY - yesterday.at <= 30 * MINUTE && now - last.at <= 30 * MINUTE
    ? last.y - yesterday.y : null;
  return {
    kind: "ready", start, reset, width: HISTORY_WIDTH, height: HISTORY_HEIGHT,
    nowX: Math.min(HISTORY_WIDTH, Math.max(0, x(now))),
    points: samples, path, estimate, gaps, area, lastDay,
  };
}

/** Usage plugins that share the tracker RPC contract, in order of preference. */
export const TRACKERS = ["usage-tracker-plus", "usage-tracker"] as const;

/** Load from the first installed plugin. Only an unavailable plugin falls through; other errors throw. */
export async function firstAvailablePlugin<Id extends string, T>(
  ids: readonly Id[],
  load: (id: Id) => Promise<T>,
  signal: AbortSignal,
): Promise<T | null> {
  for (const id of ids) {
    try {
      return await load(id);
    } catch (error) {
      if (signal.aborted || !usagePluginUnavailable(error)) throw error;
    }
  }
  return null;
}
