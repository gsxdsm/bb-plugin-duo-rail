import { describe, expect, it, vi } from "vitest";
import {
  chooseTopRowMode,
  CAMERA_ONLY_MAX_WIDTH,
  computeTopRow,
  stepKeyboardFreeze,
  planPanelToggle,
  planTopRowHeaders,
  planUsageRailStack,
  type UsageRailMetrics,
  reachesStatus,
  statusBottom,
  statusRegionStart,
  intersectsStatusRegion,
  placeInLeftRail,
  headerFitsTopRow,
  TOP_ROW_MIN_TITLE,
  isIOSWebKit,
  STATUS_GLYPH_ALLOWANCE,
  statusStartX,
  isUnfoldedWindow,
  NativeRailController,
  placeRestoreInTopBand,
  RAIL_EXPANSION_CAPABILITY,
  resolveRailSide,
  SET_RAIL_EXPANDED,
  supportsNativeRailExpansion,
  viewportWithoutFocusZoom,
} from "./rail-logic";

/** A fake native bridge whose requests resolve when the test says so. */
function fakeNative() {
  const calls: Array<{ kind: string; payload: unknown }> = [];
  const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const native = {
    capabilities: ["safe-area", RAIL_EXPANSION_CAPABILITY],
    request: vi.fn((kind: string, payload: unknown) => {
      calls.push({ kind, payload });
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve, reject) => {
        pending.push({
          resolve: (v) => {
            inFlight -= 1;
            resolve(v);
          },
          reject: (e) => {
            inFlight -= 1;
            reject(e);
          },
        });
      });
    }),
  };
  return {
    native,
    calls,
    get maxInFlight() {
      return maxInFlight;
    },
    /** Resolves the oldest request with null (the shell's success value). */
    async succeed() {
      pending.shift()?.resolve(null);
      await flushMicrotasks();
    },
    async fail(error = new Error("boom")) {
      pending.shift()?.reject(error);
      await flushMicrotasks();
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("supportsNativeRailExpansion", () => {
  it("accepts the version 4 compatible rail support field only with a request bridge", () => {
    expect(supportsNativeRailExpansion({ railExpansion: true, request: async () => null })).toBe(true);
    expect(supportsNativeRailExpansion({ railExpansion: true })).toBe(false);
    expect(supportsNativeRailExpansion({ railExpansion: "true", request: async () => null })).toBe(false);
  });

  it("needs the capability and a request function", () => {
    expect(supportsNativeRailExpansion(null)).toBe(false);
    expect(supportsNativeRailExpansion({ capabilities: ["safe-area"], request: async () => null })).toBe(false);
    expect(supportsNativeRailExpansion({ capabilities: [RAIL_EXPANSION_CAPABILITY] })).toBe(false);
    expect(
      supportsNativeRailExpansion({ capabilities: [RAIL_EXPANSION_CAPABILITY], request: async () => null }),
    ).toBe(true);
  });
});

describe("NativeRailController transitions", () => {
  it("expands: sends set-rail-expanded true and records native as expanded", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    const done = c.set(true);
    await flushMicrotasks();
    expect(f.calls).toEqual([{ kind: SET_RAIL_EXPANDED, payload: { expanded: true } }]);
    await f.succeed();
    await done;
    expect(c.nativeExpanded).toBe(true);
  });

  it("restores: after expanding, sends set-rail-expanded false", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true);
    await flushMicrotasks();
    await f.succeed();
    const done = c.set(false);
    await flushMicrotasks();
    expect(f.calls.map((call) => call.payload)).toEqual([{ expanded: true }, { expanded: false }]);
    await f.succeed();
    await done;
    expect(c.nativeExpanded).toBe(false);
  });

  it("serialises: never more than one request in flight, ending at the latest state", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true);
    await flushMicrotasks(); // the expand request is now in flight
    c.set(false);
    c.set(true);
    const last = c.set(false);
    await flushMicrotasks();
    expect(f.calls).toHaveLength(1);
    await f.succeed(); // the first request (true) lands
    await flushMicrotasks();
    // The queued calls collapse to the latest wanted state: one restore.
    expect(f.calls.map((call) => call.payload)).toEqual([{ expanded: true }, { expanded: false }]);
    await f.succeed();
    await last;
    expect(f.maxInFlight).toBe(1);
    expect(c.nativeExpanded).toBe(false);
  });

  it("collapses a burst that nets out to no change into no request", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true);
    await c.set(false);
    expect(f.calls).toHaveLength(0);
  });

  it("skips a request when native already holds the state", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, true);
    await c.set(true);
    expect(f.calls).toHaveLength(0);
  });

  it("reports a failure, forgets the state and retries on the next call", async () => {
    const f = fakeNative();
    const onError = vi.fn();
    const c = new NativeRailController(f.native, false, onError);
    const first = c.set(true);
    await flushMicrotasks();
    await f.fail();
    await first;
    expect(onError).toHaveBeenCalledTimes(1);
    expect(c.nativeExpanded).toBeNull();
    const second = c.set(true);
    await flushMicrotasks();
    expect(f.calls).toHaveLength(2);
    await f.succeed();
    await second;
    expect(c.nativeExpanded).toBe(true);
  });

  it("dispose restores native when the plugin expanded it", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true);
    await flushMicrotasks();
    await f.succeed();
    const done = c.dispose();
    await flushMicrotasks();
    expect(f.calls.at(-1)?.payload).toEqual({ expanded: false });
    await f.succeed();
    await done;
    // No new requests after dispose.
    await c.set(true);
    expect(f.calls).toHaveLength(2);
  });

  it("dispose while an expansion is still in flight restores afterwards", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true);
    await flushMicrotasks(); // expand request in flight, native still reports false
    expect(c.nativeExpanded).toBe(false);
    const done = c.dispose();
    await flushMicrotasks();
    expect(f.calls.map((call) => call.payload)).toEqual([{ expanded: true }]); // nothing concurrent
    await f.succeed(); // the expansion lands
    await flushMicrotasks();
    expect(f.calls.map((call) => call.payload)).toEqual([{ expanded: true }, { expanded: false }]);
    await f.succeed();
    await done;
    expect(c.nativeExpanded).toBe(false); // not stranded expanded
    expect(f.maxInFlight).toBe(1);
  });

  it("dispose after observe(false) arrives while the expansion is in flight still restores", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true);
    await flushMicrotasks(); // expand in flight
    c.observe(false); // a stale layout event reports the bar still on
    const done = c.dispose();
    await flushMicrotasks();
    await f.succeed(); // the expansion lands
    await flushMicrotasks();
    expect(f.calls.map((call) => call.payload)).toEqual([{ expanded: true }, { expanded: false }]);
    await f.succeed();
    await done;
    expect(c.nativeExpanded).toBe(false);
  });

  it("dispose with an expansion queued but not yet sent restores without expanding", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.set(true); // queued; the flush has not run yet
    const done = c.dispose();
    await flushMicrotasks();
    // The queue collapses to the final wanted state (false == applied): no requests.
    expect(f.calls).toHaveLength(0);
    await done;
    expect(c.nativeExpanded).toBe(false);
  });

  it("dispose after a failed expansion still restores", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    const first = c.set(true);
    await flushMicrotasks();
    await f.fail(); // state now unknown
    await first;
    const done = c.dispose();
    await flushMicrotasks();
    expect(f.calls.at(-1)?.payload).toEqual({ expanded: false });
    await f.succeed();
    await done;
    expect(c.nativeExpanded).toBe(false);
  });

  it("dispose does nothing when the plugin never expanded native", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, null);
    await c.dispose();
    expect(f.calls).toHaveLength(0);
  });

  it("observe() tracks native changes so a matching request is skipped", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, false);
    c.observe(true);
    await c.set(true);
    expect(f.calls).toHaveLength(0);
  });
});

