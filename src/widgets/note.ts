import { Component, Keymap, MarkdownRenderer, Setting, TFile } from "obsidian";
import { stripFrontmatter } from "../utils/vault";
import { addPathSetting } from "../ui/settingHelpers";
import { WidgetDefinition, normalizeWith } from "./types";

export interface NoteConfig extends Record<string, unknown> {
  path: string;
  hideFrontmatter: boolean;
  /** Render only the section under one heading (heading included); empty renders the whole note. */
  heading: string;
}

const DEFAULTS: NoteConfig = { path: "", hideFrontmatter: true, heading: "" };

export const noteWidget: WidgetDefinition<NoteConfig> = {
  kind: "note",
  name: "Embedded note",
  description: "Render any note (or one section of it) on the homepage; Dataview and friends work too.",
  icon: "file-text",
  accent: "#64748b",
  defaultSize: { w: 6, h: 6 },
  defaultConfig: () => ({ ...DEFAULTS }),
  normalizeConfig: (raw) => normalizeWith(DEFAULTS, raw),

  async render(body, ctx) {
    const { app, config } = ctx;
    const path = config.path.trim();
    const file = path ? app.vault.getAbstractFileByPath(path) : null;
    if (!(file instanceof TFile)) {
      ctx.setSubtitle("");
      body.createDiv({ cls: "hp-empty", text: path ? `Note not found: ${path}` : "Click the gear at the top right to choose a note to embed" });
      return;
    }
    ctx.setSubtitle(file.basename);
    let source = "";
    try {
      source = await app.vault.cachedRead(file);
    } catch {
      body.createDiv({ cls: "hp-empty", text: "Couldn't read the note" });
      return;
    }
    if (!ctx.isAlive()) return;
    if (config.hideFrontmatter) source = stripFrontmatter(source);
    if (config.heading.trim()) source = extractSection(source, config.heading.trim());

    const wrap = body.createDiv({ cls: "hp-note markdown-rendered" });
    // Each render uses its own child Component, unloaded on redraw, so render output doesn't pile up in the view.
    const child = new Component();
    ctx.component.addChild(child);
    ctx.registerCleanup(() => ctx.component.removeChild(child));
    await MarkdownRenderer.render(app, source, wrap, file.path, child);
    // Internal links don't navigate in a custom view, so handle them by hand.
    wrap.addEventListener("click", (event) => {
      const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.internal-link");
      if (!link) return;
      event.preventDefault();
      const href = link.dataset.href ?? link.getAttribute("href") ?? "";
      if (href) void app.workspace.openLinkText(href, file.path, Keymap.isModEvent(event));
    });
    const openButton = body.createDiv({ cls: "hp-note-open", text: "Open note ↗" });
    openButton.addEventListener("click", (event) => void ctx.openPath(file.path, { event }));
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    addPathSetting(container, ctx.app, {
      name: "Note path",
      value: config.path,
      suggest: { files: true, extensions: ["md"] },
      onChange: (value) => ctx.update({ path: value })
    });
    new Setting(container).setName("Only show one section").setDesc("Heading text (without #); leave empty to render the whole note.")
      .addText((text) => text.setValue(config.heading).onChange((value) => ctx.update({ heading: value })));
    new Setting(container).setName("Hide frontmatter")
      .addToggle((toggle) => toggle.setValue(config.hideFrontmatter).onChange((value) => ctx.update({ hideFrontmatter: value })));
  }
};

function extractSection(source: string, heading: string): string {
  const lines = source.split(/\r?\n/g);
  const start = lines.findIndex((line) => {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    return match && match[2].trim() === heading;
  });
  if (start < 0) return source;
  const level = (lines[start].match(/^#+/)?.[0].length) ?? 1;
  const collected = [lines[start]];
  for (let index = start + 1; index < lines.length; index++) {
    const match = lines[index].match(/^(#{1,6})\s/);
    if (match && match[1].length <= level) break;
    collected.push(lines[index]);
  }
  return collected.join("\n");
}
