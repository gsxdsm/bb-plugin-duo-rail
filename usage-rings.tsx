import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders,
  useSdk,
  type PluginBrowserBbSdk,
} from "@get-bb/plugin-sdk/app";
import { planUsageRailStack, type UsageRailMetrics } from "./rail-logic";
import {
  clampPercent,
  formatCompactDuration,
  paceTick,
  hiddenProvidersSchema,
  normalizeTrackerUsage,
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
.bb-duo-usage-face { position: relative; aspect-ratio: 1; }
.bb-duo-usage-face > svg { display: block; width: 100%; height: 100%; }
.bb-duo-usage-track { stroke: color-mix(in oklab, var(--ink) 22%, transparent); }
.bb-duo-usage-tick { stroke: color-mix(in oklab, var(--ink) 78%, var(--canvas)); }
.bb-duo-usage-face[data-tone="healthy"] { --bb-duo-usage-color: var(--success); }
.bb-duo-usage-face[data-tone="warning"] { --bb-duo-usage-color: var(--warning); }
.bb-duo-usage-face[data-tone="critical"] { --bb-duo-usage-color: var(--destructive); }
.bb-duo-usage-arc { stroke: var(--bb-duo-usage-color); }
.bb-duo-usage-icon, .bb-duo-usage-countdown, .bb-duo-usage-value {
  position: absolute;
  inset-inline: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  line-height: 1;
}
.bb-duo-usage-icon { top: 17%; height: 31%; font-weight: 650; }
.bb-duo-usage-icon > * { width: 31%; height: 100%; }
.bb-duo-usage-countdown {
  top: 51%;
  font-size: var(--text-2xs, 0.625rem);
  color: var(--muted-foreground);
  white-space: nowrap;
}
.bb-duo-usage-value {
  bottom: 0;
  font-size: var(--text-xs, 0.75rem);
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.bb-duo-usage-popover {
  position: fixed;
  z-index: 46;
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 12px;
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: 0 6px 24px color-mix(in oklab, var(--ink) 17%, transparent);
  font-size: var(--text-sm, 0.8125rem);
  line-height: 1.4;
}
.bb-duo-usage-popover h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-weight: 650; }
.bb-duo-usage-popover h2 > [aria-hidden] { width: 1em; height: 1em; }
.bb-duo-usage-popover p { margin: 6px 0; overflow-wrap: anywhere; }
.bb-duo-usage-popover dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 8px 0; }
.bb-duo-usage-popover dd { margin: 0; text-align: end; }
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
  height: 32px;
}
.bb-duo-usage-history-pace { stroke: color-mix(in oklab, var(--muted-foreground) 40%, transparent); }
.bb-duo-usage-history-now { stroke: var(--border); }
.bb-duo-usage-history-line { stroke: var(--primary); }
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