describe("resolveRailSide", () => {
  const unfoldedAutomatic = {
    edge: "none" as const,
    behavior: "automatic" as const,
    occlusions: [],
    topBar: { x: 0, y: 0, width: 791, height: 44 },
  };
  const coldLaunch = {
    detected: null,
    layout: unfoldedAutomatic,
    nativeSupported: true,
    lastKnown: "right" as const,
    unfolded: isUnfoldedWindow({ innerWidth: 951 }, unfoldedAutomatic),
    expansionWanted: true,
  };

  it.each(["left", "right"] as const)("restores the saved %s side on an expanded unfolded cold launch", (side) => {
    expect(resolveRailSide({ ...coldLaunch, lastKnown: side })).toBe(side);
  });

  it.each([
    ["a restored choice", { expansionWanted: false }],
    ["a folded window", { unfolded: false }],
    ["an unsupported shell", { nativeSupported: false }],
    ["missing native layout", { layout: null }],
    ["missing rail history", { lastKnown: null }],
    ["an automatic side bar without an inset", { layout: { ...unfoldedAutomatic, edge: "trailing" as const } }],
  ])("does not infer an unfolded rail from %s", (_name, overrides) => {
    expect(resolveRailSide({ ...coldLaunch, ...overrides })).toBeNull();
  });

  it("reapplies expansion once after recovering the cold-launch rail side", async () => {
    const side = resolveRailSide(coldLaunch);
    const f = fakeNative();
    const controller = new NativeRailController(f.native, false);
    const pending = side === null ? Promise.resolve() : controller.set(true);
    await flushMicrotasks();
    expect(f.calls).toEqual([{ kind: SET_RAIL_EXPANDED, payload: { expanded: true } }]);
    await f.succeed();
    await pending;
    const expanded = { ...unfoldedAutomatic, behavior: "disabled" as const };
    expect(resolveRailSide({ ...coldLaunch, layout: expanded })).toBe("right");
    controller.observe(true);
    await controller.set(true);
    expect(f.calls).toHaveLength(1);
  });
  const disabled = { edge: "none" as const, behavior: "disabled" as const, occlusions: [] };
  const automatic = { edge: "trailing" as const, behavior: "automatic" as const, occlusions: [] };

  it("uses the detected side when there is one", () => {
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: "left", layout: automatic, nativeSupported: true, lastKnown: "right" })).toBe("left");
  });

  it("keeps the last known side while native expansion has removed the inset", () => {
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout: disabled, nativeSupported: true, lastKnown: "left" })).toBe("left");
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout: disabled, nativeSupported: true, lastKnown: null })).toBe("right");
  });

  it("finds no rail without native support or with the bar on and no inset", () => {
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout: disabled, nativeSupported: false, lastKnown: "left" })).toBeNull();
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout: automatic, nativeSupported: true, lastKnown: "left" })).toBeNull();
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout: null, nativeSupported: true, lastKnown: "left" })).toBeNull();
  });
});

