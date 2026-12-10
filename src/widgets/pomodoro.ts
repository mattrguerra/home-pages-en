import { Notice, Setting, setIcon } from "obsidian";
import type HomePagesPlugin from "../main";
import type { WidgetInstance } from "../types";
import { toIsoDate, todayIso } from "../utils/date";
import { addNumberSetting } from "../ui/settingHelpers";
import { WidgetContext, WidgetDefinition, clampInt, normalizeWith } from "./types";

export type PomodoroPhase = "focus" | "short" | "long";
export type PomodoroState = "idle" | "running" | "paused";

/** Timer state is persisted in the widget config, so redraws, page switches and Obsidian restarts don't lose it. */
export interface PomodoroSession {
  phase: PomodoroPhase;
  state: PomodoroState;
  /** End timestamp (ms) while running. */
  endsAt: number;
  /** Remaining ms while paused. */
  remainingMs: number;
  /** Pomodoros completed in this cycle (0..roundsBeforeLongBreak). */
  round: number;
}

export interface PomodoroConfig extends Record<string, unknown> {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  roundsBeforeLongBreak: number;
  autoStartBreak: boolean;
  autoStartFocus: boolean;
  sound: boolean;
  notify: boolean;
  /** What this pomodoro is for (edited right in the card). */
  task: string;
  /** Pomodoros completed per day: YYYY-MM-DD → count. */
  history: Record<string, number>;
  session: PomodoroSession;
}

const KIND = "pomodoro";
const PHASES: PomodoroPhase[] = ["focus", "short", "long"];
const PHASE_LABEL: Record<PomodoroPhase, string> = { focus: "Focus", short: "Short break", long: "Long break" };
const HISTORY_DAYS = 90;
/** If a phase ended this long ago while Obsidian was closed, settle it on resume without auto-starting the next. */
const STALE_MS = 60_000;
const MAX_TIMEOUT = 2_147_483_647;
const RING_RADIUS = 54;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

const DEFAULTS: PomodoroConfig = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  roundsBeforeLongBreak: 4,
  autoStartBreak: true,
  autoStartFocus: false,
  sound: true,
  notify: true,
  task: "",
  history: {},
  session: { phase: "focus", state: "idle", endsAt: 0, remainingMs: 0, round: 0 }
};

// ---- Pure state machine (unit-testable) ------------------------------------------------------

export function phaseDurationMs(config: PomodoroConfig, phase: PomodoroPhase): number {
  const minutes = phase === "focus" ? config.focusMinutes : phase === "short" ? config.shortBreakMinutes : config.longBreakMinutes;
  return minutes * 60_000;
}

export function remainingMs(config: PomodoroConfig, session: PomodoroSession, now: number): number {
  const duration = phaseDurationMs(config, session.phase);
  if (session.state === "running") return Math.max(0, session.endsAt - now);
  if (session.state === "paused") return Math.min(duration, Math.max(0, session.remainingMs));
  return duration;
}

export function startSession(config: PomodoroConfig, session: PomodoroSession, now: number): PomodoroSession {
  if (session.state === "running") return session;
  return { ...session, state: "running", endsAt: now + remainingMs(config, session, now), remainingMs: 0 };
}

export function pauseSession(config: PomodoroConfig, session: PomodoroSession, now: number): PomodoroSession {
  if (session.state !== "running") return session;
  return { ...session, state: "paused", endsAt: 0, remainingMs: remainingMs(config, session, now) };
}

/** Go back to the start of a phase; entering focus after a full cycle resets the count. */
export function resetSession(config: PomodoroConfig, session: PomodoroSession, phase = session.phase): PomodoroSession {
  const round = phase === "focus" && session.round >= config.roundsBeforeLongBreak ? 0 : session.round;
  return { phase, state: "idle", endsAt: 0, remainingMs: 0, round };
}

/**
 * Move to the next phase. count=true means the current focus counts as completed (time ran out); skipping doesn't count.
 * allowAutoStart=false is for resuming a session that ended long ago: settle it, don't start the next phase for the user.
 */
