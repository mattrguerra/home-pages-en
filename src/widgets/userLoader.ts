import * as obsidian from "obsidian";
import { FuzzySuggestModal, Modal, normalizePath, Notice, Setting, TAbstractFile, TFile, TFolder, type App } from "obsidian";
import type HomePagesPlugin from "../main";
import { createWidgetInstance, getWidgetDefinition, isWidgetKind } from "./registry";
import type { WidgetDefinition } from "./types";

export const DEMO_WIDGET_TEMPLATE = `// Example Home Pages custom widget: a minimal live clock with a greeting
module.exports = {
  // 1. Unique widget id (lowercase letters and hyphens; must not clash with a built-in widget)
  kind: "user-clock-demo",
  // 2. Name and description shown in the Add widget panel
  name: "Example clock and greeting",
  description: "Shows a ticking clock and a friendly greeting (custom widget example)",
  // 3. Lucide icon name (e.g. clock, sparkles, cloud-sun) and accent color
  icon: "clock",
  accent: "#6366f1",
  // 4. Default grid size (w: 1-12 columns, h: rows)
  defaultSize: { w: 4, h: 3 },

  // 5. Default config
  defaultConfig() {
    return {
      greeting: "Welcome to Home Pages",
      showSeconds: true
    };
  },

  // 6. Card render function
  render(body, ctx) {
    body.empty();
    const container = body.createDiv({ cls: "user-clock-card" });
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.justifyContent = "center";
    container.style.alignItems = "center";
    container.style.height = "100%";
    container.style.gap = "6px";

    const greetingEl = container.createDiv({ text: ctx.config.greeting });
    greetingEl.style.fontSize = "13px";
    greetingEl.style.color = "var(--text-muted)";

    const timeEl = container.createDiv();
    timeEl.style.fontSize = "26px";
    timeEl.style.fontWeight = "bold";
    timeEl.style.fontFamily = "var(--font-monospace)";
    timeEl.style.letterSpacing = "0.05em";

    const updateTime = () => {
      const d = new Date();
      const hours = String(d.getHours()).padStart(2, "0");
      const minutes = String(d.getMinutes()).padStart(2, "0");
      const seconds = String(d.getSeconds()).padStart(2, "0");
      timeEl.setText(ctx.config.showSeconds ? \`\${hours}:\${minutes}:\${seconds}\` : \`\${hours}:\${minutes}\`);
    };
    updateTime();

    // Register an interval (cleared automatically on redraw or unload, so nothing leaks)
    ctx.registerInterval(updateTime, 1000);

    // Add a title-bar button (click for a random new greeting)
    ctx.addHeaderAction("sparkles", "New greeting", () => {
      const greetings = ["Have a good one!", "Stay focused, make something", "One step at a time", "Enjoy the quiet"];
      const next = greetings[Math.floor(Math.random() * greetings.length)];
      void ctx.saveConfig({ greeting: next });
      ctx.rerender();
    });
  },

  // 7. Settings panel behind the card's gear (optional)
  renderSettings(container, ctx) {
    const { Setting } = obsidian;

    new Setting(container)
      .setName("Greeting")
      .setDesc("Text shown at the top of the card")
      .addText((text) =>
        text.setValue(ctx.config.greeting).onChange((val) => ctx.update({ greeting: val }))
      );

    new Setting(container)
      .setName("Show seconds")
      .setDesc("Show seconds at the end of the clock")
      .addToggle((toggle) =>
        toggle.setValue(ctx.config.showSeconds).onChange((val) => ctx.update({ showSeconds: val }))
      );
  }
};
`;

