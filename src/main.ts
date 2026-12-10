import { Notice, Plugin, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, HomePagesSettingTab, createDefaultPage, sanitizeSettings } from "./settings";
import { createWidgetInstance } from "./widgets/registry";
import { resumePomodoroTimers } from "./widgets/pomodoro";
import { createApi, type HomePagesApi } from "./api";
import type { HomePage, HomePagesSettings, WidgetKind } from "./types";
import { HomeView, VIEW_TYPE_HOME } from "./view";
import { CustomWidgetManager, DeleteCustomWidgetSuggestModal, PasteWidgetModal } from "./widgets/userLoader";

type SettingApp = { setting?: { open: () => void; openTabById: (id: string) => void } };

export default class HomePagesPlugin extends Plugin {
  settings: HomePagesSettings = { ...DEFAULT_SETTINGS, pages: [createDefaultPage()] };
  /** Public API: other plugins use app.plugins.plugins["home-pages-en"].api to register their own homepage widgets. */
  api: HomePagesApi = createApi(this);
  /** Custom script widget manager: scans the folder, hot-reloads, generates the example. */
  readonly customWidgetManager = new CustomWidgetManager(this);
  private saveTimer: number | null = null;
  private pendingSave: Promise<void> | null = null;
  private resolveSave: (() => void) | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    // Pomodoro: resume a timer that was still running (it alerts on time even if the homepage isn't open).
    resumePomodoroTimers(this);

    this.registerView(VIEW_TYPE_HOME, (leaf) => new HomeView(leaf, this));
    this.addRibbonIcon("home", "Open homepage", () => void this.openHome());
    this.addCommand({ id: "open-home", name: "Open homepage", callback: () => void this.openHome() });
    this.addCommand({
      id: "toggle-edit-layout",
      name: "Edit homepage layout",
      checkCallback: (checking) => {
        const view = this.getActiveHomeView();
        if (!view) return false;
        if (!checking) view.toggleEditing();
        return true;
      }
    });
    this.addCommand({
      id: "next-page",
      name: "Switch to the next homepage page",
      checkCallback: (checking) => {
        const view = this.getActiveHomeView();
        if (!view || this.settings.pages.length < 2) return false;
        if (!checking) {
          const pages = this.settings.pages;
          const index = pages.findIndex((page) => page.id === this.settings.activePageId);
          void view.switchPage(pages[(index + 1) % pages.length].id);
        }
        return true;
      }
    });
    this.addCommand({
      id: "paste-custom-widget",
      name: "New custom widget from pasted code",
      callback: () => new PasteWidgetModal(this.app, this).open()
    });
    this.addCommand({
      id: "delete-custom-widget",
      name: "Delete a custom widget",
      callback: () => {
        const widgets = this.customWidgetManager.getLoadedWidgets();
        if (widgets.length === 0) {
          new Notice("No custom widgets are loaded");
          return;
        }
        if (widgets.length === 1) {
          this.customWidgetManager.promptDeleteWidget(widgets[0].kind);
          return;
        }
        new DeleteCustomWidgetSuggestModal(this.app, widgets, (item) => {
          this.customWidgetManager.promptDeleteWidget(item.kind);
        }).open();
      }
    });
    this.addSettingTab(new HomePagesSettingTab(this.app, this));

    // Tell plugins that load later or are listening: widgets can be registered now.
    (this.app.workspace as unknown as { trigger(name: string, ...data: unknown[]): void }).trigger("home-pages-en:ready", this.api);

    this.customWidgetManager.registerWatcher();
    this.app.workspace.onLayoutReady(async () => {
      await this.customWidgetManager.loadAll(true);
      if (this.settings.openOnStartup && this.getHomeLeaves().length === 0) void this.openHome();
    });
  }

  onunload(): void {
    this.customWidgetManager.unloadAll();
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
      const resolve = this.resolveSave;
      this.pendingSave = null;
      this.resolveSave = null;
      void this.saveData(this.settings).finally(() => resolve?.());
    }
  }

  // ---- Settings ----------------------------------------------------------------

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as unknown;
    this.settings = sanitizeSettings(raw);
  }

  /** Coalesce saves in quick succession so dragging / habit check-ins don't hammer the disk. */
  saveSettings(): Promise<void> {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    if (!this.pendingSave) {
      this.pendingSave = new Promise<void>((resolve) => {
        this.resolveSave = resolve;
      });
    }
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      const resolve = this.resolveSave;
      this.pendingSave = null;
      this.resolveSave = null;
      this.saveData(this.settings)
        .catch((error) => console.error("Home Pages: failed to save settings", error))
        .finally(() => resolve?.());
    }, 200);
    return this.pendingSave;
  }

  getActivePage(): HomePage {
    const { pages, activePageId } = this.settings;
    const page = pages.find((item) => item.id === activePageId);
    if (page) return page;
    if (pages.length === 0) pages.push(createDefaultPage());
    this.settings.activePageId = pages[0].id;
    return pages[0];
  }

  openSettings(): void {
    const setting = (this.app as unknown as SettingApp).setting;
    setting?.open();
    setting?.openTabById(this.manifest.id);
  }

  // ---- Views ----------------------------------------------------------------

  getHomeLeaves(): WorkspaceLeaf[] {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE_HOME);
  }

  getActiveHomeView(): HomeView | null {
    const view = this.app.workspace.getActiveViewOfType(HomeView);
    return view ?? null;
  }

  async openHome(): Promise<void> {
    const existing = this.getHomeLeaves()[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      return;
    }
    const leaf = this.settings.openInNewTab ? this.app.workspace.getLeaf("tab") : this.app.workspace.getLeaf(false);
    await leaf.setViewState({ type: VIEW_TYPE_HOME, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  refreshViews(options: { layoutOnly?: boolean; kind?: string } = {}): void {
    for (const leaf of this.getHomeLeaves()) {
      const view = leaf.view;
      if (!(view instanceof HomeView)) continue;
      if (options.layoutOnly) view.applyLayout();
      else if (options.kind) view.refreshKind(options.kind);
      else view.render();
    }
  }
}
