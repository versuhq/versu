import * as semver from "semver";
import { SemVer } from "semver";
import { PrereleaseBumpType, StableBumpType, Version } from "./types.js";
import { Commit } from "conventional-commits-parser";
import { VersuConfigWithDefaults } from "../config/types.js";
import { getBumpTypeForCommit } from "../config/index.js";

/**
 * Parses a semantic version string into a Version object.
 * @param versionString - The version string to parse (e.g., '1.2.3', '2.0.0-beta.1')
 * @returns A parsed Version object with structured version components
 * @throws {Error} If the version string is invalid or cannot be parsed
 */
export function parseSemVer(versionString: string): Version {
  return parseSemVerInternal(versionString);
}

/**
 * Parses a semantic version string and returns a SemVer object.
 *
 * @param versionString - The semantic version string to parse (e.g., "1.2.3", "2.0.0-beta.1")
 * @returns A parsed SemVer object containing the version components
 * @throws {Error} When the provided version string is not a valid semantic version
 *
 * @internal
 */
function parseSemVerInternal(versionString: string): SemVer {
  const parsed = semver.parse(versionString);

  if (!parsed) {
    throw new Error(`Invalid semantic version: ${versionString}`);
  }

  return parsed;
}

/**
 * Converts a Version object to its string representation.
 * @param version - The Version object to format
 * @returns The version as a string, preserving all components including build metadata
 */
export function formatSemVer(version: Version): string {
  return version.raw;
}

/**
 * Compares two semantic versions following SemVer precedence rules.
 * @param a - The first version to compare
 * @param b - The second version to compare
 * @returns `-1` if a < b, `0` if a === b, `1` if a > b
 */
export function compareSemVer(a: Version, b: Version): number {
  return semver.compare(a.raw, b.raw);
}

/**
 * Increments a semantic version based on the specified bump type.
 *
 * When the version is already a pre-release that includes the bump,
 * only its counter goes up, so the version doesn't go up again on each run:
 * - `1.1.0-rc.0` + `preminor` gives `1.1.0-rc.1`, not `1.2.0-rc.0`
 * - `1.1.0-rc.0` + `premajor` gives `2.0.0-rc.0`, since the bump is new
 *
 * @param version - The version to bump
 * @param bumpType - The type of version increment to apply
 * @param prereleaseId - The pre-release identifier for pre-release bumps
 * @returns A new Version object with the incremented version
 * @throws {Error} If the version cannot be bumped with the specified type, or
 * the bump would give a lower version (going back from `rc` to `beta`)
 */
export function bumpSemVer(
  version: Version,
  bumpType: StableBumpType | PrereleaseBumpType | "none",
  prereleaseId?: string,
): Version {
  if (bumpType === "none") {
    return version;
  }

  // `target` is the stable version the bump leads to. If it equals the
  // pre-release's version without its suffix, the bump is already applied
  // and only the counter goes up:
  //   1.1.0-rc.0 + minor: target 1.1.0, same  -> 1.1.0-rc.1
  //   1.1.0-rc.0 + major: target 2.0.0, newer -> 2.0.0-rc.0
  let effectiveBumpType = bumpType;
  if (version.prerelease.length > 0 && isCoreBumpPrerelease(bumpType)) {
    const target = semver.inc(version.raw, STABLE_BUMP_OF[bumpType]);
    if (target === `${version.major}.${version.minor}.${version.patch}`) {
      effectiveBumpType = "prerelease";
    }
  }

  let bumpedVersionString: string | null = null;

  if (prereleaseId) {
    bumpedVersionString = semver.inc(
      version.raw,
      effectiveBumpType,
      prereleaseId,
    );
  } else {
    bumpedVersionString = semver.inc(version.raw, effectiveBumpType);
  }

  if (!bumpedVersionString) {
    throw new Error(
      `Failed to bump version ${version.version} with type ${bumpType}`,
    );
  }

  // A bump never goes backwards. Going back to an earlier pre-release
  // identifier would (1.1.0-rc.0 with beta gives 1.1.0-beta.0), and tools
  // comparing versions would see it as older than the one already out.
  if (semver.lt(bumpedVersionString, version.raw)) {
    throw new Error(
      `Bumping ${version.raw} would give ${bumpedVersionString}, a lower version. ` +
        `Use a pre-release identifier that sorts after the current one, or release a stable version`,
    );
  }

  return parseSemVer(bumpedVersionString);
}

/**
 * Maps each pre-release bump that raises the major, minor or patch number to
 * the stable bump that raises the same number.
 */
const STABLE_BUMP_OF = {
  premajor: "major",
  preminor: "minor",
  prepatch: "patch",
} as const;

/**
 * Checks whether a pre-release bump also raises the major, minor or patch
 * number. That's true for `premajor`, `preminor` and `prepatch`, and false
 * for `prerelease`, which only raises the counter, and for stable bumps.
 */
