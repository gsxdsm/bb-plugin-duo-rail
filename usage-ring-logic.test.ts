import { defaults, paceColors } from "./pace-colors";
import { describe, expect, it } from "vitest";
import {
  firstAvailablePlugin,
  TRACKERS,
  formatCompactDuration,
  paceTick,
  paceLabels,
  normalizeTrackerUsage,
  normalizeWeeklyUsage,
  trackerPreferencesSchema,
  trackerUsageSchema,
  weeklySnapshotSchema,
  ringArc,
  usageHistoryGraph,
  usagePluginUnavailable,
  usageRing,
  type RailUsageItem,
} from "./usage-ring-logic";

const now = Date.parse("2026-11-30T12:00:00Z");
const hour = 3_600_000;

const item: RailUsageItem = {
  providerId: "acp-antigravity",
  status: "ok",
  message: null,
  planLabel: "Pro",
  weekly: { label: "Weekly limit", model: null, kind: "weekly", usedPercent: 60, resetsAt: new Date(now + 84 * hour).toISOString() },
  scopedWeekly: [],
  other: [],
  history: [
    { at: now - 42 * hour, usedPercent: 25 },
    { at: now, usedPercent: 60 },
  ],
};

describe("usage RPC responses", () => {
  it("accepts new provider IDs and excludes the hidden or uninstalled providers", () => {
    const data = weeklySnapshotSchema.parse({
      fetchedAt: now,
      error: null,
      hiddenProviders: ["claude-code"],
      providers: [
        { ...item, accountEmail: "ignored@example.test" },
        { ...item, providerId: "claude-code" },
        { ...item, providerId: "codex", status: "not_installed" },
        { ...item, providerId: "muse", status: "unauthenticated", weekly: null },
      ],
    });
    expect(data?.items).toEqual([item, { ...item, providerId: "muse", status: "unauthenticated", weekly: null }]);
  });

  it("rejects malformed readings, history samples, and preference lists instead of inventing values", () => {
    expect(weeklySnapshotSchema.safeParse({
      fetchedAt: now, error: null, hiddenProviders: [], providers: [{ ...item, weekly: { ...item.weekly, usedPercent: "60" } }],
    }).success).toBe(false);
    expect(weeklySnapshotSchema.safeParse({
      fetchedAt: now, error: null, hiddenProviders: [], providers: [{ ...item, history: undefined }],
    }).success).toBe(false);
    expect(weeklySnapshotSchema.safeParse({
      fetchedAt: now, error: null, hiddenProviders: [], providers: [{ ...item, history: [{ at: Number.NaN, usedPercent: 20 }] }],
    }).success).toBe(false);
    expect(weeklySnapshotSchema.safeParse({
      fetchedAt: now, error: null, hiddenProviders: [], providers: [{ ...item, history: [{ at: now, usedPercent: Number.POSITIVE_INFINITY }] }],
    }).success).toBe(false);
    expect(trackerPreferencesSchema.safeParse({}).success).toBe(false);
    expect(trackerUsageSchema.safeParse({ providers: "error" }).success).toBe(false);
  });

  it("falls back only when Weekly Usage is absent or stopped", () => {
    expect(usagePluginUnavailable({ code: "plugin_not_found" })).toBe(true);
    expect(usagePluginUnavailable({ code: "plugin_not_running" })).toBe(true);
    expect(usagePluginUnavailable({ code: "handler_error" })).toBe(false);
    expect(usagePluginUnavailable({ code: "invalid_output" })).toBe(false);
    expect(usagePluginUnavailable({ code: "transport_error" })).toBe(false);
    expect(usagePluginUnavailable(null)).toBe(false);
  });

  it("keeps the Tracker snapshot when Claude omits kind and classifies weekly limits by label", () => {
    const week = {
      label: "Weekly limit", usedPercent: 30, barPercent: 30, cost: null,
      resetsAt: new Date(now + 84 * hour).toISOString(),
    };
    const session = { ...week, label: "Current session", usedPercent: 80, barPercent: 80 };
    const provider = { status: "ok", accountEmail: null, message: null, planLabel: null };
    const usage = trackerUsageSchema.parse({
      fetchedAt: new Date(now).toISOString(),
      host: { id: null, name: null },
      providers: [
        { ...provider, id: "claudeCode", name: "Claude", windows: [session, week] },
        { ...provider, id: "codex", name: "Codex", windows: [{ ...week, label: "7-day limit", kind: "custom" }] },
      ],
    });
    const { items } = normalizeTrackerUsage(usage, { enabledProviderIds: ["claudeCode", "codex"] });

    expect(items).toMatchObject([
      { providerId: "claude-code", weekly: { kind: null, label: "Weekly limit" }, other: [{ kind: null, label: "Current session" }] },
      { providerId: "codex", weekly: { label: "7-day limit" }, other: [] },
    ]);
    expect(usageRing(items[0], now)).toMatchObject({ value: "70", expectedRemaining: 50 });
  });

  it("uses Tracker preferences, preserves scoped usage, and maps Antigravity to its directory ID", () => {
    const week = { kind: "weekly", label: "Weekly limit", usedPercent: 25, resetsAt: null };
    const scoped = { ...week, label: "Fable", usedPercent: 50 };
    const cost = { kind: "credits", label: "Credits", usedPercent: null, resetsAt: null };
    const claude = { id: "claudeCode", name: "Claude", status: "ok", windows: [week, scoped, cost] };
    const data = normalizeTrackerUsage(trackerUsageSchema.parse({
      fetchedAt: new Date(now).toISOString(),
      providers: [
        claude,
        { ...claude, id: "antigravity", name: "Antigravity" },
        { ...claude, id: "grok", status: "not_installed" },
        { ...claude, id: "codex" },
      ],
    }), trackerPreferencesSchema.parse({ enabledProviderIds: ["claudeCode", "antigravity", "grok"] }));
    expect(data?.items.map(({ providerId }) => providerId)).toEqual(["claude-code", "acp-antigravity"]);
    expect(data?.items[0]).toMatchObject({
      weekly: week, scopedWeekly: [scoped], other: [], history: null,
    });
    expect(data?.items[1]?.history).toBeNull();
  });
});

