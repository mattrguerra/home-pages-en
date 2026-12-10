import { TFile, TFolder } from "obsidian";
import { createWidgetInstance, getWidgetDefinition, listWidgetDefinitions, onRegistryChange, registerWidget } from "../src/widgets/registry";
import { sanitizeSettings, sanitizeWidget } from "../src/settings";
import { CustomWidgetManager, DEMO_WIDGET_TEMPLATE, evaluateWidgetScript } from "../src/widgets/userLoader";
import { habitStreak } from "../src/widgets/habit";
import { advanceSession, bumpHistory, formatClock, pauseSession, pomodoroWidget, remainingMs, resetSession, startSession, type PomodoroConfig } from "../src/widgets/pomodoro";
import { isWeatherSource, parseCoords, splitQuery, wmoInfo } from "../src/utils/weather";
import { clockLabel, dateLabel, usDate } from "../src/utils/date";
import { parseOpml, exportOpml } from "../src/utils/opml";
import { getCachedMediaData, htmlToMarkdown, loadDiskCache, mediaWidget, parseRssArticles, saveDiskCacheNow, syncMediaData } from "../src/widgets/media";

const normalizePomodoro = (raw: Record<string, unknown>): PomodoroConfig => pomodoroWidget.normalizeConfig!(raw);
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` → ${JSON.stringify(detail)}`}`);
  if (!ok) failures += 1;
}

function testRegistry(): void {
  const before = listWidgetDefinitions().length;
  const events: string[] = [];
  const off = onRegistryChange((kind, registered) => events.push(`${kind}:${registered}`));
  const unregister = registerWidget({
    kind: "third-party-demo", name: "Demo", description: "", icon: "plug", accent: "#000",
    defaultSize: { w: 4, h: 4 }, defaultConfig: () => ({ ref: "" }),
    render: () => undefined, renderSettings: () => undefined
  }, "demo-plugin");
  check("third-party widget registered", listWidgetDefinitions().length === before + 1 && getWidgetDefinition("third-party-demo")?.name === "Demo");
  const kept = sanitizeWidget({ id: "x", kind: "not-loaded-kind", w: 5, h: 3, config: { ref: "a#b" }, provider: "some-plugin" });
  check("unknown kind survives sanitize with config + provider", kept?.kind === "not-loaded-kind" && kept.config.ref === "a#b" && kept.provider === "some-plugin" && kept.w === 5, kept);
  check("createWidgetInstance for unknown kind uses fallback size", createWidgetInstance("nope", { config: { a: 1 } }).w === 6);
  let threw = false;
  try {
    registerWidget({ kind: "hero", name: "x", description: "", icon: "", accent: "", defaultSize: { w: 1, h: 1 }, defaultConfig: () => ({}), render: () => undefined, renderSettings: () => undefined });
  } catch {
    threw = true;
  }
  check("built-in kinds cannot be overridden", threw);
  unregister();
  check("unregister removes definition and notifies", getWidgetDefinition("third-party-demo") === undefined && events.join(",") === "third-party-demo:true,third-party-demo:false", events);
  off();
}

async function testUserCustomWidgets(): Promise<void> {
  const fakeApp = { vault: {} };
  const def = await evaluateWidgetScript(DEMO_WIDGET_TEMPLATE, fakeApp as never);
  check("demo template evaluates to valid widget", def.kind === "user-clock-demo" && def.name === "Example clock and greeting");
  check("demo template default size is 4x3", def.defaultSize.w === 4 && def.defaultSize.h === 3);
  check("demo template has icon and accent", def.icon === "clock" && def.accent === "#6366f1");
  const cfg = def.defaultConfig();
  check("demo template defaultConfig contains greeting", typeof cfg.greeting === "string" && cfg.showSeconds === true);

  const fnScript = `
    module.exports = () => ({
      kind: "test-fn-widget",
      name: "Function widget",
      render: () => {}
    });
  `;
  const fnDef = await evaluateWidgetScript(fnScript, fakeApp as never);
  check("function export evaluates correctly", fnDef.kind === "test-fn-widget" && fnDef.name === "Function widget");
  check("fallback size is 6x4", fnDef.defaultSize.w === 6 && fnDef.defaultSize.h === 4);
  check("fallback icon is box", fnDef.icon === "box");

  const retScript = `
    return {
      kind: "test-ret-widget",
      name: "Returned widget",
      render: () => {}
    };
  `;
  const retDef = await evaluateWidgetScript(retScript, fakeApp as never);
  check("return export evaluates correctly", retDef.kind === "test-ret-widget" && retDef.name === "Returned widget");

  let errorCaught = false;
  try {
    await evaluateWidgetScript("module.exports = { name: 'No kind' };", fakeApp as never);
  } catch {
    errorCaught = true;
  }
  check("missing kind throws error", errorCaught);

  errorCaught = false;
  try {
    await evaluateWidgetScript("module.exports = { kind: 'no-render', name: 'No render' };", fakeApp as never);
  } catch {
    errorCaught = true;
  }
  check("missing render throws error", errorCaught);

  const sanitized = sanitizeSettings({ customWidgetsFolder: "  _scripts/my-widgets/  " });
  check("customWidgetsFolder is sanitized and trimmed", sanitized.customWidgetsFolder === "_scripts/my-widgets/");
  const defaultSanitized = sanitizeSettings({});
  check("customWidgetsFolder defaults to empty string", defaultSanitized.customWidgetsFolder === "");

  // CustomWidgetManager load / unload lifecycle
  const mockFiles = new Map<string, string>();
  mockFiles.set("_scripts/hp/w1.js", `module.exports = { kind: "mgr-test-1", name: "Widget 1", render: () => {} };`);
  mockFiles.set("_scripts/hp/w2.js", `module.exports = { kind: "mgr-test-2", name: "Widget 2", render: () => {} };`);

  const mockFolder = new TFolder();
  mockFolder.path = "_scripts/hp";
  const f1 = new TFile(); f1.path = "_scripts/hp/w1.js"; f1.extension = "js"; f1.name = "w1.js";
  const f2 = new TFile(); f2.path = "_scripts/hp/w2.js"; f2.extension = "js"; f2.name = "w2.js";
  mockFolder.children = [f1, f2];

  const fakeVault = {
    getAbstractFileByPath: (p: string) => (p === "_scripts/hp" ? mockFolder : mockFiles.has(p) ? (p === f1.path ? f1 : f2) : null),
    read: async (file: TFile) => mockFiles.get(file.path) ?? "",
    create: async () => {},
    createFolder: async () => {},
    trash: async (file: TFile) => {
      mockFiles.delete(file.path);
    }
  };
  const registeredKinds = new Set<string>();
  const fakePlugin = {
    settings: {
      customWidgetsFolder: "_scripts/hp",
      pages: [
        {
          id: "p1",
          name: "Test page",
          widgets: [
            { id: "w-inst-1", kind: "mgr-test-2", w: 6, h: 4, config: {} }
          ]
        }
      ]
    },
    app: { vault: fakeVault, fileManager: { trashFile: async (file: TFile) => { mockFiles.delete(file.path); } }, workspace: { getLeaf: () => ({ openFile: async () => {} }) } },
    api: {
      registerWidget: (wdef: { kind: string }) => {
        registeredKinds.add(wdef.kind);
        return () => registeredKinds.delete(wdef.kind);
      }
    },
    refreshViews: () => {},
    registerEvent: () => {},
    saveSettings: async () => {}
  };

  const mgr = new CustomWidgetManager(fakePlugin as never);
  const loadedCount = await mgr.loadAll(true);
  check("manager loaded 2 widgets", loadedCount === 2);
  check("manager registered both kinds", registeredKinds.has("mgr-test-1") && registeredKinds.has("mgr-test-2"));

  const loadedList = mgr.getLoadedWidgets();
  check("getLoadedWidgets returns 2 entries", loadedList.length === 2);
  check("hasKind finds registered kind", mgr.hasKind("mgr-test-2") && !mgr.hasKind("non-existent"));
  const w2Info = mgr.getWidgetByKind("mgr-test-2");
  check("getWidgetByKind returns correct metadata", w2Info?.name === "Widget 2" && w2Info?.filePath === f2.path);

  // Single-file hot reload
  mockFiles.set("_scripts/hp/w1.js", `module.exports = { kind: "mgr-test-1-updated", name: "Widget 1 updated", render: () => {} };`);
  await mgr.loadFile(f1, false);
  check("manager hot-reloaded updated kind", !registeredKinds.has("mgr-test-1") && registeredKinds.has("mgr-test-1-updated"));

  // Widget deletion cleans up page instances
  await mgr.deleteWidget(f2.path, { removeInstances: true });
  check("deleteWidget removed kind from registeredKinds", !registeredKinds.has("mgr-test-2"));
  check("deleteWidget trashed the file", !mockFiles.has(f2.path));
  check("deleteWidget cleaned page instance", fakePlugin.settings.pages[0].widgets.length === 0);

  // Single-file unload
  mgr.unloadFile(f1.path, false);
  check("manager unloaded file", !registeredKinds.has("mgr-test-1-updated"));

  // Unload all
  mgr.unloadAll();
  check("manager unloaded all", registeredKinds.size === 0);

  // A new script is auto-added to the current home page on first load, once per kind
  mockFiles.set("_scripts/hp/w1.js", `module.exports = { kind: "auto-old", name: "Old widget", render: () => {} };`);
  mockFiles.set("_scripts/hp/w2.js", `module.exports = { kind: "auto-new", name: "New widget", defaultSize: { w: 3, h: 5 }, render: () => {} };`);
  mockFolder.children = [f1];
  const autoPage = { id: "auto", name: "Auto", widgets: [] as Array<{ id: string; kind: string; w: number; h: number; config: Record<string, unknown> }> };
  let autoSaves = 0;
  const autoPlugin = {
    ...fakePlugin,
    // The real plugin's api.registerWidget writes to the registry; auto-added cards take their default size from it.
    api: { registerWidget: (wdef: Parameters<typeof registerWidget>[0], provider?: string) => registerWidget(wdef, provider) },
    settings: { customWidgetsFolder: "_scripts/hp", autoAddCustomWidgets: true, seenCustomWidgetKinds: [] as string[], pages: [autoPage] },
    getActivePage: () => autoPage,
    saveSettings: async () => { autoSaves += 1; }
  };
  const autoMgr = new CustomWidgetManager(autoPlugin as never);
  await autoMgr.loadAll(true);
  check("startup scan registers existing scripts without adding cards", autoPage.widgets.length === 0 && autoPlugin.settings.seenCustomWidgetKinds.includes("auto-old"));
  await Promise.all([autoMgr.loadFile(f2, true), autoMgr.loadFile(f2, true)]);
  check("new script is added to the active page exactly once", autoPage.widgets.filter((w) => w.kind === "auto-new").length === 1, autoPage.widgets);
  check("auto-added card uses the script's default size", autoPage.widgets[0]?.w === 3 && autoPage.widgets[0]?.h === 5);
  check("auto-add persists settings", autoSaves > 0 && autoPlugin.settings.seenCustomWidgetKinds.includes("auto-new"));
  autoPage.widgets.length = 0;
  await autoMgr.loadFile(f2, true);
  check("editing a script after its card was removed does not re-add it", autoPage.widgets.length === 0);
  autoPlugin.settings.autoAddCustomWidgets = false;
  mockFiles.set("_scripts/hp/w2.js", `module.exports = { kind: "auto-off", name: "When off", render: () => {} };`);
  await autoMgr.loadFile(f2, true);
  autoPlugin.settings.autoAddCustomWidgets = true;
  await autoMgr.loadFile(f2, true);
  check("scripts loaded while auto-add was off are not added later", autoPage.widgets.length === 0 && autoPlugin.settings.seenCustomWidgetKinds.includes("auto-off"));
  autoMgr.unloadAll();
  const legacy = sanitizeSettings({ customWidgetsFolder: "x" });
  check("new settings default: auto-add on, seen list empty, tabs shown", legacy.autoAddCustomWidgets === true && legacy.seenCustomWidgetKinds.length === 0 && legacy.alwaysShowPageTabs === true);
  const kept = sanitizeSettings({ alwaysShowPageTabs: false, seenCustomWidgetKinds: ["a", "a", 3, "b"] });
  check("saved tab setting kept; seen list deduped and filtered", kept.alwaysShowPageTabs === false && kept.seenCustomWidgetKinds.join(",") === "a,b");
}

function testHabitStreak(): void {
  const done = new Set(["2026-09-28", "2026-09-29", "2026-09-30", "2026-09-26"]);
  const isDone = (iso: string): boolean => done.has(iso);
  check("streak counts back from today", habitStreak(isDone, "2026-09-30") === 3);
  check("today not yet checked in keeps yesterday's streak", habitStreak(isDone, "2026-10-01") === 3);
  check("gap of two days breaks the streak", habitStreak(isDone, "2026-10-02") === 0);
  check("streak respects the loaded range limit", habitStreak(isDone, "2026-09-30", 2) === 2);
  check("streak crosses month boundaries", habitStreak((iso) => iso >= "2026-08-30" && iso <= "2026-09-02", "2026-09-02") === 4);
}

function testPomodoro(): void {
  const definition = getWidgetDefinition("pomodoro");
  check("pomodoro widget registered", definition?.name === "Pomodoro");
  const config = normalizePomodoro({});
  check("fresh session idle at focus with full duration", config.session.state === "idle" && remainingMs(config, config.session, 0) === 25 * 60_000, config.session);
  const now = 1_000_000;
  const running = startSession(config, config.session, now);
  check("start schedules endsAt", running.state === "running" && running.endsAt === now + 25 * 60_000, running);
  const paused = pauseSession(config, running, now + 60_000);
  check("pause keeps remaining", paused.state === "paused" && paused.remainingMs === 24 * 60_000, paused);
  check("resume continues from remaining", startSession(config, paused, now + 90_000).endsAt === now + 90_000 + 24 * 60_000);
  const first = advanceSession(config, running, { count: true, now, allowAutoStart: true });
  check("focus complete → short break auto-started, round 1", first.completedFocus && first.session.phase === "short" && first.session.state === "running" && first.session.round === 1, first.session);
  const afterBreak = advanceSession(config, first.session, { count: true, now, allowAutoStart: true });
  check("break complete → focus idle (autoStartFocus off)", !afterBreak.completedFocus && afterBreak.session.phase === "focus" && afterBreak.session.state === "idle" && afterBreak.session.round === 1, afterBreak.session);
  const fourth = advanceSession(config, { ...running, round: 3 }, { count: true, now, allowAutoStart: false });
  check("4th focus → long break, not auto-started when stale", fourth.session.phase === "long" && fourth.session.round === 4 && fourth.session.state === "idle", fourth.session);
  const cycle = advanceSession(config, fourth.session, { count: true, now, allowAutoStart: true });
  check("long break → focus resets round", cycle.session.phase === "focus" && cycle.session.round === 0, cycle.session);
  const skipped = advanceSession(config, running, { count: false, now, allowAutoStart: true });
  check("skip focus does not count", !skipped.completedFocus && skipped.session.phase === "short" && skipped.session.round === 0, skipped.session);
  check("manual phase switch resets", resetSession(config, running, "long").state === "idle" && resetSession(config, running, "long").phase === "long");
  const history = bumpHistory({ "2026-01-01": 2 }, "2026-01-01");
  check("history increments", history["2026-01-01"] === 3);
  const junk = normalizePomodoro({ focusMinutes: "abc", roundsBeforeLongBreak: 2, session: { phase: "nope", state: "running", endsAt: "x", round: 9 }, history: { bad: 1, "2026-02-02": "3" } });
  check("junk config normalized", junk.focusMinutes === 25 && junk.session.phase === "focus" && junk.session.state === "idle" && junk.session.round === 1 && junk.history["2026-02-02"] === 3 && !("bad" in junk.history), junk);
  check("clock format", formatClock(25 * 60_000) === "25:00" && formatClock(59_400) === "01:00" && formatClock(0) === "00:00");
}


function testWeatherHelpers(): void {
  const at = (h: number, m: number) => new Date(2026, 11, 10, h, m);
  check("12-hour clock", clockLabel(at(0, 5)) === "12:05 AM" && clockLabel(at(12, 0)) === "12:00 PM" && clockLabel(at(23, 0)) === "11:00 PM", [clockLabel(at(0, 5)), clockLabel(at(23, 0))]);
  check("US date labels", dateLabel(at(9, 0)) === "Thu, Dec 10, 2026" && usDate("2027-01-01") === "Jan 1, 2027" && usDate("2026-12-09", false) === "Dec 9" && usDate("nope") === "nope", [dateLabel(at(9, 0)), usDate("2027-01-01")]);
  check("24-hour clock on request", clockLabel(at(23, 0), true) === "23:00" && clockLabel(at(7, 3), true) === "07:03");
  check("splitQuery keeps multi-word names", splitQuery("New York").name === "New York");
  check("splitQuery city + region", JSON.stringify(splitQuery("Houston, Texas")) === JSON.stringify({ name: "Houston", hint: "Texas" }) && splitQuery("Houston").hint === "", splitQuery("Houston, Texas"));
  check("parseCoords", parseCoords("29.76,-95.37")?.lon === -95.37 && parseCoords("Houston") === null && parseCoords("95,10") === null);
  check("only openmeteo is a weather source", isWeatherSource("openmeteo") && !isWeatherSource("cma") && !isWeatherSource("qweather"));
  check("wmoInfo maps clear sky day/night", wmoInfo(0, true).icon === "sun" && wmoInfo(0, false).icon === "moon", [wmoInfo(0, true), wmoInfo(0, false)]);
}

function testMedia(): void {
  const definition = getWidgetDefinition("media");
  check("feed reader widget registered", definition?.name === "Feed reader");
  const defaults = definition?.defaultConfig() as Record<string, unknown> | undefined;
  check("feed reader defaults carry no built-in sources", defaults !== undefined && !("showQiushi" in defaults) && !("showZjxc" in defaults), defaults);

  const md = htmlToMarkdown(`<div id="detailContent"><p>First paragraph with <strong>bold text</strong>.</p><p>Second has <img src="https://example.com/pic.jpg"> an image.</p></div></div>`);
  check("html to markdown cleans formatting", md.includes("**bold text**") && md.includes("![](https://example.com/pic.jpg)"), md);

  const rss = `
    <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
      <channel>
        <title>Example News</title>
        <item>
          <title><![CDATA[Headline: something happened]]></title>
          <link>https://example.com/story-1</link>
          <pubDate>Mon, 15 Sep 2026 12:00:00 GMT</pubDate>
          <dc:creator>Staff Writer</dc:creator>
          <description><![CDATA[Summary text]]></description>
          <content:encoded><![CDATA[<div class="content"><p>Body <strong>paragraph</strong>.</p><p><img data-src="https://example.com/lazy.jpg"></p></div>]]></content:encoded>
        </item>
      </channel>
    </rss>
  `;
  const items = parseRssArticles(rss, "Example News");
  check("rss parsed author, title and link", items.length === 1 && items[0].title === "Headline: something happened" && items[0].author === "Staff Writer" && items[0].url === "https://example.com/story-1", items[0]);
  check("rss extracted fullHtml", Boolean(items[0]?.fullHtml?.includes("paragraph")));
  if (items[0]?.fullHtml) {
    const bodyMd = htmlToMarkdown(items[0].fullHtml);
    check("full html to markdown handles bold and data-src image", bodyMd.includes("**paragraph**") && bodyMd.includes("![](https://example.com/lazy.jpg)"), bodyMd);
  }
}

async function testOpml(): Promise<void> {
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Subscriptions</title></head>
  <body>
    <outline text="Tech" title="Tech">
      <outline type="rss" text="Ars Technica" xmlUrl="https://feeds.arstechnica.com/arstechnica/index" />
      <outline type="rss" text="404 Media" xmlUrl="https://www.404media.co/rss" />
    </outline>
    <outline text="Audios">
      <outline type="rss" text="Some Podcast" xmlUrl="https://example.com/podcast.xml" />
    </outline>
    <outline text="Videos/Tech">
      <outline type="rss" text="Some Channel" xmlUrl="https://example.com/video.xml" />
    </outline>
    <outline type="rss" text="Loose Feed" xmlUrl="https://example.com/loose.xml" />
  </body>
</opml>`;
  const feeds = parseOpml(opml);
  check("opml parsed all feeds", feeds.length === 5, feeds.length);
  const cats = new Set(feeds.map((f) => f.category));
  check("opml categories normalized", cats.has("Tech") && cats.has("Podcasts") && cats.has("Videos / Tech") && cats.has("Uncategorized"), Array.from(cats));
  const exported = exportOpml(feeds, "Export");
  check("exported OPML has opml tag and categories", exported.includes('<opml version="2.0">') && exported.includes('text="Tech"'));
  check("OPML round trip keeps every feed", parseOpml(exported).length === feeds.length);

  const audio = parseRssArticles(`<rss version="2.0"><channel><title>Pod</title><item><title>Episode 1</title><link>https://example.com/ep1</link><enclosure url="https://example.com/a.mp3" length="1" type="audio/mpeg" /></item></channel></rss>`, "Pod", { category: "Podcasts" });
  check("rss parser detects audio", audio.length === 1 && audio[0].mediaType === "audio" && audio[0].category === "Podcasts", audio[0]);
  const video = parseRssArticles(`<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Vid</title><item><title>Clip</title><link>https://example.com/v1</link><media:thumbnail url="https://example.com/cover.jpg" /></item></channel></rss>`, "Vid", { category: "Videos / Tech" });
  check("rss parser detects video and thumbnail", video.length === 1 && video[0].mediaType === "video" && video[0].thumbnail === "https://example.com/cover.jpg", video[0]);

  const normalized = mediaWidget.normalizeConfig!({ customFeeds: [{ name: "Test", url: "https://example.com/rss", category: "Tech", enabled: true }] });
  check("normalizeConfig keeps category and enabled", normalized.customFeeds.length === 1 && normalized.customFeeds[0].category === "Tech" && normalized.customFeeds[0].enabled === true);
}

