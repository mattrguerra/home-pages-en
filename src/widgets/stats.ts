import { Setting } from "obsidian";
import { daysBetweenToday, isIsoDate } from "../utils/date";
import { earliestVaultDay, getTagCount, isExcluded } from "../utils/vault";
import { addDateSetting, addTextareaSetting } from "../ui/settingHelpers";
import { WidgetDefinition, normalizeWith, toStringList } from "./types";

export type StatTile = "notes" | "tags" | "words" | "attachments" | "folders" | "vaultAge" | "todayNotes" | "weekNotes";

export interface StatsConfig extends Record<string, unknown> {
  tiles: StatTile[];
  columns: number;
  excludeFolders: string[];
  since: string;
}

const ALL_TILES: Array<{ id: StatTile; label: string }> = [
  { id: "notes", label: "Notes" },
  { id: "tags", label: "Tags" },
  { id: "words", label: "Approx. words" },
  { id: "attachments", label: "Attachments" },
  { id: "folders", label: "Folders" },
  { id: "vaultAge", label: "Vault age (days)" },
  { id: "todayNotes", label: "Created today" },
  { id: "weekNotes", label: "Edited this week" }
];

const DEFAULTS: StatsConfig = { tiles: ["notes", "tags", "words", "attachments"], columns: 2, excludeFolders: [], since: "" };

export const statsWidget: WidgetDefinition<StatsConfig> = {
  kind: "stats",
  name: "Vault stats",
  description: "Overview numbers for the vault: notes, tags, words, attachments and more.",
  icon: "pie-chart",
  accent: "#d97706",
  defaultSize: { w: 5, h: 4 },
  defaultConfig: () => ({ ...DEFAULTS, tiles: [...DEFAULTS.tiles], excludeFolders: [] }),
  normalizeConfig: (raw) => {
    const config = normalizeWith(DEFAULTS, raw);
    const valid = new Set(ALL_TILES.map((tile) => tile.id));
    config.tiles = toStringList(config.tiles, 8).filter((tile): tile is StatTile => valid.has(tile as StatTile));
    if (config.tiles.length === 0) config.tiles = [...DEFAULTS.tiles];
    config.columns = config.columns === 3 || config.columns === 4 ? config.columns : 2;
    config.excludeFolders = toStringList(config.excludeFolders);
    return config;
  },

  render(body, ctx) {
    const { app, config } = ctx;
    ctx.setSubtitle("Vault overview");
    const markdown = app.vault.getMarkdownFiles().filter((file) => !isExcluded(file, config.excludeFolders));
    const all = app.vault.getFiles().filter((file) => !isExcluded(file, config.excludeFolders));
    const values: Record<StatTile, () => string> = {
      notes: () => markdown.length.toLocaleString(),
      tags: () => getTagCount(app).toLocaleString(),
      // Word estimate: total Markdown bytes ÷ 6 (about 6 bytes per English word incl. the space), so no file has to be read.
      words: () => {
        const words = Math.round(markdown.reduce((sum, file) => sum + file.stat.size, 0) / 6);
        return words >= 10000 ? `${Math.round(words / 1000)}k` : words.toLocaleString();
      },
      attachments: () => Math.max(0, all.length - markdown.length).toLocaleString(),
      folders: () => app.vault.getAllLoadedFiles().filter((file) => !("extension" in file) && file.path !== "/").length.toLocaleString(),
      vaultAge: () => {
        const since = isIsoDate(config.since) ? config.since : earliestVaultDay(app);
        return since ? Math.max(0, -daysBetweenToday(since)).toLocaleString() : "—";
      },
      todayNotes: () => {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        return markdown.filter((file) => file.stat.ctime >= start.getTime()).length.toLocaleString();
      },
      weekNotes: () => {
        const since = Date.now() - 7 * 86400000;
        return markdown.filter((file) => file.stat.mtime >= since).length.toLocaleString();
      }
    };
    const grid = body.createDiv({ cls: "hp-stats" });
    grid.style.setProperty("--hp-cols", String(config.columns));
    config.tiles.forEach((tile, index) => {
      const item = grid.createDiv({ cls: `hp-stat hp-tone-${index % 4}` });
      item.createDiv({ cls: "hp-stat-value", text: values[tile]() });
      item.createDiv({ cls: "hp-stat-label", text: ALL_TILES.find((entry) => entry.id === tile)?.label ?? tile });
    });
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    new Setting(container).setName("Columns per row")
      .addDropdown((dropdown) => dropdown
        .addOptions({ "2": "2", "3": "3", "4": "4" })
        .setValue(String(config.columns))
        .onChange((value) => ctx.update({ columns: Number(value) })));
    container.createEl("h4", { cls: "hp-settings-heading", text: "Numbers to show (in the order checked)" });
    for (const tile of ALL_TILES) {
      new Setting(container).setName(tile.label)
        .addToggle((toggle) => toggle.setValue(config.tiles.includes(tile.id)).onChange((value) => {
          const next = config.tiles.filter((item) => item !== tile.id);
          if (value) next.push(tile.id);
          ctx.update({ tiles: next });
        }));
    }
    addDateSetting(container, { name: "Vault age start date", desc: "Leave empty to use the oldest file in the vault.", value: config.since, onChange: (value) => ctx.update({ since: value }) });
    addTextareaSetting(container, {
      name: "Excluded folders",
      desc: "One per line; skipped when counting (e.g. templates, attachments).",
      value: config.excludeFolders.join("\n"),
      rows: 3,
      onChange: (value) => ctx.update({ excludeFolders: toStringList(value) })
    });
  }
};
