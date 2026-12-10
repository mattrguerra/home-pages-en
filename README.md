# Home Pages (English) for Obsidian

An English-language fork of [Home Pages](https://github.com/jepicaju862-lab/home-pages) by jepicaju862-lab: a modular homepage dashboard for Obsidian on a 12-column adaptive grid, with draggable, resizable, configurable widgets and multiple pages.

- **Fork maintained by:** [mattrguerra](https://github.com/mattrguerra/home-pages-en)
- **Based on:** upstream v0.3.1
- **Plugin ID:** `home-pages-en` (installs alongside or instead of the original; settings are not shared)
- **Minimum Obsidian version:** 1.7.2
- **License:** [GNU General Public License v3.0](LICENSE), same as upstream

## What this fork changes

- **English UI throughout.** Every label, setting, notice, default (greetings, quotes, month and weekday names, kanban files) and code comment in `src/` is translated.
- **Weather is Open-Meteo only.** The China Meteorological Administration and QWeather backends are removed; the geocoder asks for English place names. No API key needed.
- **No built-in news sources.** The feed widget (renamed **Feed reader**) no longer scrapes Qiushi (qstheory.cn) or Zhejiang Propaganda (zjnews.zjol.com.cn). It reads only the RSS / OPML feeds you add.
- **Removed integrations with the original author's other plugins:** the duowei-table widgets (Tasks & Schedule, table digest), WeChat Inbox, Annotations & Review, and the Integrated Feed that combined them.
- **New plugin ID** (`home-pages-en`), view type, ready event and cache path, so it never collides with the original.

Everything else (layout engine, widgets, host API, custom widgets) works as upstream.

> [!NOTE]
> **Local-First & Privacy Assured:** Home Pages operates entirely within your local Obsidian vault. Layouts, states, and settings are persisted locally in `data.json` without any background analytics, telemetry, or hidden network tracking.

---

## 🌟 Features

### 🧩 Rich Built-in Dashboard Widgets

Home Pages comes with 12 built-in productivity widgets that can be freely combined and configured:

| Widget | Description | Key Configurations |
| :--- | :--- | :--- |
| **Welcome Banner** | Greeting by time of day, custom nickname, live clock (optional seconds), weather forecast, vault stats, countdown badge, and customizable background image. | Open-Meteo weather, city search, background mask, field toggles, vault founding date, target date. |
| **Recent Notes** | Fast access to recently modified or newly created notes with folder paths. | Note count limit, include/exclude folders, sort order, display folder option. |
| **Quick Access** | Pinned notes, folders, or attachments displayed as interactive icon tiles. | Note path autocomplete, display name, Lucide icon picker, custom order, column count. |
| **Countdown & Anniversaries** | Accurate day count tracking remaining days to goals or elapsed days from anniversaries. | Target date, counting direction (past / future), description and subtitle. |
| **Pomodoro Clock** | Focus, short break, and long break cycle timer with progress ring, task note, and daily/weekly completion statistics. Timers persist across note switches and restarts. | Stage durations, long break frequency, auto-start breaks, sound alerts, system notifications. |
| **Daily Quote** | Display inspiring quotes from a dedicated note (one per line) or custom quote list. | Source note path, daily rotation vs. random, custom quote pool. |
| **Habit Tracker** | Today's check-in checklist combined with a GitHub-style activity heatmap (week / month / year), plus the current streak. | Habit items list, storage mode (local plugin data or Daily Note task block sync). |
| **Task Kanban** | Scans `- [ ]` markdown tasks and arranges them across Todo `[ ]`, Doing `[/]`, and Done `[x]` columns. Supports drag-and-drop status changes and inline task creation. | Source file or folder, default inbox file, column headers, hide completed toggle. |
| **Vault Statistics** | Overview metrics including notes count, tags, word count, attachments, folders, vault age, created today, and modified this week. | Metric items toggle, grid column layout, exclude folders. |
| **On This Day** | Surfaces notes created or written on this day across past years. | Item count limit, date property key, filename date fallback, ctime fallback. |
| **Note Embed** | Render any note or specific heading section directly within your dashboard. | Note path, section heading, hide frontmatter toggle. |
| **Feed reader** | Surfaces articles from your own RSS / OPML feeds. Supports nested categories, podcast/video detection, and offline Markdown clipping. | Channel nav style, default channel, OPML import/export, category organization, clipping folder. |

---

## 📐 Responsive 12-Column Layout

- **12-Column Adaptive Grid**: Automatically reflows and scales proportionately based on viewport width, providing a native visual layout on both desktop ultrawide monitors and mobile devices.
- **WYSIWYG Layout Editing**:
  - Click **Edit Layout** in the header to enter arrangement mode.
  - Drag cards with a mouse, or drag their title/grip on touchscreens. Insertion markers support rows, columns, and gaps; dragging near the view edge scrolls automatically. Press Esc to cancel.
  - Drag the corner handle to resize; width snaps to columns and height to rows, with a live size badge (height only on narrow screens, Esc cancels). Footer buttons and arrow keys on the focused handle step the size too. Edit mode shows 12 column guides.
  - Easily move forward, move backward, duplicate, or delete any widget.
- **Multi-Page Management**:
  - Click `+` at the end of the tab bar at any time to create distinct pages (e.g., "Work Dashboard", "Life Log", "Project Hub").
  - Drag page tabs to reorder in edit mode. Right-click tabs to rename, move left/right, or delete pages.
- **JSON Import & Export**: One-click copy and paste of complete dashboard layouts for easy backup and cross-vault migration.

---

## 🔌 Host API for Plugin Developers

Home Pages exposes a lightweight host API allowing other Obsidian plugins to register custom widgets and views into the homepage framework:

```ts
// Retrieve the API instance when Home Pages is loaded (or listen to "home-pages-en:ready")
const api = app.plugins.plugins["home-pages-en"]?.api;

// 1. Register a new widget type
const unregister = api.registerWidget(myWidgetDefinition, "my-plugin-id");

// 2. Programmatically pin a widget to the current homepage
api.pinWidget("my-widget-kind", { ref: "note-path" }, {
  title: "My Pinned View",
  w: 6,
  h: 4,
  provider: "my-plugin-id"
});

// 3. Trigger a dashboard redraw when underlying data changes
api.refresh("my-widget-kind");

// 4. Utilize consistent UI rendering helpers
api.ui.renderKpi(containerEl, { label: "Completed", value: 12 });
api.ui.renderEmpty(containerEl, { message: "No data available" });
```


---

## 🧩 User-Defined Custom Widgets (Folder-based & Hot-Reload)

Users can build custom widgets directly in JavaScript without creating separate plugins:

1. In plugin settings, navigate to **"Custom Widgets"**.
2. Set the **"Custom Widgets Folder"** (e.g. `_scripts/home-pages/`), or click **"📄 Create Demo Widget Template"** to auto-generate `demo-widget.js`.
3. Create or edit `.js` files exporting a standard widget definition:
   ```javascript
   module.exports = {
     kind: "user-clock",
     name: "Custom Clock",
     description: "Real-time clock widget",
     icon: "clock",
     accent: "#6366f1",
     defaultSize: { w: 4, h: 3 },
     defaultConfig: () => ({ greeting: "Hello" }),
     render(body, ctx) {
       body.empty();
       const el = body.createDiv();
       el.setText(`${ctx.config.greeting} · ${new Date().toLocaleTimeString()}`);
       ctx.registerInterval(() => {
         el.setText(`${ctx.config.greeting} · ${new Date().toLocaleTimeString()}`);
       }, 1000);
     }
   };
   ```
4. **Save and it appears**: The first time a new script loads, its widget is added to the current page (once per widget; editing a script after you removed its card does not add it back; turn off with **Add new custom widgets automatically**).
5. **Live Hot-Reload**: Save modifications to your `.js` file from Obsidian or an external editor like VS Code, and homepage cards will **automatically reload and re-render instantly**!

---

## 📥 Installation

This fork is not in the Community Plugins directory. Install it by hand or with BRAT.

### Manual

1. Build it (`npm install && npm run build`) or download `main.js`, `manifest.json` and `styles.css` from this repository's releases.
2. Copy the three files into:
   ```text
   <vault>/.obsidian/plugins/home-pages-en/
   ```
3. Reload Obsidian and enable **Home Pages (English)** in **Settings → Community plugins**.

If the original Home Pages is installed, disable it first so the two don't both open on startup.

### BRAT

Once a GitHub release with the three files is published, add `mattrguerra/home-pages-en` as a beta plugin in [BRAT](https://github.com/TfTHacker/obsidian42-brat).

---

## 🖊️ Usage

1. **Opening Home Pages**:
   - Click the homepage icon on the left ribbon.
   - Or press `Ctrl/Cmd + P` and execute the command `Home Pages: Open Homepage`.
2. **Customizing Layout & Widgets**:
   - Click **Edit Layout** in the top-right corner of the view.
   - Click **Add Widget** at the top to select and insert any widget.
   - Click the **Gear** icon on any card header to customize its parameters (weather city, habit list, stats filters, etc.).
3. **Global Settings**:
   - Navigate to Obsidian **Settings → Home Pages**.
   - Configure auto-open on startup, default row height (px), grid gap, maximum width, and manage pages.

---

## ⚙️ Settings Reference

| Setting | Description | Default |
| :--- | :--- | :--- |
| **Open on startup** | Automatically open homepage when Obsidian launches | On |
| **Open in new tab** | Open homepage in a new tab instead of replacing active tab | On |
| **Row height** | Unit height for grid rows in pixels (24px - 96px) | 40px |
| **Grid gap** | Spacing between widget cards in pixels (4px - 40px) | 16px |
| **Max content width** | Max width constraint (0 fills window width) | 1400px |
| **Always show page tabs** | Keep page tabs visible even with single page | On (new installs) |
| **Add new custom widgets automatically** | Put a custom widget on the current page the first time its script loads | On |
| **Page management** | Add, duplicate, rename, or remove homepage layouts | Default page |
| **Import / Export** | Copy or paste full dashboard layouts in JSON format | - |

---

## 🔒 Data & Privacy

- **100% Local Storage:** All dashboard configurations, layout JSONs, pomodoro records, and habits are stored locally in `data.json`.
- **Zero Telemetry:** The plugin does not collect usage analytics, telemetry, or user metrics.
- **Network Requests:** Weather queries go to Open-Meteo (no key) only when a weather-enabled banner is rendered. The Feed reader fetches only the feeds you add.
- **Custom widgets run code:** scripts in your custom widgets folder are executed as JavaScript inside Obsidian. Only put code there that you wrote or have read.
- **Bundle Integrity:** A fail-closed security gate (`scripts/verify-bundle.mjs`) ensures the distributed bundle contains no dynamic script generation, `eval()`, or `new Function()`.

---

## ❓ FAQ

### Will layout break on mobile devices?
No. Home Pages provides responsive adaptive rules for small screens. On narrow viewports, the grid seamlessly collapses into full-width or compact columns optimized for touch interaction.

### Does the Pomodoro timer keep running if I switch notes or restart Obsidian?
Yes. The timer state and start timestamp are persisted in plugin memory and data. Switching views or restarting Obsidian restores the timer seamlessly.

### How do I restore the default initial layout?
In **Settings → Home Pages → Pages**, click **＋ New Default Page** at any time to generate a clean instance of the default layout.

---

## 🧑‍💻 Development

Contributions and pull requests are welcome!

```bash
# 1. Install dependencies
npm install

# 2. Start dev build with watch mode
npm run dev

# 3. Lint source code
npm run lint

# 4. Production build with security audit
npm run build
```

---

## 📋 Release Notes

For detailed changelogs and version release histories, see [RELEASE_NOTES.md](RELEASE_NOTES.md).

---

## 🤝 Support & Feedback

Issues with the English fork go to [mattrguerra/home-pages-en](https://github.com/mattrguerra/home-pages-en/issues). Issues that also affect the original belong upstream at [jepicaju862-lab/home-pages](https://github.com/jepicaju862-lab/home-pages/issues).

---

## 📄 License

This project is licensed under the [GNU General Public License v3.0](LICENSE). Original work copyright its upstream author; modifications in this fork are released under the same license.