describe("usage rings", () => {
  it("shows remaining usage and puts the pace tick at the expected remaining fraction", () => {
    expect(usageRing(item, now)).toMatchObject({
      value: "40", used: 60, expectedRemaining: 50, tone: "warning", countdown: "3d 12h",
      pace: "Ahead of pace", projected: 120, dailyBudget: 40 / 3.5,
    });
  });

  it("uses the most-used shorter limit and its real reset when there is no weekly reading", () => {
    const session = { label: "5-hour limit", kind: null, model: null, usedPercent: 31, resetsAt: new Date(now + 5 * hour).toISOString() };
    const daily = { ...session, label: "Daily", usedPercent: 0 };
    expect(usageRing({ ...item, weekly: null, other: [daily, session] }, now)).toMatchObject({
      window: session, value: "69", countdown: "5h", tone: "healthy", expectedRemaining: null,
      projected: null, dailyBudget: null,
    });
  });

  it.each(["unauthenticated", "expired", "error"] as const)("does not draw a percentage for %s even if a stale window is present", (status) => {
    expect(usageRing({ ...item, status, message: "Provider says unavailable" }, now)).toEqual({
      window: null, value: "!", tone: null, status: "Provider says unavailable",
    });
  });

  it("uses a dash for a provider with no reported window and omits the tick after reset", () => {
    expect(usageRing({ ...item, weekly: null }, now)).toMatchObject({ value: "—", window: null, tone: null });
    expect(usageRing(item, now + 85 * hour)).toMatchObject({
      expectedRemaining: null, countdown: "0m", projected: null, dailyBudget: null,
    });
  });

  it.each([
    [30, "healthy", "Under pace"],
    [50, "healthy", "On pace"],
    [55, "healthy", "On pace"],
    [55.1, "warning", "Ahead of pace"],
    [60, "warning", "Ahead of pace"],
    [60.1, "critical", "Well ahead of pace"],
  ])("uses the pacing thresholds for %i%% used halfway through the week", (usedPercent, tone, pace) => {
    const weekly = { label: "Weekly limit", model: null, kind: "weekly", usedPercent, resetsAt: new Date(now + 84 * hour).toISOString() };
    expect(usageRing({ ...item, weekly }, now)).toMatchObject({ tone, pace });
  });

  it("uses critical tone above 90% even when reset time is unavailable", () => {
    expect(usageRing({ ...item, weekly: {
      label: "Weekly limit", model: null, kind: "weekly", usedPercent: 93, resetsAt: null,
    } }, now)).toMatchObject({ value: "7", tone: "critical", expectedRemaining: null, countdown: null });
  });

  it.each([
    [11 / 60, "11m"],
    [5.5, "5h"],
    [72, "3d"],
    [37, "1d 13h"],
    [135, "5d 15h"],
  ])("formats %i hours in a ring as %s", (hours, label) => {
    expect(formatCompactDuration(hours * hour)).toBe(label);
  });

  it("draws a clockwise 270-degree track, no empty arc, and a radial midpoint tick", () => {
    expect(ringArc(0)).toBeNull();
    const segments = ringArc(100)?.split(" ") ?? [];
    expect(segments.slice(3, 9)).toEqual(["A", "22", "22", "0", "1", "1"]);
    expect(Number(segments[1])).toBeCloseTo(9.44);
    expect(Number(segments[9])).toBeCloseTo(40.56);
    expect(Number(segments[2])).toBeCloseTo(Number(segments[10]));
    expect(paceTick(50)).toMatchObject({ x1: expect.closeTo(25), y1: 5.5, x2: expect.closeTo(25), y2: 0.5 });
  });
});

