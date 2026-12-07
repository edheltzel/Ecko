#!/usr/bin/env bun
import { accessSync, closeSync, constants, cpSync, openSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ECKO_CONFIG_KEYS, canonicalEckoKey, eckoConfigPath, eckoConfigWritePath, eckoEnvValue, legacyEckoEnvPaths, parseDotenvFile, validateEckoConfig } from "../shared/ecko-env";
const legacyFileIdentities = new Set<string>();

const legacyFileTargets = new Set<string>();

const home = process.env.HOME ?? homedir();
const legacyDirectories = [join(home, ".config/echo"), join(home, "Library/Application Support/echo")];

class LegacyDestinationError extends Error {}

type CopyEntry = { source: string; destination: string; resolved: string };

function contains(directory: string, path: string): boolean {
  const child = relative(directory, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function resolveMigrationPath(path: string, seen = new Set<string>()): string {
  const absolute = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
  let current: string = sep;
  for (const component of absolute.split(sep)) {
    if (present(current) && !statSync(current).isDirectory()) throw new Error(`${current} is not a directory`);
    if (component === "" || component === ".") continue;
    if (component === "..") {
      if (!existsSync(current)) throw new LegacyDestinationError(`${path} traverses a missing directory before '..' (${current}). Choose an existing directory path.`);
      current = dirname(current);
      continue;
    }
    const candidate = join(current, component);
    try {
      if (lstatSync(candidate).isSymbolicLink()) {
        if (seen.has(candidate)) throw new Error(`Symlink cycle at ${candidate}`);
        const target = readlinkSync(candidate);
        current = resolveMigrationPath(isAbsolute(target) ? target : `${current}${sep}${target}`, new Set(seen).add(candidate));
        continue;
      }
    } catch (error) {
      if (hasCode(error, "EACCES")) throw new Error(`${candidate} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      if (!hasCode(error, "ENOENT")) throw error;
    }
    current = candidate;
  }
  return current;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function assertOutsideLegacy(path: string): string {
  const target = resolveMigrationPath(path);
  for (const directory of legacyDirectories) {
    const root = resolveMigrationPath(directory);
    if (contains(root, target)) {
      throw new LegacyDestinationError(`${path} resolves inside legacy Echo storage (${root}). Choose an Ecko destination outside that directory.`);
    }
  }
  if (legacyFileTargets.has(target) || (existsSync(target) && legacyFileIdentities.has(filesystemIdentity(target)))) {
    throw new LegacyDestinationError(`${path} resolves to a legacy Echo file (${target}). Choose an Ecko destination outside legacy Echo storage.`);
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
  if (statSync(source).isDirectory()) {
    for (const name of readdirSync(source)) {
      if (existsSync(join(source, name))) inspectCopy(join(source, name), join(destination, name), destinations);
    }
  }
}

function restrictDotenv(staged: string, destination: string) {
  const entry = lstatSync(staged);
  if (entry.isDirectory()) {
    for (const name of readdirSync(staged)) restrictDotenv(join(staged, name), join(destination, name));
  } else if (entry.isFile() && basename(destination).startsWith(".env")) {
    chmodSync(staged, 0o600);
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
    const first = mkdirSync(path, { recursive: true, mode: 0o700 });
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
    const staged = copies.map((entry) => {
          const path = assertOutsideLegacy(join(stageBeside(entry.destination), "entry"));
        cpSync(entry.source, path, { recursive: true, dereference: true, preserveTimestamps: true, filter: (source) => existsSync(source) });
        restrictDotenv(path, entry.destination);
        return { ...entry, staged: path };
      });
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
        const descriptor = openSync(assertOutsideLegacy(backup), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        backupWritten = true;
        try {
          writeFileSync(descriptor, raw);
        } finally {
          closeSync(descriptor);
        }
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
    collectLegacyFileTargets();
  const current = assertOutsideLegacy(join(home, ".config/ecko"));
  const copies: CopyEntry[] = [];
  const destinations: string[] = [];
  const legacyDirectory = join(home, ".config/echo");
  function planCopy(source: string, destination: string) {
    if (!existsSync(source)) return;
    if (present(destination)) {
      if (existsSync(destination) && statSync(source).isDirectory() && statSync(destination).isDirectory()) {
        if (filesystemIdentity(source) === filesystemIdentity(destination)) return;
        assertOutsideLegacy(destination);
        for (const name of readdirSync(source)) planCopy(join(source, name), join(destination, name));
      }
      return;
    }
    inspectCopy(source, destination, destinations);
    copies.push({ source, destination, resolved: assertOutsideLegacy(destination) });
  }
  if (existsSync(legacyDirectory)) {
    for (const name of readdirSync(legacyDirectory)) planCopy(join(legacyDirectory, name), join(current, name));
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
  const copiedSource = copies.find(entry => contains(entry.resolved, configFile));
  const sourceFile = !existsSync(selectedSource) && copiedSource !== undefined
    ? join(copiedSource.source, relative(copiedSource.resolved, configFile))
    : selectedSource;
  let raw = "{}";
  try {
    if (existsSync(sourceFile)) raw = readFileSync(sourceFile, "utf8");
  } catch (error) {
    throw new Error(`${sourceFile} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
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
  const copiedConfig = copies.some(entry => contains(entry.resolved, configFile));
  let backup: string | null = null;
  if (content !== null && (existsSync(configFile) || copiedConfig)) {
    let candidate = `${configFile}.bak`;
    let suffix = 0;
    function taken(path: string): boolean {
      if (present(path)) return true;
      return copies.some(entry => contains(entry.resolved, path) && present(join(entry.source, relative(entry.resolved, path))));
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
function collectLegacyFileTargets() {
  const visited = new Set<string>();
  function visit(path: string) {
    if (!existsSync(path)) {
      try {
        legacyFileTargets.add(resolveMigrationPath(path));
      } catch (error) {
        if (!(error instanceof LegacyDestinationError)) throw error;
      }
      return;
    }
    const target = resolveMigrationPath(path);
    if (!statSync(path).isDirectory()) {
      legacyFileTargets.add(target);
      if (existsSync(path)) legacyFileIdentities.add(filesystemIdentity(path));
      return;
    }
    if (visited.has(target)) return;
    visited.add(target);
    for (const name of readdirSync(path)) visit(join(path, name));
  }
  for (const directory of legacyDirectories) {
    if (existsSync(directory)) visit(directory);
  }
}
function filesystemIdentity(path: string): string {
  const { dev, ino } = statSync(path);
  return `${dev}:${ino}`;
}