async function testMediaCachingAndProgress(): Promise<void> {
  const mediaConfig = mediaWidget.defaultConfig();
  const initial = getCachedMediaData(mediaConfig);
  check("getCachedMediaData returns object or null", initial === null || typeof initial === "object");

  const storage = new Map<string, string>();
  const mockApp = {
    vault: {
      configDir: ".obsidian",
      adapter: {
        exists: async (p: string) => storage.has(p),
        read: async (p: string) => storage.get(p) ?? "",
        write: async (p: string, data: string) => { storage.set(p, data); }
      }
    }
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await saveDiskCacheNow(mockApp as any);
  const cachePath = ".obsidian/plugins/home-pages-en/media-cache.json";
  check("saveDiskCacheNow writes under the new plugin id", storage.has(cachePath), Array.from(storage.keys()));
  const written = JSON.parse(storage.get(cachePath) || "{}") as { feedCache?: unknown[] };
  check("saved disk cache contains feedCache array", Array.isArray(written.feedCache));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await loadDiskCache(mockApp as any);
  check("loadDiskCache loads without throwing", true);

  // Unreachable feeds exercise the progress path without real network traffic.
  let progressCount = 0;
  let finalComplete = false;
  const result = await syncMediaData(
    { ...mediaConfig, customFeeds: [
      { name: "Test 1", url: "http://127.0.0.1:9/rss1", enabled: true },
      { name: "Test 2", url: "http://127.0.0.1:9/rss2", enabled: true }
    ] },
    { forceRefresh: true, onProgress: (_c, _t, _i, isComplete) => { progressCount++; if (isComplete) finalComplete = true; } }
  );
  check("syncMediaData triggers onProgress", progressCount > 0);
  check("syncMediaData reports completion", finalComplete);
  check("syncMediaData returns valid MediaData", typeof result.ready === "boolean" && Array.isArray(result.items));
}

testRegistry();
await testUserCustomWidgets();
testHabitStreak();
testPomodoro();
testWeatherHelpers();
testMedia();
await testOpml();
await testMediaCachingAndProgress();
console.log(failures === 0 ? "ALL PASSED" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
