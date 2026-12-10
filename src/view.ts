import { ItemView, Menu, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import type HomePagesPlugin from "./main";
import type { HomePage, WidgetInstance } from "./types";
import { createId } from "./utils/id";
import { openPath } from "./utils/vault";
import { AddWidgetModal, ConfirmModal, MAX_COLUMNS, MAX_ROWS, PromptModal, WidgetSettingsModal } from "./ui/modals";
import { PasteWidgetModal } from "./widgets/userLoader";
import { createWidgetInstance, getWidgetDefinition, getWidgetProvider, normalizeWidgetConfig, onRegistryChange, widgetDisplayTitle } from "./widgets/registry";
import { renderEmpty } from "./ui/dom";
import type { WidgetContext } from "./widgets/types";
import { animateLayout, moveBefore, PointerSorter } from "./ui/sortable";

export const VIEW_TYPE_HOME = "home-pages-en-view";
const REFRESH_DEBOUNCE_MS = 900;

const clampSpan = (value: number, max: number): number => Math.min(max, Math.max(1, Math.round(value)));

/** Render host for one card: owns the widget lifecycle (intervals, cleanup, stale async renders). */
class WidgetHost {
  private cleanups: Array<() => void> = [];
  private token = 0;
  bodyEl: HTMLElement;

  constructor(
    private readonly view: HomeView,
    public widget: WidgetInstance,
    public readonly cardEl: HTMLElement,
    private readonly subtitleEl: HTMLElement,
    private readonly actionsEl: HTMLElement
  ) {
    this.bodyEl = cardEl.createDiv({ cls: "hp-card-body" });
  }

  async render(): Promise<void> {
    this.dispose();
    this.token += 1;
    const token = this.token;
    const body = createDiv({ cls: "hp-card-body" });
    this.bodyEl.replaceWith(body);
    this.bodyEl = body;
    this.subtitleEl.setText("");
    this.actionsEl.empty();

    const definition = getWidgetDefinition(this.widget.kind);
    if (!definition) {
      const provider = this.widget.provider ?? getWidgetProvider(this.widget.kind);
      this.subtitleEl.setText("Waiting for plugin");
      renderEmpty(body, {
        icon: "plug",
        text: provider
          ? `This widget comes from the plugin "${provider}". It will appear once that plugin is enabled.`
          : `The widget type "${this.widget.kind}" comes from another plugin that isn't loaded yet; its settings are kept.`
      });
      return;
    }
    const view = this.view;
    const config = normalizeWidgetConfig<Record<string, unknown>>(this.widget);
    const ctx: WidgetContext<Record<string, unknown>> = {
      app: view.app,
      plugin: view.plugin,
      widget: this.widget,
      config,
      component: view,
      saveConfig: async (patch) => {
        Object.assign(config, patch);
        this.widget.config = { ...this.widget.config, ...patch };
        await view.plugin.saveSettings();
      },
      rerender: () => void this.render(),
      openPath: (path, options) => openPath(view.app, path, options),
      setSubtitle: (text) => {
        if (token === this.token) this.subtitleEl.setText(text);
      },
      addHeaderAction: (icon, label, onClick) => {
        const button = this.actionsEl.createEl("button", { cls: "hp-card-action clickable-icon", attr: { type: "button", "aria-label": label, title: label } });
        setIcon(button, icon);
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          onClick(event);
        });
        return button;
      },
      registerInterval: (callback, ms) => {
        const id = window.setInterval(callback, ms);
        this.cleanups.push(() => window.clearInterval(id));
      },
      registerCleanup: (callback) => this.cleanups.push(callback),
      isAlive: () => token === this.token && body.isConnected,
      isEditing: () => view.isEditing()
    };
    try {
      await definition.render(body, ctx);
    } catch (error) {
      console.error(`Home Pages: widget "${this.widget.kind}" failed to render`, error);
      if (token === this.token) {
        body.empty();
        body.createDiv({ cls: "hp-empty", text: "This widget failed to render; check its settings" });
      }
    }
  }

  dispose(): void {
    const cleanups = this.cleanups;
    this.cleanups = [];
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch (error) {
        console.error("Home Pages: cleanup failed", error);
      }
    }
  }
}

