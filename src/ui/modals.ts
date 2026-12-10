import { App, Modal, Setting, setIcon } from "obsidian";
import type HomePagesPlugin from "../main";
import type { WidgetInstance, WidgetKind } from "../types";
import { getWidgetDefinition, isBuiltinKind, listWidgetDefinitions, normalizeWidgetConfig } from "../widgets/registry";
import type { WidgetSettingsContext } from "../widgets/types";

export const MAX_COLUMNS = 12;
export const MAX_ROWS = 30;

/** Settings dialog for one widget: common items (title / size) + the widget's own; nothing is written until Save. */
export class WidgetSettingsModal extends Modal {
  private draft: WidgetInstance;
  private draftConfig: Record<string, unknown>;
  private bodyEl!: HTMLElement;

  constructor(
    app: App,
    private readonly plugin: HomePagesPlugin,
    widget: WidgetInstance,
    private readonly onSave: (updated: WidgetInstance) => void | Promise<void>
  ) {
    super(app);
    this.draft = { ...widget, config: { ...widget.config } };
    this.draftConfig = normalizeWidgetConfig(widget);
  }

  onOpen(): void {
    const definition = getWidgetDefinition(this.draft.kind);
    this.modalEl.addClass("hp-modal");
    this.titleEl.setText(`Widget settings · ${definition?.name ?? this.draft.kind}`);
    this.bodyEl = this.contentEl.createDiv({ cls: "hp-modal-body" });
    this.renderBody();

    const footer = this.contentEl.createDiv({ cls: "hp-modal-footer" });
    new Setting(footer)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText("Save").setCta().onClick(async () => {
        const definition = getWidgetDefinition(this.draft.kind);
        const normalized = definition?.normalizeConfig ? definition.normalizeConfig(this.draftConfig) : this.draftConfig;
        await this.onSave({ ...this.draft, config: { ...normalized } });
        this.close();
      }));
  }

  private renderBody(): void {
    const container = this.bodyEl;
    container.empty();
    const definition = getWidgetDefinition(this.draft.kind);

    new Setting(container).setName("Title").setDesc("Leave empty to use the default title.")
      .addText((text) => text.setPlaceholder(definition?.name ?? "").setValue(this.draft.title ?? "").onChange((value) => {
        this.draft.title = value.trim() || undefined;
      }));
    new Setting(container).setName("Width (columns)").setDesc(`The grid has ${MAX_COLUMNS} columns.`)
      .addSlider((slider) => slider.setLimits(1, MAX_COLUMNS, 1).setValue(this.draft.w).setDynamicTooltip().onChange((value) => {
        this.draft.w = value;
      }));
    new Setting(container).setName("Height (rows)").setDesc("Row height can be changed in the plugin settings.")
      .addSlider((slider) => slider.setLimits(1, MAX_ROWS, 1).setValue(this.draft.h).setDynamicTooltip().onChange((value) => {
        this.draft.h = value;
      }));

    if (!definition) return;
    container.createEl("h3", { cls: "hp-modal-section", text: "Widget settings" });
    const ctx: WidgetSettingsContext<Record<string, unknown>> = {
      app: this.app,
      plugin: this.plugin,
      config: this.draftConfig,
      update: (patch) => {
        Object.assign(this.draftConfig, patch);
      },
      refresh: () => this.renderBody()
    };
    definition.renderSettings(container, ctx);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Pick a widget type to add. */
export class AddWidgetModal extends Modal {
  constructor(
    app: App,
    private readonly onPick: (kind: WidgetKind) => void,
    private readonly onPaste?: () => void,
    private readonly plugin?: HomePagesPlugin
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("hp-modal");
    this.titleEl.setText("Add widget");

    if (this.onPaste) {
      const topBar = this.contentEl.createDiv({ cls: "hp-add-topbar" });
      topBar.createDiv({ cls: "hp-add-topbar-text", text: "Want a card from your own code or script?" });

      const pasteBtn = topBar.createEl("button", {
        cls: "mod-cta",
        text: "📋 New widget from pasted code"
      });
      pasteBtn.addEventListener("click", () => {
        this.close();
        this.onPaste?.();
      });
    }

    const grid = this.contentEl.createDiv({ cls: "hp-add-grid" });

    if (this.onPaste) {
      const pasteCard = grid.createDiv({ cls: "hp-add-card hp-add-card-paste" });
      setIcon(pasteCard.createDiv({ cls: "hp-add-icon" }), "code-xml");
      const ptext = pasteCard.createDiv({ cls: "hp-add-text" });
      ptext.createDiv({ cls: "hp-add-name", text: "+ New widget from pasted code" });
      ptext.createDiv({ cls: "hp-add-desc", text: "Paste a JavaScript snippet to create a widget and add it to this homepage" });
      pasteCard.addEventListener("click", () => {
        this.close();
        this.onPaste?.();
      });
    }

    for (const definition of listWidgetDefinitions()) {
      const isCustom = !isBuiltinKind(definition.kind) && (this.plugin?.customWidgetManager.hasKind(definition.kind) ?? false);
      const card = grid.createDiv({ cls: `hp-add-card${isCustom ? " hp-add-card-user" : ""}` });
      card.style.setProperty("--hp-accent", definition.accent);
      setIcon(card.createDiv({ cls: "hp-add-icon" }), definition.icon);
      const text = card.createDiv({ cls: "hp-add-text" });
      const nameRow = text.createDiv({ cls: "hp-add-name-row" });
      nameRow.createDiv({ cls: "hp-add-name", text: definition.name });
      if (isCustom) {
        nameRow.createSpan({ cls: "hp-add-card-custom-tag", text: "Custom" });
      }
      text.createDiv({ cls: "hp-add-desc", text: definition.description });

      if (isCustom && this.plugin) {
        const delBtn = card.createEl("button", {
          cls: "hp-add-card-del",
          attr: { type: "button", "aria-label": "Delete custom widget", title: "Delete custom widget" }
        });
        setIcon(delBtn, "trash-2");
        delBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.plugin?.customWidgetManager.promptDeleteWidget(definition.kind, () => {
            card.remove();
          });
        });
      }

      card.addEventListener("click", () => {
        this.close();
        this.onPick(definition.kind);
      });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly options: { title: string; message: string; confirmText?: string; danger?: boolean },
    private readonly onConfirm: () => void | Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.options.title);
    this.contentEl.createEl("p", { text: this.options.message });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => {
        button.setButtonText(this.options.confirmText ?? "OK").onClick(async () => {
          await this.onConfirm();
          this.close();
        });
        if (this.options.danger) button.setWarning();
        else button.setCta();
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class PromptModal extends Modal {
  private value: string;

  constructor(
    app: App,
    private readonly options: { title: string; placeholder?: string; value?: string; confirmText?: string },
    private readonly onSubmit: (value: string) => void | Promise<void>
  ) {
    super(app);
    this.value = options.value ?? "";
  }

  onOpen(): void {
    this.titleEl.setText(this.options.title);
    let inputEl: HTMLInputElement | null = null;
    new Setting(this.contentEl).addText((text) => {
      inputEl = text.inputEl;
      text.setPlaceholder(this.options.placeholder ?? "").setValue(this.value).onChange((value) => {
        this.value = value;
      });
      text.inputEl.addClass("hp-setting-input-wide");
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void this.submit();
        }
      });
    });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText(this.options.confirmText ?? "OK").setCta().onClick(() => void this.submit()));
    window.setTimeout(() => inputEl?.focus(), 0);
  }

  private async submit(): Promise<void> {
    const value = this.value.trim();
    if (!value) return;
    await this.onSubmit(value);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
