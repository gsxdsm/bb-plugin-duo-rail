import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders,
  useSdk,
  useSettings,
  type PluginBrowserBbSdk,
} from "@get-bb/plugin-sdk/app";
import { paceColors } from "./pace-colors";
import { planUsageRailStack, type UsageRailMetrics } from "./rail-logic";
import {
  clampPercent,
  formatCompactDuration,
  paceTick,
  paceLabels,
  hiddenProvidersSchema,
  normalizeTrackerUsage,
  normalizeWeeklyUsage,
  resetTime,
  ringArc,
  usageHistoryGraph,
  usagePluginUnavailable,
  trackerPreferencesSchema,
  trackerUsageSchema,
  usageRing,
  weeklyRefreshSchema,
  weeklySnapshotSchema,
  type RailUsageItem,
  type RailUsageSnapshot,
  type UsageHistoryGraph,
} from "./usage-ring-logic";

const WEEKLY = "weekly-usage";
const TRACKER = "usage-tracker";
const TRACK = ringArc(100) ?? "";
const clock = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

export const usageRailCss = `
.bb-duo-usage-ring, .bb-duo-usage-popover {
  font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}
.bb-duo-usage-stack {
  position: fixed;
  z-index: 45;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  color: var(--foreground);
}
.bb-duo-usage-ring {
  flex: none;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 1;
  border: 0;
  border-radius: 50%;
  padding: 0;
  color: inherit;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;
}
.bb-duo-usage-ring:focus-visible, .bb-duo-usage-popover button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
.bb-duo-usage-ring[aria-expanded="true"], .bb-duo-usage-ring:active {
  background: color-mix(in oklab, var(--ink) 8%, transparent);
}
.bb-duo-usage-face { position: relative; max-width: 43px; font-size: 10px; aspect-ratio: 1; }
.bb-duo-usage-face > svg { display: block; width: 100%; height: 100%; }
.bb-duo-usage-track { stroke: color-mix(in oklab, var(--ink) 22%, transparent); }
.bb-duo-usage-tick { stroke: color-mix(in oklab, var(--ink) 78%, var(--canvas)); }
.bb-duo-usage-icon, .bb-duo-usage-countdown, .bb-duo-usage-value {
  position: absolute;
  inset-inline: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  line-height: 1;
}
.bb-duo-usage-icon { top: 16%; height: 30%; font-weight: 650; }
.bb-duo-usage-icon > * { width: 31%; height: 100%; }
.bb-duo-usage-countdown {
  top: 48%;
  font-size: 8px;
  font-weight: 600;
  color: var(--muted-foreground);
  white-space: nowrap;
}
.bb-duo-usage-value {
  bottom: -4%;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.bb-duo-usage-popover {
  position: fixed;
  z-index: 46;
  overflow-y: auto;
  overscroll-behavior: contain;
  container: duo-usage / inline-size;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 16px;
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: 0 6px 24px color-mix(in oklab, var(--ink) 17%, transparent);
  font-size: 12px;
  line-height: 1.4;
}
.bb-duo-usage-popover h2 { font-size: 14px; display: flex; align-items: center; gap: 8px; margin: 0; font-weight: 650; }
.bb-duo-usage-popover h2 > [aria-hidden] { width: 1em; height: 1em; }
.bb-duo-usage-popover p { margin: 6px 0; overflow-wrap: anywhere; }
.bb-duo-usage-headline { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; font-size: 14px; font-weight: 600; }
.bb-duo-usage-headline strong { font-size: 18px; }
.bb-duo-usage-headline small { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--muted-foreground); }
.bb-duo-usage-meter-row { display: flex; align-items: center; gap: 5px; color: var(--muted-foreground); }
.bb-duo-usage-meter { flex: 1; color: var(--popover-foreground); position: relative; height: 6px; margin: 12px 0; background: color-mix(in srgb, currentColor 16%, transparent); border-radius: 6px; }
.bb-duo-usage-meter div { background: var(--pace); border-radius: inherit; height: 100%; }
.bb-duo-usage-meter i { position: absolute; top: -3px; width: 2px; height: 12px; background: currentColor; transform: translateX(-50%); }
.bb-duo-usage-popover dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(6rem, 100%), 1fr)); gap: 6px; margin: 10px 0; }
@container duo-usage (min-width: 19rem) {
  .bb-duo-usage-popover dl { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .bb-duo-usage-popover dl div:nth-child(4) { grid-column: 1 / -1; }
}
.bb-duo-usage-popover dl div { background: var(--secondary); border-radius: 10px; padding: 8px 10px; }
.bb-duo-usage-popover dt { color: var(--muted-foreground); font-size: .75rem; }
.bb-duo-usage-popover dd { margin: 0; font-size: 17px; font-weight: 650; overflow-wrap: anywhere; }
.bb-duo-usage-popover ul { margin: 8px 0; padding: 8px 0 0; border-top: 1px solid var(--border); list-style: none; }
.bb-duo-usage-popover li + li { margin-top: 4px; }
.bb-duo-usage-popover footer { display: flex; flex-wrap: wrap; gap: 8px; }
.bb-duo-usage-popover button {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--secondary);
  color: var(--secondary-foreground);
  cursor: pointer;
}
.bb-duo-usage-popover button:disabled { opacity: 0.65; cursor: default; }
.bb-duo-usage-popover [role="alert"] { color: var(--destructive-text); }
.bb-duo-usage-history {
  margin: 8px 0;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.bb-duo-usage-history-label {
  margin: 0 0 4px;
  font-size: var(--text-xs, 0.75rem);
  color: var(--muted-foreground);
}
.bb-duo-usage-history svg {
  display: block;
  width: 100%;
  height: auto;
  color: var(--muted-foreground);
  fill: currentColor;
  font-size: 8px;
}
@container duo-usage (max-width: 19rem) {
  .bb-duo-usage-history svg { font-size: 12px; }
  .bb-duo-usage-headline small { width: 100%; }
}
.bb-duo-usage-long-date { display: none; }
@container duo-usage (min-width: 26rem) {
  .bb-duo-usage-long-date { display: inline; }
  .bb-duo-usage-short-date { display: none; }
}
.bb-duo-usage-legend { display: flex; gap: 4px 10px; flex-wrap: wrap; color: var(--muted-foreground); font-size: 10px; }
.bb-duo-usage-legend i { display: inline-block; width: 14px; margin: 0 4px 3px 0; border-top: 2px solid var(--pace); }
.bb-duo-usage-popover .bb-duo-usage-history-note {
  margin: 0;
  font-size: var(--text-xs, 0.75rem);
  color: var(--muted-foreground);
}
`;

