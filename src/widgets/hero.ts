import { Setting, TFile, setIcon } from "obsidian";
import { clockParts, dateLabel, daysBetweenToday, greetingForHour, greetingIcon, isIsoDate, usDate } from "../utils/date";
import { earliestVaultDay, getTagCount } from "../utils/vault";
import { WeatherQuery, WeatherSource, WeatherUnits, fetchWeather, isWeatherSource, searchWeatherLocations } from "../utils/weather";
import { addDateSetting, addPathSetting, addSectionHeading } from "../ui/settingHelpers";
import { WidgetDefinition, WidgetSettingsContext, normalizeWith } from "./types";

export interface HeroConfig extends Record<string, unknown> {
  name: string;
  city: string;
  /** Weather source: Open-Meteo (the only one in this fork). */
  weatherSource: WeatherSource;
  /** Chosen location id ("lat,lon"); empty means match by city name. */
  weatherLocation: string;
  weatherLocationLabel: string;
  image: string;
  showGreeting: boolean;
  showMeta: boolean;
  showClock: boolean;
  showSeconds: boolean;
  /** 24-hour clock; off means 12-hour with AM/PM. */
  clock24: boolean;
  /** Temperature units for the weather. */
  units: WeatherUnits;
  showWeather: boolean;
  showVaultAge: boolean;
  showCountdown: boolean;
  /** Vault age start date; empty uses the oldest file. */
  since: string;
  target: string;
  targetLabel: string;
  countdownMode: "until" | "since";
}

const DEFAULTS: HeroConfig = {
  name: "",
  city: "",
  weatherSource: "openmeteo",
  weatherLocation: "",
  weatherLocationLabel: "",
  image: "",
  showGreeting: true,
  showMeta: true,
  showClock: true,
  showSeconds: false,
  clock24: false,
  units: "imperial",
  showWeather: true,
  showVaultAge: true,
  showCountdown: true,
  since: "",
  target: "",
  targetLabel: "Goal",
  countdownMode: "until"
};

