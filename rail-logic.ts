// Pure logic shared by the content script and its tests. No DOM access here.

export type Side = "left" | "right";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowLayout {
  edge: "none" | "leading" | "trailing";
  behavior: "automatic" | "disabled";
  occlusions: Rect[];
  /**
   * Where a top bar can sit beside the status bar (UIKit's top bar layout
   * guide), when the app reports it. Its right edge is where the free space
   * beside the time ends.
   */
  topBar?: Rect | null;
}

/**
 * Room left for the time and status icons beside a reported occlusion. The
 * occlusion only covers the camera cut-out; the time and icons are drawn to
 * its left. Used only when the app does not report `topBar`.
 */
export const STATUS_GLYPH_ALLOWANCE = 160;

/**
 * The x where the status bar's content starts in the top row (the time and
 * icons on the right), or null when nothing in the band says so. Prefers the
 * app's top bar guide; otherwise the leftmost occlusion in the band's right
 * half minus an allowance for the time and icons.
 */
export function statusStartX(input: {
  layout: WindowLayout | null;
  bandHeight: number;
  viewportWidth: number;
}): number | null {
  const topBar = input.layout?.topBar;
  if (topBar && topBar.width > 0) {
    const end = topBar.x + topBar.width;
    return end < input.viewportWidth - 1 ? end : null;
  }
  const inBand = (input.layout?.occlusions ?? []).filter(
    (r) =>
      r.y < input.bandHeight &&
      r.y + r.height > 0 &&
      r.x + r.width / 2 > input.viewportWidth / 2,
  );
  if (inBand.length === 0) return null;
  const leftmost = inBand.reduce((a, b) => (b.x < a.x ? b : a));
  // A status-pill occlusion (measured 144-200pt wide, wider with Live
  // Activities) already includes the time. A camera-sized one doesn't: the
  // time and icons sit to its left, so leave room for them.
  return leftmost.width >= CAMERA_ONLY_MAX_WIDTH
    ? leftmost.x
    : leftmost.x - STATUS_GLYPH_ALLOWANCE;
}

export function topBandStatusOcclusions(input: {
  layout: WindowLayout | null;
  bandHeight: number;
  viewportWidth: number;
}): Rect[] {
  return (input.layout?.occlusions ?? []).filter(
    (r) =>
      r.y < input.bandHeight &&
      r.y + r.height > 0 &&
      r.x + r.width / 2 > input.viewportWidth / 2,
  );
}

export function statusRegionStart(input: {
  layout: WindowLayout | null;
  bandHeight: number;
  viewportWidth: number;
}): number | null {
  const guide = statusStartX(input);
  const leftmost = topBandStatusOcclusions(input).reduce<number | null>(
    (min, rect) => (min === null || rect.x < min ? rect.x : min),
    null,
  );
  if (guide === null) return leftmost;
  if (leftmost === null) return guide;
  return Math.min(guide, leftmost);
}

/** Occlusions narrower than this are a camera cut-out, not the status pill. */
export const CAMERA_ONLY_MAX_WIDTH = 100;

/** The capability a bb app advertises when it can expand the rail natively. */
export const RAIL_EXPANSION_CAPABILITY = "rail-expansion";
/** The native request that turns the vertical bar off (expanded) or back on. */
export const SET_RAIL_EXPANDED = "set-rail-expanded";

export interface RailNative {
  capabilities?: unknown;
  railExpansion?: unknown;
  request?: (kind: string, payload: unknown) => Promise<unknown>;
}

/** True when the shell can expand the rail natively. */
export function supportsNativeRailExpansion(
  native: RailNative | null,
): native is RailNative & {
  request: (kind: string, payload: unknown) => Promise<unknown>;
} {
  return (
    native !== null &&
    typeof native.request === "function" &&
    (native.railExpansion === true ||
      (Array.isArray(native.capabilities) &&
        native.capabilities.includes(RAIL_EXPANSION_CAPABILITY)))
  );
}