type UsageSource = {
  pluginId: typeof WEEKLY | typeof TRACKER;
  snapshot: RailUsageSnapshot;
};

async function loadUsage(plugins: PluginBrowserBbSdk["plugins"], signal: AbortSignal, previous?: RailUsageSnapshot): Promise<UsageSource | null> {
  try {
    const snapshot = await plugins.callRpc({
      pluginId: WEEKLY, method: "usage_snapshot", input: {}, outputSchema: weeklySnapshotSchema, signal,
    });
    return { pluginId: WEEKLY, snapshot: normalizeWeeklyUsage(snapshot, previous) };
  } catch (error) {
    if (signal.aborted || !usagePluginUnavailable(error)) throw error;
  }

  try {
    const [usage, preferences] = await Promise.all([
      plugins.callRpc({ pluginId: TRACKER, method: "getUsage", outputSchema: trackerUsageSchema, signal }),
      plugins.callRpc({ pluginId: TRACKER, method: "getPreferences", outputSchema: trackerPreferencesSchema, signal }),
    ]);
    return { pluginId: TRACKER, snapshot: normalizeTrackerUsage(usage, preferences) };
  } catch (error) {
    if (signal.aborted || !usagePluginUnavailable(error)) throw error;
    return null;
  }
}

function useUsage(active: boolean) {
  const sdk = useSdk();
  const [source, setSource] = useState<UsageSource | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const previousWeekly = useRef<RailUsageSnapshot | undefined>(undefined);
  const scope = useRef<{ actions: AbortController; read: AbortController | null } | null>(null);

  const read = useCallback(async () => {
    const session = scope.current;
    if (session === null || document.visibilityState !== "visible") return false;

    session.read?.abort();
    const request = new AbortController();
    session.read = request;
    setNow(Date.now());
    try {
      const next = await loadUsage(sdk.plugins, request.signal, previousWeekly.current);
      if (request.signal.aborted) return false;
      previousWeekly.current = next?.pluginId === WEEKLY ? next.snapshot : undefined;
      setNow(Date.now());
      setSource(next);
      setReadError(null);
      return next !== null;
    } catch {
      if (!request.signal.aborted) setReadError("Could not update usage. Showing the last available readings.");
      return false;
    } finally {
      request.abort();
      if (session.read === request) session.read = null;
    }
  }, [sdk]);

  useLayoutEffect(() => {
    if (!active) return;
    const session: NonNullable<typeof scope.current> = { actions: new AbortController(), read: null };
    scope.current = session;
    const refresh = () => {
      if (document.visibilityState === "visible") void read();
      else session.read?.abort();
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      scope.current = null;
      session.read?.abort();
      session.actions.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, read]);

  return {
    items: source?.snapshot.items ?? [],
    error: readError ?? source?.snapshot.error ?? null,
    canHide: source?.pluginId === WEEKLY,
    now,
    async refresh() {
      const signal = scope.current?.actions.signal;
      if (!signal || !source) return;
      if (source.pluginId === WEEKLY) {
        const { ok } = await sdk.plugins.callRpc({
          pluginId: WEEKLY, method: "usage_refresh", input: {}, outputSchema: weeklyRefreshSchema, signal,
        });
        if (!ok) throw new Error("Could not refresh usage.");
      }
      if (!signal.aborted && !await read()) throw new Error("Could not refresh usage.");
    },
    async hide(providerId: string) {
      const signal = scope.current?.actions.signal;
      if (!signal || source?.pluginId !== WEEKLY) return;
      const { hiddenProviders } = await sdk.plugins.callRpc({
        pluginId: WEEKLY, method: "providers_set_visible", input: { providerId, visible: false },
        outputSchema: hiddenProvidersSchema, signal,
      });
      if (signal.aborted) return;
      if (!hiddenProviders.includes(providerId)) throw new Error("Could not hide provider.");
      const hidden = new Set(hiddenProviders);
      setSource((previous) => previous?.pluginId !== WEEKLY ? previous : {
        ...previous,
        snapshot: { ...previous.snapshot, items: previous.snapshot.items.filter((item) => !hidden.has(item.providerId)) },
      });
      void read();
    },
  };
}

type ProviderEntry = ReturnType<typeof experimental_useProviders>["providers"][number];

function ProviderMark({ item, entry }: { item: RailUsageItem; entry: ProviderEntry | undefined }) {
  if (entry) return <ProviderIcon providerKind="agent" provider={entry} aria-hidden />;
  return <span aria-hidden>{(item.name ?? item.providerId).slice(0, 1).toUpperCase()}</span>;
}

function percent(value: number) {
  return `${Math.round(value)}%`;
}

const fullDate = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function UsageHistorySection({ graph, busy }: { graph: UsageHistoryGraph; busy: boolean }) {
  if (graph.kind === "hidden") return null;
  if (graph.kind !== "ready") return (
    <p className="bb-duo-usage-history-note" aria-busy={busy}>
      {graph.kind === "collecting" ? graph.message : graph.reason}
    </p>
  );
  const { width, height, points, nowX } = graph;
  const first = points[0];
  const last = points[points.length - 1];
  return (
    <div className="bb-duo-usage-history" aria-busy={busy}>
      <div className="bb-duo-usage-history-label">{points.length === 1 ? "Estimated since reset" : `History since ${clock.format(first.at)} · ${formatCompactDuration(last.at - first.at)}`}</div>
      <svg viewBox="-38 -19 326 143" role="img"
        aria-label={`Weekly quota remaining: ${percent(100 - last.y)} against even pace.${graph.estimate || graph.gaps ? " Dotted segments are estimates." : ""}`}>
        {[0, 50, 100].map(y => <g key={y}>
          <line y1={y} y2={y} x2={width} stroke="currentColor" opacity=".25" strokeDasharray={y === 50 ? "2 3" : undefined} />
          <text x="-5" y={y + 3} textAnchor="end">{100 - y}%</text>
        </g>)}
        <line x2={width} y2={height} stroke="currentColor" strokeDasharray="4 4" opacity=".8" />
        <line x1={nowX} x2={nowX} y2={height} stroke="currentColor" />
        <text x={Math.min(nowX, width - 12)} y="-6" textAnchor="middle">Now</text>
        <g color="var(--pace)">
          {graph.estimate && <path d={graph.estimate} fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeDasharray="0.1 4" />}
          <path d={graph.area} fill="currentColor" opacity=".11" />
          <path d={graph.path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          <path d={graph.gaps} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="0.1 4" />
          {points.map(({ x, y }, i) => {
            if (i !== 0 && i !== points.length - 1 && points.length > 36) return null;
            return <circle key={i} cx={x} cy={y} r={i === 0 ? 4 : 2.8}
              fill="currentColor" stroke="var(--popover)" strokeWidth="1.25" />;
          })}
        </g>
        {[graph.start, (graph.start + graph.reset) / 2, graph.reset].map((at, i) => (
          <text key={at} y="116" x={i * width / 2} textAnchor={i === 0 ? "start" : i === 1 ? "middle" : "end"}>
            <tspan className="bb-duo-usage-short-date">{dayLabel.format(at)}</tspan>
            <tspan className="bb-duo-usage-long-date">{fullDate.format(at)}</tspan>
          </text>
        ))}
      </svg>
      <div className="bb-duo-usage-legend">
        <span><i />Weekly left</span>
        {(graph.estimate || graph.gaps) && <span><i style={{ borderTopStyle: "dotted" }} />Interpolated</span>}
        <span><i style={{ borderTop: "1px dashed currentColor" }} />Even pace</span>
        <span><b style={{ color: "var(--pace)" }}>●</b> First reading</span>
      </div>
    </div>
  );
}

function UsageDetails({
  id, item, entry, name, metrics, top, source, dismiss, colors,
}: {
  colors: ReturnType<typeof paceColors>;
  id: string;
  item: RailUsageItem;
  entry: ProviderEntry | undefined;
  name: string;
  metrics: UsageRailMetrics;
  top: number;
  source: ReturnType<typeof useUsage>;
  dismiss: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState<"refresh" | "hide" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, [item.providerId]);

  const reading = usageRing(item, source.now);
  const labels = reading.window && reading.delta !== null ? paceLabels(reading.delta) : null;
  const graph = usageHistoryGraph(item, source.now);
  const bottom = metrics.viewportTop + metrics.viewportHeight - Math.max(12, metrics.safeAreaBottom);
  const firstTop = metrics.viewportTop + 12;
  const panelTop = Math.max(firstTop, Math.min(top, bottom - 620));
  const safeEdge = metrics.railWidth + 12;
  const secondary = [...item.scopedWeekly, ...item.other].filter((window) => window !== reading.window);
  return (
    <section
      ref={panel}
      id={id}
      role="dialog"
      aria-labelledby={`${id}-heading`}
      tabIndex={-1}
      data-bb-duo-usage-popover=""
      className="bb-duo-usage-popover"
      style={{
        ...{ "--pace": reading.tone ? colors[reading.tone] : "currentColor" },
        [metrics.railSide]: safeEdge,
        top: panelTop,
        maxHeight: bottom - panelTop,
        width: `min(30rem, ${metrics.viewportWidth - safeEdge - 12}px)`,
      }}
    >
      <h2 id={`${id}-heading`}><ProviderMark item={item} entry={entry} />{name} usage</h2>
      {item.planLabel && <p>{item.planLabel}</p>}
      {reading.window ? (
        <>
          <p className="bb-duo-usage-history-label">{reading.window.label} · {100 - Math.round(reading.remaining)}% used</p>
          <div className="bb-duo-usage-headline">
            <strong>{reading.value}% left</strong>
            {item.weekly && <span style={{ color: "var(--pace)" }}>{reading.pace.toLowerCase()}</span>}
            <small>{reading.reset === null ? "Reset unavailable" : `Resets ${clock.format(reading.reset)} · in ${reading.countdown}`}</small>
          </div>
          <div className="bb-duo-usage-meter-row" aria-hidden>
            <div className="bb-duo-usage-meter">
              <div style={{ width: reading.remaining + "%" }} />
              {reading.expectedRemaining !== null && <i style={{ left: reading.expectedRemaining + "%" }} />}
            </div>
            {reading.value}% left
          </div>
          {labels && <p style={{ color: "var(--pace)" }}>
            {labels.summary}
            {reading.earlyBy !== null &&
              ` · At this rate you’d run out ~${formatCompactDuration(reading.earlyBy)} before reset`}
          </p>}
          {labels && <dl>
            <div><dt>vs. pace</dt><dd style={{ color: "var(--pace)" }}>{labels.balance}</dd></div>
            <div><dt>Daily budget</dt><dd>{reading.dailyBudget?.toFixed(1)}%/day</dd></div>
            <div><dt>At reset</dt><dd>{reading.projected === null ? "—" : percent(clampPercent(100 - reading.projected)) + " left"}</dd></div>
            {graph.kind === "ready" && graph.lastDay !== null &&
              <div><dt>Used last 24h</dt><dd>{graph.lastDay > 0 ? "+" : ""}{Number(graph.lastDay.toFixed(1))} pts</dd></div>}
          </dl>}
          <UsageHistorySection graph={graph} busy={busy === "refresh"} />
        </>
      ) : <p>{reading.status}</p>}
      {item.status === "ok" && secondary.length > 0 && (
        <ul aria-label="Other usage windows">
          {secondary.map((window, index) => {
            const reset = resetTime(window);
            return <li key={index}>
              {window.label}{window.model && !window.label.includes(window.model) && ` (${window.model})`} · {percent(clampPercent(window.usedPercent))} used
              {reset !== null && ` · ${formatCompactDuration(reset - source.now)}`}
            </li>;
          })}
        </ul>
      )}
      {source.error && <p role="status">{source.error}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      <footer>
        <button type="button" disabled={busy !== null} onClick={async () => {
          setBusy("refresh");
          setActionError(null);
          try {
            await source.refresh();
          } catch {
            setActionError("Could not refresh usage.");
          } finally {
            setBusy(null);
          }
        }}>{busy === "refresh" ? "Refreshing…" : "Refresh"}</button>
        {source.canHide && <button type="button" disabled={busy !== null} onClick={async () => {
          setBusy("hide");
          setActionError(null);
          try {
            await source.hide(item.providerId);
            dismiss();
          } catch {
            setActionError("Could not hide provider.");
          } finally {
            setBusy(null);
          }
        }}>Hide provider</button>}
      </footer>
    </section>
  );
}

function UsageStack({ metrics, layout, source }: {
  metrics: UsageRailMetrics;
  layout: NonNullable<ReturnType<typeof planUsageRailStack>>;
  source: ReturnType<typeof useUsage>;
}) {
  const { providers } = experimental_useProviders();
  const { values } = useSettings();
  const colors = paceColors(values ?? {});
  const dialogId = useId();
  const [selection, setSelection] = useState<{ id: string; button: HTMLButtonElement } | null>(null);
  const selected = source.items.find((item) => item.providerId === selection?.id);
  useEffect(() => {
    if (selection && !selected) setSelection(null);
  }, [selection, selected]);
  const entries = new Map(providers.map((entry) => [entry.id, entry]));
  const nameOf = (item: RailUsageItem) => entries.get(item.providerId)?.displayName ?? item.name ?? item.providerId;

  useEffect(() => {
    if (!selection || !selected) return;
    const controller = new AbortController();
    document.addEventListener("pointerdown", (event) => {
      if (event.target instanceof Element && !event.target.closest(".bb-duo-usage-ring, [data-bb-duo-usage-popover]")) {
        setSelection(null);
      }
    }, { capture: true, signal: controller.signal });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        setSelection(null);
        selection.button.focus({ preventScroll: true });
      }
    }, { signal: controller.signal });
    return () => controller.abort();
  }, [selection, selected]);

  return <>
    <section
      aria-label="Provider usage"
      className="bb-duo-usage-stack"
      onScroll={() => setSelection(null)}
      style={{
        left: layout.left, top: layout.top, width: layout.width, gap: layout.gap,
        maxHeight: layout.maxHeight, overflowY: layout.scrollable ? "auto" : "hidden",
      }}
    >
      {source.items.map((item) => {
        const reading = usageRing(item, source.now);
        const name = nameOf(item);
        const opened = item === selected;
        const arc = reading.window ? ringArc(reading.remaining) : null;
        const label = reading.window ? [
          name, reading.window.label, `${reading.value}% left`, item.weekly && reading.pace, reading.countdown && `resets in ${reading.countdown}`,
        ].filter(Boolean).join(", ") : `${name}, ${reading.status}`;
        return (
          <button key={item.providerId} type="button" className="bb-duo-usage-ring"
            aria-label={label} aria-expanded={opened} aria-controls={opened ? dialogId : undefined}
            onClick={(event) => setSelection(opened ? null : { id: item.providerId, button: event.currentTarget })}
          >
            <span className="bb-duo-usage-face" data-tone={reading.tone} style={{ width: layout.ringSize }} aria-hidden>
              <svg viewBox="0 0 50 50" aria-hidden="true" fill="none" strokeWidth="3.8" strokeLinecap="round">
                <path className="bb-duo-usage-track" d={TRACK} />
                {arc && <path stroke={reading.tone ? colors[reading.tone] : undefined} d={arc} />}
                {reading.window && reading.expectedRemaining !== null &&
                  <line className="bb-duo-usage-tick" strokeWidth="1.5" {...paceTick(reading.expectedRemaining)} />}
              </svg>
              <span className="bb-duo-usage-icon"><ProviderMark item={item} entry={entries.get(item.providerId)} /></span>
              {reading.window && reading.countdown && <span className="bb-duo-usage-countdown">{reading.countdown}</span>}
              <span className="bb-duo-usage-value">{reading.value}</span>
            </span>
          </button>
        );
      })}
    </section>
    {selected && selection && (
      <UsageDetails colors={colors} key={selected.providerId} id={dialogId} item={selected} entry={entries.get(selected.providerId)}
        name={nameOf(selected)} metrics={metrics} top={selection.button.getBoundingClientRect().top}
        source={source} dismiss={() => setSelection(null)}
      />
    )}
  </>;
}

export function DuoUsageRailOverlay({ metrics }: { metrics: UsageRailMetrics | null }) {
  const source = useUsage(planUsageRailStack(metrics, 1) !== null);
  const layout = planUsageRailStack(metrics, source.items.length);
  return metrics && layout ? createPortal(<UsageStack metrics={metrics} layout={layout} source={source} />, document.body) : null;
}