export function advanceSession(
  config: PomodoroConfig,
  session: PomodoroSession,
  options: { count: boolean; now: number; allowAutoStart: boolean }
): { session: PomodoroSession; completedFocus: boolean } {
  const completedFocus = session.phase === "focus" && options.count;
  let next: PomodoroSession;
  if (session.phase === "focus") {
    const round = completedFocus ? session.round + 1 : session.round;
    const phase: PomodoroPhase = round >= config.roundsBeforeLongBreak ? "long" : "short";
    next = resetSession(config, { ...session, round }, phase);
    if (options.allowAutoStart && config.autoStartBreak) next = startSession(config, next, options.now);
  } else {
    next = resetSession(config, session, "focus");
    if (options.allowAutoStart && config.autoStartFocus) next = startSession(config, next, options.now);
  }
  return { session: next, completedFocus };
}

export function bumpHistory(history: Record<string, number>, date: string): Record<string, number> {
  const next = { ...history, [date]: (history[date] ?? 0) + 1 };
  const keys = Object.keys(next).sort();
  for (const key of keys.slice(0, Math.max(0, keys.length - HISTORY_DAYS))) delete next[key];
  return next;
}

function normalizeHistory(raw: unknown): Record<string, number> {
  const history: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return history;
  for (const [date, count] of Object.entries(raw as Record<string, unknown>)) {
    const value = clampInt(count, 0, 999, 0);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && value > 0) history[date] = value;
  }
  return history;
}

function normalizeSession(raw: unknown, config: PomodoroConfig): PomodoroSession {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<PomodoroSession>;
  const phase = PHASES.includes(value.phase as PomodoroPhase) ? (value.phase as PomodoroPhase) : "focus";
  const duration = phaseDurationMs(config, phase);
  const endsAt = typeof value.endsAt === "number" && Number.isFinite(value.endsAt) && value.endsAt > 0 ? value.endsAt : 0;
  const state: PomodoroState = value.state === "running" && endsAt > 0 ? "running" : value.state === "paused" ? "paused" : "idle";
  // During focus the count goes up to N-1 (the Nth is in progress); during a break it can equal N (a full cycle just finished, long break).
  const maxRound = phase === "focus" ? config.roundsBeforeLongBreak - 1 : config.roundsBeforeLongBreak;
  return {
    phase,
    state,
    endsAt: state === "running" ? endsAt : 0,
    remainingMs: state === "paused" ? clampInt(value.remainingMs, 0, duration, duration) : 0,
    round: clampInt(value.round, 0, maxRound, 0)
  };
}

function normalizeConfig(raw: Record<string, unknown>): PomodoroConfig {
  const config = normalizeWith(DEFAULTS, raw);
  config.focusMinutes = clampInt(config.focusMinutes, 1, 180, DEFAULTS.focusMinutes);
  config.shortBreakMinutes = clampInt(config.shortBreakMinutes, 1, 60, DEFAULTS.shortBreakMinutes);
  config.longBreakMinutes = clampInt(config.longBreakMinutes, 1, 120, DEFAULTS.longBreakMinutes);
  config.roundsBeforeLongBreak = clampInt(config.roundsBeforeLongBreak, 1, 12, DEFAULTS.roundsBeforeLongBreak);
  config.task = config.task.trim().slice(0, 80);
  config.history = normalizeHistory(config.history);
  config.session = normalizeSession(config.session, config);
  return config;
}

function sumHistory(history: Record<string, number>, days: string[]): number {
  return days.reduce((sum, date) => sum + (history[date] ?? 0), 0);
}

function recentDays(count: number): string[] {
  const today = new Date();
  return Array.from({ length: count }, (_, index) => toIsoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - index)));
}

