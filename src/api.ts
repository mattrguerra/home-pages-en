import { Notice } from "obsidian";
import type HomePagesPlugin from "./main";
import { renderEmpty, renderKpi } from "./ui/dom";
import { openPath } from "./utils/vault";
import { createWidgetInstance, getWidgetDefinition, listWidgetDefinitions, registerWidget } from "./widgets/registry";
import type { WidgetDefinition } from "./widgets/types";

/**
 * Home Pages public API: other plugins register their own homepage widgets; the homepage just hosts them.
 *
 *   const api = app.plugins.plugins["home-pages-en"]?.api;
 *   api?.registerWidget(definition, "duowei-table-pro");
 *
 * The homepage may load after the caller: when ready it fires the workspace event "home-pages-en:ready" (argument: api).
 */
export interface HomePagesApi {
  version: 1;
  /** Register a widget (same kind replaces); returns an unregister function. provider is the providing plugin id, used for the placeholder when that plugin isn't loaded. */
  registerWidget(definition: WidgetDefinition<Record<string, unknown>>, provider?: string): () => void;
  /** List of registered widget kinds. */
  listWidgetKinds(): string[];
  /** Append a widget kind to the current homepage (or just refresh it if present), optionally opening the homepage. */
  pinWidget(
    kind: string,
    config?: Record<string, unknown>,
    options?: { title?: string; w?: number; h?: number; provider?: string; open?: boolean; allowDuplicate?: boolean }
  ): Promise<void>;
  /** Redraw one widget kind on the homepage (all of them if no kind is given). */
  refresh(kind?: string): void;
  /** Open a vault file / folder. */
  openPath: typeof openPath;
  /** The same UI helpers the built-in widgets use, for a consistent look. */
  ui: { renderKpi: typeof renderKpi; renderEmpty: typeof renderEmpty };
}

export function createApi(plugin: HomePagesPlugin): HomePagesApi {
  return {
    version: 1,
    registerWidget: (definition, provider) => {
      const unregister = registerWidget(definition, provider);
      plugin.refreshViews({ kind: definition.kind });
      return () => {
        unregister();
        plugin.refreshViews({ kind: definition.kind });
      };
    },
    listWidgetKinds: () => listWidgetDefinitions().map((definition) => definition.kind),
    pinWidget: async (kind, config = {}, options = {}) => {
      const page = plugin.getActivePage();
      const same = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => JSON.stringify(a) === JSON.stringify(b);
      const existing = options.allowDuplicate ? undefined : page.widgets.find((widget) => widget.kind === kind && same(widget.config, config));
      if (!existing) {
        const widget = createWidgetInstance(kind, { config, title: options.title, w: options.w, h: options.h });
        if (options.provider) widget.provider = options.provider;
        page.widgets.push(widget);
        await plugin.saveSettings();
        plugin.refreshViews();
        new Notice(`Pinned to homepage: ${options.title ?? getWidgetDefinition(kind)?.name ?? kind}`);
      } else {
        new Notice("That widget is already on the homepage");
      }
      if (options.open !== false) await plugin.openHome();
    },
    refresh: (kind) => plugin.refreshViews(kind ? { kind } : {}),
    openPath: (app, path, options) => openPath(app, path, options),
    ui: { renderKpi, renderEmpty }
  };
}
