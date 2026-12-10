/** Built-in widget kinds; kinds registered by other plugins through api.registerWidget can be any string. */
export type BuiltinWidgetKind =
  | "hero"
  | "recent"
  | "quicklinks"
  | "countdown"
  | "pomodoro"
  | "quote"
  | "habit"
  | "kanban"
  | "stats"
  | "onthisday"
  | "note"
  | "media";

export type WidgetKind = BuiltinWidgetKind | (string & {});

/** One widget instance on the homepage grid. The shape of config depends on kind. */
export interface WidgetInstance {
  id: string;
  kind: WidgetKind;
  /** Custom title; empty uses the widget's default title. */
  title?: string;
  /** Column span 1..12. */
  w: number;
  /** Row span (row height comes from the global setting). */
  h: number;
  config: Record<string, unknown>;
  /** Third-party widget: the plugin id that provides this kind (for the placeholder when it isn't loaded). */
  provider?: string;
}

export interface HomePage {
  id: string;
  name: string;
  widgets: WidgetInstance[];
}

export interface HomePagesSettings {
  version: number;
  pages: HomePage[];
  activePageId: string;
  /** Open the homepage automatically once Obsidian has started. */
  openOnStartup: boolean;
  /** Open the homepage in a new tab (otherwise reuse the current tab). */
  openInNewTab: boolean;
  /** Grid row height (px). */
  rowHeight: number;
  /** Grid gap (px). */
  gap: number;
  /** Maximum content width (px); 0 means no limit. */
  maxWidth: number;
  /** Show the page tab bar even when there is only one page. */
  alwaysShowPageTabs: boolean;
  /** Folder for custom widget scripts (e.g. _scripts/home-pages). */
  customWidgetsFolder: string;
  /** When a new custom widget script first loads successfully, add it to the current homepage. */
  autoAddCustomWidgets: boolean;
  /** Custom widget kinds already handled on first load, so deleting a card and then editing the script doesn't add it back. */
  seenCustomWidgetKinds: string[];
}