/**
 * Serialises `set-rail-expanded` requests. Only one request is in flight at a
 * time. Calls made meanwhile collapse to the latest wanted state, so rapid
 * taps end at whatever the user asked for last. A request is skipped when the
 * native side already holds that state.
 */
export class NativeRailController {
  private wanted: boolean | null = null;
  private applied: boolean | null;
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;
  /** Whether this controller ever asked native to expand. */
  private expandedByUs = false;

  constructor(
    private readonly native: {
      request: (kind: string, payload: unknown) => Promise<unknown>;
    },
    /** What the native side currently holds, if known (e.g. from the window layout). */
    initial: boolean | null = null,
    private readonly onError: (error: unknown) => void = () => {},
  ) {
    this.applied = initial;
  }

  /** The state the last successful request left native in, or null if unknown. */
  get nativeExpanded(): boolean | null {
    return this.applied;
  }

  /** Records a state the native side reported on its own (e.g. a layout event). */
  observe(expanded: boolean): void {
    this.applied = expanded;
  }

  /** Asks native for `expanded`. Resolves once the queue has caught up. */
  set(expanded: boolean): Promise<void> {
    if (this.disposed) return this.chain;
    this.wanted = expanded;
    if (expanded) this.expandedByUs = true;
    this.chain = this.chain.then(() => this.flush());
    return this.chain;
  }

  /**
   * Queues a final restore and stops accepting new states. Restores when
   * native is (or may be) expanded: it is known expanded, an expansion is
   * still wanted (queued or in flight, so `applied` may not show it yet), or
   * this plugin expanded it and the state is unknown. The restore runs after
   * any in-flight request, so native never stays expanded.
   */
  dispose(): Promise<void> {
    if (this.disposed) return this.chain;
    const restore =
      this.applied === true ||
      this.wanted === true ||
      (this.expandedByUs && this.applied === null);
    this.disposed = true;
    if (!restore) return this.chain;
    this.wanted = false;
    this.chain = this.chain.then(() => this.flush());
    return this.chain;
  }

  private async flush(): Promise<void> {
    const target = this.wanted;
    if (target === null || target === this.applied) return;
    try {
      await this.native.request(SET_RAIL_EXPANDED, { expanded: target });
      this.applied = target;
    } catch (error) {
      // Leave the state unknown so the next call retries.
      this.applied = null;
      this.onError(error);
    }
  }
}

/**
 * The rail side to use. Native expansion removes the rail's inset, so inset
 * detection finds nothing. While the app reports the vertical bar disabled,
 * keep the last known side so the plugin can still offer Restore.
 */
export function resolveRailSide(input: {
  detected: Side | null;
  layout: WindowLayout | null;
  nativeSupported: boolean;
  lastKnown: Side | null;
  unfolded: boolean;
  expansionWanted: boolean;
}): Side | null {
  if (input.detected !== null) return input.detected;
  if (input.nativeSupported && input.layout?.behavior === "disabled") {
    return input.lastKnown ?? "right";
  }
  if (
    input.nativeSupported &&
    input.layout?.behavior === "automatic" &&
    input.layout.edge === "none" &&
    input.unfolded &&
    input.expansionWanted
  ) {
    return input.lastKnown;
  }
  return null;
}

/**
 * Where to put the Restore button once native expansion has moved the status
 * bar to the top. When the top safe-area band is tall enough (the folded
 * cover screen: about 82pt), the button sits inside it, vertically centred,
 * right next to the status pill that holds the time (falling back to
 * whichever end is clear of it). When the band is
 * too thin (e.g. the unfolded inner screen), it would land on bb's header
 * controls, so it goes just below the header row at the right end instead,
 * again avoiding any reported occlusion.
 */
