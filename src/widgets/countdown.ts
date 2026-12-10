import { Setting } from "obsidian";
import { daysBetweenToday, isIsoDate, usDate } from "../utils/date";
import { addDateSetting } from "../ui/settingHelpers";
import { WidgetDefinition, normalizeWith } from "./types";

export interface CountdownConfig extends Record<string, unknown> {
  target: string;
  mode: "until" | "since";
  note: string;
}

const DEFAULTS: CountdownConfig = { target: "", mode: "until", note: "" };

export const countdownWidget: WidgetDefinition<CountdownConfig> = {
  kind: "countdown",
  name: "Countdown",
  description: "Days left until a target date, or days since an anniversary.",
  icon: "hourglass",
  accent: "#e11d48",
  defaultSize: { w: 4, h: 3 },
  defaultConfig: () => ({ ...DEFAULTS }),
  normalizeConfig: (raw) => {
    const config = normalizeWith(DEFAULTS, raw);
    config.mode = config.mode === "since" ? "since" : "until";
    return config;
  },

  render(body, ctx) {
    const { config } = ctx;
    const wrap = body.createDiv({ cls: "hp-countdown" });
    if (!isIsoDate(config.target)) {
      ctx.setSubtitle("No target date set");
      wrap.createDiv({ cls: "hp-empty", text: "Click the gear at the top right to set a target date" });
      return;
    }
    ctx.setSubtitle(usDate(config.target));
    const raw = daysBetweenToday(config.target);
    const overdue = config.mode === "until" && raw < 0;
    wrap.toggleClass("is-overdue", overdue);
    wrap.toggleClass("is-today", raw === 0);
    const number = wrap.createDiv({ cls: "hp-countdown-num" });
    number.createSpan({ cls: "hp-countdown-value", text: String(Math.abs(raw)) });
    number.createSpan({ cls: "hp-countdown-unit", text: "days" });
    const verb = config.mode === "since" ? "since" : overdue ? "overdue by" : raw === 0 ? "today" : "until";
    wrap.createDiv({ cls: "hp-countdown-label", text: `${verb} · ${usDate(config.target)}` });
    if (config.note.trim()) wrap.createDiv({ cls: "hp-countdown-note", text: config.note.trim() });
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    addDateSetting(container, { name: "Target date", value: config.target, onChange: (value) => ctx.update({ target: value }) });
    new Setting(container).setName("Direction")
      .addDropdown((dropdown) => dropdown
        .addOptions({ until: "Count down (N days left)", since: "Count up (N days since)" })
        .setValue(config.mode)
        .onChange((value) => ctx.update({ mode: value === "since" ? "since" : "until" })));
    new Setting(container).setName("Note").setDesc("One line shown under the number.")
      .addText((text) => text.setValue(config.note).onChange((value) => ctx.update({ note: value })));
  }
};
