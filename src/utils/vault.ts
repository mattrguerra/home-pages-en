import { App, Keymap, Notice, TAbstractFile, TFile, TFolder, normalizePath } from "obsidian";
import { toIsoDate } from "./date";

type InternalPluginsApp = App & {
  internalPlugins?: {
    getPluginById?: (id: string) => { enabled?: boolean; instance?: Record<string, unknown> } | undefined;
  };
  commands?: { executeCommandById?: (id: string) => boolean };
};

type ObsidianMoment = (input?: string | Date, format?: string, strict?: boolean) => {
  isValid(): boolean;
  format(format: string): string;
  toDate(): Date;
};

/** Open a vault file; ctrl/cmd-click or newLeaf=true opens a new tab. Can jump to a line. */
export async function openPath(
  app: App,
  path: string,
  options: { line?: number; event?: MouseEvent | KeyboardEvent; newLeaf?: boolean } = {}
): Promise<void> {
  const target = app.vault.getAbstractFileByPath(normalizePath(path));
  if (target instanceof TFolder) {
    revealFolder(app, target);
    return;
  }
  if (!(target instanceof TFile)) {
    new Notice(`File not found: ${path}`);
    return;
  }
  const newLeaf = options.newLeaf ?? (options.event ? Keymap.isModEvent(options.event) : false);
  const leaf = app.workspace.getLeaf(newLeaf ? "tab" : false);
  await leaf.openFile(target, options.line !== undefined ? { eState: { line: options.line } } : undefined);
}

export function revealFolder(app: App, folder: TFolder): void {
  const explorer = (app as InternalPluginsApp).internalPlugins?.getPluginById?.("file-explorer");
  const instance = explorer?.instance as { revealInFolder?: (file: TAbstractFile) => void } | undefined;
  if (instance?.revealInFolder) {
    instance.revealInFolder(folder);
    return;
  }
  new Notice(`Folder: ${folder.path}`);
}

export function isInScope(file: TFile, scope: string): boolean {
  const normalized = scope.trim().replace(/\/+$/g, "");
  if (!normalized || normalized === "/") return true;
  return file.path === normalized || file.path.startsWith(`${normalized}/`);
}

export function isExcluded(file: TFile, excludes: string[]): boolean {
  for (const raw of excludes) {
    const folder = raw.trim().replace(/\/+$/g, "");
    if (!folder) continue;
    if (file.path === folder || file.path.startsWith(`${folder}/`)) return true;
  }
  return false;
}

export function getTagCount(app: App): number {
  const cache = app.metadataCache as unknown as { getTags?: () => Record<string, number> };
  return Object.keys(cache.getTags?.() ?? {}).length;
}

export function earliestVaultDay(app: App): string | undefined {
  let earliest = Infinity;
  for (const file of app.vault.getMarkdownFiles()) {
    if (file.stat.ctime > 0 && file.stat.ctime < earliest) earliest = file.stat.ctime;
  }
  return Number.isFinite(earliest) ? toIsoDate(new Date(earliest)) : undefined;
}

export function stripFrontmatter(source: string): string {
  return source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

export async function ensureFolder(app: App, folder: string): Promise<void> {
  const normalized = normalizePath(folder);
  if (!normalized || normalized === "/") return;
  if (app.vault.getAbstractFileByPath(normalized)) return;
  try {
    await app.vault.createFolder(normalized);
  } catch {
    // Ignore if it already exists (created concurrently).
  }
}

export function executeCommand(app: App, id: string): boolean {
  return (app as InternalPluginsApp).commands?.executeCommandById?.(id) ?? false;
}

export function basenameOf(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.[^.]+$/, "");
}

// ---- Daily Note ----------------------------------------------------------

export function getDailyNoteSettings(app: App): { folder: string; format: string; template: string } {
  const plugin = (app as InternalPluginsApp).internalPlugins?.getPluginById?.("daily-notes");
  const options = (plugin?.instance as { options?: Record<string, unknown> } | undefined)?.options ?? {};
  const folder = typeof options.folder === "string" ? options.folder.trim().replace(/\/+$/g, "") : "";
  const format = typeof options.format === "string" && options.format.trim() ? options.format.trim() : "YYYY-MM-DD";
  const template = typeof options.template === "string" ? options.template.trim() : "";
  return { folder, format, template };
}

function getMoment(): ObsidianMoment | undefined {
  return (window as unknown as { moment?: ObsidianMoment }).moment;
}

/** The expected file name (no extension) of a day's daily note, following the core Daily Notes date format. */
export function dailyNoteBasename(app: App, isoDate: string): string {
  const { format } = getDailyNoteSettings(app);
  const moment = getMoment();
  if (!moment) return isoDate;
  const parsed = moment(isoDate, "YYYY-MM-DD", true);
  return parsed.isValid() ? parsed.format(format) : isoDate;
}

export function findDailyNote(app: App, isoDate: string): TFile | null {
  const { folder } = getDailyNoteSettings(app);
  const basename = dailyNoteBasename(app, isoDate);
  const expected = normalizePath(folder ? `${folder}/${basename}.md` : `${basename}.md`);
  const direct = app.vault.getAbstractFileByPath(expected);
  if (direct instanceof TFile) return direct;
  // Fallback: search the whole vault for a note with that name (in case daily notes were moved).
  for (const file of app.vault.getMarkdownFiles()) {
    if (file.basename === basename || file.basename === isoDate) return file;
  }
  return null;
}

export async function getOrCreateDailyNote(app: App, isoDate: string): Promise<TFile> {
  const existing = findDailyNote(app, isoDate);
  if (existing) return existing;
  const { folder, template } = getDailyNoteSettings(app);
  await ensureFolder(app, folder);
  const basename = dailyNoteBasename(app, isoDate);
  const path = normalizePath(folder ? `${folder}/${basename}.md` : `${basename}.md`);
  let content = "";
  if (template) {
    const templateFile = app.vault.getAbstractFileByPath(normalizePath(template.endsWith(".md") ? template : `${template}.md`));
    if (templateFile instanceof TFile) {
      try {
        content = await app.vault.cachedRead(templateFile);
      } catch {
        content = "";
      }
    }
  }
  return app.vault.create(path, content);
}