export function placeRestoreInTopBand(input: {
  insetTop: number;
  viewportWidth: number;
  occlusions: Rect[];
  size: number;
  margin?: number;
  /** Height of bb's header row below the top inset (`--bb-app-chrome-row-height`). */
  chromeRowHeight?: number;
  /** Where the time and status icons start (see `statusStartX`); null if unknown. */
  statusStart?: number | null;
}): { left: number; top: number; placement: "band" | "below-header" } {
  const margin = input.margin ?? 12;
  const pad = 4;
  const fitsBand = input.insetTop >= input.size + 2 * pad;
  const top = fitsBand
    ? Math.round((input.insetTop - input.size) / 2)
    : Math.round(input.insetTop + (input.chromeRowHeight ?? 48) + 8);
  const overlaps = (left: number) =>
    input.occlusions.some(
      (r) =>
        r.x < left + input.size &&
        r.x + r.width > left &&
        r.y < top + input.size &&
        r.y + r.height > top,
    );
  const leftEnd = margin;
  const rightEnd = input.viewportWidth - input.size - margin;
  if (fitsBand && input.statusStart != null) {
    // Right next to the time: just left of where the status content starts.
    const beside = input.statusStart - 8 - input.size;
    if (beside >= margin && !overlaps(beside)) {
      return { left: Math.round(beside), top, placement: "band" };
    }
  }
  // Otherwise: in the band, the left end (clear of a top-right status bar);
  // below the header, the right end, away from bb's sidebar control.
  const [first, second] = fitsBand ? [leftEnd, rightEnd] : [rightEnd, leftEnd];
  const left = !overlaps(first) ? first : !overlaps(second) ? second : first;
  return { left: Math.round(left), top, placement: fitsBand ? "band" : "below-header" };
}

/** The navigator fields that tell an iOS WebKit page apart (iPadOS reports MacIntel with touch). */
export interface BrowserPlatform {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}

export function isIOSWebKit({ userAgent, platform, maxTouchPoints }: BrowserPlatform): boolean {
  const isAppleWebKit = /\bAppleWebKit\//u.test(userAgent);
  const isIOSDevice =
    /\b(?:iPad|iPhone|iPod)\b/u.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
  return isAppleWebKit && isIOSDevice;
}

/**
 * The viewport content with `maximum-scale=1` added, or null when it already
 * sets a maximum scale. iOS zooms the page in when a field under 16px gets
 * focus; bb only sizes fields to 16px below 768pt, so an unfolded Duo zooms
 * on every focus and the composer then stays behind the keyboard. A maximum
 * scale of 1 stops that zoom. Stopgap until get-bb/bb#7511 ships.
 */
export function viewportWithoutFocusZoom(content: string): string | null {
  if (/\bmaximum-scale\s*=/u.test(content)) return null;
  return content.trim() ? `${content}, maximum-scale=1` : "maximum-scale=1";
}

/**
 * True on the unfolded Duo's inner screen, from the window width. The
 * keyboard changes the window's height, never its width, so it can't flip
 * this. In the bb WebView, `screen` doesn't reliably report the unfolded
 * size, so it isn't used. Folded cover: 466pt wide; unfolded: 951 (wide) or
 * 669 (tall).
 */
export function isUnfoldedWindow(
  window: { innerWidth: number },
  layout?: WindowLayout | null,
): boolean {
  // The app's top bar guide is also keyboard-proof: ~791pt wide unfolded,
  // ~264pt folded (measured).
  const guide = layout?.topBar?.width ?? 0;
  return window.innerWidth >= UNFOLDED_MIN_WIDTH || guide >= UNFOLDED_MIN_GUIDE_WIDTH;
}

export const UNFOLDED_MIN_GUIDE_WIDTH = 450;

export const UNFOLDED_MIN_WIDTH = 600;

/**
 * Geometry for the unfolded top row: bb's thread header moves up into the
 * status bar's row, stopping short of the status pill, with Restore placed
 * right next to the time in the same row.
 */