describe("usage history graph", () => {
  it("builds a sorted, clamped SVG path for weekly samples within the active window", () => {
    const start = now - 84 * hour;
    const reset = now + 84 * hour;
    const graph = usageHistoryGraph({
      ...item,
      history: [
        { at: start - hour, usedPercent: 10 },
        { at: now, usedPercent: 120 },
        { at: start + 42 * hour, usedPercent: -5 },
        { at: now + hour, usedPercent: 90 },
      ],
    }, now);
    expect(graph).toMatchObject({
      kind: "ready",
      width: 280,
      height: 100,
      gaps: "M70.0,0.0 L140.0,100.0",
      nowX: 140,
      lastDay: null,
    });
    const pastReset = usageHistoryGraph({
      ...item,
      history: [
        { at: start, usedPercent: 0 },
        { at: reset, usedPercent: 80 },
        { at: reset + hour, usedPercent: 95 },
      ],
    }, reset + 2 * hour);
    expect(pastReset).toMatchObject({
      kind: "ready",
      width: 280,
      height: 100,
      gaps: "M0.0,0.0 L280.0,80.0",
      nowX: 280,
      lastDay: null,
    });
  });

  it("reports collecting when fewer than two in-window samples exist", () => {
    expect(usageHistoryGraph({ ...item, providerId: "codex", history: [] }, now)).toEqual({
      kind: "collecting",
      message: "Collecting usage history…",
    });
    expect(usageHistoryGraph({
      ...item, providerId: "codex",
      history: [
        { at: now - 200 * hour, usedPercent: 15 },
        { at: now, usedPercent: 60 },
      ],
    }, now)).toEqual({
      kind: "collecting",
      message: "Collecting usage history…",
    });
  });

  it("reports truthful unavailable states for Tracker fallback and unknown reset times", () => {
    expect(usageHistoryGraph({ ...item, providerId: "codex", history: null }, now)).toEqual({
      kind: "unavailable",
      reason: "Usage history unavailable.",
    });
    expect(usageHistoryGraph({
      ...item,
      weekly: item.weekly ? { ...item.weekly, resetsAt: null } : null,
    }, now)).toEqual({
      kind: "unavailable",
      reason: "Usage history unavailable (reset time unknown).",
    });
  });

  it.each(["unauthenticated", "expired", "error"] as const)("hides the weekly graph for %s providers", (status) => {
    expect(usageHistoryGraph({ ...item, status }, now)).toEqual({ kind: "hidden" });
  });

  it("hides the weekly graph when a provider only reports non-weekly windows", () => {
    const session = { label: "5-hour limit", kind: null, model: null, usedPercent: 31, resetsAt: new Date(now + 5 * hour).toISOString() };
    expect(usageHistoryGraph({ ...item, weekly: null, other: [session] }, now)).toEqual({ kind: "hidden" });
  });

  it("interpolates missing Antigravity history without adding artificial samples", () => {
    expect(usageHistoryGraph(item, now)).toMatchObject({
      kind: "ready",
      width: 280,
      height: 100,
      gaps: "M70.0,25.0 L140.0,60.0",
      nowX: 140,
      lastDay: null,
    });
    for (const history of [[], [{ at: now, usedPercent: 60 }]]) {
      expect(usageHistoryGraph({ ...item, history }, now)).toMatchObject({
        kind: "ready", estimate: "M0,0 L140.0,60.0", lastDay: null,
        points: [{ at: now, x: 140, y: 60 }],
      });
    }
    expect(usageHistoryGraph(item, now)).toMatchObject({ estimate: "M0,0 L70.0,25.0" });
    expect(usageHistoryGraph({ ...item, history: [{ at: now - 84 * hour, usedPercent: 0 }] }, now))
      .toMatchObject({ kind: "ready", estimate: "" });
    expect(usageHistoryGraph({ ...item, history: [] }, now + 85 * hour).kind).toBe("collecting");
    const tracker = normalizeTrackerUsage(
      trackerUsageSchema.parse({
        fetchedAt: new Date(now).toISOString(),
        providers: [{
          id: "antigravity",
          name: "Antigravity",
          status: "ok",
          windows: [{ kind: "weekly", label: "Weekly limit", usedPercent: 60, resetsAt: new Date(now + 84 * hour).toISOString() }],
        }],
      }),
      trackerPreferencesSchema.parse({ enabledProviderIds: ["antigravity"] }),
    );
    expect(usageHistoryGraph(tracker.items[0], now)).toMatchObject({
      kind: "ready", estimate: "M0,0 L140.0,60.0",
    });
  });
});

