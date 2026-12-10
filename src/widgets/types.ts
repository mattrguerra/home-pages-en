import type { App, Component } from "obsidian";
import type HomePagesPlugin from "../main";
import type { WidgetInstance, WidgetKind } from "../types";

/** Context a widget gets when rendering: data access, persistence, lifecycle. */
export interface WidgetContext<C> {
  app: App;
  plugin: HomePagesPlugin;
  widget: WidgetInstance;
  /** Config already merged with defaults. */
  config: C;
  /** Host Component (needed by MarkdownRenderer and the like). */
  component: Component;
  /** Update and persist config (doesn't redraw; call rerender if needed). */
  saveConfig(patch: Partial<C>): Promise<void>;
  /** Re-render this widget. */
  rerender(): void;
  /** Open a vault file/folder; with an event, ctrl/cmd-click opens a new tab. */
  openPath(path: string, options?: { line?: number; event?: MouseEvent | KeyboardEvent; newLeaf?: boolean }): Promise<void>;
  /** Set the subtitle on the right of the card's title bar. */
  setSubtitle(text: string): void;
  /** Add an icon button to the card's title bar (left of the gear); cleared on redraw. */
  addHeaderAction(icon: string, label: string, onClick: (event: MouseEvent) => void): HTMLElement;
  /** Register an interval; cleared when the widget redraws or unloads. */
  registerInterval(callback: () => void, ms: number): void;
  /** Register a cleanup function; called when the widget redraws or unloads. */
  registerCleanup(callback: () => void): void;
  /** Whether this render is still current (check after async loads in case it was redrawn). */
  isAlive(): boolean;
  /** Whether layout edit mode is on. */
  isEditing(): boolean;
}

/** Context for a widget's settings panel: it edits a draft, written back on Save. */
export interface WidgetSettingsContext<C> {
  app: App;
  plugin: HomePagesPlugin;
  config: C;
  /** Change the draft. */
  update(patch: Partial<C>): void;
  /** Redraw the settings panel (after adding/removing list items). */
  refresh(): void;
}

export interface WidgetDefinition<C = Record<string, unknown>> {
  kind: WidgetKind;
  name: string;
  description: string;
  /** Lucide icon name. */
  icon: string;
  /** Accent color (hex). */
  accent: string;
  defaultSize: { w: number; h: number };
  defaultConfig(): C;
  /** Merge persisted config into a full config (fill defaults, fix types). */
  normalizeConfig?(raw: Record<string, unknown>): C;
  render(body: HTMLElement, ctx: WidgetContext<C>): Promise<void> | void;
  renderSettings(container: HTMLElement, ctx: WidgetSettingsContext<C>): void;
  /** Whether to redraw when vault files change (default true). */
  liveRefresh?: boolean;
}

export function normalizeWith<C extends Record<string, unknown>>(defaults: C, raw: Record<string, unknown>): C {
  const result: Record<string, unknown> = { ...defaults };
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof fallback === "number") {
      const parsed = typeof value === "number" ? value : Number(value);
      if (Number.isFinite(parsed)) result[key] = parsed;
    } else if (typeof fallback === "boolean") {
      result[key] = value === true || value === "true";
    } else if (typeof fallback === "string") {
      result[key] = String(value);
    } else if (Array.isArray(fallback)) {
      if (Array.isArray(value)) result[key] = value;
    } else if (typeof fallback === "object" && fallback !== null) {
      if (typeof value === "object" && !Array.isArray(value)) result[key] = value;
    } else {
      result[key] = value;
    }
  }
  return result as C;
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export function toStringList(value: unknown, max = 50): string[] {
  const list = Array.isArray(value)
    ? value.map((item) => String(item ?? "").trim())
    : typeof value === "string"
      ? value.split(/[\n,]/g).map((item) => item.trim())
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= max) break;
  }
  return result;
}