async function loadUsage(plugins: PluginBrowserBbSdk["plugins"], signal: AbortSignal): Promise<UsageSource | null> {
  try {
    const snapshot = await plugins.callRpc({
      pluginId: WEEKLY, method: "usage_snapshot", input: {}, outputSchema: weeklySnapshotSchema, signal,
    });
    return { pluginId: WEEKLY, snapshot };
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
  const scope = useRef<{ actions: AbortController; read: AbortController | null } | null>(null);

  const read = useCallback(async () => {
    const session = scope.current;
    if (session === null || document.visibilityState !== "visible") return false;

    session.read?.abort();
    const request = new AbortController();
    session.read = request;
    setNow(Date.now());
    try {
      const next = await loadUsage(sdk.plugins, request.signal);
      if (request.signal.aborted) return false;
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

function UsageHistorySection({ graph, busy }: { graph: UsageHistoryGraph; busy: boolean }) {
  if (graph.kind === "hidden") return null;
  return (
    <div className="bb-duo-usage-history" aria-busy={busy || undefined}>
      {graph.kind === "ready" ? (
        <>
          <div className="bb-duo-usage-history-label">Weekly usage vs. pace</div>
          <svg
            viewBox={`0 0 ${graph.width} ${graph.height}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="Weekly usage so far against pace"
          >
            <line
              className="bb-duo-usage-history-pace"
              x1={0}
              y1={graph.height}
              x2={graph.width}
              y2={0}
              strokeDasharray="3 3"
              strokeWidth={1}
            />
            <line
              className="bb-duo-usage-history-now"
              x1={graph.nowX}
              y1={0}
              x2={graph.nowX}
              y2={graph.height}
              strokeWidth={1}
            />
            <path
              className="bb-duo-usage-history-line"
              d={graph.path}
              fill="none"
              strokeWidth={1.75}
              strokeLinejoin="round"
            />
          </svg>
        </>
      ) : (
        <p className="bb-duo-usage-history-note">
          {graph.kind === "collecting" ? graph.message : graph.reason}
        </p>
      )}
    </div>
  );
}

function UsageDetails({
  id, item, entry, name, metrics, top, source, dismiss,
}: {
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
  const graph = usageHistoryGraph(item, source.now);
  const bottom = metrics.viewportTop + metrics.viewportHeight - Math.max(12, metrics.safeAreaBottom);
  const firstTop = metrics.viewportTop + 12;
  const panelTop = Math.max(firstTop, Math.min(top, bottom - 380));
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
        [metrics.railSide]: safeEdge,
        top: panelTop,
        maxHeight: bottom - panelTop,
        width: `min(19rem, ${metrics.viewportWidth - safeEdge - 12}px)`,
      }}
    >
      <h2 id={`${id}-heading`}><ProviderMark item={item} entry={entry} />{name}</h2>
      {item.planLabel && <p>{item.planLabel}</p>}
      {reading.window ? (
        <>
          <p><strong>{reading.value}% left</strong> · {100 - Math.round(reading.remaining)}% used</p>
          <p>{reading.window.label}</p>
          <dl>
            <dt>Reset</dt>
            <dd>{reading.reset === null ? "Unavailable" : `${reading.countdown} · ${clock.format(reading.reset)}`}</dd>
            {item.weekly !== null && <>
              <dt>Pacing</dt><dd>{reading.pace}</dd>
              {reading.projected !== null && <><dt>Projected at reset</dt><dd>{percent(reading.projected)}</dd></>}
              {reading.dailyBudget !== null && <><dt>Daily budget</dt><dd>{percent(reading.dailyBudget)} / day</dd></>}
            </>}
          </dl>
          <UsageHistorySection graph={graph} busy={busy === "refresh"} />
        </>
      ) : <p>{reading.status}</p>}
      {item.status === "ok" && secondary.length > 0 && (
        <ul aria-label="Other usage windows">
          {secondary.map((window, index) => {
            const reset = resetTime(window);
            return <li key={index}>
              {window.label}{window.model && ` (${window.model})`} · {percent(clampPercent(window.usedPercent))} used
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
          name, `${reading.value}% left`, reading.countdown && `resets in ${reading.countdown}`,
        ].filter(Boolean).join(", ") : `${name}, ${reading.status}`;
        return (
          <button key={item.providerId} type="button" className="bb-duo-usage-ring"
            aria-label={label} aria-expanded={opened} aria-controls={opened ? dialogId : undefined}
            onClick={(event) => setSelection(opened ? null : { id: item.providerId, button: event.currentTarget })}
          >
            <span className="bb-duo-usage-face" data-tone={reading.tone} style={{ width: layout.ringSize }} aria-hidden>
              <svg viewBox="0 0 50 50" aria-hidden="true" fill="none" strokeWidth="3.5" strokeLinecap="round">
                <path className="bb-duo-usage-track" d={TRACK} />
                {arc && <path className="bb-duo-usage-arc" d={arc} />}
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
      <UsageDetails key={selected.providerId} id={dialogId} item={selected} entry={entries.get(selected.providerId)}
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
