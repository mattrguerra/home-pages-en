import { App, Modal, Notice, PluginSettingTab, Setting, TFile } from "obsidian";
import type HomePagesPlugin from "./main";
import type { HomePage, HomePagesSettings, WidgetInstance } from "./types";
import { createId } from "./utils/id";
import { ConfirmModal, MAX_COLUMNS, MAX_ROWS, PromptModal } from "./ui/modals";
import { addPathSetting } from "./ui/settingHelpers";
import { createWidgetInstance, isWidgetKind } from "./widgets/registry";
import { PasteWidgetModal } from "./widgets/userLoader";

export const SETTINGS_VERSION = 1;

export const DEFAULT_SETTINGS: HomePagesSettings = {
  version: SETTINGS_VERSION,
  pages: [],
  activePageId: "",
  openOnStartup: true,
  openInNewTab: true,
  rowHeight: 40,
  gap: 16,
  maxWidth: 1400,
  alwaysShowPageTabs: true,
  customWidgetsFolder: "",
  autoAddCustomWidgets: true,
  seenCustomWidgetKinds: []
};

/** Default homepage layout. */
export function createDefaultPage(name = "Home"): HomePage {
  return {
    id: createId("page"),
    name,
    widgets: [
      createWidgetInstance("hero", { w: 12, h: 4, title: "Welcome back" }),
      createWidgetInstance("recent", { w: 4, h: 6 }),
      createWidgetInstance("quicklinks", { w: 4, h: 6 }),
      createWidgetInstance("countdown", { w: 4, h: 3, title: "Launch day" }),
      createWidgetInstance("quote", { w: 4, h: 3 }),
      createWidgetInstance("kanban", { w: 6, h: 7, title: "Today's tasks" }),
      createWidgetInstance("habit", { w: 6, h: 7 }),
      createWidgetInstance("stats", { w: 6, h: 4 }),
      createWidgetInstance("onthisday", { w: 6, h: 3 })
    ]
  };
}

export function sanitizeWidget(raw: unknown): WidgetInstance | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<WidgetInstance>;
  if (!isWidgetKind(value.kind)) return null;
  const widget = createWidgetInstance(value.kind, {
    id: typeof value.id === "string" && value.id ? value.id : undefined,
    title: typeof value.title === "string" && value.title.trim() ? value.title.trim() : undefined,
    w: clamp(value.w, 1, MAX_COLUMNS),
    h: clamp(value.h, 1, MAX_ROWS),
    config: value.config && typeof value.config === "object" ? value.config : {}
  });
  if (typeof value.provider === "string" && value.provider.trim()) widget.provider = value.provider.trim();
  return widget;
}

export function sanitizePage(raw: unknown, fallbackName: string): HomePage | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<HomePage>;
  const widgets = Array.isArray(value.widgets)
    ? value.widgets.map(sanitizeWidget).filter((widget): widget is WidgetInstance => widget !== null)
    : [];
  return {
    id: typeof value.id === "string" && value.id ? value.id : createId("page"),
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : fallbackName,
    widgets
  };
}

export function sanitizeSettings(raw: unknown): HomePagesSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<HomePagesSettings>;
  const pages = Array.isArray(value.pages)
    ? value.pages.map((page, index) => sanitizePage(page, `Page ${index + 1}`)).filter((page): page is HomePage => page !== null)
    : [];
  const settings: HomePagesSettings = {
    version: SETTINGS_VERSION,
    pages: pages.length > 0 ? pages : [createDefaultPage()],
    activePageId: typeof value.activePageId === "string" ? value.activePageId : "",
    openOnStartup: value.openOnStartup ?? DEFAULT_SETTINGS.openOnStartup,
    openInNewTab: value.openInNewTab ?? DEFAULT_SETTINGS.openInNewTab,
    rowHeight: clamp(value.rowHeight, 24, 96) ?? DEFAULT_SETTINGS.rowHeight,
    gap: clamp(value.gap, 4, 40) ?? DEFAULT_SETTINGS.gap,
    maxWidth: clamp(value.maxWidth, 0, 4000) ?? DEFAULT_SETTINGS.maxWidth,
    alwaysShowPageTabs: value.alwaysShowPageTabs ?? DEFAULT_SETTINGS.alwaysShowPageTabs,
    customWidgetsFolder:
      typeof value.customWidgetsFolder === "string" ? value.customWidgetsFolder.trim() : DEFAULT_SETTINGS.customWidgetsFolder,
    autoAddCustomWidgets: value.autoAddCustomWidgets ?? DEFAULT_SETTINGS.autoAddCustomWidgets,
    seenCustomWidgetKinds: Array.isArray(value.seenCustomWidgetKinds)
      ? [...new Set(value.seenCustomWidgetKinds.filter((kind): kind is string => typeof kind === "string"))]
      : []
  };
  if (!settings.pages.some((page) => page.id === settings.activePageId)) settings.activePageId = settings.pages[0].id;
  return settings;
}