describe("placeRestoreInTopBand", () => {
  // Folded cover screen with the bar off: 466pt wide, 82pt band.
  it("with the app's top bar guide, sits just left of where the time starts", () => {
    expect(
      placeRestoreInTopBand({ insetTop: 82, viewportWidth: 466, occlusions: [], size: 36, statusStart: 300 }),
    ).toEqual({ left: 256, top: 23, placement: "band" });
  });

  it("never lands on the time: a camera-only occlusion is widened by the glyph allowance", () => {
    // The device reports just the camera cut-out; the time is drawn to its left.
    const camera = { x: 380, y: 10, width: 70, height: 40 };
    const layout = { edge: "none" as const, behavior: "disabled" as const, occlusions: [camera] };
    const statusStart = statusStartX({ layout, bandHeight: 82, viewportWidth: 466 });
    expect(statusStart).toBe(380 - STATUS_GLYPH_ALLOWANCE);
    const spot = placeRestoreInTopBand({ insetTop: 82, viewportWidth: 466, occlusions: [camera], size: 36, statusStart });
    expect(spot.left + 36).toBeLessThanOrEqual(380 - STATUS_GLYPH_ALLOWANCE - 8);
  });

  it("uses the left end when the status start is unknown", () => {
    expect(
      placeRestoreInTopBand({ insetTop: 82, viewportWidth: 466, occlusions: [], size: 36, statusStart: null }),
    ).toEqual({ left: 12, top: 23, placement: "band" });
  });

  it("uses the left end when there is no room beside the time", () => {
    expect(
      placeRestoreInTopBand({ insetTop: 82, viewportWidth: 466, occlusions: [], size: 36, statusStart: 30 }),
    ).toEqual({ left: 12, top: 23, placement: "band" });
  });
});

describe("statusStartX", () => {
  const base = { edge: "none" as const, behavior: "disabled" as const, occlusions: [] };
  it("prefers the top bar guide's right edge", () => {
    const layout = { ...base, topBar: { x: 0, y: 0, width: 300, height: 82 }, occlusions: [{ x: 380, y: 0, width: 80, height: 40 }] };
    expect(statusStartX({ layout, bandHeight: 82, viewportWidth: 466 })).toBe(300);
  });
  it("ignores a full-width top bar (no status beside it)", () => {
    const layout = { ...base, topBar: { x: 0, y: 0, width: 466, height: 44 } };
    expect(statusStartX({ layout, bandHeight: 82, viewportWidth: 466 })).toBeNull();
  });
  it("ignores occlusions on the left half and below the band", () => {
    const layout = { ...base, occlusions: [{ x: 10, y: 0, width: 40, height: 40 }, { x: 400, y: 200, width: 40, height: 40 }] };
    expect(statusStartX({ layout, bandHeight: 82, viewportWidth: 466 })).toBeNull();
  });
  it("is null without a layout", () => {
    expect(statusStartX({ layout: null, bandHeight: 82, viewportWidth: 466 })).toBeNull();
  });
});

describe("Restore stays reachable on every native-expanded layout", () => {
  it("unfolded, no edge, thin top band: goes below the header at the right end", () => {
    // Unfolded inner screen with the bar off: no rail edge, a thin top inset,
    // so the band cannot hold the button without covering bb's header row.
    expect(
      placeRestoreInTopBand({ insetTop: 24, viewportWidth: 900, occlusions: [], size: 36, chromeRowHeight: 48 }),
    ).toEqual({ left: 852, top: 80, placement: "below-header" });
  });

  it("unfolded with no top inset at all still clears the header row", () => {
    const spot = placeRestoreInTopBand({ insetTop: 0, viewportWidth: 900, occlusions: [], size: 36, chromeRowHeight: 48 });
    expect(spot.placement).toBe("below-header");
    expect(spot.top).toBeGreaterThanOrEqual(48);
  });

  it("below the header, moves left if an occlusion sits at the right end", () => {
    const blocker = { x: 800, y: 60, width: 100, height: 60 };
    expect(
      placeRestoreInTopBand({ insetTop: 24, viewportWidth: 900, occlusions: [blocker], size: 36, chromeRowHeight: 48 }),
    ).toEqual({ left: 12, top: 80, placement: "below-header" });
  });

  it("keeps a rail side after reload when only the persisted side is known", () => {
    // After a reload while expanded: no inset, bar reported disabled.
    const layout = { edge: "none" as const, behavior: "disabled" as const, occlusions: [] };
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout, nativeSupported: true, lastKnown: "left" })).toBe("left");
    // Fresh storage (e.g. first load on the unfolded screen): still offers Restore.
    expect(resolveRailSide({ unfolded: false, expansionWanted: false, detected: null, layout, nativeSupported: true, lastKnown: null })).toBe("right");
  });

  it("a controller created while native is already expanded restores on request", async () => {
    const f = fakeNative();
    const c = new NativeRailController(f.native, true);
    const done = c.set(false);
    await flushMicrotasks();
    expect(f.calls).toEqual([{ kind: SET_RAIL_EXPANDED, payload: { expanded: false } }]);
    await f.succeed();
    await done;
    expect(c.nativeExpanded).toBe(false);
  });
});