/** Run and validate a user widget script, returning a standard WidgetDefinition */
export async function evaluateWidgetScript(
  source: string,
  app: App,
  _filePath = "custom-widget.js"
): Promise<WidgetDefinition<Record<string, unknown>>> {
  const asyncFnConstructor = Object.getPrototypeOf(async function () {}) as {
    constructor: new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
  };
  const AsyncFunction = asyncFnConstructor.constructor;

  const moduleObj = { exports: {} as Record<string, unknown> };
  const exportsObj = moduleObj.exports;
  const windowObj = window as unknown as { obsidian?: unknown; require?: (mod: string) => unknown };
  if (!windowObj.obsidian) {
    try {
      windowObj.obsidian = obsidian;
    } catch {
      // Ignore
    }
  }

  const customRequire = (name: string): unknown => {
    if (name === "obsidian") return obsidian;
    try {
      return windowObj.require?.(name);
    } catch {
      return undefined;
    }
  };

  const runner = new AsyncFunction("module", "exports", "require", "app", "obsidian", source);
  const returned = await runner(moduleObj, exportsObj, customRequire, app, obsidian);

  const isExportsModified =
    moduleObj.exports !== exportsObj ||
    typeof moduleObj.exports === "function" ||
    (moduleObj.exports && Object.keys(moduleObj.exports).length > 0);

  let def: unknown = isExportsModified
    ? ((moduleObj.exports as { default?: unknown })?.default ?? moduleObj.exports)
    : returned;

  if (typeof def === "function") {
    def = await (def as (ctx: { app: App; obsidian: unknown }) => unknown)({
      app,
      obsidian: obsidian
    });
  }

  if (!def || typeof def !== "object") {
    throw new Error("The script didn't export a valid widget object (needs module.exports = { ... } or return { ... })");
  }

  const raw = def as Record<string, unknown>;
  if (!isWidgetKind(raw.kind)) {
    throw new Error("The widget is missing a valid kind (a non-empty string, e.g. \"my-widget\")");
  }
  if (typeof raw.name !== "string" || !raw.name.trim()) {
    throw new Error("The widget is missing a name");
  }
  if (typeof raw.render !== "function") {
    throw new Error("The widget is missing a render(body, ctx) function");
  }

  const validated: WidgetDefinition<Record<string, unknown>> = {
    kind: raw.kind,
    name: raw.name.trim(),
    description: typeof raw.description === "string" ? raw.description.trim() : "",
    icon: typeof raw.icon === "string" && raw.icon.trim() ? raw.icon.trim() : "box",
    accent: typeof raw.accent === "string" && raw.accent.trim() ? raw.accent.trim() : "#64748b",
    defaultSize:
      raw.defaultSize && typeof raw.defaultSize === "object"
        ? {
            w: Math.max(1, Math.min(12, Number((raw.defaultSize as { w?: unknown }).w) || 6)),
            h: Math.max(1, Math.min(24, Number((raw.defaultSize as { h?: unknown }).h) || 4))
          }
        : { w: 6, h: 4 },
    defaultConfig:
      typeof raw.defaultConfig === "function"
        ? (raw.defaultConfig as () => Record<string, unknown>)
        : () => ({}),
    normalizeConfig:
      typeof raw.normalizeConfig === "function"
        ? (raw.normalizeConfig as (r: Record<string, unknown>) => Record<string, unknown>)
        : undefined,
    render: raw.render as WidgetDefinition["render"],
    renderSettings:
      typeof raw.renderSettings === "function"
        ? (raw.renderSettings as WidgetDefinition["renderSettings"])
        : () => undefined,
    liveRefresh: raw.liveRefresh !== false
  };

  return validated;
}

export interface CustomWidgetInfo {
  kind: string;
  name: string;
  icon: string;
  accent: string;
  description: string;
  filePath: string;
}

export class CustomWidgetManager {
  private readonly registeredByFile = new Map<
    string,
    {
      kind: string;
      name: string;
      icon: string;
      accent: string;
      description: string;
      unregister: () => void;
    }
  >();

  constructor(private readonly plugin: HomePagesPlugin) {}

  getFolder(): string {
    const raw = this.plugin.settings.customWidgetsFolder?.trim() ?? "";
    return raw ? normalizePath(raw) : "";
  }

  isInFolder(file: TAbstractFile): boolean {
    const folder = this.getFolder();
    if (!folder || !(file instanceof TFile)) return false;
    if (file.extension.toLowerCase() !== "js") return false;
    const normPath = normalizePath(file.path);
    return normPath.startsWith(folder === "." ? "" : `${folder}/`);
  }

