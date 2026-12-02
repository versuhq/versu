import { z } from "zod";
import { parseWithSchema } from "../utils/schema.js";

/*
 * Options for each release stage.
 *
 * The option types are written by hand so their docs reach library users:
 * TypeScript drops comments from types inferred from Zod schemas when it
 * emits `.d.ts` files. Each schema supplies the defaults, the runtime
 * validation and the stripping of other stages' keys, and is checked against
 * its type at compile time:
 * - `satisfies ShapeOf<T>` on the field list: same fields, none missing or extra;
 * - `satisfies z.ZodType<Resolved, T>` on the schema: same field types.
 */

/** Settings shared by every release stage. */
export type VersuOptions = {
  /** Path to the repository root (resolved to an absolute path). */
  readonly repoRoot: string;
};

/** Options for computing a release and writing its files (`Versu.prepare`). */
export type PrepareOptions = {
  /** Compute everything but write no files and save no state. Default `false`. */
  readonly dryRun?: boolean;
  /**
   * Where to save the release state. Relative paths resolve against `repoRoot`.
   * Default `<git dir>/versu/release-state.json`.
   */
  readonly stateFile?: string;
  /** Adapter to use (e.g. `gradle`). Auto-detected when omitted. */
  readonly adapter?: string;
  /** Git reference to analyze commits from, instead of each module's last tag. */
  readonly fromRef?: string;
  /** Version control provider for changelog links. Auto-detected when omitted. */
  readonly provider?: string;
  /** Generate pre-release versions. Default `false`. */
  readonly prereleaseMode?: boolean;
  /** Pre-release identifier. Default `"alpha"`. */
  readonly prereleaseId?: string;
  /** In pre-release mode, bump modules without changes too. Default `false`. */
  readonly bumpUnchanged?: boolean;
  /** Add build metadata with the short commit SHA. Default `false`. */
  readonly addBuildMetadata?: boolean;
  /** Use timestamp-based pre-release identifiers. Default `false`. */
  readonly timestampVersions?: boolean;
  /** Add a `-SNAPSHOT` suffix, if the adapter supports it. Default `false`. */
  readonly appendSnapshot?: boolean;
  /** Generate or update changelogs. Default `true`. */
  readonly generateChangelog?: boolean;
  /** Changelog filename. Default `"CHANGELOG.md"`. */
  readonly changelogFilename?: string;
  /** Generate release notes. Default `true`. */
  readonly generateReleaseNotes?: boolean;
  /** Release notes filename. Default `"RELEASE.md"`. */
  readonly releaseNotesFilename?: string;
  /** Prefix for tag versions (e.g. `v`). Default `""`. */
  readonly tagVersionPrefix?: string;
  /** Leave the module name out of tags (single-module projects). Default `false`. */
  readonly stripModulePrefix?: boolean;
  /**
   * Tag pre-release versions (`1.2.0-rc.1`) too. `-SNAPSHOT` versions are
   * never tagged. Default `false`.
   */
  readonly tagPrereleases?: boolean;
};

/** Options for picking up a prepared release from its state file (`Versu.resume`). */
export type ResumeOptions = {
  /** With no saved state, warn and return an empty release instead of throwing. Default `false`. */
  readonly dryRun?: boolean;
  /** Where prepare saved the release state. Default `<git dir>/versu/release-state.json`. */
  readonly stateFile?: string;
};

/** Options for committing, pushing and tagging a prepared release (`PreparedRelease.finalize`). */
export type FinalizeOptions = {
  /**
   * Run the checks and log what would be committed and tagged, without
   * changing anything. Defaults to whether the release was prepared in dry-run.
   */
  readonly dryRun?: boolean;
  /** Commit and push the release. Without it, no tags are created either. Default `true`. */
  readonly pushChanges?: boolean;
  /** Create and push tags. Default `true`. */
  readonly createTags?: boolean;
  /** Push tags one by one instead of all at once. Default `false`. */
  readonly sequentialTagPush?: boolean;
  /** Include release notes in the release commit. Default `false`. */
  readonly commitReleaseNotes?: boolean;
};

/**
 * Options for a one-shot release (`Versu.release`): prepare and finalize
 * options together. `dryRun` applies to both stages; no state file is used.
 */
export type ReleaseOptions = Omit<PrepareOptions, "stateFile"> &
  Omit<FinalizeOptions, "dryRun">;

/** Prepare options without a fixed default: auto-detected, or left unset. */
type PrepareOptionsWithoutDefault =
  | "adapter"
  | "fromRef"
  | "provider"
  | "stateFile";

/** Prepare options with every default applied. */
export type ResolvedPrepareOptions = Required<
  Omit<PrepareOptions, PrepareOptionsWithoutDefault>
> &
  Pick<PrepareOptions, PrepareOptionsWithoutDefault>;

/** Resume options with every default applied. */
export type ResolvedResumeOptions = Required<Omit<ResumeOptions, "stateFile">> &
  Pick<ResumeOptions, "stateFile">;