it("uses weekly pace even near exhaustion", () => {
  const weekly = { ...item.weekly!, usedPercent: 95, resetsAt: new Date(now + 8 * hour).toISOString() };
  expect(usageRing({ ...item, weekly }, now)).toMatchObject({ tone: "healthy" });
});

it("applies custom colors independently and rejects invalid CSS", () => {
  expect(paceColors({ paceGreen: "#123abc", paceYellow: "url(x)", paceRed: "red" }))
    .toEqual({ ...defaults, healthy: "#123abc" });
});

it("connects frequent readings and reports a measured daily change", () => {
  const history = [
    { at: now - 24 * hour, usedPercent: 45 },
    { at: now - hour / 6, usedPercent: 59 },
    { at: now, usedPercent: 60 },
  ];
  expect(usageHistoryGraph({ ...item, history }, now)).toMatchObject({
    path: "M100.0,45.0 M139.7,59.0 L140.0,60.0",
    gaps: "M100.0,45.0 L139.7,59.0",
    lastDay: 15,
  });
});

it.each([5, 10])("keeps the displayed pace accurate just above %i points", boundary => {
  expect(paceLabels(boundary).summary).toBe(`${boundary} pts ahead of pace`);
  expect(paceLabels(boundary + 0.04)).toEqual({
    summary: `>${boundary} pts ahead of pace`,
    balance: `<−${boundary} pts`,
  });
});