  async loadAll(silent = false): Promise<number> {
    const folderPath = this.getFolder();
    if (!folderPath) {
      this.unloadAll();
      return 0;
    }

    const folder = this.plugin.app.vault.getAbstractFileByPath(folderPath);
    if (!(folder instanceof TFolder)) {
      this.unloadAll();
      return 0;
    }

    const currentJsFiles = new Set<string>();
    const filesToLoad: TFile[] = [];

    const scan = (f: TFolder): void => {
      for (const child of f.children) {
        if (child instanceof TFolder) {
          scan(child);
        } else if (child instanceof TFile && child.extension.toLowerCase() === "js") {
          currentJsFiles.add(child.path);
          filesToLoad.push(child);
        }
      }
    };
    scan(folder);

    // Drop registrations for files deleted from disk
    for (const [path, entry] of [...this.registeredByFile.entries()]) {
      if (!currentJsFiles.has(path)) {
        entry.unregister();
        this.registeredByFile.delete(path);
      }
    }

    let loadedCount = 0;
    for (const file of filesToLoad) {
      // Bulk scans (startup, folder change, manual rescan) only register, without adding cards: there may be many scripts, some left off the homepage on purpose.
      const ok = await this.loadFile(file, false, false);
      if (ok) loadedCount += 1;
    }
    await this.markSeen([...this.registeredByFile.values()].map((entry) => entry.kind));

    if (!silent && loadedCount > 0) {
      new Notice(`Home Pages: loaded ${loadedCount} custom widgets`);
    }

    return loadedCount;
  }

  /**
   * autoAdd: when a script first loads (new, pasted, generated example), put the widget on the current homepage.
   * Fires once per kind, recorded in settings.seenCustomWidgetKinds.
   */
  async loadFile(file: TFile, notify = false, autoAdd = true): Promise<boolean> {
    if (file.extension.toLowerCase() !== "js") return false;

    let source = "";
    try {
      source = await this.plugin.app.vault.read(file);
    } catch (err) {
      console.error(`Home Pages: failed to read custom widget script [${file.path}]`, err);
      return false;
    }

    // First unregister this file's previous registration
    const previous = this.registeredByFile.get(file.path);
    if (previous) {
      previous.unregister();
      this.registeredByFile.delete(file.path);
    }

    try {
      const def = await evaluateWidgetScript(source, this.plugin.app, file.path);
      const unregister = this.plugin.api.registerWidget(def, `user-script:${file.path}`);
      this.registeredByFile.set(file.path, {
        kind: def.kind,
        name: def.name,
        icon: def.icon,
        accent: def.accent,
        description: def.description,
        unregister
      });
      this.plugin.refreshViews({ kind: def.kind });
      let added = false;
      if (autoAdd) {
        const seen = this.seenKinds();
        const isNew = !seen.includes(def.kind);
        added = this.autoAddOnce(def.kind);
        // Record it even when auto-add is off, so turning it on later doesn't dump old scripts onto the page.
        if (isNew && !seen.includes(def.kind)) seen.push(def.kind);
        if (isNew) await this.plugin.saveSettings();
      }
      if (added) {
        this.plugin.refreshViews();
        new Notice(`Added to homepage: ${def.name}`);
      } else if (notify) {
        new Notice(`Reloaded custom widget: ${def.name}`);
      }
      return true;
    } catch (error) {
      console.error(`Home Pages: failed to load custom widget [${file.path}]`, error);
      const msg = error instanceof Error ? error.message : String(error);
      new Notice(`Failed to load custom widget: ${file.name}\n${msg}`);
      return false;
    }
  }

  /**
   * Do the check + record + place-card step synchronously, so the vault create event and the caller each triggering a load
   * don't each place a card. Memory only; the caller saves. Returns whether a card was placed.
   */
  private autoAddOnce(kind: string): boolean {
    const settings = this.plugin.settings;
    const seen = this.seenKinds();
    if (!settings.autoAddCustomWidgets || seen.includes(kind)) return false;
    seen.push(kind);
    if (settings.pages.some((page) => page.widgets.some((widget) => widget.kind === kind))) return false;
    this.plugin.getActivePage().widgets.push(createWidgetInstance(kind));
    return true;
  }

