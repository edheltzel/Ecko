import { resolveHerdrSocketPath } from "./terminal-notify.ts";

export interface FocusHint {
  app?: string;
  herdr?: { socket: string; pane_id: string };
  tmux?: { pane: string };
}

const bundleId = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/;
const herdrPane = /^(?:%\d+|[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;
const tmuxPane = /^%\d{1,10}$/;

export function parseFocusHint(value: unknown): FocusHint | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid focus");
  const input = value as Record<string, unknown>;
  const hint: FocusHint = {};
  if (input.app !== undefined) {
    if (typeof input.app !== "string" || input.app.length > 255 || !bundleId.test(input.app) || input.app.trim() !== input.app) throw new Error("Invalid focus.app");
    hint.app = input.app;
  }
  if (input.herdr !== undefined) {
    const herdr = input.herdr as Record<string, unknown> | null;
    if (!herdr || typeof herdr.socket !== "string" || herdr.socket.length > 1024 || !herdr.socket.startsWith("/") || /[\x00-\x1f\x7f]/.test(herdr.socket) ||
        typeof herdr.pane_id !== "string" || (!herdrPane.test(herdr.pane_id) || herdr.pane_id.trim() !== herdr.pane_id)) throw new Error("Invalid focus.herdr");
    hint.herdr = { socket: herdr.socket, pane_id: herdr.pane_id };
  }
  if (input.tmux !== undefined) {
    const tmux = input.tmux as Record<string, unknown> | null;
    if (!tmux || typeof tmux.pane !== "string" || (!tmuxPane.test(tmux.pane) || tmux.pane.trim() !== tmux.pane)) throw new Error("Invalid focus.tmux");
    hint.tmux = { pane: tmux.pane };
  }
  return Object.keys(hint).length ? hint : undefined;
}

export function focusHintFromEnv(env: Record<string, string | undefined>): FocusHint | undefined {
  const hint: FocusHint = {};
  const app = env.__CFBundleIdentifier;
  if (app && app.length <= 255 && bundleId.test(app) && app.trim() === app) hint.app = app;
  const socket = resolveHerdrSocketPath(env);
  const pane = env.HERDR_PANE_ID;
  if (socket && pane && herdrPane.test(pane)) {
    try { hint.herdr = parseFocusHint({ herdr: { socket, pane_id: pane } })?.herdr; } catch {}
  }
  if (env.TMUX_PANE && tmuxPane.test(env.TMUX_PANE) && env.TMUX_PANE.trim() === env.TMUX_PANE) hint.tmux = { pane: env.TMUX_PANE };
  return Object.keys(hint).length ? hint : undefined;
}