describe("focus zoom stopgap", () => {
  const IPHONE = {
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    platform: "iPhone",
    maxTouchPoints: 5,
  };
  const ANDROID = {
    userAgent:
      "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36",
    platform: "Linux armv8l",
    maxTouchPoints: 5,
  };

  it("recognizes iOS WebKit only", () => {
    expect(isIOSWebKit(IPHONE)).toBe(true);
    expect(isIOSWebKit(ANDROID)).toBe(false);
  });

  it("adds maximum-scale=1 once", () => {
    const content = "width=device-width, initial-scale=1.0, viewport-fit=cover";
    const capped = viewportWithoutFocusZoom(content);
    expect(capped).toBe(`${content}, maximum-scale=1`);
    expect(viewportWithoutFocusZoom(capped!)).toBeNull();
  });
});

describe("unfolded top row", () => {
  it("detects the unfolded screen from the window width (keyboard-proof)", () => {
    expect(isUnfoldedWindow({ innerWidth: 466 })).toBe(false); // folded cover
    expect(isUnfoldedWindow({ innerWidth: 430 })).toBe(false); // Pro Max
    expect(isUnfoldedWindow({ innerWidth: 951 })).toBe(true); // unfolded wide
    expect(isUnfoldedWindow({ innerWidth: 669 })).toBe(true); // unfolded tall
  });

  it("also accepts the app's top bar guide width as evidence", () => {
    const guide = (width: number) => ({ edge: "none" as const, behavior: "disabled" as const, occlusions: [], topBar: { x: 16, y: 26, width, height: 44 } });
    expect(isUnfoldedWindow({ innerWidth: 400 }, guide(791))).toBe(true);
    expect(isUnfoldedWindow({ innerWidth: 466 }, guide(263.7))).toBe(false); // folded
  });

  it("puts Restore just left of the time, centred in the row, and reserves both", () => {
    expect(
      computeTopRow({ insetTop: 70, chromeRowHeight: 48, viewportWidth: 1000, statusStart: 800, size: 32 }),
    ).toEqual({ rowHeight: 70, reserveRight: 248, toggle: { left: 760, top: 19 } });
  });

  it("keeps the header's own height when the band is thinner than it", () => {
    const row = computeTopRow({ insetTop: 24, chromeRowHeight: 48, viewportWidth: 1000, statusStart: 800, size: 32 });
    expect(row.rowHeight).toBe(48);
    expect(row.toggle.top).toBe(8);
  });

  it("without a known status start, still reserves room for Restore at the right end", () => {
    const row = computeTopRow({ insetTop: 70, chromeRowHeight: 48, viewportWidth: 1000, statusStart: null, size: 32 });
    expect(row.toggle.left).toBe(1000 - 12 - 32);
    expect(row.reserveRight).toBe(12 + 32 + 8);
});
});

describe("headerFitsTopRow", () => {
  it("fits when the title keeps its minimum beside bb's controls", () => {
    expect(headerFitsTopRow({ rowLeft: 65, controlsWidth: 360, toggleLeft: 700 })).toBe(true);
  });
  it("does not fit when the sidebar narrows the row", () => {
    // Sidebar open: the row starts at 336; 700 - 8 - 336 = 356 < 360 + min title.
    expect(headerFitsTopRow({ rowLeft: 336, controlsWidth: 360, toggleLeft: 700 })).toBe(false);
  });
  it("is exact at the boundary", () => {
    expect(headerFitsTopRow({ rowLeft: 0, controlsWidth: 100, toggleLeft: 100 + TOP_ROW_MIN_TITLE + 8 })).toBe(true);
    expect(headerFitsTopRow({ rowLeft: 0, controlsWidth: 100, toggleLeft: 100 + TOP_ROW_MIN_TITLE + 7 })).toBe(false);
  });
});

