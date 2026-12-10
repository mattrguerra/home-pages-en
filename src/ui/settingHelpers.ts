import { App, Setting, setIcon } from "obsidian";
import { PathSuggest, PathSuggestOptions } from "./PathSuggest";

/** Text setting with vault path suggestions. */
export function addPathSetting(
  container: HTMLElement,
  app: App,
  options: {
    name: string;
    desc?: string;
    value: string;
    placeholder?: string;
    suggest?: PathSuggestOptions;
    onChange: (value: string) => void;
    /** Fires when a suggestion is picked or the input loses focus (good for one-off reloads, avoids redrawing on every keystroke). */
    onCommit?: (value: string) => void;
  }
): Setting {
  const setting = new Setting(container).setName(options.name);
  if (options.desc) setting.setDesc(options.desc);
  setting.addText((text) => {
    text.setValue(options.value).onChange((value) => options.onChange(value.trim()));
    if (options.placeholder) text.setPlaceholder(options.placeholder);
    text.inputEl.addClass("hp-setting-input-wide");
    // Picking a suggestion makes PathSuggest fire an input event, so the TextComponent's onChange runs.
    new PathSuggest(app, text.inputEl, {
      ...options.suggest,
      onSelect: (path) => {
        options.suggest?.onSelect?.(path);
        options.onCommit?.(path);
      }
    });
    if (options.onCommit) {
      text.inputEl.addEventListener("blur", () => options.onCommit?.(text.inputEl.value.trim()));
    }
  });
  return setting;
}

/** Date setting (native date input, value YYYY-MM-DD). */
export function addDateSetting(
  container: HTMLElement,
  options: { name: string; desc?: string; value: string; onChange: (value: string) => void }
): Setting {
  const setting = new Setting(container).setName(options.name);
  if (options.desc) setting.setDesc(options.desc);
  setting.addText((text) => {
    text.inputEl.type = "date";
    text.setValue(options.value).onChange((value) => options.onChange(value.trim()));
  });
  return setting;
}

export function addNumberSetting(
  container: HTMLElement,
  options: { name: string; desc?: string; value: number; min: number; max: number; step?: number; onChange: (value: number) => void }
): Setting {
  const setting = new Setting(container).setName(options.name);
  if (options.desc) setting.setDesc(options.desc);
  setting.addSlider((slider) => {
    slider
      .setLimits(options.min, options.max, options.step ?? 1)
      .setValue(options.value)
      .setDynamicTooltip()
      .onChange((value) => options.onChange(value));
  });
  return setting;
}

/** Multi-line text setting (one item per line). */
export function addTextareaSetting(
  container: HTMLElement,
  options: { name: string; desc?: string; value: string; placeholder?: string; rows?: number; onChange: (value: string) => void }
): Setting {
  const setting = new Setting(container).setName(options.name);
  if (options.desc) setting.setDesc(options.desc);
  setting.addTextArea((area) => {
    area.setValue(options.value).onChange((value) => options.onChange(value));
    if (options.placeholder) area.setPlaceholder(options.placeholder);
    area.inputEl.rows = options.rows ?? 4;
    area.inputEl.addClass("hp-setting-textarea");
  });
  return setting;
}

/** Lucide icon name input with a live preview on the right. */
export function addIconSetting(
  container: HTMLElement,
  options: { name: string; desc?: string; value: string; onChange: (value: string) => void }
): Setting {
  const setting = new Setting(container).setName(options.name);
  setting.setDesc(options.desc ?? "Lucide icon name, e.g. file-text / folder / star / calendar");
  const preview = setting.controlEl.createSpan({ cls: "hp-icon-preview" });
  const paint = (name: string): void => {
    preview.empty();
    if (name.trim()) setIcon(preview, name.trim());
  };
  paint(options.value);
  setting.addText((text) => {
    text.setValue(options.value).onChange((value) => {
      options.onChange(value.trim());
      paint(value);
    });
    text.inputEl.addClass("hp-setting-input-narrow");
  });
  return setting;
}

export function addSectionHeading(container: HTMLElement, text: string): void {
  container.createEl("h4", { cls: "hp-settings-heading", text });
}