function clamp(value: unknown, min: number, max: number): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export class HomePagesSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: HomePagesPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("hp-settings-tab");
    const settings = this.plugin.settings;

    new Setting(containerEl).setName("Open homepage on startup")
      .setDesc("Open the homepage dashboard once Obsidian has started.")
      .addToggle((toggle) => toggle.setValue(settings.openOnStartup).onChange(async (value) => {
        settings.openOnStartup = value;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl).setName("Open in a new tab")
      .setDesc("When off, opening the homepage reuses the current tab.")
      .addToggle((toggle) => toggle.setValue(settings.openInNewTab).onChange(async (value) => {
        settings.openInNewTab = value;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl).setName("Grid layout").setHeading();
    new Setting(containerEl).setName("Row height").setDesc("Widget height is measured in rows; this sets how many pixels a row is.")
      .addSlider((slider) => slider.setLimits(24, 96, 2).setValue(settings.rowHeight).setDynamicTooltip().onChange(async (value) => {
        settings.rowHeight = value;
        await this.plugin.saveSettings();
        this.plugin.refreshViews({ layoutOnly: true });
      }));
    new Setting(containerEl).setName("Gap").setDesc("Space between widgets (pixels).")
      .addSlider((slider) => slider.setLimits(4, 40, 2).setValue(settings.gap).setDynamicTooltip().onChange(async (value) => {
        settings.gap = value;
        await this.plugin.saveSettings();
        this.plugin.refreshViews({ layoutOnly: true });
      }));
    new Setting(containerEl).setName("Maximum content width").setDesc("Pixels; 0 fills the window.")
      .addText((text) => text.setValue(String(settings.maxWidth)).onChange(async (value) => {
        const parsed = clamp(value, 0, 4000);
        if (parsed === undefined) return;
        settings.maxWidth = parsed;
        await this.plugin.saveSettings();
        this.plugin.refreshViews({ layoutOnly: true });
      }));
    new Setting(containerEl).setName("Always show the page tab bar")
      .setDesc("When off, it only shows with several pages or in edit mode. The + at the end of the bar creates a page.")
      .addToggle((toggle) => toggle.setValue(settings.alwaysShowPageTabs).onChange(async (value) => {
        settings.alwaysShowPageTabs = value;
        await this.plugin.saveSettings();
        this.plugin.refreshViews({ layoutOnly: true });
      }));

    new Setting(containerEl).setName("Pages").setHeading();
    containerEl.createEl("p", { cls: "setting-item-description", text: "You can create several homepages (e.g. Work and Life) and switch between them with the tab bar at the top. Add, reorder, resize and configure widgets from the homepage with Edit layout." });
    for (const page of settings.pages) {
      const row = new Setting(containerEl).setName(page.name).setDesc(`${page.widgets.length} widgets${page.id === settings.activePageId ? " · current" : ""}`);
      row.addButton((button) => button.setButtonText("Rename").onClick(() => {
        new PromptModal(this.app, { title: "Rename page", value: page.name }, async (value) => {
          page.name = value;
          await this.plugin.saveSettings();
          this.plugin.refreshViews({ layoutOnly: true });
          this.display();
        }).open();
      }));
      row.addButton((button) => button.setButtonText("Duplicate").onClick(async () => {
        const copy = sanitizePage({ ...page, id: undefined, name: `${page.name} copy`, widgets: page.widgets.map((widget) => ({ ...widget, id: undefined })) }, `${page.name} copy`);
        if (!copy) return;
        settings.pages.push(copy);
        await this.plugin.saveSettings();
        this.plugin.refreshViews({ layoutOnly: true });
        this.display();
      }));
      row.addButton((button) => {
        button.setButtonText("Delete").setWarning().onClick(() => {
          new ConfirmModal(this.app, { title: "Delete page", message: `Delete the page "${page.name}" and its ${page.widgets.length} widgets?`, confirmText: "Delete", danger: true }, async () => {
            settings.pages = settings.pages.filter((item) => item.id !== page.id);
            if (settings.pages.length === 0) settings.pages.push(createDefaultPage());
            if (settings.activePageId === page.id) settings.activePageId = settings.pages[0].id;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
            this.display();
          }).open();
        });
        button.setDisabled(settings.pages.length <= 1);
      });
    }
    new Setting(containerEl)
      .addButton((button) => button.setButtonText("+ New blank page").onClick(() => {
        new PromptModal(this.app, { title: "New page", placeholder: "Page name" }, async (value) => {
          settings.pages.push({ id: createId("page"), name: value, widgets: [] });
          await this.plugin.saveSettings();
          this.plugin.refreshViews({ layoutOnly: true });
          this.display();
        }).open();
      }))
      .addButton((button) => button.setButtonText("+ New page with default layout").onClick(() => {
        new PromptModal(this.app, { title: "New page", placeholder: "Page name", value: "Home" }, async (value) => {
          settings.pages.push(createDefaultPage(value));
          await this.plugin.saveSettings();
          this.plugin.refreshViews({ layoutOnly: true });
          this.display();
        }).open();
      }));

    new Setting(containerEl).setName("Custom widgets").setHeading();
    addPathSetting(containerEl, this.app, {
      name: "Custom widget folder",
      desc: "Vault folder holding custom widget JavaScript (.js) files. Changes take effect on save, with hot reload.",
      placeholder: "_scripts/home-pages",
      value: settings.customWidgetsFolder,
      suggest: { folders: true, files: false },
      onChange: (value) => {
        settings.customWidgetsFolder = value.trim();
      },
      onCommit: (value) => {
        settings.customWidgetsFolder = value.trim();
        void (async () => {
          await this.plugin.saveSettings();
          await this.plugin.customWidgetManager.loadAll();
        })();
      }
    });
    new Setting(containerEl).setName("Add new widgets to the homepage")
      .setDesc("When a new script in the folder first loads, put it on the current homepage. Deleting the card and editing the script later won't add it back.")
      .addToggle((toggle) => toggle.setValue(settings.autoAddCustomWidgets).onChange(async (value) => {
        settings.autoAddCustomWidgets = value;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName("Build and register widgets")
      .setDesc("Create a widget from pasted code, generate an example file, or rescan for changed scripts.")
      .addButton((button) =>
        button.setButtonText("📋 New widget from pasted code").setCta().onClick(() => {
          new PasteWidgetModal(this.app, this.plugin).open();
        })
      )
      .addButton((button) =>
        button.setButtonText("📄 Generate example").onClick(async () => {
          await this.plugin.customWidgetManager.createDemoTemplate();
          this.display();
        })
      )
      .addButton((button) =>
        button.setButtonText("🔄 Rescan").onClick(async () => {
          const count = await this.plugin.customWidgetManager.loadAll();
          new Notice(`Home Pages: loaded ${count} custom widgets`);
        })
      );

    const loadedCustomWidgets = this.plugin.customWidgetManager.getLoadedWidgets();
    new Setting(containerEl).setName("Installed custom widgets").setHeading();
    if (loadedCustomWidgets.length === 0) {
      new Setting(containerEl)
        .setName("No custom widgets loaded")
        .setDesc("No registered JavaScript widgets were found in the custom widget folder. Use the buttons above to paste code or generate an example.");
    } else {
      for (const w of loadedCustomWidgets) {
        new Setting(containerEl)
          .setName(w.name)
          .setDesc(`${w.description ? `${w.description} — ` : ""}ID: ${w.kind} | File: ${w.filePath}`)
          .addButton((button) =>
            button.setButtonText("📄 Open code").onClick(async () => {
              const file = this.app.vault.getAbstractFileByPath(w.filePath);
              if (file instanceof TFile) {
                const leaf = this.app.workspace.getLeaf(false);
                await leaf.openFile(file);
              } else {
                new Notice(`File not found: ${w.filePath}`);
              }
            })
          )
          .addButton((button) =>
            button
              .setButtonText("🗑️ Delete")
              .setWarning()
              .onClick(() => {
                this.plugin.customWidgetManager.promptDeleteWidget(w.kind, () => {
                  this.display();
                });
              })
          );
      }
    }

    new Setting(containerEl).setName("Backup and transfer").setHeading();
    new Setting(containerEl).setName("Export layout").setDesc("Copy every page and widget setting as JSON.")
      .addButton((button) => button.setButtonText("Copy to clipboard").onClick(async () => {
        const payload = JSON.stringify({ version: SETTINGS_VERSION, pages: settings.pages }, null, 2);
        try {
          await navigator.clipboard.writeText(payload);
          new Notice("Layout JSON copied");
        } catch {
          new TextModal(this.app, "Export layout", payload).open();
        }
      }));
    new Setting(containerEl).setName("Import layout").setDesc("Paste previously exported JSON; imported pages are added after the existing ones.")
      .addButton((button) => button.setButtonText("Paste to import").onClick(() => {
        new ImportModal(this.app, async (text) => {
          try {
            const parsed = JSON.parse(text) as { pages?: unknown } | unknown[];
            const rawPages = Array.isArray(parsed) ? parsed : Array.isArray(parsed.pages) ? ((parsed as { pages: unknown[] }).pages) : [parsed];
            const pages = rawPages
              .map((page, index) => sanitizePage(page, `Imported page ${index + 1}`))
              .filter((page): page is HomePage => page !== null)
              .map((page) => ({ ...page, id: createId("page"), widgets: page.widgets.map((widget) => ({ ...widget, id: createId(widget.kind) })) }));
            if (pages.length === 0) throw new Error("No pages to import");
            settings.pages.push(...pages);
            await this.plugin.saveSettings();
            this.plugin.refreshViews({ layoutOnly: true });
            this.display();
            new Notice(`Imported ${pages.length} pages`);
          } catch (error) {
            new Notice(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }).open();
      }));
    new Setting(containerEl).setName("Reset to default layout").setDesc("Deletes every page and recreates the default homepage (local data like habit check-ins is cleared too).")
      .addButton((button) => button.setButtonText("Reset").setWarning().onClick(() => {
        new ConfirmModal(this.app, { title: "Reset layout", message: "Delete every page and restore the default homepage? This can't be undone.", confirmText: "Reset", danger: true }, async () => {
          settings.pages = [createDefaultPage()];
          settings.activePageId = settings.pages[0].id;
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
          this.display();
        }).open();
      }));
  }
}

class TextModal extends Modal {
  constructor(app: App, private readonly title: string, private readonly text: string) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.title);
    const area = this.contentEl.createEl("textarea", { cls: "hp-json-area" });
    area.value = this.text;
    area.readOnly = true;
    area.rows = 18;
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class ImportModal extends Modal {
  constructor(app: App, private readonly onSubmit: (text: string) => Promise<void>) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("Import layout JSON");
    const area = this.contentEl.createEl("textarea", { cls: "hp-json-area", attr: { placeholder: "Paste JSON here" } });
    area.rows = 16;
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText("Import").setCta().onClick(async () => {
        const text = area.value.trim();
        if (!text) return;
        await this.onSubmit(text);
        this.close();
      }));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