  private seenKinds(): string[] {
    return (this.plugin.settings.seenCustomWidgetKinds ??= []);
  }

  private async markSeen(kinds: string[]): Promise<void> {
    const seen = this.seenKinds();
    const fresh = kinds.filter((kind) => !seen.includes(kind));
    if (fresh.length === 0) return;
    seen.push(...fresh);
    await this.plugin.saveSettings();
  }

  unloadFile(filePath: string, notify = false): void {
    const existing = this.registeredByFile.get(filePath);
    if (!existing) return;
    existing.unregister();
    this.registeredByFile.delete(filePath);
    this.plugin.refreshViews({ kind: existing.kind });
    if (notify) {
      new Notice(`Removed custom widget: ${existing.kind}`);
    }
  }

  unloadAll(): void {
    for (const entry of this.registeredByFile.values()) {
      entry.unregister();
    }
    this.registeredByFile.clear();
  }

  getLoadedWidgets(): CustomWidgetInfo[] {
    const list: CustomWidgetInfo[] = [];
    for (const [filePath, entry] of this.registeredByFile.entries()) {
      const def = getWidgetDefinition(entry.kind);
      list.push({
        kind: entry.kind,
        name: def?.name ?? entry.name ?? entry.kind,
        icon: def?.icon ?? entry.icon ?? "box",
        accent: def?.accent ?? entry.accent ?? "#64748b",
        description: def?.description ?? entry.description ?? "",
        filePath
      });
    }
    return list;
  }

  hasKind(kind: string): boolean {
    for (const entry of this.registeredByFile.values()) {
      if (entry.kind === kind) return true;
    }
    return false;
  }

  getWidgetByKind(kind: string): CustomWidgetInfo | undefined {
    for (const [filePath, entry] of this.registeredByFile.entries()) {
      if (entry.kind === kind) {
        const def = getWidgetDefinition(entry.kind);
        return {
          kind: entry.kind,
          name: def?.name ?? entry.name ?? entry.kind,
          icon: def?.icon ?? entry.icon ?? "box",
          accent: def?.accent ?? entry.accent ?? "#64748b",
          description: def?.description ?? entry.description ?? "",
          filePath
        };
      }
    }
    return undefined;
  }

  async deleteWidget(
    filePathOrKind: string,
    options: { removeInstances?: boolean } = {}
  ): Promise<boolean> {
    let filePath = filePathOrKind;
    let kind = "";
    if (this.registeredByFile.has(filePathOrKind)) {
      filePath = filePathOrKind;
      kind = this.registeredByFile.get(filePathOrKind)?.kind ?? "";
    } else {
      const info = this.getWidgetByKind(filePathOrKind);
      if (info) {
        filePath = info.filePath;
        kind = info.kind;
      }
    }

    if (!filePath) return false;

    // 1. Remove the cards from pages if requested
    if (options.removeInstances && kind) {
      for (const page of this.plugin.settings.pages) {
        page.widgets = page.widgets.filter((w) => w.kind !== kind);
      }
      await this.plugin.saveSettings();
    }

    // 2. Move to trash
    const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
    if (file instanceof TFile) {
      try {
        await this.plugin.app.fileManager.trashFile(file);
      } catch (err) {
        console.error("Home Pages: failed to move the widget script to trash", err);
      }
    }

    // 3. Unregister and refresh
    this.unloadFile(filePath, false);
    this.plugin.refreshViews();
    return true;
  }

  promptDeleteWidget(kindOrPath: string, onDeleted?: () => void): void {
    let info = this.getWidgetByKind(kindOrPath);
    if (!info && this.registeredByFile.has(kindOrPath)) {
      const entry = this.registeredByFile.get(kindOrPath);
      if (entry) {
        const def = getWidgetDefinition(entry.kind);
        info = {
          kind: entry.kind,
          name: def?.name ?? entry.kind,
          icon: def?.icon ?? "box",
          accent: def?.accent ?? "#64748b",
          description: def?.description ?? "",
          filePath: kindOrPath
        };
      }
    }
    if (!info) {
      new Notice("Custom widget not found");
      return;
    }

    let instancesCount = 0;
    for (const page of this.plugin.settings.pages) {
      instancesCount += page.widgets.filter((w) => w.kind === info?.kind).length;
    }

    new DeleteCustomWidgetModal(
      this.plugin.app,
      {
        kind: info.kind,
        name: info.name,
        filePath: info.filePath,
        instancesCount
      },
      async ({ removeInstances }) => {
        if (info) {
          await this.deleteWidget(info.filePath, { removeInstances });
          new Notice(`Deleted custom widget: ${info.name}`);
          onDeleted?.();
        }
      }
    ).open();
  }

