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

const provider = z.object({
  providerId: z.string(),
  status,
  message: z.string().nullable(),
  planLabel: z.string().nullable(),
  weekly: usageWindow.nullable(),
  scopedWeekly: z.array(usageWindow),
  other: z.array(usageWindow),
});

export const weeklySnapshotSchema = z.object({
  fetchedAt: z.number().nullable(),
  error: z.string().nullable(),
  providers: z.array(provider),
  hiddenProviders: z.array(z.string()),
}).transform(({ error, providers, hiddenProviders }) => {
  const hidden = new Set(hiddenProviders);
  return {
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

export type RailUsageItem = z.infer<typeof provider> & { name?: string };

export interface RailUsageSnapshot {
  items: RailUsageItem[];
  error: string | null;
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
  const pace = delta === null ? "Pace unavailable" : delta > 20 ? "Well ahead of pace"
    : delta > 7 ? "Ahead of pace" : delta < -7 ? "Under pace" : "On pace";
  const tone = used >= 90 || (delta !== null && delta > 20) ? "critical"
    : (delta === null ? used >= 75 : delta >= -7) ? "warning" : "healthy";

  return {
    window, value: String(Math.round(remaining)), used, remaining, reset, countdown, tone, pace,
    expectedRemaining,
    projected: elapsed !== null && elapsed >= 0.02 ? used / elapsed : null,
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