export function formatClock(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

// ---- Background timer: lives with the plugin, alerts on time even if the homepage is closed ----------------------------

const timers = new Map<string, number>();
let boundPlugin: HomePagesPlugin | null = null;

function bindPlugin(plugin: HomePagesPlugin): void {
  if (boundPlugin === plugin) return;
  boundPlugin = plugin;
  plugin.register(() => {
    for (const id of timers.values()) window.clearTimeout(id);
    timers.clear();
    if (boundPlugin === plugin) boundPlugin = null;
  });
}

function findWidget(plugin: HomePagesPlugin, widgetId: string): WidgetInstance | undefined {
  for (const page of plugin.settings.pages) {
    const widget = page.widgets.find((item) => item.id === widgetId);
    if (widget) return widget;
  }
  return undefined;
}

/** Sync the background timer with persisted state: if running, schedule the callback at endsAt; otherwise cancel. */
export function syncPomodoroTimer(plugin: HomePagesPlugin, widgetId: string): void {
  bindPlugin(plugin);
  const existing = timers.get(widgetId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
    timers.delete(widgetId);
  }
  const widget = findWidget(plugin, widgetId);
  if (!widget || widget.kind !== KIND) return;
  const { session } = normalizeConfig(widget.config ?? {});
  if (session.state !== "running") return;
  const delay = Math.min(MAX_TIMEOUT, Math.max(0, session.endsAt - Date.now()) + 30);
  timers.set(widgetId, window.setTimeout(() => {
    timers.delete(widgetId);
    void completePomodoro(plugin, widgetId);
  }, delay));
}

/** Resume running timers after the plugin loads; ones that ended while Obsidian was closed are settled immediately. */
export function resumePomodoroTimers(plugin: HomePagesPlugin): void {
  for (const page of plugin.settings.pages) {
    for (const widget of page.widgets) {
      if (widget.kind === KIND) syncPomodoroTimer(plugin, widget.id);
    }
  }
}

async function completePomodoro(plugin: HomePagesPlugin, widgetId: string): Promise<void> {
  const widget = findWidget(plugin, widgetId);
  if (!widget) return;
  const config = normalizeConfig(widget.config ?? {});
  const now = Date.now();
  if (config.session.state !== "running") return;
  if (config.session.endsAt - now > 250) {
    // The timer fired early (system clock change); reschedule for the remaining time.
    syncPomodoroTimer(plugin, widgetId);
    return;
  }
  const stale = now - config.session.endsAt > STALE_MS;
  const result = advanceSession(config, config.session, { count: true, now, allowAutoStart: !stale });
  const history = result.completedFocus ? bumpHistory(config.history, toIsoDate(new Date(config.session.endsAt))) : config.history;
  widget.config = { ...widget.config, session: result.session, history };
  void plugin.saveSettings();
  syncPomodoroTimer(plugin, widgetId);
  plugin.refreshViews({ kind: KIND });
  announce(config, result.session, result.completedFocus, stale);
}

function announce(config: PomodoroConfig, next: PomodoroSession, completedFocus: boolean, stale: boolean): void {
  const nextMinutes = phaseDurationMs(config, next.phase) / 60_000;
  const text = completedFocus
    ? `🍅 Pomodoro done! ${next.phase === "long" ? "Long b" : "B"}reak: ${nextMinutes} min${next.state === "running" ? ", timer started" : ""}`
    : `Break over. ${next.state === "running" ? "Next pomodoro started" : `Start the next ${nextMinutes}-minute pomodoro`}`;
  new Notice(stale ? `Pomodoro: your last ${completedFocus ? "focus" : "break"} has ended. ${text}` : text, 8000);
  if (stale) return;
  if (config.sound) playChime();
  if (config.notify) systemNotification("Pomodoro", text);
}

function systemNotification(title: string, body: string): void {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const notification = new Notification(title, { body, silent: true });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch (error) {
    console.warn("Home Pages: system notification failed", error);
  }
}

// ---- Chime: three rising tones synthesized with Web Audio, no audio file needed -------------------------

let audio: AudioContext | null = null;

function ensureAudio(): AudioContext | null {
  try {
    if (!audio) audio = new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    return audio;
  } catch {
    return null;
  }
}

export function playChime(): void {
  const context = ensureAudio();
  if (!context) return;
  const base = context.currentTime + 0.02;
  [659.25, 783.99, 1046.5].forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = base + index * 0.17;
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.55);
  });
}

// ---- Widget ---------------------------------------------------------------------