describe("Restore in the left side rail (unfolded)", () => {
  const trigger = { x: 0, y: 70, width: 38, height: 48 }; // bb's sidebar toggle, below the band

  it("centres over bb's sidebar toggle, in the status band above it", () => {
    expect(placeInLeftRail({ insetTop: 70, anchor: trigger, size: 32 })).toEqual({ left: 4, top: 19 });
    expect(placeInLeftRail({ insetTop: 70, anchor: { x: 6, y: 70, width: 36, height: 48 }, size: 32 })).toEqual({ left: 8, top: 19 });
  });

  it("is null when the band is too thin or the rail isn't there", () => {
    expect(placeInLeftRail({ insetTop: 30, anchor: trigger, size: 32 })).toBeNull();
    expect(placeInLeftRail({ insetTop: 70, anchor: null, size: 32 })).toBeNull();
  });

  it("with Restore in the rail, the top row only reserves the time", () => {
    const row = computeTopRow({
      insetTop: 70, chromeRowHeight: 48, viewportWidth: 1000, statusStart: 760, size: 32,
      railToggle: { left: 4, top: 19 },
    });
    expect(row).toEqual({ rowHeight: 70, reserveRight: 248, toggle: { left: 4, top: 19 } });
  });
});

describe("chooseTopRowMode", () => {
  // The user's screen: 951pt wide, sidebar open (row starts at 336), bb's
  // controls 347pt, the "…" button 28pt, the time at about 740.
  it("splits on the user's screen: title and menu up, controls below", () => {
    expect(chooseTopRowMode({ rowLeft: 336, rowEnd: 732, controlsWidth: 347, menuWidth: 28 })).toBe("split");
  });
  it("moves the whole header when everything fits (sidebar collapsed)", () => {
    expect(chooseTopRowMode({ rowLeft: 65, rowEnd: 732, controlsWidth: 347, menuWidth: 28 })).toBe("full");
  });
  it("keeps bb's normal header when even the title and menu don't fit", () => {
    expect(chooseTopRowMode({ rowLeft: 600, rowEnd: 732, controlsWidth: 347, menuWidth: 28 })).toBeNull();
  });
  it("boundaries are exact", () => {
    expect(chooseTopRowMode({ rowLeft: 0, rowEnd: 28 + TOP_ROW_MIN_TITLE + 8, controlsWidth: 999, menuWidth: 28 })).toBe("split");
    expect(chooseTopRowMode({ rowLeft: 0, rowEnd: 28 + TOP_ROW_MIN_TITLE + 7, controlsWidth: 999, menuWidth: 28 })).toBeNull();
  });
});

describe("measured iPhone Duo layouts (simulator, iOS 27.1, bar disabled)", () => {
  const disabled = (occlusions: { x: number; y: number; width: number; height: number }[], topBar: { x: number; y: number; width: number; height: number } | null) =>
    ({ edge: "none" as const, behavior: "disabled" as const, occlusions, topBar });
  const cases = [
    { name: "folded cover 466x678", w: 466, topBar: { x: 2.3, y: 26, width: 263.7, height: 44 },
      occ: [{ x: 399.7, y: 29.3, width: 37, height: 37 }, { x: 266, y: 0, width: 200, height: 82 }], time: 266 },
    { name: "unfolded wide 951x669", w: 951, topBar: { x: 16, y: 26, width: 791, height: 44 },
      occ: [{ x: 807, y: 0, width: 144, height: 82 }], time: 807 },
    { name: "unfolded tall 669x951", w: 669, topBar: { x: 16, y: 26, width: 509, height: 44 },
      occ: [{ x: 525, y: 0, width: 144, height: 82 }], time: 525 },
  ];
  for (const c of cases) {
    it(`${c.name}: the time starts at the top bar guide's end`, () => {
      expect(statusStartX({ layout: disabled(c.occ, c.topBar), bandHeight: 82, viewportWidth: c.w })).toBeCloseTo(c.time, 0);
    });
    it(`${c.name}: without the guide, the pill occlusion's left edge is used as-is`, () => {
      expect(statusStartX({ layout: disabled(c.occ, null), bandHeight: 82, viewportWidth: c.w })).toBeCloseTo(c.time, 0);
    });
  }
  it("a camera-only occlusion still leaves room for the time", () => {
    const camera = { x: 399.7, y: 29.3, width: 37, height: 37 };
    expect(camera.width).toBeLessThan(CAMERA_ONLY_MAX_WIDTH);
    expect(statusStartX({ layout: disabled([camera], null), bandHeight: 82, viewportWidth: 466 })).toBeCloseTo(399.7 - STATUS_GLYPH_ALLOWANCE, 1);
  });
  it("on the user's unfolded screen with the sidebar open, title and menu go up, controls stay below", () => {
    // Time at 807 (guide), so the row ends at 799; row starts at 336; bb's controls 367; "…" 28.
    expect(chooseTopRowMode({ rowLeft: 336, rowEnd: 799, controlsWidth: 367, menuWidth: 28 })).toBe("split");
  });
});