export function computeTopRow(input: {
  /** The top safe-area inset: the status band. */
  insetTop: number;
  /** bb's header row height. */
  chromeRowHeight: number;
  viewportWidth: number;
  /** Where the time and status icons start (see `statusStartX`); null if unknown. */
  statusStart: number | null;
  /** Restore button size in this row. */
  size: number;
  gap?: number;
  margin?: number;
  /** Where Restore sits when it lives in the left rail instead of this row. */
  railToggle?: { left: number; top: number } | null;
}): { rowHeight: number; reserveRight: number; toggle: { left: number; top: number } } {
  const gap = input.gap ?? 8;
  const margin = input.margin ?? 12;
  const rowHeight = Math.round(Math.max(input.insetTop, input.chromeRowHeight));
  const statusStart = input.statusStart ?? input.viewportWidth - margin + gap;
  if (input.railToggle) {
    // Restore is in the rail: the row only keeps clear of the time.
    return {
      rowHeight,
      reserveRight: Math.max(0, Math.round(input.viewportWidth - statusStart + gap)),
      toggle: input.railToggle,
    };
  }
  const toggleLeft = Math.round(statusStart - gap - input.size);
  return {
    rowHeight,
    reserveRight: Math.max(0, Math.round(input.viewportWidth - toggleLeft + gap)),
    toggle: { left: toggleLeft, top: Math.round((rowHeight - input.size) / 2) },
  };
}

/** The narrowest the thread title may get in the top row before it is not worth it. */
export const TOP_ROW_MIN_TITLE = 120;

/**
 * Whether bb's header fits in the top row beside the time: the title (at
 * least TOP_ROW_MIN_TITLE) plus its fixed-width controls must fit between
 * the row's left edge and Restore. When they don't (a narrow window or an
 * open sidebar), the plugin keeps bb's normal header below the status band.
 */
export function headerFitsTopRow(input: {
  rowLeft: number;
  controlsWidth: number;
  toggleLeft: number;
  gap?: number;
}): boolean {
  const available = input.toggleLeft - (input.gap ?? 8) - input.rowLeft;
  return available >= input.controlsWidth + TOP_ROW_MIN_TITLE;
}

/**
 * Restore's spot in the left side rail on the unfolded screen: centred over
 * bb's sidebar toggle (the rail's own control), vertically centred in the
 * status band above it. Null when the band is too thin to hold the button
 * or the rail's anchor isn't on screen.
 */
export function placeInLeftRail(input: {
  insetTop: number;
  /** bb's sidebar toggle in the rail. */
  anchor: Rect | null;
  size: number;
  pad?: number;
}): { left: number; top: number } | null {
  const pad = input.pad ?? 4;
  if (!input.anchor || input.anchor.width <= 0) return null;
  if (input.insetTop < input.size + 2 * pad) return null;
  const centre = input.anchor.x + input.anchor.width / 2;
  return {
    left: Math.max(pad, Math.round(centre - input.size / 2)),
    top: Math.round((input.insetTop - input.size) / 2),
  };
}

/**
 * How much of bb's header goes into the unfolded status row:
 * - "full": the title, its menu and every control fit before the time;
 * - "split": only the title (at least TOP_ROW_MIN_TITLE) and its "…" menu
 *   fit, so those go up and bb's other controls stay on a line below the band;
 * - null: not even the title and its menu fit; bb's normal header stays.
 */
export function chooseTopRowMode(input: {
  rowLeft: number;
  /** Where the row must end: just before the time (or Restore, if it's in the row). */
  rowEnd: number;
  /** Width of bb's secondary controls group. */
  controlsWidth: number;
  /** Width of the title's "…" Thread actions button. */
  menuWidth: number;
  gap?: number;
}): "full" | "split" | null {
  const gap = input.gap ?? 8;
  const available = input.rowEnd - input.rowLeft;
  if (available >= input.controlsWidth + TOP_ROW_MIN_TITLE + gap) return "full";
  if (available >= input.menuWidth + TOP_ROW_MIN_TITLE + gap) return "split";
  return null;
}


/**
 * Bottom of the status region at the top right (the pill with the time and
 * icons): the lowest right-half occlusion in the band, or the band itself.
 */