export const pomodoroWidget: WidgetDefinition<PomodoroConfig> = {
  kind: KIND,
  name: "Pomodoro",
  description: "Focus / short break / long break cycles, with a chime and notification when time is up, and a daily count.",
  icon: "timer",
  accent: "#e11d48",
  defaultSize: { w: 4, h: 5 },
  liveRefresh: false,
  defaultConfig: () => ({ ...DEFAULTS, history: {}, session: { ...DEFAULTS.session } }),
  normalizeConfig,

  render(body, ctx) {
    const { config, plugin, widget } = ctx;
    const { session } = config;
    // Every render syncs the background timer (saving settings, importing a layout, etc. can change state).
    syncPomodoroTimer(plugin, widget.id);

    const today = todayIso();
    const todayCount = config.history[today] ?? 0;
    const weekCount = sumHistory(config.history, recentDays(7));
    const duration = phaseDurationMs(config, session.phase);
    const wrap = body.createDiv({ cls: `hp-pomo is-${session.phase} is-${session.state}` });

    const phases = wrap.createDiv({ cls: "hp-pomo-phases" });
    for (const phase of PHASES) {
      const button = phases.createEl("button", {
        cls: `hp-pill${session.phase === phase ? " is-active" : ""}`,
        text: PHASE_LABEL[phase],
        attr: { type: "button", title: `${phaseDurationMs(config, phase) / 60_000} min` }
      });
      button.addEventListener("click", () => {
        if (session.phase === phase) return;
        commit(ctx, { session: resetSession(config, session, phase) });
      });
    }

    const main = wrap.createDiv({ cls: "hp-pomo-main" });
    const ring = main.createDiv({ cls: "hp-pomo-ring" });
    const svg = ring.createSvg("svg", { attr: { viewBox: "0 0 120 120", "aria-hidden": "true" } });
    svg.createSvg("circle", { cls: "hp-pomo-track", attr: { cx: "60", cy: "60", r: String(RING_RADIUS) } });
    const bar = svg.createSvg("circle", { cls: "hp-pomo-bar", attr: { cx: "60", cy: "60", r: String(RING_RADIUS) } });
    bar.style.strokeDasharray = String(RING_LENGTH);
    const center = ring.createDiv({ cls: "hp-pomo-center" });
    const clock = center.createDiv({ cls: "hp-pomo-time" });
    const status = center.createDiv({ cls: "hp-pomo-status" });

    const side = main.createDiv({ cls: "hp-pomo-side" });
    const task = side.createEl("input", {
      cls: "hp-pomo-task",
      attr: { type: "text", placeholder: "What's this pomodoro for?", maxlength: "80", spellcheck: "false", "aria-label": "Current task" }
    });
    task.value = config.task;
    task.addEventListener("change", () => {
      const value = task.value.trim();
      if (value !== config.task) void ctx.saveConfig({ task: value });
    });
    task.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === "Escape") task.blur();
    });

    const rounds = side.createDiv({ cls: "hp-pomo-rounds" });
    const dots = rounds.createDiv({ cls: "hp-pomo-dots", attr: { title: `${session.round}/${config.roundsBeforeLongBreak} pomodoros done this cycle` } });
    for (let index = 0; index < config.roundsBeforeLongBreak; index += 1) {
      const done = index < session.round;
      const active = !done && index === session.round && session.phase === "focus";
      dots.createSpan({ cls: `hp-pomo-dot${done ? " is-done" : active ? " is-active" : ""}` });
    }
    rounds.createSpan({ cls: "hp-pomo-count", text: `Today ${todayCount} · This week ${weekCount}` });

    const controls = side.createDiv({ cls: "hp-pomo-controls" });
    const iconButton = (icon: string, label: string, onClick: () => void): HTMLButtonElement => {
      const button = controls.createEl("button", { cls: "hp-pomo-btn clickable-icon", attr: { type: "button", "aria-label": label, title: label } });
      setIcon(button, icon);
      button.addEventListener("click", onClick);
      return button;
    };
    iconButton("rotate-ccw", "Reset this phase", () => commit(ctx, { session: resetSession(config, session) }));
    const primary = controls.createEl("button", { cls: "hp-pomo-primary", attr: { type: "button" } });
    const primaryIcon = primary.createSpan({ cls: "hp-pomo-primary-icon" });
    const primaryText = primary.createSpan();
    if (session.state === "running") {
      setIcon(primaryIcon, "pause");
      primaryText.setText("Pause");
      primary.addEventListener("click", () => commit(ctx, { session: pauseSession(config, session, Date.now()) }));
    } else {
      setIcon(primaryIcon, "play");
      primaryText.setText(session.state === "paused" ? "Resume" : "Start");
      primary.addEventListener("click", () => {
        // Create the AudioContext inside a user gesture so it's allowed to play sound later.
        if (config.sound) ensureAudio();
        commit(ctx, { session: startSession(config, session, Date.now()) });
      });
    }
    iconButton("skip-forward", session.phase === "focus" ? "Skip (doesn't count)" : "Skip break", () => {
      const result = advanceSession(config, session, { count: false, now: Date.now(), allowAutoStart: true });
      commit(ctx, { session: result.session });
    });

    const update = (): void => {
      const now = Date.now();
      const left = remainingMs(config, session, now);
      clock.setText(formatClock(left));
      bar.style.strokeDashoffset = String(RING_LENGTH * (1 - (duration > 0 ? left / duration : 0)));
      const label = PHASE_LABEL[session.phase];
      status.setText(session.state === "paused" ? `${label} · paused` : session.state === "running" ? `${label} running` : label);
      const position = session.phase === "focus" ? `#${Math.min(session.round + 1, config.roundsBeforeLongBreak)}/${config.roundsBeforeLongBreak}` : `${label} ${duration / 60_000} min`;
      ctx.setSubtitle(session.state === "idle" ? `Today ${todayCount} 🍅` : `${position}${session.state === "paused" ? " · paused" : ""}`);
      // The background timer settles phase ends; this only nudges it if it's late.
      if (session.state === "running" && left <= 0) syncPomodoroTimer(plugin, widget.id);
    };
    update();
    if (session.state === "running") ctx.registerInterval(update, 500);
  },

  renderSettings(container, ctx) {
    const { config } = ctx;
    addNumberSetting(container, { name: "Focus (minutes)", value: config.focusMinutes, min: 1, max: 120, onChange: (value) => ctx.update({ focusMinutes: value }) });
    addNumberSetting(container, { name: "Short break (minutes)", value: config.shortBreakMinutes, min: 1, max: 30, onChange: (value) => ctx.update({ shortBreakMinutes: value }) });
    addNumberSetting(container, { name: "Long break (minutes)", value: config.longBreakMinutes, min: 1, max: 60, onChange: (value) => ctx.update({ longBreakMinutes: value }) });
    addNumberSetting(container, {
      name: "Pomodoros before a long break",
      desc: "After this many focus sessions, take a long break.",
      value: config.roundsBeforeLongBreak,
      min: 1,
      max: 12,
      onChange: (value) => ctx.update({ roundsBeforeLongBreak: value })
    });
    new Setting(container).setName("Auto-start breaks").setDesc("Start the break timer as soon as focus ends.")
      .addToggle((toggle) => toggle.setValue(config.autoStartBreak).onChange((value) => ctx.update({ autoStartBreak: value })));
    new Setting(container).setName("Auto-start focus").setDesc("Start the next pomodoro when a break ends.")
      .addToggle((toggle) => toggle.setValue(config.autoStartFocus).onChange((value) => ctx.update({ autoStartFocus: value })));
    new Setting(container).setName("Chime").setDesc("Play a short chime when time is up.")
      .addButton((button) => button.setButtonText("Preview").onClick(() => playChime()))
      .addToggle((toggle) => toggle.setValue(config.sound).onChange((value) => ctx.update({ sound: value })));
    new Setting(container).setName("System notification").setDesc("Show a system notification when time is up; the in-Obsidian notice always shows.")
      .addToggle((toggle) => toggle.setValue(config.notify).onChange((value) => ctx.update({ notify: value })));
    const total = Object.values(config.history).reduce((sum, count) => sum + count, 0);
    new Setting(container).setName("Clear pomodoro history").setDesc(`${total} pomodoros recorded (last ${HISTORY_DAYS} days kept).`)
      .addButton((button) => button.setButtonText("Clear").setWarning().onClick(() => {
        ctx.update({ history: {} });
        ctx.refresh();
        new Notice("Pomodoro history cleared (takes effect on save)");
      }));
  }
};

/** Write back state, sync the background timer and redraw immediately (without waiting for the save debounce). */
function commit(ctx: WidgetContext<PomodoroConfig>, patch: Partial<PomodoroConfig>): void {
  void ctx.saveConfig(patch);
  syncPomodoroTimer(ctx.plugin, ctx.widget.id);
  ctx.rerender();
}