describe("model-scoped Antigravity weeks from older Weekly Usage versions", () => {
  const gemini = { ...item.weekly!, label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 92.69 };
  const claude = { ...gemini, label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 0, resetsAt: null };
  const fiveHour = { ...gemini, kind: "five-hour", label: "Gemini Models: Five Hour Limit", usedPercent: 0.4 };
  function snapshot(at: number, overrides: Partial<RailUsageItem> = {}) {
    return weeklySnapshotSchema.parse({
      fetchedAt: at, error: null, hiddenProviders: [],
      providers: [{ ...item, weekly: null, scopedWeekly: [claude, gemini], other: [fiveHour], ...overrides }],
    });
  }

  it("shows 7% weekly remaining, keeps other limits and ignores unrelated history", () => {
    const [reading] = normalizeWeeklyUsage(snapshot(now)).items;
    expect(usageRing(reading, now)).toMatchObject({ window: gemini, value: "7" });
    expect(reading.scopedWeekly).toEqual([claude]);
    expect(reading.other).toEqual([fiveHour]);
    expect(reading.history).toEqual([{ at: now, usedPercent: 92.69 }]);
  });

  it("uses separate provider polls for the graph and starts over on a family switch", () => {
    const first = normalizeWeeklyUsage(snapshot(now - hour));
    const cached = normalizeWeeklyUsage(snapshot(now - hour), first);
    expect(cached.items[0].history).toHaveLength(1);
    expect(usageHistoryGraph(cached.items[0], now).kind).toBe("ready");
    const next = normalizeWeeklyUsage(snapshot(now), cached);
    expect(usageHistoryGraph(next.items[0], now).kind).toBe("ready");
    const changed = normalizeWeeklyUsage(snapshot(now + hour, { scopedWeekly: [claude] }), next);
    expect(changed.items[0].history).toEqual([{ at: now + hour, usedPercent: 0 }]);
  });

  it("uses upstream primary history as-is and leaves other providers alone", () => {
    expect(normalizeWeeklyUsage(snapshot(now, { weekly: gemini })).items[0].history).toEqual(item.history);
    expect(normalizeWeeklyUsage(snapshot(now, { providerId: "claude-code" })).items[0].weekly).toBeNull();
  });
});

describe("firstAvailablePlugin", () => {
  const lookup = async (failures: Record<string, unknown>, signal = new AbortController().signal) => {
    const tried: string[] = [];
    const result = firstAvailablePlugin(TRACKERS, async (id) => {
      tried.push(id);
      if (id in failures) throw failures[id];
      return id;
    }, signal);
    return { tried, result: await result.catch((error: unknown) => ({ error })) };
  };
  const missing = { code: "plugin_not_found" };

  it("prefers Usage Tracker Plus", async () => {
    expect(await lookup({})).toEqual({ tried: ["usage-tracker-plus"], result: "usage-tracker-plus" });
  });

  it("falls back to Usage Tracker when Plus is missing or stopped", async () => {
    for (const code of ["plugin_not_found", "plugin_not_running"]) {
      expect((await lookup({ "usage-tracker-plus": { code } })).result).toBe("usage-tracker");
    }
  });

  it("returns null when neither is available", async () => {
    expect((await lookup({ "usage-tracker-plus": missing, "usage-tracker": missing })).result).toBeNull();
  });

  it("does not hide a real failure or continue after an abort", async () => {
    const error = new Error("handler failed");
    expect(await lookup({ "usage-tracker-plus": error })).toEqual({ tried: ["usage-tracker-plus"], result: { error } });
    expect(await lookup({ "usage-tracker-plus": missing }, AbortSignal.abort())).toEqual({ tried: ["usage-tracker-plus"], result: { error: missing } });
  });
});
