import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { idleCapture } from "./playback-reservation";
import { isCaptureActive, resolveCaptureStatePath } from "./capture-guard";
import { isMicMuted } from "./mute";

interface Preferences {
  shortcut: string;
  vocabulary: string[];
  words: number;
  appearance: string;
  accent: string;
  afterDictation: string;
  cleanup: boolean;
}

const defaults = { appearance: "original", accent: "neutral", afterDictation: "review", cleanup: false };

function validSettings(value: any): boolean {
  return ["original", "smoked", "clear", "velvet", "aurora"].includes(value?.appearance) &&
    typeof value?.cleanup === "boolean" &&
    ["review", "copy", "insert", "paste"].includes(value?.afterDictation) &&
    ["neutral", "blue", "mint", "coral", "violet"].includes(value?.accent) &&
    ["rightOption", "leftOption", "rightControl", "leftControl"].includes(value?.shortcut) &&
    Array.isArray(value.vocabulary) && value.vocabulary.length <= 100 &&
    value.vocabulary.every((term: unknown) => typeof term === "string" && term.trim() &&
      term.length <= 80 && !/[\x00-\x1f\x7f]/.test(term));
}

function guardPath(path: string): string | null {
  let head = path;
  const tail: string[] = [];
  for (;;) {
    try {
      head = realpathSync.native(head);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (lstatSync(head, { throwIfNoEntry: false })) return null;
      const parent = dirname(head);
      if (parent === head || basename(head) === "..") return null;
      tail.unshift(basename(head));
      head = parent;
    }
  }
  const absolute = join(head, ...tail);
  return process.platform === "darwin" ? absolute.normalize("NFC").toLowerCase() : absolute;
}

function guardsOverlap(external: string, local: string): boolean {
  const theirs = guardPath(external);
  const ours = guardPath(local);
  if (!theirs || !ours || theirs === ours) return true;
  const other = statSync(external, { bigint: true, throwIfNoEntry: false });
  const owned = statSync(local, { bigint: true, throwIfNoEntry: false });
  return !!other && owned?.dev === other.dev && owned.ino === other.ino;
}

function load(path: string): Preferences {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new Error("Expected a regular dictation settings file");
    const value = { ...defaults, ...JSON.parse(readFileSync(fd, "utf8")) };
    if (!validSettings(value) || !Number.isSafeInteger(value.words) || value.words < 0) throw new Error();
    const { shortcut, vocabulary, words, appearance, accent, afterDictation, cleanup } = value;
    return { shortcut, vocabulary, words, appearance, accent, afterDictation, cleanup };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { ...defaults, shortcut: "rightOption", vocabulary: [], words: 0 };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function save(path: string, value: Preferences) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + crypto.randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

export async function dictationRequest(req: Request, settings: boolean, config: string, busy: () => boolean): Promise<Response> {
  const path = join(dirname(config), "dictation.json");
  const reply = (value: object, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
  const invalid = () => reply({ error: "invalid" }, 400);
  const conflict = () => reply({ error: "unavailable" }, 409);
  const size = Number(req.headers.get("content-length"));
  if (!Number.isInteger(size) || size <= 0 || size > (settings ? 40_000 : 512)) return invalid();
  const data = await req.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) return invalid();
  try {
    const external = resolveCaptureStatePath();
    const storageBlocked = () => guardsOverlap(path, config) || (external && guardsOverlap(path, external));
    if (settings) {
      const writing = Object.keys(data).length > 0;
      if (writing ? storageBlocked() : guardsOverlap(path, config)) return conflict();
      const value = load(path);
      if (writing) {
        if (!Object.keys(data).every(key => ["shortcut", "vocabulary", "appearance", "accent", "afterDictation", "cleanup"].includes(key))) return invalid();
        Object.assign(value, data);
        if (!validSettings(value)) return invalid();
        value.vocabulary = [...new Set(value.vocabulary.map(term => term.trim()))];
        save(path, value);
      }
      return reply(value);
    }
    const { action, pid, id, words = 0 } = data;
    if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647 || typeof id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ||
        !["acquire", "check", "release"].includes(action)) return invalid();
    if (action === "release") {
      if (!Number.isSafeInteger(words) || words < 0 || words > 10000) return invalid();
      if (!idleCapture(action, id, pid) && words !== 0) return conflict();
      if (words > 0) {
        if (storageBlocked()) return conflict();
        const value = load(path);
        value.words += words;
        save(path, value);
      }
      return reply({ id });
    }
    const guard = config + ".dictation-capture.json";
    if (!external || storageBlocked() || guardsOverlap(external, guard) || isMicMuted() || isCaptureActive(external) ||
        (action === "acquire" && (busy() || isCaptureActive(guard)))) return conflict();
    const expires = idleCapture(action, id, pid);
    if (!expires) return conflict();
    return reply({ id, guard, expires });
  } catch {
    return reply({ error: "storage" }, 500);
  }
}