  registerWatcher(): void {
    const { vault } = this.plugin.app;

    this.plugin.registerEvent(
      vault.on("modify", async (file) => {
        if (this.isInFolder(file) && file instanceof TFile) {
          await this.loadFile(file, true);
        }
      })
    );

    this.plugin.registerEvent(
      vault.on("delete", (file) => {
        if (this.registeredByFile.has(file.path)) {
          this.unloadFile(file.path, true);
        } else if (file instanceof TFolder) {
          const prefix = `${normalizePath(file.path)}/`;
          for (const p of [...this.registeredByFile.keys()]) {
            if (normalizePath(p).startsWith(prefix)) {
              this.unloadFile(p, true);
            }
          }
        } else if (this.isInFolder(file)) {
          this.unloadFile(file.path, true);
        }
      })
    );

    this.plugin.registerEvent(
      vault.on("rename", async (file, oldPath) => {
        const wasIn = this.registeredByFile.has(oldPath);
        if (wasIn) {
          this.unloadFile(oldPath, false);
        }
        if (this.isInFolder(file) && file instanceof TFile) {
          await this.loadFile(file, true);
        }
      })
    );

    this.plugin.registerEvent(
      vault.on("create", async (file) => {
        if (this.isInFolder(file) && file instanceof TFile) {
          await this.loadFile(file, true);
        }
      })
    );
  }

  async createDemoTemplate(): Promise<TFile | null> {
    const folderPath = this.getFolder() || "_scripts/home-pages";
    const vault = this.plugin.app.vault;

    if (!this.plugin.settings.customWidgetsFolder) {
      this.plugin.settings.customWidgetsFolder = folderPath;
      await this.plugin.saveSettings();
    }

    const folder = vault.getAbstractFileByPath(folderPath);
    if (!folder) {
      try {
        await vault.createFolder(folderPath);
      } catch (err) {
        console.error("Home Pages: failed to create the custom widget folder", err);
        new Notice(`Couldn't create folder: ${folderPath}`);
        return null;
      }
    }

    let fileName = "demo-widget.js";
    let targetPath = normalizePath(`${folderPath}/${fileName}`);
    let counter = 1;
    while (vault.getAbstractFileByPath(targetPath)) {
      counter += 1;
      fileName = `demo-widget-${counter}.js`;
      targetPath = normalizePath(`${folderPath}/${fileName}`);
    }

    try {
      const createdFile = await vault.create(targetPath, DEMO_WIDGET_TEMPLATE);
      new Notice(`Created example widget: ${targetPath}`);
      await this.loadFile(createdFile, true);
      const leaf = this.plugin.app.workspace.getLeaf(false);
      await leaf.openFile(createdFile);
      return createdFile;
    } catch (err) {
      console.error("Home Pages: failed to create the example widget file", err);
      new Notice(`Couldn't create the example file: ${targetPath}`);
      return null;
    }
  }
}

/** Dialog for registering a custom widget from pasted code */
export class PasteWidgetModal extends Modal {
  private code = "";

  constructor(
    app: App,
    private readonly plugin: HomePagesPlugin,
    private readonly onCreated?: (kind: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("hp-modal");
    this.titleEl.setText("New custom widget from pasted code");
    this.contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "Paste widget JavaScript below. On confirm, the syntax is checked, the code is saved as a script file and takes effect right away."
    });

    const errorEl = this.contentEl.createDiv({ cls: "hp-paste-error is-hidden" });