export const heroWidget: WidgetDefinition<HeroConfig> = {
  kind: "hero",
  name: "Welcome banner",
  description: "Greeting, live clock, weather, vault age and a goal countdown.",
  icon: "sunrise",
  accent: "#7c3aed",
  defaultSize: { w: 12, h: 4 },
  defaultConfig: () => ({ ...DEFAULTS }),
  normalizeConfig: (raw) => {
    const config = normalizeWith(DEFAULTS, raw);
    config.countdownMode = config.countdownMode === "since" ? "since" : "until";
    if (!isWeatherSource(config.weatherSource)) config.weatherSource = "openmeteo";
    config.units = config.units === "metric" ? "metric" : "imperial";
    config.clock24 = config.clock24 === true;
    return config;
  },

  render(body, ctx) {
    const { app, config } = ctx;
    const now = new Date();
    ctx.setSubtitle(dateLabel(now));

    body.addClass("hp-hero");
    if (config.image.trim()) {
      const file = app.vault.getAbstractFileByPath(config.image.trim());
      if (file instanceof TFile) {
        body.addClass("has-image");
        body.style.setProperty("--hp-hero-image", `url("${app.vault.getResourcePath(file).replace(/["\\]/g, "")}")`);
      }
    }

    const top = body.createDiv({ cls: "hp-hero-top" });
    const left = top.createDiv({ cls: "hp-hero-left" });
    if (config.showGreeting) {
      const greeting = greetingForHour(now.getHours());
      const line = left.createDiv({ cls: "hp-hero-greeting" });
      setIcon(line.createSpan({ cls: "hp-hero-greeting-icon" }), greetingIcon(greeting));
      // The comma rides on the greeting span: the line is a flex row with a gap, so a separate ", " span left a space before the comma.
      const name = config.name.trim();
      line.createSpan({ text: name ? `${greeting},` : greeting });
      if (name) line.createSpan({ cls: "hp-hero-name", text: name });
    }
    if (config.showMeta) {
      const meta = left.createDiv({ cls: "hp-hero-meta" });
      addMeta(meta, "file-text", `${app.vault.getMarkdownFiles().length.toLocaleString()} notes`);
      addMeta(meta, "tag", `${getTagCount(app).toLocaleString()} tags`);
    }

    const wantWeather = config.showWeather && config.city.trim().length > 0;
    if (config.showClock || wantWeather) {
      const right = top.createDiv({ cls: "hp-hero-clockbox" });
      if (config.showClock) {
        const clock = right.createDiv({ cls: "hp-hero-clock" });
        const date = right.createDiv({ cls: "hp-hero-date" });
        const paint = (current: Date): void => {
          const { time, suffix } = clockParts(current, config.clock24);
          clock.setText(time);
          if (config.showSeconds) clock.createSpan({ cls: "hp-hero-clock-seconds", text: `:${String(current.getSeconds()).padStart(2, "0")}` });
          if (suffix) clock.createSpan({ cls: "hp-hero-clock-seconds hp-hero-clock-ampm", text: ` ${suffix}` });
          date.setText(dateLabel(current));
        };
        paint(now);
        ctx.registerInterval(() => paint(new Date()), 1000);
      }
      if (wantWeather) {
        const box = right.createDiv({ cls: "hp-hero-weather" });
        void fetchWeather(weatherQuery(config)).then((weather) => {
          if (!ctx.isAlive() || !weather) return;
          const line = box.createDiv({ cls: "hp-hero-weather-line" });
          setIcon(line.createSpan({ cls: "hp-hero-weather-icon" }), weather.icon);
          line.createSpan({ cls: "hp-hero-weather-temp", text: `${weather.temp}°${weather.unit}` });
          line.createSpan({ cls: "hp-hero-weather-text", text: weather.text });
          const range = weather.high !== undefined && weather.low !== undefined ? ` · ${weather.low}~${weather.high}°` : "";
          box.createDiv({ cls: "hp-hero-weather-meta", text: `Feels like ${weather.feels}°${range} · ${weather.city}` });
          // Remember the location matched by name, so later fetches use the id instead of geocoding again.
          if (weather.resolved && !config.weatherLocation) {
            void ctx.saveConfig({ weatherLocation: weather.resolved.id, weatherLocationLabel: `${weather.resolved.name} · ${weather.resolved.detail}` });
          }
        });
      }
    }

    const chips = body.createDiv({ cls: "hp-hero-chips" });
    if (config.showVaultAge) {
      const since = isIsoDate(config.since) ? config.since : earliestVaultDay(app);
      if (since) {
        const days = Math.max(0, -daysBetweenToday(since));
        addChip(chips, "sprout", `Vault age: ${days.toLocaleString()} days`, `Since ${since}`);
      }
    }
    if (config.showCountdown && isIsoDate(config.target)) {
      const raw = daysBetweenToday(config.target);
      const label = config.targetLabel.trim() || "Goal";
      const text = config.countdownMode === "since"
        ? `${Math.abs(raw)} days since ${label}`
        : raw < 0
          ? `${label} overdue by ${Math.abs(raw)} days`
          : raw === 0
            ? `${label} is today`
            : `${raw} days until ${label}`;
      addChip(chips, "flag", text, usDate(config.target));
    }
    if (chips.childElementCount === 0) chips.remove();
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    new Setting(container).setName("Name").setDesc("Name shown in the greeting; leave empty for just the greeting.")
      .addText((text) => text.setValue(config.name).onChange((value) => ctx.update({ name: value })));
    addPathSetting(container, ctx.app, {
      name: "Banner image",
      desc: "Path to an image in the vault; leave empty for a gradient.",
      value: config.image,
      suggest: { files: true, extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"] },
      onChange: (value) => ctx.update({ image: value })
    });

    addSectionHeading(container, "Show");
    const toggles: Array<[keyof HeroConfig, string]> = [
      ["showGreeting", "Greeting"],
      ["showMeta", "Note / tag counts"],
      ["showClock", "Live clock"],
      ["showSeconds", "Show seconds"],
      ["clock24", "24-hour clock"],
      ["showVaultAge", "Vault age badge"],
      ["showCountdown", "Countdown badge"]
    ];
    for (const [key, label] of toggles) {
      new Setting(container).setName(label)
        .addToggle((toggle) => toggle.setValue(Boolean(config[key])).onChange((value) => ctx.update({ [key]: value })));
    }

    addSectionHeading(container, "Weather");
    new Setting(container).setName("Show weather").setDesc("Needs internet (Open-Meteo); cached for 30 minutes.")
      .addToggle((toggle) => toggle.setValue(config.showWeather).onChange((value) => ctx.update({ showWeather: value })));
    new Setting(container).setName("Units")
      .addDropdown((dropdown) => dropdown
        .addOptions({ imperial: "°F (US)", metric: "°C" })
        .setValue(config.units)
        .onChange((value) => ctx.update({ units: value === "metric" ? "metric" : "imperial" })));
    renderCitySetting(container, ctx);

    addSectionHeading(container, "Vault age and countdown");
    addDateSetting(container, {
      name: "Vault age start date",
      desc: "Leave empty to use the creation date of the oldest file in the vault.",
      value: config.since,
      onChange: (value) => ctx.update({ since: value })
    });
    addDateSetting(container, { name: "Goal date", value: config.target, onChange: (value) => ctx.update({ target: value }) });
    new Setting(container).setName("Goal name")
      .addText((text) => text.setValue(config.targetLabel).onChange((value) => ctx.update({ targetLabel: value })));
    new Setting(container).setName("Direction")
      .addDropdown((dropdown) => dropdown
        .addOptions({ until: "Count down (N days left)", since: "Count up (N days since)" })
        .setValue(config.countdownMode)
        .onChange((value) => ctx.update({ countdownMode: value === "since" ? "since" : "until" })));
  }
};

function weatherQuery(config: HeroConfig): WeatherQuery {
  return {
    source: config.weatherSource,
    city: config.city,
    location: config.weatherLocation,
    units: config.units
  };
}

/** City input + Find button + candidate list; picking one stores its id in the draft so same-named places aren't confused. */
function renderCitySetting(container: HTMLElement, ctx: WidgetSettingsContext<HeroConfig>): void {
  const { config } = ctx;
  let input: HTMLInputElement | null = null;
  const setting = new Setting(container).setName("City").setDesc("For example: Houston, or \"Houston, Texas\" to disambiguate, or coordinates like \"29.76,-95.37\". Leave empty to hide the weather.");
  setting.addText((text) => {
    input = text.inputEl;
    text.setValue(config.city).onChange((value) => {
      // Changing the name discards the previously chosen location and matches by name again.
      ctx.update({ city: value.trim(), weatherLocation: "", weatherLocationLabel: "" });
      paintStatus();
    });
    text.inputEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void search();
    });
  });
  setting.addButton((button) => button.setButtonText("Find").onClick(() => void search()));

  const status = container.createDiv({ cls: "hp-weather-status" });
  const list = container.createDiv({ cls: "hp-weather-candidates" });
  const paintStatus = (): void => {
    const draft = ctx.config;
    status.setText(draft.weatherLocation
      ? `Selected: ${draft.weatherLocationLabel || draft.weatherLocation}`
      : draft.city
        ? "No location picked: the first match for the name is used. Click Find to choose one."
        : "");
  };
  paintStatus();

  async function search(): Promise<void> {
    const text = (input?.value ?? ctx.config.city).trim();
    list.empty();
    if (!text) {
      status.setText("Enter a city name first.");
      return;
    }
    status.setText("Searching…");
    try {
      const results = await searchWeatherLocations(weatherQuery(ctx.config), text);
      if (results.length === 0) {
        status.setText("Nothing found. Try a larger nearby city, or coordinates.");
        return;
      }
      status.setText("Click one to select it:");
      for (const item of results) {
        const pill = list.createEl("button", { cls: "hp-pill hp-weather-candidate", attr: { type: "button" } });
        pill.createSpan({ cls: "hp-weather-candidate-name", text: item.name });
        if (item.detail) pill.createSpan({ cls: "hp-weather-candidate-detail", text: item.detail });
        pill.toggleClass("is-active", item.id === ctx.config.weatherLocation);
        pill.addEventListener("click", () => {
          ctx.update({ city: item.name, weatherLocation: item.id, weatherLocationLabel: `${item.name} · ${item.detail}` });
          if (input) input.value = item.name;
          for (const sibling of Array.from(list.children)) sibling.toggleClass("is-active", sibling === pill);
          paintStatus();
        });
      }
    } catch (error) {
      status.setText(`Search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function addMeta(parent: HTMLElement, icon: string, text: string): void {
  const item = parent.createSpan({ cls: "hp-hero-meta-item" });
  setIcon(item.createSpan({ cls: "hp-hero-meta-icon" }), icon);
  item.createSpan({ text });
}

function addChip(parent: HTMLElement, icon: string, text: string, title?: string): void {
  const chip = parent.createDiv({ cls: "hp-hero-chip" });
  if (title) chip.setAttribute("title", title);
  setIcon(chip.createSpan({ cls: "hp-hero-chip-icon" }), icon);
  chip.createSpan({ text });
}