export class HomeView extends ItemView {
  private editing = false;
  private hosts = new Map<string, WidgetHost>();
  private rootEl!: HTMLElement;
  private tabsEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private refreshTimer: number | null = null;
  private cardSorter?: PointerSorter;
  private tabSorter?: PointerSorter;
  /** If a resize drag is in progress, cancel it and restore the original size. */
  private stopResize: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, readonly plugin: HomePagesPlugin) {
    super(leaf);
    this.navigation = true;
  }

  getViewType(): string {
    return VIEW_TYPE_HOME;
  }

  getDisplayText(): string {
    return this.plugin.getActivePage().name || "Home";
  }

  getIcon(): string {
    return "home";
  }

  isEditing(): boolean {
    return this.editing;
  }

  /** Tab title follows the page name (updateHeader isn't in the public types). */
  private updateHeader(): void {
    (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("hp-view");
    this.rootEl = this.contentEl.createDiv({ cls: "hp-root" });
    this.tabsEl = this.rootEl.createDiv({ cls: "hp-tabs" });
    this.toolbarEl = this.rootEl.createDiv({ cls: "hp-toolbar" });
    this.gridEl = this.rootEl.createDiv({ cls: "hp-grid" });

    this.addAction("refresh-cw", "Refresh", () => this.refreshWidgets());
    this.addAction("pencil", "Edit layout", () => this.toggleEditing());
    this.addAction("settings", "Plugin settings", () => this.plugin.openSettings());

    const schedule = (file?: unknown): void => {
      if (file instanceof TFile && !["md", "base", "canvas", "json"].includes(file.extension.toLowerCase())) return;
      this.scheduleRefresh();
    };
    this.registerEvent(this.app.vault.on("modify", schedule));
    this.registerEvent(this.app.vault.on("create", schedule));
    this.registerEvent(this.app.vault.on("delete", schedule));
    this.registerEvent(this.app.vault.on("rename", schedule));
    this.registerEvent(this.app.metadataCache.on("resolved", () => this.scheduleRefresh()));

    this.bindSorting();
    // When another plugin loads after the homepage, swap its placeholder cards for real content as soon as it registers.
    const offRegistry = onRegistryChange((kind) => this.refreshKind(kind));
    this.register(offRegistry);
    this.render();
  }

  async onClose(): Promise<void> {
    this.stopResize?.();
    this.cardSorter?.destroy();
    this.tabSorter?.destroy();
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    for (const host of this.hosts.values()) host.dispose();
    this.hosts.clear();
  }

  // ---- Rendering ----------------------------------------------------------------

  get page(): HomePage {
    return this.plugin.getActivePage();
  }

  /** Full redraw: page tabs, toolbar, grid and every widget. */
  render(): void {
    this.applyLayout();
    this.renderToolbar();
    this.renderGrid();
  }

  /** Update only layout styles and the tab bar, without redrawing widgets. */
  applyLayout(): void {
    const { rowHeight, gap, maxWidth } = this.plugin.settings;
    this.rootEl.style.setProperty("--hp-row", `${rowHeight}px`);
    this.rootEl.style.setProperty("--hp-gap", `${gap}px`);
    this.rootEl.style.setProperty("--hp-max-width", maxWidth > 0 ? `${maxWidth}px` : "none");
    this.rootEl.toggleClass("is-editing", this.editing);
    this.renderTabs();
    this.updateHeader();
  }

  private renderTabs(): void {
    this.tabSorter?.cancel();
    const { pages, alwaysShowPageTabs } = this.plugin.settings;
    this.tabsEl.empty();
    const show = alwaysShowPageTabs || pages.length > 1 || this.editing;
    this.tabsEl.toggleClass("is-hidden", !show);
    if (!show) return;
    for (const page of pages) {
      const tab = this.tabsEl.createEl("button", {
        cls: `hp-tab${page.id === this.page.id ? " is-active" : ""}`,
        text: page.name,
        attr: { type: "button", "data-id": page.id, title: this.editing ? "Drag tabs to reorder pages" : page.name }
      });
      tab.addEventListener("click", () => void this.switchPage(page.id));
      tab.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.showPageMenu(page, event);
      });
    }
    const add = this.tabsEl.createEl("button", { cls: "hp-tab hp-tab-add", attr: { type: "button", "aria-label": "New page", title: "New page" } });
    setIcon(add, "plus");
    add.addEventListener("click", () => {
      new PromptModal(this.app, { title: "New page", placeholder: "Page name" }, async (name) => {
        const page: HomePage = { id: createId("page"), name, widgets: [] };
        this.plugin.settings.pages.push(page);
        await this.switchPage(page.id);
      }).open();
    });
  }

  private renderToolbar(): void {
    this.toolbarEl.empty();
    this.toolbarEl.toggleClass("is-hidden", !this.editing);
    if (!this.editing) return;
    const hint = this.toolbarEl.createDiv({ cls: "hp-toolbar-hint" });
    setIcon(hint.createSpan({ cls: "hp-toolbar-hint-icon" }), "move");
    hint.createSpan({ text: "Drag card titles or page tabs to reorder, drag the bottom-right handle to resize (touch works too); the gear opens settings." });
    const actions = this.toolbarEl.createDiv({ cls: "hp-toolbar-actions" });
    const add = actions.createEl("button", { cls: "hp-button", attr: { type: "button" } });
    setIcon(add.createSpan({ cls: "hp-button-icon" }), "plus");
    add.createSpan({ text: "Add widget" });
    add.addEventListener("click", () => this.promptAddWidget());

    const paste = actions.createEl("button", { cls: "hp-button", attr: { type: "button", title: "Paste code to register and add a new widget" } });
    setIcon(paste.createSpan({ cls: "hp-button-icon" }), "code");
    paste.createSpan({ text: "Paste widget" });
    paste.addEventListener("click", () => this.promptPasteWidget());

    const done = actions.createEl("button", { cls: "hp-button mod-cta", attr: { type: "button" } });
    setIcon(done.createSpan({ cls: "hp-button-icon" }), "check");
    done.createSpan({ text: "Done" });
    done.addEventListener("click", () => this.toggleEditing(false));
  }

  private renderGrid(): void {
    this.stopResize?.();
    this.cardSorter?.cancel();
    for (const host of this.hosts.values()) host.dispose();
    this.hosts.clear();
    this.gridEl.empty();
    const widgets = this.page.widgets;
    if (widgets.length === 0) {
      const empty = this.gridEl.createDiv({ cls: "hp-grid-empty" });
      setIcon(empty.createDiv({ cls: "hp-grid-empty-icon" }), "layout-dashboard");
      empty.createDiv({ text: "This page has no widgets yet" });
      const button = empty.createEl("button", { cls: "hp-button mod-cta", text: "Add widget", attr: { type: "button" } });
      button.addEventListener("click", () => {
        if (!this.editing) this.toggleEditing(true);
        this.promptAddWidget();
      });
      return;
    }
    for (const widget of widgets) this.createCard(widget);
  }

  private createCard(widget: WidgetInstance, before?: HTMLElement): WidgetHost {
    const definition = getWidgetDefinition(widget.kind);
    const card = createDiv({ cls: `hp-card hp-card-${widget.kind}`, attr: { "data-id": widget.id } });
    if (before) this.gridEl.insertBefore(card, before);
    else this.gridEl.appendChild(card);
    card.style.setProperty("--hp-accent", definition?.accent ?? "#64748b");
    this.applyCardSize(card, widget);

    const header = card.createDiv({ cls: "hp-card-header" });
    const titleWrap = header.createDiv({ cls: "hp-card-title" });
    const grip = titleWrap.createSpan({ cls: "hp-card-grip", attr: { "aria-label": "Drag to reorder", title: "Drag to reorder widgets" } });
    setIcon(grip, "grip-vertical");
    setIcon(titleWrap.createSpan({ cls: "hp-card-icon" }), definition?.icon ?? "plug");
    titleWrap.createSpan({ cls: "hp-card-title-text", text: widgetDisplayTitle(widget) });
    const right = header.createDiv({ cls: "hp-card-header-right" });
    const subtitle = right.createSpan({ cls: "hp-card-subtitle" });
    const actions = right.createSpan({ cls: "hp-card-actions" });
    const gear = right.createEl("button", { cls: "hp-card-gear clickable-icon", attr: { type: "button", "aria-label": "Widget settings" } });
    setIcon(gear, "settings");
    gear.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openWidgetSettings(widget.id);
    });

    const host = new WidgetHost(this, widget, card, subtitle, actions);
    this.hosts.set(widget.id, host);
    this.renderEditBar(card, widget);
    const handle = card.createDiv({
      cls: "hp-card-resize",
      attr: { role: "button", tabindex: "0", "aria-label": "Drag to resize (arrow keys step one cell)", title: "Drag to resize" }
    });
    setIcon(handle, "move-diagonal-2");
    this.bindResize(handle, card, widget.id);
    void host.render();
    return host;
  }

  private applyCardSize(card: HTMLElement, widget: WidgetInstance): void {
    const w = Math.min(MAX_COLUMNS, Math.max(1, widget.w));
    const h = Math.min(MAX_ROWS, Math.max(1, widget.h));
    card.setAttribute("data-w", String(w));
    card.setAttribute("data-h", String(h));
    card.style.setProperty("--hp-card-w", String(w));
    card.style.setProperty("--hp-card-h", String(h));
  }

  private renderEditBar(card: HTMLElement, widget: WidgetInstance): void {
    card.querySelector(".hp-card-editbar")?.remove();
    const bar = card.createDiv({ cls: "hp-card-editbar" });
    const button = (icon: string, label: string, onClick: () => void, cls = ""): HTMLButtonElement => {
      const el = bar.createEl("button", { cls: `hp-editbtn ${cls}`.trim(), attr: { type: "button", "aria-label": label, title: label } });
      setIcon(el, icon);
      el.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick();
      });
      return el;
    };
    const group = (): HTMLElement => bar.createDiv({ cls: "hp-editbtn-group" });
    const order = group();
    order.appendChild(button("arrow-left", "Move earlier", () => void this.moveWidget(widget.id, -1)));
    order.appendChild(button("arrow-right", "Move later", () => void this.moveWidget(widget.id, 1)));
    const width = group();
    width.createSpan({ cls: "hp-editbtn-label", text: "W" });
    width.appendChild(button("minus", "Narrower", () => void this.resizeWidget(widget.id, -1, 0)));
    width.createSpan({ cls: "hp-editbtn-value", text: String(widget.w) });
    width.appendChild(button("plus", "Wider", () => void this.resizeWidget(widget.id, 1, 0)));
    const height = group();
    height.createSpan({ cls: "hp-editbtn-label", text: "H" });
    height.appendChild(button("minus", "Shorter", () => void this.resizeWidget(widget.id, 0, -1)));
    height.createSpan({ cls: "hp-editbtn-value", text: String(widget.h) });
    height.appendChild(button("plus", "Taller", () => void this.resizeWidget(widget.id, 0, 1)));
    const misc = group();
    misc.appendChild(button("settings", "Settings", () => this.openWidgetSettings(widget.id)));
    misc.appendChild(button("copy", "Duplicate widget", () => void this.duplicateWidget(widget.id)));
    misc.appendChild(button("trash-2", "Delete widget", () => this.removeWidget(widget.id), "hp-danger"));
  }

  // ---- Editing -------------------------------------------------------------

  toggleEditing(force?: boolean): void {
    const next = force ?? !this.editing;
    if (next === this.editing) return;
    this.stopResize?.();
    this.cardSorter?.cancel();
    this.tabSorter?.cancel();
    this.editing = next;
    this.rootEl.toggleClass("is-editing", this.editing);
    this.renderTabs();
    this.renderToolbar();
    if (this.page.widgets.length === 0) this.renderGrid();
  }

  promptAddWidget(): void {
    new AddWidgetModal(
      this.app,
      (kind) => this.insertWidget(kind),
      () => this.promptPasteWidget(),
      this.plugin
    ).open();
  }

  promptPasteWidget(): void {
    new PasteWidgetModal(this.app, this.plugin, (kind) => {
      // A new script is already placed on the homepage when it first loads, so just open its settings instead of adding it again.
      const existing = this.page.widgets.find((item) => item.kind === kind);
      if (existing) this.openWidgetSettings(existing.id);
      else this.insertWidget(kind);
    }).open();
  }

  private insertWidget(kind: string): void {
    const widget = createWidgetInstance(kind);
    const page = this.page;
    page.widgets.push(widget);
    void this.plugin.saveSettings().then(() => {
      if (page.widgets.length === 1) this.renderGrid();
      else this.createCard(widget);
      this.updateHeader();
      this.openWidgetSettings(widget.id);
    });
  }

  openWidgetSettings(id: string): void {
    const widget = this.page.widgets.find((item) => item.id === id);
    if (!widget) return;
    new WidgetSettingsModal(this.app, this.plugin, widget, async (updated) => {
      const page = this.page;
      const index = page.widgets.findIndex((item) => item.id === id);
      if (index < 0) return;
      page.widgets[index] = updated;
      await this.plugin.saveSettings();
      this.replaceCard(updated);
    }).open();
  }

  /** Redraw one card from new instance data (size, title, content). */
  private replaceCard(widget: WidgetInstance): void {
    const host = this.hosts.get(widget.id);
    if (!host) {
      this.createCard(widget);
      return;
    }
    host.widget = widget;
    this.applyCardSize(host.cardEl, widget);
    host.cardEl.querySelector(".hp-card-title-text")?.setText(widgetDisplayTitle(widget));
    this.renderEditBar(host.cardEl, widget);
    void host.render();
  }

  private async resizeWidget(id: string, dw: number, dh: number): Promise<void> {
    const widget = this.page.widgets.find((item) => item.id === id);
    if (!widget) return;
    await this.setWidgetSize(id, widget.w + dw, widget.h + dh);
  }

  private async setWidgetSize(id: string, w: number, h: number): Promise<void> {
    const widget = this.page.widgets.find((item) => item.id === id);
    if (!widget) return;
    widget.w = clampSpan(w, MAX_COLUMNS);
    widget.h = clampSpan(h, MAX_ROWS);
    const host = this.hosts.get(id);
    if (host) {
      this.animateCards(() => this.applyCardSize(host.cardEl, widget));
      this.renderEditBar(host.cardEl, widget);
    }
    await this.plugin.saveSettings();
  }

  private async moveWidget(id: string, delta: number): Promise<void> {
    const widgets = this.page.widgets;
    const index = widgets.findIndex((item) => item.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= widgets.length) return;
    [widgets[index], widgets[target]] = [widgets[target], widgets[index]];
    this.animateCards(() => this.reorderCards());
    await this.plugin.saveSettings();
  }

  private async reorderWidget(id: string, beforeId: string | null): Promise<void> {
    const widgets = this.page.widgets;
    if (!moveBefore(widgets, id, beforeId)) return;
    this.reorderCards();
    await this.plugin.saveSettings();
  }

  /** When the layout changes, slide other cards smoothly to their new spots (jump instead if reduced motion is requested). */
  private animateCards(mutate: () => void): void {
    animateLayout(this.gridEl, ".hp-card", mutate);
  }

  /** Reorder existing card DOM to match the widgets array, without redrawing content. */
  private reorderCards(): void {
    for (const widget of this.page.widgets) {
      const host = this.hosts.get(widget.id);
      if (host) this.gridEl.appendChild(host.cardEl);
    }
  }

  private async duplicateWidget(id: string): Promise<void> {
    const widgets = this.page.widgets;
    const index = widgets.findIndex((item) => item.id === id);
    if (index < 0) return;
    const source = widgets[index];
    const copy: WidgetInstance = { ...source, id: createId(source.kind), config: JSON.parse(JSON.stringify(source.config)) as Record<string, unknown> };
    widgets.splice(index + 1, 0, copy);
    await this.plugin.saveSettings();
    const next = widgets[index + 2];
    this.createCard(copy, next ? this.hosts.get(next.id)?.cardEl : undefined);
  }

  private removeWidget(id: string): void {
    const widget = this.page.widgets.find((item) => item.id === id);
    if (!widget) return;
    new ConfirmModal(this.app, { title: "Delete widget", message: `Delete "${widgetDisplayTitle(widget)}"?`, confirmText: "Delete", danger: true }, async () => {
      const page = this.page;
      page.widgets = page.widgets.filter((item) => item.id !== id);
      await this.plugin.saveSettings();
      const host = this.hosts.get(id);
      host?.dispose();
      host?.cardEl.remove();
      this.hosts.delete(id);
      if (page.widgets.length === 0) this.renderGrid();
    }).open();
  }

  // ---- Pages ----------------------------------------------------------------

  async switchPage(id: string): Promise<void> {
    if (!this.plugin.settings.pages.some((page) => page.id === id)) return;
    this.stopResize?.();
    this.cardSorter?.cancel();
    this.tabSorter?.cancel();
    this.plugin.settings.activePageId = id;
    await this.plugin.saveSettings();
    this.render();
  }

  private showPageMenu(page: HomePage, event: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle("Rename").setIcon("pencil").onClick(() => {
      new PromptModal(this.app, { title: "Rename page", value: page.name }, async (name) => {
        page.name = name;
        await this.plugin.saveSettings();
        this.applyLayout();
      }).open();
    }));
    menu.addItem((item) => item.setTitle("Move left").setIcon("arrow-left").onClick(() => void this.movePage(page.id, -1)));
    menu.addItem((item) => item.setTitle("Move right").setIcon("arrow-right").onClick(() => void this.movePage(page.id, 1)));
    menu.addSeparator();
    menu.addItem((item) => item.setTitle("Delete page").setIcon("trash-2").setDisabled(this.plugin.settings.pages.length <= 1).onClick(() => {
      new ConfirmModal(this.app, { title: "Delete page", message: `Delete the page "${page.name}" and its ${page.widgets.length} widgets?`, confirmText: "Delete", danger: true }, async () => {
        const settings = this.plugin.settings;
        settings.pages = settings.pages.filter((item) => item.id !== page.id);
        if (settings.activePageId === page.id) settings.activePageId = settings.pages[0].id;
        await this.plugin.saveSettings();
        this.render();
      }).open();
    }));
    menu.showAtMouseEvent(event);
  }

  private async movePage(id: string, delta: number): Promise<void> {
    const pages = this.plugin.settings.pages;
    const index = pages.findIndex((page) => page.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= pages.length) return;
    [pages[index], pages[target]] = [pages[target], pages[index]];
    this.renderTabs();
    await this.plugin.saveSettings();
  }

  private async reorderPage(id: string, beforeId: string | null): Promise<void> {
    if (!moveBefore(this.plugin.settings.pages, id, beforeId)) return;
    this.renderTabs();
    await this.plugin.saveSettings();
  }

  // ---- Refresh ----------------------------------------------------------------

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      // Postpone refresh while the user is typing in a card (e.g. adding a task) so the input isn't destroyed.
      const active = document.activeElement;
      if (active && this.contentEl.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
        this.scheduleRefresh();
        return;
      }
      this.refreshWidgets();
    }, REFRESH_DEBOUNCE_MS);
  }

  /** Redraw only one widget kind (including title bar icon / name). */
  refreshKind(kind: string): void {
    for (const host of this.hosts.values()) {
      if (host.widget.kind !== kind) continue;
      const definition = getWidgetDefinition(kind);
      const icon = host.cardEl.querySelector(".hp-card-icon");
      if (icon instanceof HTMLElement) {
        icon.empty();
        setIcon(icon, definition?.icon ?? "plug");
      }
      host.cardEl.style.setProperty("--hp-accent", definition?.accent ?? "#64748b");
      host.cardEl.querySelector(".hp-card-title-text")?.setText(widgetDisplayTitle(host.widget));
      void host.render();
    }
  }

  /** Redraw all widget content (layout untouched). */
  refreshWidgets(): void {
    for (const host of this.hosts.values()) {
      const definition = getWidgetDefinition(host.widget.kind);
      if (definition?.liveRefresh === false) continue;
      void host.render();
    }
  }

  // ---- Drag to resize -------------------------------------------------------------

  /**
   * Bottom-right handle: drag to resize, snapping width to columns and height to rows; release to save. Esc or a lost pointer restores the original size.
   * On narrow screens the grid isn't 12 columns and cards fill the row, so only height can change. With the handle focused, arrow keys step one cell.
   */
  private bindResize(handle: HTMLElement, card: HTMLElement, id: string): void {
    handle.addEventListener("keydown", (event) => {
      if (!this.editing) return;
      const widget = this.page.widgets.find((item) => item.id === id);
      const delta: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const step = delta[event.key];
      if (!widget || !step) return;
      event.preventDefault();
      void this.setWidgetSize(id, widget.w + step[0], widget.h + step[1]);
    });
    handle.addEventListener("pointerdown", (event) => {
      if (!this.editing || event.button !== 0 || !event.isPrimary || this.stopResize) return;
      const widget = this.page.widgets.find((item) => item.id === id);
      if (!widget) return;
      event.preventDefault();
      event.stopPropagation();
      this.cardSorter?.cancel();

      const grid = getComputedStyle(this.gridEl);
      const tracks = grid.gridTemplateColumns.split(" ").filter(Boolean);
      const colUnit = (parseFloat(tracks[0]) || 0) + (parseFloat(grid.columnGap) || 0);
      const rowUnit = (parseFloat(grid.gridAutoRows) || this.plugin.settings.rowHeight) + (parseFloat(grid.rowGap) || 0);
      const lockWidth = tracks.length !== MAX_COLUMNS || colUnit <= 0;
      const start = { x: event.clientX, y: event.clientY, w: widget.w, h: widget.h };
      let size = { w: widget.w, h: widget.h };

      const badge = card.createDiv({ cls: "hp-card-size-badge" });
      // The dashed outline follows the pointer pixel by pixel, the card snaps to columns / rows, and other cards slide out of the way.
      const startRect = card.getBoundingClientRect();
      const frame = this.rootEl.createDiv({ cls: "hp-resize-frame" });
      const minWidth = lockWidth ? startRect.width : Math.max(24, colUnit - (parseFloat(grid.columnGap) || 0));
      const minHeight = Math.max(24, rowUnit - (parseFloat(grid.rowGap) || 0));
      const moveFrame = (x: number, y: number): void => {
        const root = this.rootEl.getBoundingClientRect();
        frame.style.transform = `translate3d(${startRect.left - root.left}px, ${startRect.top - root.top}px, 0)`;
        frame.style.width = `${Math.max(minWidth, lockWidth ? startRect.width : startRect.width + x - start.x)}px`;
        frame.style.height = `${Math.max(minHeight, startRect.height + y - start.y)}px`;
      };
      const paint = (): void => {
        badge.setText(lockWidth ? `${size.h} rows high` : `${size.w} cols × ${size.h} rows`);
        this.animateCards(() => this.applyCardSize(card, { ...widget, ...size }));
      };
      card.addClass("is-resizing");
      this.rootEl.addClass("is-resizing");
      handle.setPointerCapture(event.pointerId);
      moveFrame(start.x, start.y);
      badge.setText(lockWidth ? `${size.h} rows high` : `${size.w} cols × ${size.h} rows`);

      const onMove = (move: PointerEvent): void => {
        if (move.pointerId !== event.pointerId) return;
        move.preventDefault();
        moveFrame(move.clientX, move.clientY);
        const w = lockWidth ? start.w : clampSpan(start.w + Math.round((move.clientX - start.x) / colUnit), MAX_COLUMNS);
        const h = clampSpan(start.h + Math.round((move.clientY - start.y) / rowUnit), MAX_ROWS);
        if (w === size.w && h === size.h) return;
        size = { w, h };
        paint();
      };
      const finish = (commit: boolean): void => {
        this.stopResize = null;
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onCancel);
        handle.removeEventListener("lostpointercapture", onCancel);
        handle.ownerDocument.removeEventListener("keydown", onKey, true);
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
        badge.remove();
        frame.remove();
        card.removeClass("is-resizing");
        this.rootEl.removeClass("is-resizing");
        if (commit && (size.w !== start.w || size.h !== start.h)) void this.setWidgetSize(id, size.w, size.h);
        else this.animateCards(() => this.applyCardSize(card, widget));
      };
      const onUp = (up: PointerEvent): void => {
        if (up.pointerId === event.pointerId) finish(true);
      };
      const onCancel = (cancel: PointerEvent): void => {
        if (cancel.pointerId === event.pointerId) finish(false);
      };
      const onKey = (key: KeyboardEvent): void => {
        if (key.key !== "Escape") return;
        key.preventDefault();
        key.stopPropagation();
        finish(false);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onCancel);
      handle.addEventListener("lostpointercapture", onCancel);
      handle.ownerDocument.addEventListener("keydown", onKey, true);
      this.stopResize = () => finish(false);
    });
  }

  // ---- Drag to reorder -------------------------------------------------------------

  private bindSorting(): void {
    this.cardSorter = new PointerSorter(this.gridEl, {
      itemSelector: ".hp-card",
      canStart: (event, card) => {
        if (!this.editing) return false;
        const target = event.target as Element;
        if (target.closest("button, input, textarea, select, a, [contenteditable], .hp-card-editbar, .hp-card-resize")) return false;
        // Touch scrolling remains available in the body; the title/grip starts a drag.
        return event.pointerType === "mouse" || target.closest(".hp-card-header")?.closest(".hp-card") === card;
      },
      onReorder: (id, beforeId) => void this.reorderWidget(id, beforeId),
      scrollContainer: this.contentEl
    });
    this.tabSorter = new PointerSorter(this.tabsEl, {
      itemSelector: ".hp-tab[data-id]",
      canStart: () => this.editing,
      onReorder: (id, beforeId) => void this.reorderPage(id, beforeId),
      scrollContainer: this.contentEl
    });
  }
}