    const textarea = this.contentEl.createEl("textarea", {
      cls: "hp-json-area",
      attr: { placeholder: "Paste module.exports = { kind: 'my-widget', ... } here...", rows: "16" }
    });
    textarea.addEventListener("input", () => {
      this.code = textarea.value;
      errorEl.addClass("is-hidden");
    });

    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) =>
        button.setButtonText("Check and register").setCta().onClick(async () => {
          const source = this.code.trim();
          if (!source) return;
          try {
            const def = await evaluateWidgetScript(source, this.app);
            const mgr = this.plugin.customWidgetManager;
            const folderPath = mgr.getFolder() || "_scripts/home-pages";
            const vault = this.app.vault;

            if (!this.plugin.settings.customWidgetsFolder) {
              this.plugin.settings.customWidgetsFolder = folderPath;
              await this.plugin.saveSettings();
            }

            const folder = vault.getAbstractFileByPath(folderPath);
            if (!folder) {
              try {
                await vault.createFolder(folderPath);
              } catch (err) {
                console.error("Home Pages: failed to create the custom widget folder", err);
                errorEl.setText(`Couldn't create folder: ${folderPath}`);
                errorEl.removeClass("is-hidden");
                return;
              }
            }

            const fileName = `${def.kind}.js`;
            const filePath = normalizePath(`${folderPath}/${fileName}`);
            const existing = vault.getAbstractFileByPath(filePath);
            let file: TFile;
            if (existing instanceof TFile) {
              await vault.modify(existing, source);
              file = existing;
            } else {
              file = await vault.create(filePath, source);
            }

            await mgr.loadFile(file, true);
            this.close();
            this.onCreated?.(def.kind);
          } catch (err) {
            errorEl.setText(`Check failed: ${err instanceof Error ? err.message : String(err)}`);
            errorEl.removeClass("is-hidden");
          }
        })
      );

    window.setTimeout(() => textarea.focus(), 50);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export interface DeleteWidgetOptions {
  kind: string;
  name: string;
  filePath: string;
  instancesCount: number;
}

/** Confirmation dialog for deleting a custom widget */
export class DeleteCustomWidgetModal extends Modal {
  private removeInstances = false;

  constructor(
    app: App,
    private readonly info: DeleteWidgetOptions,
    private readonly onConfirm: (options: { removeInstances: boolean }) => void | Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("hp-modal");
    this.titleEl.setText(`Delete custom widget: ${this.info.name}`);

    this.contentEl.createEl("p", {
      text: `Delete the custom widget "${this.info.name}" (${this.info.kind})?`
    });

    const meta = this.contentEl.createDiv({ cls: "hp-delete-meta" });
    meta.createDiv({ text: `Script file: ${this.info.filePath}` });
    meta.createDiv({ text: "This moves the .js script file to the trash and unregisters the widget." });

    if (this.info.instancesCount > 0) {
      new Setting(this.contentEl)
        .setName("Also remove its cards from every homepage")
        .setDesc(`${this.info.instancesCount} places currently use this widget. If unchecked, the cards stay as "Waiting for plugin" placeholders.`)
        .addToggle((toggle) =>
          toggle.setValue(this.removeInstances).onChange((val) => {
            this.removeInstances = val;
          })
        );
    }

    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText("Move to trash and delete")
          .setWarning()
          .onClick(async () => {
            this.close();
            await this.onConfirm({ removeInstances: this.removeInstances });
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Fuzzy picker (command palette) for choosing a custom widget to delete */
export class DeleteCustomWidgetSuggestModal extends FuzzySuggestModal<CustomWidgetInfo> {
  constructor(
    app: App,
    private readonly items: CustomWidgetInfo[],
    private readonly onChoose: (item: CustomWidgetInfo) => void
  ) {
    super(app);
    this.setPlaceholder("Choose a custom widget to delete...");
  }

  getItems(): CustomWidgetInfo[] {
    return this.items;
  }

  getItemText(item: CustomWidgetInfo): string {
    return `${item.name} (${item.kind}) - ${item.filePath}`;
  }

  onChooseItem(item: CustomWidgetInfo): void {
    this.onChoose(item);
  }
}