describe("right panel and header clearance", () => {
  it("measures the status region's bottom from the pill", () => {
    expect(statusBottom({ occlusions: [{ x: 807, y: 0, width: 144, height: 82 }], viewportWidth: 951, bandHeight: 82 })).toBe(82);
    expect(statusBottom({ occlusions: [], viewportWidth: 951, bandHeight: 82 })).toBe(82);
  });
  it("a right panel at 636..951 reaches the status region; the chat header ending at 636 doesn't", () => {
    expect(reachesStatus({ left: 636, right: 951 }, 807)).toBe(true);
    expect(reachesStatus({ left: 320, right: 636 }, 807)).toBe(false);
    expect(reachesStatus({ left: 320, right: 951 }, 807)).toBe(true);
  });
});

describe("stepKeyboardFreeze", () => {
  const run = (steps: Array<{ w: number; h: number; focused: boolean }>) => {
    let baseline: { width: number; height: number } | null = null;
    return steps.map((s) => {
      const r = stepKeyboardFreeze({ baseline, now: { width: s.w, height: s.h }, editableFocused: s.focused });
      baseline = r.baseline;
      return r.frozen;
    });
  };
  it("freezes from the first small shrink of an animating keyboard (669→620→570→520→350)", () => {
    expect(run([
      { w: 951, h: 669, focused: false },
      { w: 951, h: 669, focused: true },
      { w: 951, h: 620, focused: true },
      { w: 951, h: 570, focused: true },
      { w: 951, h: 520, focused: true },
      { w: 951, h: 350, focused: true },
    ])).toEqual([false, false, true, true, true, true]);
  });
  it("unfreezes when the keyboard closes (focus leaves)", () => {
    expect(run([
      { w: 951, h: 669, focused: true },
      { w: 951, h: 400, focused: true },
      { w: 951, h: 669, focused: false },
    ]).at(-1)).toBe(false);
  });
  it("a width change (rotation, fold) re-anchors even while typing", () => {
    expect(run([
      { w: 951, h: 669, focused: true },
      { w: 951, h: 400, focused: true },
      { w: 669, h: 600, focused: true },
      { w: 669, h: 580, focused: true },
    ])).toEqual([false, true, false, true]);
  });
  it("unfreezes when the keyboard closes while the field keeps focus", () => {
    expect(run([
      { w: 951, h: 669, focused: true },
      { w: 951, h: 620, focused: true },
      { w: 951, h: 400, focused: true },
      { w: 951, h: 669, focused: true },
    ])).toEqual([false, true, true, false]);
  });

  it("focus without a shrink doesn't freeze", () => {
    expect(run([{ w: 951, h: 669, focused: false }, { w: 951, h: 669, focused: true }])).toEqual([false, false]);
  });
});