function isCoreBumpPrerelease(
  bumpType: StableBumpType | PrereleaseBumpType,
): bumpType is keyof typeof STABLE_BUMP_OF {
  return Object.hasOwn(STABLE_BUMP_OF, bumpType);
}

/**
 * Determines the highest priority bump type from an array.
 * Priority: major > minor > patch > none.
 * @param bumpTypes - Array of bump types to evaluate
 * @returns The bump type with highest priority
 */
export function maxBumpType(
  bumpTypes: (StableBumpType | PrereleaseBumpType | "none")[],
): StableBumpType | PrereleaseBumpType | "none" {
  const priority = {
    none: 0,
    prerelease: 1,
    prepatch: 2,
    preminor: 3,
    premajor: 4,
    patch: 5,
    minor: 6,
    major: 7,
  };

  return bumpTypes.reduce(
    (max, current) => {
      return priority[current] > priority[max] ? current : max;
    },
    "none" as StableBumpType | PrereleaseBumpType | "none",
  );
}

/**
 * Validates whether a string is a valid semantic version.
 * @param versionString - The version string to validate
 * @returns True if valid semantic version, false otherwise
 */
export function isValidVersionString(versionString: string): boolean {
  return semver.valid(versionString) !== null;
}

/**
 * Checks whether a version (e.g. one read back from the build files) matches
 * an expected version string. Compares parsed semver (so `v1.0.0` equals
 * `1.0.0`) and build metadata, which semver precedence ignores; falls back to
 * an exact string comparison for versions that are not valid semver.
 * @param actual - The version to check
 * @param expected - The expected version string
 * @returns `true` if both denote the same version, including build metadata
 */
export function isSameVersion(actual: Version, expected: string): boolean {
  const actualRaw = formatSemVer(actual);
  if (actualRaw === expected) {
    return true;
  }

  try {
    const expectedVersion = parseSemVer(expected);
    return (
      actual.version === expectedVersion.version &&
      actual.build.join(".") === expectedVersion.build.join(".")
    );
  } catch {
    return false;
  }
}

/**
 * Creates an initial semantic version (0.0.0) for new modules or projects.
 * @returns A Version object representing version 0.0.0
 */
export function createInitialVersion(): Version {
  return new SemVer("0.0.0");
}

/**
 * Adds build metadata to a semantic version.
 * Build metadata is appended with a '+' sign and doesn't affect version precedence.
 * @param version - The version to add metadata to
 * @param buildMetadata - The build metadata string to append
 * @returns A new Version object with the build metadata appended
 */
export function addBuildMetadata(
  version: Version,
  buildMetadata: string,
): Version {
  // Use the existing version string and append build metadata
  // Get version without build metadata
  const baseVersionString = parseSemVerInternal(version.raw).format();
  const newVersionString = `${baseVersionString}+${buildMetadata}`;

  return parseSemVer(newVersionString);
}

/**
 * Generates a timestamp-based prerelease identifier in format `{baseId}.{YYYYMMDD}.{HHMM}`.
 * Creates unique, sortable prerelease identifiers using UTC timestamps.
 *
 * The time has no leading zero (`915` for 09:15, `0` for 00:00): semver
 * forbids leading zeros in numeric identifiers, and compares them as numbers,
 * so the identifiers still sort chronologically.
 *
 * @param baseId - The base identifier for the prerelease (e.g., 'alpha', 'beta', 'rc')
 * @param timestamp - Optional timestamp to use; defaults to current date/time
 * @returns A prerelease identifier string (e.g., 'alpha.20230515.1430', 'alpha.20230515.915')
 */
export function generateTimestampPrereleaseId(
  baseId: string,
  timestamp?: Date,
): string {
  const date = timestamp || new Date();

  // Format: YYYYMMDD (using UTC to ensure consistency across timezones)
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const dateString = `${year}${month}${day}`;

  // Format: HHMM without leading zeros (using UTC to ensure consistency across timezones)
  const timeString = String(date.getUTCHours() * 100 + date.getUTCMinutes());

  return `${baseId}.${dateString}.${timeString}`;
}

export function isReleaseVersion(version: Version | string): boolean {
  if (typeof version === "string") {
    const parsed = semver.parse(version);
    if (!parsed) return false;
    version = parsed;
  }

  // A release version has no prerelease identifiers
  return version.prerelease.length === 0;
}

/**
 * Calculates the overall semantic version bump type from a collection of commits.
 * Returns the highest bump type: major > minor > patch > none.
 * @param commits - Array of commit information to analyze
 * @param config - Configuration containing commit type mappings
 * @returns The highest BumpType required across all commits
 */
export function calculateBumpFromCommits(
  commits: Commit[],
  config: VersuConfigWithDefaults,
  prerelease: boolean,
): StableBumpType | PrereleaseBumpType | "none" {
  // Analyze each commit and determine its version impact
  const bumpTypes = commits.map((commit) =>
    getBumpTypeForCommit(commit, config, prerelease),
  );

  // Return the highest bump type required across all commits
  // If no meaningful commits found, returns 'none'
  return maxBumpType(bumpTypes);
}
