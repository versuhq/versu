import * as fs from "fs/promises";
import * as path from "path";
import { z } from "zod";
import { Module } from "../adapters/project-information.js";
import { getGitDirectory } from "../git/index.js";
import {
  formatSemVer,
  isValidVersionString,
  parseSemVer,
} from "../semver/index.js";
import { Version } from "../semver/types.js";
import { exists } from "../utils/file.js";
import { parseWithSchema } from "../utils/schema.js";
import { ChangesRendererResult } from "./changes-renderer.js";
import { ModuleChangeResult } from "./version-applier.js";
import type { ResolvedPrepareOptions } from "./release-options.js";

/** Current schema version of the release state file. */
export const RELEASE_STATE_SCHEMA_VERSION = 1;

/**
 * The release state file, as a Zod codec: decoding validates the JSON and
 * turns it into the in-memory state (`Set`s, parsed versions); encoding turns
 * the state back into JSON-safe data.
 */

/** A semver string on disk, a parsed `Version` in memory. */
const versionCodec = z.codec(
  z.string().refine(isValidVersionString, "Invalid semantic version"),
  z.custom<Version>(),
  {
    decode: (raw) => parseSemVer(raw),
    encode: (version) => formatSemVer(version),
  },
);

/** An array of module ids on disk, a `Set` in memory. */
const moduleIdSetCodec = z.codec(z.array(z.string()), z.set(z.string()), {
  decode: (ids) => new Set(ids),
  encode: (ids) => Array.from(ids),
});

/** A discovered module. Loose: adapters may add their own fields, which are kept. */
const moduleSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  type: z.enum(["module", "root"]),
  affectedModules: moduleIdSetCodec,
  version: versionCodec,
  declaredVersion: z.boolean(),
}) satisfies z.ZodType<Module>;

const moduleChangeSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  type: z.enum(["module", "root"]),
  from: z.string(),
  to: z.string(),
  bumpType: z.enum([
    "major",
    "minor",
    "patch",
    "prerelease",
    "premajor",
    "preminor",
    "prepatch",
    "none",
  ]),
  declaredVersion: z.boolean(),
  isRelease: z.boolean(),
  tagName: z.string().optional(),
}) satisfies z.ZodType<ModuleChangeResult>;

const renderedFileSchema = z.object({
  moduleId: z.string(),
  path: z.string(),
}) satisfies z.ZodType<ChangesRendererResult>;

const releaseSettingsSchema = z.object({
  /** The release notes file prepare wrote, which finalize keeps out of the commit unless asked. */
  releaseNotesFilename: z.string(),
});

const releaseStateSchema = z.object({
  schemaVersion: z.literal(RELEASE_STATE_SCHEMA_VERSION),
  /** ISO timestamp of when prepare ran. */
  createdAt: z.iso.datetime(),
  /** Full SHA of HEAD when prepare ran; finalize refuses to run if HEAD moved. */
  headSha: z.string(),
  /** Adapter id resolved by prepare; finalize re-uses it for version checks. */
  adapter: z.string(),
  /** Whether prepare ran in dry-run mode (nothing was written to disk). */
  dryRun: z.boolean(),
  settings: releaseSettingsSchema,
  bumped: z.boolean(),
  discoveredModules: z.array(moduleSchema),
  changedModules: z.array(moduleChangeSchema),
  changelogPaths: z.array(renderedFileSchema),
  releaseNotesPaths: z.array(renderedFileSchema),
});

/**
 * Settings from `prepare` that `finalize` still needs. Tag names aren't among
 * them, because prepare stores each changed module's tag name in `tagName`,
 * set only for versions to be tagged. So finalize tags exactly what the
 * changelogs link to.
 */
export type ReleaseSettings = Readonly<z.output<typeof releaseSettingsSchema>>;

/** Derives a release's settings from the prepare options that produced it. */
export function releaseSettingsFrom(
  options: ResolvedPrepareOptions,
): ReleaseSettings {
  return {
    releaseNotesFilename: options.releaseNotesFilename,
  };
}

/**
 * Everything `finalize` needs to commit, push and tag a release that
 * `prepare` computed and wrote to the working tree.
 */
export type ReleaseState = Readonly<z.output<typeof releaseStateSchema>>;

/**
 * Returns the default release state location: `<git dir>/versu/release-state.json`.
 * Living inside the git directory, it can never be committed and never makes
 * the working tree look dirty.
 */
async function getDefaultReleaseStatePath(repoRoot: string): Promise<string> {
  const gitDirectory = await getGitDirectory({ cwd: repoRoot });
  return path.join(gitDirectory, "versu", "release-state.json");
}

/**
 * Resolves the release state file path. A custom path is resolved against the
 * repository root; without one, the default location inside the git directory
 * is used.
 */
export async function resolveReleaseStatePath(
  repoRoot: string,
  stateFile?: string,
): Promise<string> {
  if (stateFile) {
    return path.resolve(repoRoot, stateFile);
  }
  return getDefaultReleaseStatePath(repoRoot);
}

/** Writes the release state as JSON, creating parent directories as needed. */
export async function writeReleaseState(
  filePath: string,
  state: ReleaseState,
): Promise<void> {
  const serialized = releaseStateSchema.encode(state);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(serialized, null, 2), "utf8");
}

/**
 * Reads the release state written by prepare.
 * @returns The state, or `null` if the file does not exist
 * @throws {Error} If the file is not a release state this version understands
 */
export async function readReleaseState(
  filePath: string,
): Promise<ReleaseState | null> {
  if (!(await exists(filePath))) {
    return null;
  }

  const content = await fs.readFile(filePath, "utf8");

  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    throw new Error(`Release state file is not valid JSON: ${filePath}`, {
      cause: error,
    });
  }

  return parseReleaseState(raw, filePath);
}

/** Deletes the release state file if it exists. */
export async function deleteReleaseState(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true });
}

function parseReleaseState(raw: unknown, filePath: string): ReleaseState {
  // Checked first, so a file from another versu version gets a clear hint
  // rather than a list of schema errors.
  const schemaVersion =
    typeof raw === "object" && raw !== null && "schemaVersion" in raw
      ? raw.schemaVersion
      : undefined;
  if (schemaVersion !== RELEASE_STATE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported release state schema version ${String(schemaVersion)} ` +
        `(expected ${RELEASE_STATE_SCHEMA_VERSION}) in ${filePath}. ` +
        "Run prepare again with the same versu version as finalize.",
    );
  }

  // Parsing a codec decodes it: validates, then builds Sets and Versions.
  return parseWithSchema(
    releaseStateSchema,
    raw,
    `Release state file is malformed: ${filePath}`,
  );
}
