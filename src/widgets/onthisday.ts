import { Setting, setIcon } from "obsidian";
import { MONTH_LABELS, firstIsoDateString } from "../utils/date";
import { isExcluded, isInScope } from "../utils/vault";
import { addNumberSetting, addPathSetting, addTextareaSetting } from "../ui/settingHelpers";
import { WidgetDefinition, clampInt, normalizeWith, toStringList } from "./types";

export interface OnThisDayConfig extends Record<string, unknown> {
  limit: number;
  folder: string;
  excludeFolders: string[];
  /** Frontmatter date fields to try, in order. */
  dateFields: string[];
  /** If the file name contains YYYY-MM-DD, use it as the creation date (common for daily notes). */
  useFilenameDate: boolean;
  /** If neither exists, fall back to the file system creation time. */
  fallbackCtime: boolean;
}

const DEFAULTS: OnThisDayConfig = {
  limit: 6,
  folder: "",
  excludeFolders: [],
  dateFields: ["created", "date"],
  useFilenameDate: true,
  fallbackCtime: true
};

export const onThisDayWidget: WidgetDefinition<OnThisDayConfig> = {
  kind: "onthisday",
  name: "On this day",
  description: "Notes created on this date in past years.",
  icon: "calendar-clock",
  accent: "#db2777",
  defaultSize: { w: 7, h: 4 },
  defaultConfig: () => ({ ...DEFAULTS, excludeFolders: [], dateFields: [...DEFAULTS.dateFields] }),
  normalizeConfig: (raw) => {
    const config = normalizeWith(DEFAULTS, raw);
    config.limit = clampInt(config.limit, 1, 50, DEFAULTS.limit);
    config.excludeFolders = toStringList(config.excludeFolders);
    config.dateFields = toStringList(config.dateFields, 10);
    if (config.dateFields.length === 0) config.dateFields = [...DEFAULTS.dateFields];
    return config;
  },

  render(body, ctx) {
    const { app, config } = ctx;
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const thisYear = now.getFullYear();
    ctx.setSubtitle(`${MONTH_LABELS[now.getMonth()]} ${now.getDate()}`);

    const items = app.vault.getMarkdownFiles()
      .filter((file) => isInScope(file, config.folder) && !isExcluded(file, config.excludeFolders))
      .map((file) => {
        const fm: Record<string, unknown> = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
        let iso = firstIsoDateString(...config.dateFields.map((field) => fm[field]));
        if (!iso && config.useFilenameDate) iso = file.basename.match(/\d{4}-\d{2}-\d{2}/)?.[0];
        if (!iso && config.fallbackCtime) iso = firstIsoDateString(file.stat.ctime);
        return { file, iso };
      })
      .filter((entry): entry is { file: typeof entry.file; iso: string } => !!entry.iso)
      .filter(({ iso }) => iso.slice(5, 7) === mm && iso.slice(8, 10) === dd && Number(iso.slice(0, 4)) < thisYear)
      .sort((a, b) => (a.iso < b.iso ? 1 : a.iso > b.iso ? -1 : 0))
      .slice(0, config.limit);

    const list = body.createDiv({ cls: "hp-list" });
    if (items.length === 0) {
      list.createDiv({ cls: "hp-empty", text: "No notes from this date in past years" });
      return;
    }
    for (const { file, iso } of items) {
      const year = Number(iso.slice(0, 4));
      const row = list.createDiv({ cls: "hp-list-row is-clickable", attr: { title: file.path } });
      const badge = row.createSpan({ cls: "hp-list-year" });
      setIcon(badge.createSpan({ cls: "hp-list-year-icon" }), "calendar");
      badge.createSpan({ text: String(year) });
      row.createDiv({ cls: "hp-list-title", text: file.basename });
      row.createSpan({ cls: "hp-list-meta", text: `${thisYear - year} yr ago` });
      row.addEventListener("click", (event) => void ctx.openPath(file.path, { event }));
    }
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    addNumberSetting(container, { name: "Number of items", value: config.limit, min: 1, max: 50, onChange: (value) => ctx.update({ limit: value }) });
    addPathSetting(container, ctx.app, {
      name: "Only this folder",
      desc: "Leave empty for the whole vault.",
      value: config.folder,
      suggest: { files: false, folders: true },
      onChange: (value) => ctx.update({ folder: value })
    });
    addTextareaSetting(container, {
      name: "Excluded folders",
      value: config.excludeFolders.join("\n"),
      rows: 2,
      onChange: (value) => ctx.update({ excludeFolders: toStringList(value) })
    });
    addTextareaSetting(container, {
      name: "Creation date fields",
      desc: "Frontmatter field names to try in order, one per line.",
      value: config.dateFields.join("\n"),
      rows: 3,
      onChange: (value) => ctx.update({ dateFields: toStringList(value, 10) })
    });
    new Setting(container).setName("Read dates from file names").setDesc("E.g. 2024-09-14.md counts as created that day.")
      .addToggle((toggle) => toggle.setValue(config.useFilenameDate).onChange((value) => ctx.update({ useFilenameDate: value })));
    new Setting(container).setName("Fall back to file creation time").setDesc("Uses the file system ctime when there's no date field (can be wrong after syncing).")
      .addToggle((toggle) => toggle.setValue(config.fallbackCtime).onChange((value) => ctx.update({ fallbackCtime: value })));
  }
};