/** Finalize options with every default applied, `dryRun` included. */
export type ResolvedFinalizeOptions = Required<FinalizeOptions>;

/** A schema field list for exactly the fields of `T`. */
type ShapeOf<T> = Record<keyof T, z.ZodType>;

const versuOptionsSchema = z.object({
  repoRoot: z.string().min(1),
} satisfies ShapeOf<VersuOptions>) satisfies z.ZodType<
  VersuOptions,
  VersuOptions
>;

const prepareOptionsSchema = z.object({
  dryRun: z.boolean().default(false),
  stateFile: z.string().optional(),
  adapter: z.string().optional(),
  fromRef: z.string().optional(),
  provider: z.string().optional(),
  prereleaseMode: z.boolean().default(false),
  prereleaseId: z.string().min(1).default("alpha"),
  bumpUnchanged: z.boolean().default(false),
  addBuildMetadata: z.boolean().default(false),
  timestampVersions: z.boolean().default(false),
  appendSnapshot: z.boolean().default(false),
  generateChangelog: z.boolean().default(true),
  changelogFilename: z.string().min(1).default("CHANGELOG.md"),
  generateReleaseNotes: z.boolean().default(true),
  releaseNotesFilename: z.string().min(1).default("RELEASE.md"),
  tagVersionPrefix: z.string().default(""),
  stripModulePrefix: z.boolean().default(false),
  tagPrereleases: z.boolean().default(false),
} satisfies ShapeOf<PrepareOptions>) satisfies z.ZodType<
  ResolvedPrepareOptions,
  PrepareOptions
>;

const resumeOptionsSchema = z.object({
  dryRun: z.boolean().default(false),
  stateFile: z.string().optional(),
} satisfies ShapeOf<ResumeOptions>) satisfies z.ZodType<
  ResolvedResumeOptions,
  ResumeOptions
>;

const finalizeOptionsSchema = z.object({
  // No default here: it depends on the prepared release (see resolveFinalizeOptions).
  dryRun: z.boolean().optional(),
  pushChanges: z.boolean().default(true),
  createTags: z.boolean().default(true),
  sequentialTagPush: z.boolean().default(false),
  commitReleaseNotes: z.boolean().default(false),
} satisfies ShapeOf<FinalizeOptions>) satisfies z.ZodType<
  Omit<ResolvedFinalizeOptions, "dryRun"> & Pick<FinalizeOptions, "dryRun">,
  FinalizeOptions
>;

const releaseOptionsSchema = prepareOptionsSchema
  .omit({ stateFile: true })
  .extend(
    finalizeOptionsSchema.omit({ dryRun: true }).shape,
  ) satisfies z.ZodType<unknown, ReleaseOptions>;

/** Defaults for {@link PrepareOptions}. */
export const DEFAULT_PREPARE_OPTIONS: Readonly<
  Required<Omit<PrepareOptions, PrepareOptionsWithoutDefault>>
> = Object.freeze(prepareOptionsSchema.parse({}));

/** Defaults for {@link FinalizeOptions} (`dryRun` defaults to the prepared release's). */
export const DEFAULT_FINALIZE_OPTIONS: Readonly<
  Omit<ResolvedFinalizeOptions, "dryRun">
> = Object.freeze(finalizeOptionsSchema.parse({}));

export function resolveVersuOptions(options: VersuOptions): VersuOptions {
  return parseWithSchema(
    versuOptionsSchema,
    options ?? {},
    "Invalid Versu options:",
  );
}

/**
 * Validates one-shot release options up front, so a bad finalize option fails
 * before prepare writes any files. Returns them unchanged; each stage then
 * applies its own defaults.
 */
export function validateReleaseOptions(
  options: ReleaseOptions,
): ReleaseOptions {
  parseWithSchema(
    releaseOptionsSchema,
    options ?? {},
    "Invalid release options:",
  );
  return options;
}

/** Validates prepare options and applies their defaults; other keys are dropped. */
export function resolvePrepareOptions(
  options: PrepareOptions,
): ResolvedPrepareOptions {
  return parseWithSchema(
    prepareOptionsSchema,
    options ?? {},
    "Invalid prepare options:",
  );
}

/** Validates resume options and applies their defaults; other keys are dropped. */
export function resolveResumeOptions(
  options: ResumeOptions,
): ResolvedResumeOptions {
  return parseWithSchema(
    resumeOptionsSchema,
    options ?? {},
    "Invalid resume options:",
  );
}

/**
 * Validates finalize options and applies their defaults; other keys are dropped.
 *
 * @param preparedInDryRun - Whether the release was prepared in dry-run mode;
 *                           the default for `dryRun`.
 */
export function resolveFinalizeOptions(
  options: FinalizeOptions,
  preparedInDryRun: boolean,
): ResolvedFinalizeOptions {
  const parsed = parseWithSchema(
    finalizeOptionsSchema,
    options ?? {},
    "Invalid finalize options:",
  );
  return { ...parsed, dryRun: parsed.dryRun ?? preparedInDryRun };
}
