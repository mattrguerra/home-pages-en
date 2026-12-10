import { App, Setting, TFile, setIcon } from "obsidian";
import { dayOfYear } from "../utils/date";
import { addPathSetting, addTextareaSetting } from "../ui/settingHelpers";
import { WidgetDefinition, normalizeWith, toStringList } from "./types";

export interface QuoteConfig extends Record<string, unknown> {
  source: string;
  mode: "daily" | "random";
  quotes: string[];
}

const BUILTIN_QUOTES = [
  "Slow is smooth, and smooth is fast.",
  "The best time to plant a tree was twenty years ago. The second best time is now.",
  "Small steps, every day.",
  "Doing simple things extremely well is not simple.",
  "A journey of a thousand miles begins with a single step.",
  "We write things down to forget them well, and to remember them better.",
  "Take good care of yourself today."
];

const DEFAULTS: QuoteConfig = { source: "", mode: "daily", quotes: [] };

async function loadQuotes(ctx: { app: App; config: QuoteConfig }): Promise<{ lines: string[]; label: string; path?: string }> {
  const { app, config } = ctx;
  const path = config.source.trim();
  if (path) {
    const file = app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      try {
        const lines = (await app.vault.cachedRead(file))
          .split(/\r?\n/g)
          .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.|>)\s*/, "").trim())
          .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("---") && !line.startsWith("```"));
        if (lines.length > 0) return { lines, label: file.basename, path };
      } catch (error) {
        console.error("Home Pages: failed to read quote source", error);
      }
    }
  }
  if (config.quotes.length > 0) return { lines: config.quotes, label: "Custom quotes" };
  return { lines: BUILTIN_QUOTES, label: "Built-in quotes" };
}

export const quoteWidget: WidgetDefinition<QuoteConfig> = {
  kind: "quote",
  name: "Quote of the day",
  description: "Picks a line each day from a note (one per line) or a custom list.",
  icon: "quote",
  accent: "#16a34a",
  defaultSize: { w: 4, h: 3 },
  defaultConfig: () => ({ ...DEFAULTS, quotes: [] }),
  normalizeConfig: (raw) => {
    const config = normalizeWith(DEFAULTS, raw);
    config.mode = config.mode === "random" ? "random" : "daily";
    config.quotes = toStringList(config.quotes, 500);
    return config;
  },

  async render(body, ctx) {
    const { lines, label, path } = await loadQuotes(ctx);
    if (!ctx.isAlive()) return;
    ctx.setSubtitle(label);
    const wrap = body.createDiv({ cls: "hp-quote" });
    const text = wrap.createDiv({ cls: "hp-quote-text" });
    let index = ctx.config.mode === "random" ? Math.floor(Math.random() * lines.length) : dayOfYear() % lines.length;
    text.setText(lines[index]);
    const footer = wrap.createDiv({ cls: "hp-quote-footer" });
    const shuffle = footer.createEl("button", { cls: "clickable-icon hp-quote-shuffle", attr: { "aria-label": "Another one", type: "button" } });
    setIcon(shuffle, "shuffle");
    shuffle.addEventListener("click", () => {
      if (lines.length <= 1) return;
      let next = index;
      while (next === index) next = Math.floor(Math.random() * lines.length);
      index = next;
      text.setText(lines[index]);
    });
    const source = footer.createSpan({ cls: `hp-quote-source${path ? " is-clickable" : ""}`, text: `— ${label}` });
    if (path) source.addEventListener("click", (event) => void ctx.openPath(path, { event }));
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    addPathSetting(container, ctx.app, {
      name: "Source note",
      desc: "One quote per line (list markers are stripped). Leave empty to use the custom or built-in quotes below.",
      value: config.source,
      suggest: { files: true, extensions: ["md"] },
      onChange: (value) => ctx.update({ source: value })
    });
    new Setting(container).setName("Selection")
      .addDropdown((dropdown) => dropdown
        .addOptions({ daily: "Same one all day", random: "Random each time" })
        .setValue(config.mode)
        .onChange((value) => ctx.update({ mode: value === "random" ? "random" : "daily" })));
    addTextareaSetting(container, {
      name: "Custom quotes",
      desc: "One per line; used when no source note is set.",
      value: config.quotes.join("\n"),
      rows: 6,
      onChange: (value) => ctx.update({ quotes: toStringList(value, 500) })
    });
  }
};