export function statusBottom(input: {
  occlusions: Rect[];
  viewportWidth: number;
  bandHeight: number;
}): number {
  const right = input.occlusions.filter(
    (r) => r.y < input.bandHeight && r.x + r.width / 2 > input.viewportWidth / 2,
  );
  return Math.ceil(
    right.length ? Math.max(...right.map((r) => r.y + r.height)) : input.bandHeight,
  );
}

/** True when a box reaches horizontally into the status region (starting at `statusStart`). */
export function reachesStatus(box: { left: number; right: number }, statusStart: number, gap = 8): boolean {
  return box.right > statusStart - gap;
}

export interface TopRowHeaderMeasure {
  left: number;
  right: number;
  top: number;
  rowLeft: number;
  controlsWidth: number;
  menuWidth: number;
}

export interface PlannedTopRowHeader {
  mode: "full" | "split" | "clear";
  reserveRight: number;
  titleWidth: number;
}

export function planTopRowHeaders(input: {
  headers: TopRowHeaderMeasure[];
  statusStart: number | null;
  band: number;
  restoreInRow: boolean;
  restoreSize?: number;
  gap?: number;
  headerPad?: number;
  viewportWidth: number;
}): { active: boolean; headers: PlannedTopRowHeader[] } {
  const gap = input.gap ?? 8;
  const headerPad = input.headerPad ?? 16;
  const restoreSize = input.restoreSize ?? 36;
  const statusStart = input.statusStart ?? input.viewportWidth;
  const topBand = input.headers.filter((header) => header.top < input.band);
  const restoreLeft = statusStart - gap - restoreSize;
  let blocked = false;
  const headers = topBand.map((header) => {
    if (!reachesStatus(header, statusStart, gap)) {
      return { mode: "clear" as const, reserveRight: 0, titleWidth: 0 };
    }
    let rowEnd = Math.min(statusStart - gap, header.right - headerPad);
    if (input.restoreInRow) rowEnd = Math.min(rowEnd, restoreLeft);
    const mode = chooseTopRowMode({
      rowLeft: header.rowLeft,
      rowEnd,
      controlsWidth: header.controlsWidth,
      menuWidth: header.menuWidth,
      gap,
    });
    if (mode === null) {
      blocked = true;
      return { mode: "clear" as const, reserveRight: 0, titleWidth: 0 };
    }
    return {
      mode,
      reserveRight: Math.max(headerPad, Math.round(header.right - rowEnd)),
      titleWidth: Math.max(0, Math.floor(rowEnd - header.rowLeft)),
    };
  });
  return {
    active: !blocked && headers.length > 0,
    headers,
  };
}

export interface ViewportBox {
  top: number;
  right: number;
  width: number;
  height: number;
}

export interface StatusRegion {
  statusStart: number;
  bandBottom: number;
  occlusions: Rect[];
  gap?: number;
}

export function intersectsStatusRegion(
  box: { left: number; right: number; top: number; bottom: number },
  region: StatusRegion,
): boolean {
  if (box.right <= box.left || box.bottom <= box.top) return false;
  const gap = region.gap ?? 8;
  if (box.right > region.statusStart - gap && box.top < region.bandBottom && box.bottom > 0) return true;
  for (const rect of region.occlusions) {
    if (
      box.right > rect.x - gap &&
      box.left < rect.x + rect.width &&
      box.top < rect.y + rect.height &&
      box.bottom > rect.y
    ) {
      return true;
    }
  }
  return false;
}

function statusClearanceTop(
  box: { left: number; right: number; top: number; bottom: number },
  region: StatusRegion,
): number {
  const gap = region.gap ?? 8;
  let top = box.right > region.statusStart - gap ? region.bandBottom : 0;
  for (const rect of region.occlusions) {
    if (box.right > rect.x - gap && box.left < rect.x + rect.width) {
      top = Math.max(top, rect.y + rect.height);
    }
  }
  return top;
}

