#!/usr/bin/env bun
import { accessSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ECKO_CONFIG_KEYS, canonicalEckoKey, eckoConfigPath, eckoConfigWritePath, eckoEnvValue, legacyEckoEnvPaths, parseDotenvFile, validateEckoConfig } from "../shared/ecko-env";

const home = process.env.HOME ?? homedir();
const plannedLinks = new Map<string, string>();
const legacyDirectories = [join(home, ".config/echo"), join(home, "Library/Application Support/echo")];

class LegacyDestinationError extends Error {}

type CopyEntry = { source: string; destination: string };

function contains(directory: string, path: string): boolean {
  const child = relative(directory, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function resolveMigrationPath(path: string, seen = new Set<string>(), planned = true): string {
  const absolute = resolve(path);
  if (seen.has(absolute)) throw new Error(`Symlink cycle at ${absolute}`);
  const next = new Set(seen).add(absolute);
  if (planned) {
    for (let ancestor = absolute; ; ancestor = dirname(ancestor)) {
      const target = plannedLinks.get(ancestor);
      if (target !== undefined) {
        return resolveMigrationPath(resolve(dirname(ancestor), target, relative(ancestor, absolute)), next);
      }
      if (dirname(ancestor) === ancestor) break;
    }
  }
  try {
    return realpathSync(absolute);
  } catch (error) {
    if (hasCode(error, "EACCES")) throw new Error(`${absolute} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    if (!hasCode(error, "ENOENT")) throw error;
  }
  try {
    if (lstatSync(absolute).isSymbolicLink()) {
      return resolveMigrationPath(resolve(dirname(absolute), readlinkSync(absolute)), next, planned);
    }
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
  const parent = dirname(absolute);
  if (parent === absolute) throw new Error(`Could not resolve ${path}`);
  const target = join(resolveMigrationPath(parent, next, planned), basename(absolute));
  return planned && plannedLinks.has(target) ? resolveMigrationPath(target, next, planned) : target;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function assertOutsideLegacy(path: string, planned = true): string {
  const target = resolveMigrationPath(path, new Set(), planned);
  for (const directory of legacyDirectories) {
    const root = resolveMigrationPath(directory, new Set(), false);
    if (contains(root, target)) {
      throw new LegacyDestinationError(`${path} resolves inside legacy Echo storage (${root}). Choose an Ecko destination outside that directory.`);
    }
  }
  return target;
}

function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    return false;
  }
}

function inspectCopy(source: string, destination: string, destinations: string[]) {
  destinations.push(destination);
  const entry = lstatSync(source);
  if (entry.isSymbolicLink()) {
    plannedLinks.set(resolve(destination), assertOutsideLegacy(source, false));
  } else if (entry.isDirectory()) {
    for (const name of readdirSync(source)) inspectCopy(join(source, name), join(destination, name), destinations);
  }
}

function pinLinks(staged: string, destination: string) {
  const entry = lstatSync(staged);
  if (entry.isSymbolicLink()) {
    const target = plannedLinks.get(resolve(destination));
    if (target === undefined) throw new Error(`${destination} has no validated link target`);
    rmSync(staged);
    symlinkSync(target, staged);
  } else if (entry.isDirectory()) {
    for (const name of readdirSync(staged)) pinLinks(join(staged, name), join(destination, name));
  }
}

function parseConfigObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function assertWritableParent(path: string) {
  let parent = dirname(path);
  while (!present(parent)) parent = dirname(parent);
  accessSync(parent, constants.W_OK | constants.X_OK);
}

function commitMigration(copies: CopyEntry[], configFile: string, raw: string, content: string | null, backup: string | null) {
  const stages: string[] = [];
  const created: string[] = [];
  const installed: string[] = [];
  let backupWritten = false;
  let committed = false;
  function makeDirectory(path: string) {
    assertOutsideLegacy(path);
    const first = mkdirSync(path, { recursive: true });
    if (first === undefined) return;
    const paths: string[] = [];
    for (let directory = path; ; directory = dirname(directory)) {
      paths.push(directory);
      if (resolve(directory) === resolve(first)) break;
    }
    created.push(...paths.reverse());
  }
  function stageBeside(path: string): string {
    makeDirectory(dirname(path));
    const stage = mkdtempSync(assertOutsideLegacy(join(dirname(path), ".ecko-migration-")));
    stages.push(stage);
    return stage;
  }
  try {
    const staged = copies.length === 0 ? [] : (() => {
      const stage = stageBeside(dirname(copies[0]!.destination));
      return copies.map((entry, index) => {
        const path = assertOutsideLegacy(join(stage, String(index)));
        cpSync(entry.source, path, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
          pinLinks(path, entry.destination);
        return { ...entry, staged: path };
      });
    })();
    for (const entry of staged) {
      makeDirectory(dirname(entry.destination));
      if (present(entry.destination)) throw new Error(`${entry.destination} appeared during migration`);
      assertOutsideLegacy(entry.destination);
      renameSync(entry.staged, entry.destination);
      installed.push(entry.destination);
    }
    if (content !== null) {
      makeDirectory(dirname(configFile));
      const stage = stageBeside(configFile);
      const temporary = assertOutsideLegacy(join(stage, "config.json"));
      writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
      if (backup !== null) {
        writeFileSync(assertOutsideLegacy(backup), raw, { flag: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode: 0o600 });
        backupWritten = true;
      }
      renameSync(temporary, assertOutsideLegacy(configFile));
    }
    committed = true;
  } finally {
    if (!committed) {
      if (backupWritten && backup !== null) rmSync(backup);
      for (const path of installed.reverse()) removeMigrationPath(path);
    }
    for (const stage of stages.reverse()) removeMigrationPath(stage);
    if (!committed) {
      for (const path of created.reverse()) {
        try { rmdirSync(path); } catch {}
      }
    }
  }
}

function migrate() {
  const current = assertOutsideLegacy(join(home, ".config/ecko"));
  const copies: CopyEntry[] = [];
  const destinations: string[] = [];
  const legacyDirectory = join(home, ".config/echo");
  if (existsSync(legacyDirectory)) {
    for (const name of readdirSync(legacyDirectory)) {
      const destination = join(current, name);
      if (present(destination)) continue;
      const source = join(legacyDirectory, name);
      inspectCopy(source, destination, destinations);
      copies.push({ source, destination });
    }
  }
  assertOutsideLegacy(current);
  for (const destination of destinations) assertOutsideLegacy(destination);
  const configFile = assertOutsideLegacy(eckoConfigWritePath(home, process.env));
  if (process.argv.includes("--check-destination")) return;
  const legacyPaths = legacyEckoEnvPaths(home).filter(path => existsSync(path));
  for (const path of [...(eckoEnvValue(process.env, "ECKO_ENV_PATHS")?.split(":").filter(Boolean) ?? []), join(home, ".env")]) {
    const port = parseDotenvFile(path).PORT;
    if (port === undefined) continue;
    console.log(`> PORT=${port} in ${path} is no longer honored - Ecko reads PORT from config.json only.`);
    console.log(`  That file is not migrated automatically. Add "PORT": ${port} to ${configFile}`);
    console.log("  to keep it, or remove the line to accept the default 3246.");
  }
  const legacy: Record<string, { value: string; source: string }> = {};
  for (const path of legacyPaths) {
    for (const [name, value] of Object.entries(parseDotenvFile(path))) {
      const key = canonicalEckoKey(name) ?? name;
      if (legacy[key] === undefined) legacy[key] = { value, source: path };
    }
  }
  const selectedSource = eckoConfigPath(home, process.env);
  const copiedSource = copies.find(entry => contains(entry.destination, configFile));
  const sourceFile = !existsSync(selectedSource) && copiedSource !== undefined
    ? join(copiedSource.source, relative(copiedSource.destination, configFile))
    : selectedSource;
  const raw = existsSync(sourceFile) ? readFileSync(sourceFile, "utf8") : "{}";
  const config = parseConfigObject(raw);
  if (config === null) throw new Error(`${sourceFile} is not a JSON object`);
  const renamed: string[] = [];
  for (const key of Object.keys(config)) {
    const canonical = canonicalEckoKey(key);
    if (canonical === undefined) continue;
    if (config[canonical] === undefined) config[canonical] = config[key];
    delete config[key];
    renamed.push(`${key} → ${canonical}`);
  }
  const migrated: string[] = [];
  for (const [key, entry] of Object.entries(legacy)) {
    if (!ECKO_CONFIG_KEYS.has(key) || config[key] !== undefined) continue;
    const value = key === "PORT" ? entry.value.trim() : entry.value;
    const [reason] = validateEckoConfig({ [key]: value });
    if (reason !== undefined) {
      console.log(`> ${key}=${JSON.stringify(value)} in ${entry.source} is not a valid Ecko setting: ${reason}.`);
      console.log(`  It was NOT migrated and is not in effect. Correct it there, or set ${key} in`);
      console.log(`  ${configFile} by hand.`);
      continue;
    }
    config[key] = value;
    migrated.push(key);
  }
  const content = migrated.length === 0 && renamed.length === 0 ? null : JSON.stringify(config, null, 2) + "\n";
  const copiedConfig = copies.some(entry => contains(entry.destination, configFile));
  let backup: string | null = null;
  if (content !== null && (existsSync(configFile) || copiedConfig)) {
    let candidate = `${configFile}.bak`;
    let suffix = 0;
    function taken(path: string): boolean {
      if (present(path)) return true;
      return copies.some(entry => contains(entry.destination, path) && present(join(entry.source, relative(entry.destination, path))));
    }
    while (taken(candidate)) candidate = `${configFile}.bak.${++suffix}`;
    backup = assertOutsideLegacy(candidate);
  }
  if (copies.length === 0 && content === null) return;
  for (const entry of copies) assertWritableParent(entry.destination);
  if (content !== null) assertWritableParent(configFile);
  if (backup !== null) assertWritableParent(backup);
  commitMigration(copies, configFile, raw, content, backup);
  for (const entry of copies) console.log(`> Copying ${entry.source} to ${entry.destination} (the original stays in place)`);
  if (renamed.length > 0) {
    console.log(`> Renamed ${renamed.length} Echo key(s) in ${configFile}: ${renamed.sort().join(", ")}`);
    if (backup !== null) console.log(`  The previous file is kept at ${backup}`);
  }
  if (migrated.length === 0) return;
  console.log(`> Migrated ${migrated.length} setting(s) into ${configFile}: ${migrated.sort().join(", ")}`);
  console.log(`  Source: ${legacyPaths.join(", ")} (left in place, unchanged)`);
  const secret = legacy.ELEVENLABS_API_KEY;
  if (secret !== undefined) {
    console.log(`> ELEVENLABS_API_KEY stays in ${secret.source} - it is a secret and config.json rejects it.`);
    console.log("  Do not delete that file: it is where the daemon reads the key from.");
  }
}

try {
  migrate();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  if (error instanceof LegacyDestinationError) {
    console.error(`> Refusing config migration: ${reason}`);
    process.exitCode = 1;
  } else {
    console.error(`> Skipping config migration: ${reason}. Fix it and rerun the installer.`);
  }
}
function removeMigrationPath(path: string) {
  if (!present(path)) return;
  const entry = lstatSync(path);
  if (entry.isDirectory()) {
    chmodSync(path, entry.mode | 0o700);
    for (const name of readdirSync(path)) removeMigrationPath(join(path, name));
  }
  if (entry.isDirectory()) rmdirSync(path);
  else rmSync(path, { force: true });
}