describe("planTopRowHeaders", () => {
  const guide = {
    edge: "none" as const,
    behavior: "disabled" as const,
    occlusions: [{ x: 807, y: 0, width: 144, height: 82 }],
    topBar: { x: 16, y: 26, width: 791, height: 44 },
  };
  const pill = {
    edge: "none" as const,
    behavior: "disabled" as const,
    occlusions: [{ x: 749, y: 0, width: 180, height: 54 }],
    topBar: null,
  };
  const header = (
    left: number,
    right: number,
    top: number,
    rowLeft = left + 16,
    controlsWidth = 180,
    menuWidth = 28,
  ) => ({ left, right, top, rowLeft, controlsWidth, menuWidth });

  it("keeps the left pane clear and reserves the right pane on the measured top bar", () => {
    const statusStart = statusStartX({ layout: guide, bandHeight: 82, viewportWidth: 951 }) ?? 0;
    const plan = planTopRowHeaders({
      headers: [header(49, 499, 0, 65), header(500, 951, 0, 516)],
      statusStart,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers[0]).toEqual({ mode: "clear", reserveRight: 0, titleWidth: 0 });
    expect(["full", "split"]).toContain(plan.headers[1]?.mode);
    expect(plan.headers[1]?.reserveRight).toBeGreaterThanOrEqual(951 - (statusStart - 8));
  });

  it("uses a Live Activity pill the same way when the top bar guide is absent", () => {
    const statusStart = statusStartX({ layout: pill, bandHeight: 82, viewportWidth: 951 }) ?? 0;
    const plan = planTopRowHeaders({
      headers: [header(49, 499, 0, 65), header(500, 951, 0, 516)],
      statusStart,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(statusStart).toBe(749);
    expect(plan.active).toBe(true);
    expect(plan.headers[0]?.mode).toBe("clear");
    expect(["full", "split"]).toContain(plan.headers[1]?.mode);
    expect(plan.headers[1]?.reserveRight).toBeGreaterThanOrEqual(951 - (statusStart - 8));
  });

  it("plans three top-row panes from geometry alone", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 300, 0), header(300, 600, 0), header(600, 951, 0, 616)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers.map((item) => item.mode)).toEqual(["clear", "clear", "split"]);
    expect(plan.headers[2]?.reserveRight).toBeGreaterThanOrEqual(951 - (807 - 8));
  });

  it("follows header geometry when the reaching pane is listed first", () => {
    const plan = planTopRowHeaders({
      headers: [header(600, 951, 0, 616), header(49, 300, 0)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.headers.map((item) => item.mode)).toEqual(["split", "clear"]);
  });

  it("drops the whole page when a reaching header cannot split", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 400, 0), header(760, 951, 0, 790, 400, 80)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(false);
  });

  it("ignores a header below the status band", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 951, 0, 65), header(49, 951, 400, 65)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.headers).toHaveLength(1);
    expect(plan.headers[0]?.mode).toBe("full");
    expect(plan.active).toBe(true);
  });

  it("reserves a maximized pane that covers the clock", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 951, 0, 65)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers[0]?.mode).toBe("full");
    expect(plan.headers[0]?.reserveRight).toBeGreaterThanOrEqual(951 - (807 - 8));
  });

  it("reserves Restore only on a header that reaches the time", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 499, 0, 65), header(500, 951, 0, 516)],
      statusStart: 807,
      band: 82,
      restoreInRow: true,
      restoreSize: 36,
      viewportWidth: 951,
    });
    expect(plan.headers[0]).toEqual({ mode: "clear", reserveRight: 0, titleWidth: 0 });
    expect(plan.headers[1]?.reserveRight).toBe(951 - (807 - 8 - 36));
  });

  it("treats an unknown status start as the viewport's right edge", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 951, 0, 65)],
      statusStart: null,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers[0]?.mode).toBe("full");
  });

  it("keeps the top row when every header is already clear of the time", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 400, 0), header(400, 700, 0)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers).toEqual([
      { mode: "clear", reserveRight: 0, titleWidth: 0 },
      { mode: "clear", reserveRight: 0, titleWidth: 0 },
    ]);
  });

  it("keeps the top row for a single pane beside a right-hand panel", () => {
    const plan = planTopRowHeaders({
      headers: [header(49, 551, 0, 65)],
      statusStart: 807,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers).toEqual([{ mode: "clear", reserveRight: 0, titleWidth: 0 }]);
  });

  it("reserves the right pane against a pill that starts left of the top bar", () => {
    const layout = {
      edge: "none" as const,
      behavior: "disabled" as const,
      occlusions: [{ x: 749, y: 0, width: 180, height: 54 }],
      topBar: { x: 16, y: 0, width: 791, height: 54 },
    };
    const measured = statusStartX({ layout, bandHeight: 82, viewportWidth: 951 });
    const statusStart = statusRegionStart({ layout, bandHeight: 82, viewportWidth: 951 });
    expect(measured).toBe(807);
    expect(statusStart).toBe(749);
    const plan = planTopRowHeaders({
      headers: [header(49, 499, 0, 65), header(500, 951, 0, 516)],
      statusStart,
      band: 82,
      restoreInRow: false,
      viewportWidth: 951,
    });
    expect(plan.active).toBe(true);
    expect(plan.headers[0]).toEqual({ mode: "clear", reserveRight: 0, titleWidth: 0 });
    expect(["full", "split"]).toContain(plan.headers[1]?.mode);
    expect(plan.headers[1]?.reserveRight).toBeGreaterThanOrEqual(951 - (749 - 8));
    const region = {
      statusStart: measured ?? 0,
      bandBottom: 82,
      occlusions: layout.occlusions,
    };
    expect(intersectsStatusRegion({ left: 739, right: 767, top: 9.5, bottom: 37.5 }, region)).toBe(true);
    expect(intersectsStatusRegion({ left: 771, right: 799, top: 10, bottom: 38 }, region)).toBe(true);
    expect(intersectsStatusRegion({ left: 707, right: 735, top: 9.5, bottom: 37.5 }, region)).toBe(false);
    const rowEnd = 951 - (plan.headers[1]?.reserveRight ?? 0);
    expect(rowEnd).toBeLessThanOrEqual(741);
    expect(intersectsStatusRegion({ left: rowEnd - 28, right: rowEnd, top: 10, bottom: 38 }, region)).toBe(false);
  });
});

