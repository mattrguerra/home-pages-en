import { App, Keymap, TFile, normalizePath } from "obsidian";

type PluginsApp = App & {
  plugins?: {
    enabledPlugins?: Set<string>;
    plugins?: Record<string, unknown>;
  };
  commands?: {
    commands?: Record<string, { id: string; name: string }>;
    executeCommandById?: (id: string) => boolean;
  };
};

/** True if any plugin with one of these ids is enabled. */
export function isAnyPluginEnabled(app: App, ids: string[]): boolean {
  const plugins = (app as PluginsApp).plugins;
  if (!plugins) return false;
  return ids.some((id) => plugins.enabledPlugins?.has(id) || Boolean(plugins.plugins?.[id]));
}

/** Find a command by name (case-insensitive substring), optionally limited to a plugin id prefix. Obfuscated plugins have unstable command ids, so names are more reliable. */
export function findCommandId(app: App, options: { pluginId?: string; nameIncludes: string[] }): string | null {
  const commands = (app as PluginsApp).commands?.commands ?? {};
  const needles = options.nameIncludes.map((name) => name.toLowerCase());
  for (const command of Object.values(commands)) {
    if (options.pluginId && !command.id.startsWith(`${options.pluginId}:`)) continue;
    const name = command.name.toLowerCase();
    if (needles.some((needle) => name.includes(needle))) return command.id;
  }
  return null;
}

export function runCommand(app: App, id: string): boolean {
  return (app as PluginsApp).commands?.executeCommandById?.(id) ?? false;
}

/** Read a plugin's data.json (it lives under .obsidian, which the vault API can't see, so use the adapter). */
export async function readPluginData(app: App, pluginId: string): Promise<Record<string, unknown> | null> {
  const path = normalizePath(`${app.vault.configDir}/plugins/${pluginId}/data.json`);
  try {
    if (!(await app.vault.adapter.exists(path))) return null;
    const parsed = JSON.parse(await app.vault.adapter.read(path)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch (error) {
    console.error(`Home Pages: failed to read data.json of ${pluginId}`, error);
    return null;
  }
}

export async function readJsonFile<T>(app: App, path: string): Promise<T | null> {
  const normalized = normalizePath(path);
  try {
    if (!(await app.vault.adapter.exists(normalized))) return null;
    return JSON.parse(await app.vault.adapter.read(normalized)) as T;
  } catch (error) {
    console.error(`Home Pages: failed to read ${normalized}`, error);
    return null;
  }
}

/** Displayable URL for a vault resource (image); files in hidden folders go through the adapter. */
export function resourceUrl(app: App, path: string): string {
  const file = app.vault.getAbstractFileByPath(normalizePath(path));
  if (file instanceof TFile) return app.vault.getResourcePath(file);
  return app.vault.adapter.getResourcePath(normalizePath(path));
}

/** Internal links rendered by MarkdownRenderer don't navigate in a custom view, so handle them here. */
export function bindInternalLinks(wrap: HTMLElement, app: App, sourcePath: string): void {
  wrap.addEventListener("click", (event) => {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.internal-link");
    if (!link) return;
    event.preventDefault();
    const href = link.dataset.href ?? link.getAttribute("href") ?? "";
    if (href) void app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(event));
  });
}