export function planPanelToggle(input: {
  active: boolean;
  visible: boolean;
  toggle: ViewportBox;
  statusStart: number;
  bandBottom: number;
  occlusions?: Rect[];
  gap?: number;
  spacer: ViewportBox | null;
  offsetParent: { top: number; right: number };
}): { top: number; right: number } | null {
  if (!input.active || !input.visible || input.toggle.width <= 0 || input.toggle.height <= 0) return null;
  const region: StatusRegion = {
    statusStart: input.statusStart,
    bandBottom: input.bandBottom,
    occlusions: input.occlusions ?? [],
    gap: input.gap,
  };
  const toggleBox = {
    left: input.toggle.right - input.toggle.width,
    right: input.toggle.right,
    top: input.toggle.top,
    bottom: input.toggle.top + input.toggle.height,
  };
  if (!intersectsStatusRegion(toggleBox, region)) return null;
  const below = {
    top: Math.round(statusClearanceTop(toggleBox, region) - input.offsetParent.top),
    right: Math.round(input.offsetParent.right - input.toggle.right),
  };
  const spacer = input.spacer;
  if (!spacer || spacer.width <= 0 || spacer.height <= 0) return below;
  const spacerBox = {
    left: spacer.right - spacer.width,
    right: spacer.right,
    top: spacer.top,
    bottom: spacer.top + spacer.height,
  };
  if (spacerBox.bottom <= 0 || intersectsStatusRegion(spacerBox, region)) return below;
  return {
    top: Math.round(spacer.top - input.offsetParent.top),
    right: Math.round(input.offsetParent.right - spacer.right),
  };
}


/**
 * One step of the keyboard freeze. The baseline is the window size before
 * typing: it is reset whenever no field has focus or the width changes, and
 * kept (only ever grown) while a field has focus at the same width. The
 * button freezes from the first same-width shrink with a field focused, so a
 * keyboard that animates in small steps can't drag it along.
 */
export function stepKeyboardFreeze(input: {
  baseline: { width: number; height: number } | null;
  now: { width: number; height: number };
  editableFocused: boolean;
}): { baseline: { width: number; height: number }; frozen: boolean } {
  const { baseline, now } = input;
  const sameWidth = baseline !== null && Math.abs(now.width - baseline.width) <= 1;
  if (!input.editableFocused || !sameWidth || baseline === null) {
    return { baseline: now, frozen: false };
  }
  const kept = { width: baseline.width, height: Math.max(baseline.height, now.height) };
  return { baseline: kept, frozen: now.height < kept.height - 1 };
}

export interface UsageRailMetrics {
  railSide: Side;
  railWidth: number;
  controlsBottom: number;
  stackBottom?: number;
  centre: number;
  viewportWidth: number;
  viewportTop: number;
  viewportHeight: number;
  safeAreaBottom: number;
}

export function planUsageRailStack(metrics: UsageRailMetrics | null, itemCount: number) {
  if (metrics === null || metrics.railWidth < 44 || itemCount === 0) return null;
  const ringSize = Math.max(38, Math.min(50, Math.floor(metrics.railWidth - 14)));
  const width = Math.max(44, ringSize);
  const left = metrics.centre - width / 2;
  const railStart = metrics.railSide === "right" ? metrics.viewportWidth - metrics.railWidth : 0;
  if (left < railStart || left + width > railStart + metrics.railWidth) return null;
  const gap = 8;
  const top = Math.max(metrics.controlsBottom + 12, metrics.viewportTop);
  const viewportBottom = metrics.viewportTop + metrics.viewportHeight - Math.max(12, metrics.safeAreaBottom);
  const maxHeight = Math.floor(Math.min(viewportBottom, metrics.stackBottom ?? viewportBottom) - top);
  if (maxHeight < width) return null;
  return {
    left,
    top,
    width,
    ringSize,
    gap,
    maxHeight,
    scrollable: itemCount * width + (itemCount - 1) * gap > maxHeight,
  };
}