describe("planPanelToggle", () => {
  const offsetParent = { top: 0, right: 951 };
  const toggle = { top: 10, right: 935, width: 28, height: 28 };

  it("aligns the toggle to a spacer that is already clear of the status region", () => {
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle,
      statusStart: 807,
      bandBottom: 82,
      spacer: { top: 90, right: 920, width: 28, height: 28 },
      offsetParent,
    })).toEqual({ top: 90, right: 31 });
  });

  it("places the toggle below the status band when no spacer is found", () => {
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle,
      statusStart: 807,
      bandBottom: 82,
      spacer: null,
      offsetParent,
    })).toEqual({ top: 82, right: 16 });
  });

  it("places the toggle below the status band when the spacer is still inside it", () => {
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle,
      statusStart: 807,
      bandBottom: 82,
      spacer: { top: 10, right: 920, width: 28, height: 28 },
      offsetParent,
    })).toEqual({ top: 82, right: 16 });
  });

  it("leaves a toggle that is already clear, hidden, or inactive where it is", () => {
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle: { top: 10, right: 700, width: 28, height: 28 },
      statusStart: 807,
      bandBottom: 82,
      spacer: null,
      offsetParent,
    })).toBeNull();
    expect(planPanelToggle({
      active: false,
      visible: true,
      toggle,
      statusStart: 807,
      bandBottom: 82,
      spacer: null,
      offsetParent,
    })).toBeNull();
    expect(planPanelToggle({
      active: true,
      visible: false,
      toggle,
      statusStart: 807,
      bandBottom: 82,
      spacer: null,
      offsetParent,
    })).toBeNull();
  });

  it("moves a toggle that sits in a pill left of the top bar off that pill", () => {
    const occlusions = [{ x: 749, y: 0, width: 180, height: 54 }];
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle: { top: 10, right: 799, width: 28, height: 28 },
      statusStart: 807,
      bandBottom: 82,
      occlusions,
      spacer: { top: 10, right: 799, width: 28, height: 28 },
      offsetParent,
    })).toEqual({ top: 54, right: 951 - 799 });
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle: { top: 10, right: 799, width: 28, height: 28 },
      statusStart: 807,
      bandBottom: 82,
      occlusions,
      spacer: { top: 10, right: 741, width: 28, height: 28 },
      offsetParent,
    })).toEqual({ top: 10, right: 951 - 741 });
  });

  it("clears the full band when a short pill does not cover the time", () => {
    const occlusions = [{ x: 749, y: 0, width: 180, height: 54 }];
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle: { top: 10, right: 928, width: 28, height: 28 },
      statusStart: 807,
      bandBottom: 82,
      occlusions,
      spacer: null,
      offsetParent,
    })).toEqual({ top: 82, right: 951 - 928 });
    expect(planPanelToggle({
      active: true,
      visible: true,
      toggle: { top: 10, right: 928, width: 28, height: 28 },
      statusStart: 807,
      bandBottom: 82,
      occlusions,
      spacer: { top: 54, right: 920, width: 28, height: 28 },
      offsetParent,
    })).toEqual({ top: 82, right: 951 - 928 });
  });
});

describe("planUsageRailStack", () => {
  const folded: UsageRailMetrics = {
    railSide: "right",
    railWidth: 68,
    controlsBottom: 334,
    centre: 417,
    viewportWidth: 457,
    viewportTop: 0,
    viewportHeight: 678,
    safeAreaBottom: 24,
  };

  it("fits five 50 pt rings between the controls and bottom safe area", () => {
    expect(planUsageRailStack(folded, 5)).toEqual({
      left: 392, top: 346, width: 50, ringSize: 50, gap: 8, maxHeight: 308, scrollable: false,
    });
  });

  it("shows rings below the restored controls on either unfolded edge", () => {
    const wide = { ...folded, viewportWidth: 951, viewportHeight: 669 };
    expect(planUsageRailStack({ ...wide, centre: 911 }, 3)?.left).toBe(886);
    expect(planUsageRailStack({ ...wide, railSide: "left", centre: 40 }, 3)?.left).toBe(15);
  });

  it("scrolls above Restore in the unfolded dock and respects the keyboard", () => {
    const dock: UsageRailMetrics = {
      ...folded, viewportWidth: 951, railSide: "left", centre: 30, railWidth: 60,
      controlsBottom: 350, stackBottom: 530,
    };
    expect(planUsageRailStack(dock, 5)).toMatchObject({
      left: 7, top: 362, maxHeight: 168, scrollable: true,
    });
    expect(planUsageRailStack({ ...dock, viewportHeight: 460 }, 5)?.maxHeight).toBe(74);
    expect(planUsageRailStack({ ...dock, stackBottom: 400 }, 1)).toBeNull();
  });

  it("scrolls for extra providers or a taller camera block", () => {
    expect(planUsageRailStack(folded, 6)?.scrollable).toBe(true);
    expect(planUsageRailStack({ ...folded, controlsBottom: 426 }, 5)?.scrollable).toBe(true);
  });

  it("uses the left rail's control axis with a 44 pt touch target at minimum width", () => {
    expect(planUsageRailStack({ ...folded, railSide: "left", railWidth: 44, centre: 22 }, 5))
      .toMatchObject({ left: 0, ringSize: 38, width: 44 });
  });

  it("hides a narrow or inactive rail and a keyboard-obscured stack", () => {
    expect(planUsageRailStack({ ...folded, railWidth: 43 }, 5)).toBeNull();
    expect(planUsageRailStack({ ...folded, viewportHeight: 419 }, 5)).toBeNull();
    expect(planUsageRailStack(null, 5)).toBeNull();
    expect(planUsageRailStack(folded, 0)).toBeNull();
  });

  it("never creates a second column when the controls are temporarily outside the rail", () => {
    expect(planUsageRailStack({ ...folded, centre: 370 }, 5)).toBeNull();
  });

  it("uses the panned visual viewport and leaves a minimum bottom margin", () => {
    expect(planUsageRailStack({ ...folded, viewportTop: 350, viewportHeight: 92, safeAreaBottom: 3 }, 5))
      .toMatchObject({ top: 350, maxHeight: 80, scrollable: true });
  });
});
