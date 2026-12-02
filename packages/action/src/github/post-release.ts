import { promises as fs } from "fs";
import * as path from "path";
import type * as github from "@actions/github";
import {
  isReleaseVersion,
  isValidVersionString,
  logger,
  type ModuleChangeResult,
  type ReleaseResult,
} from "@versu/core";

/** An authenticated Octokit, as `getOctokit` from `@actions/github` returns it. */
export type Octokit = ReturnType<typeof github.getOctokit>;

/** The workflow run's context, as `@actions/github` exposes it. */
export type GitHubContext = typeof github.context;

/** The GitHub calls the post-release steps make, in the context's repository. */
export class GitHubClient {
  constructor(
    private readonly octokit: Octokit,
    private readonly context: GitHubContext,
  ) {}

  /** Creates a release for an existing tag; without a body, GitHub generates the notes. */
  async createRelease(params: {
    tag: string;
    name: string;
    body?: string;
    draft: boolean;
    prerelease: boolean;
  }): Promise<{ id: number; url: string }> {
    const { data } = await this.octokit.rest.repos.createRelease({
      ...this.context.repo,
      tag_name: params.tag,
      name: params.name,
      body: params.body,
      generate_release_notes: params.body === undefined,
      draft: params.draft,
      prerelease: params.prerelease,
    });
    return { id: data.id, url: data.html_url };
  }
}

export type PostReleaseOptions = {
  readonly repoRoot: string;
  /** Create a GitHub release for each created tag. */
  readonly createReleases: boolean;
  /** Module names that get no GitHub release. */
  readonly excludeFromRelease: ReadonlyArray<string>;
  /** Create the releases as drafts, for a later job to publish. */
  readonly draftReleases: boolean;
  /**
   * The release title, with `{tag}`, `{version}` and `{module}` replaced.
   * Check it first with {@link validateReleaseName}.
   */
  readonly releaseName: string;
  /** Only log what would be done, for the tags the release would create. */
  readonly dryRun: boolean;
};

export type CreatedRelease = {
  readonly moduleId: string;
  readonly tag: string;
  /** The release's id, for a later job to update it (e.g. publish a draft). */
  readonly id: number;
  readonly url: string;
  readonly draft: boolean;
};

/** The placeholders a release name template may use. */
export const RELEASE_NAME_PLACEHOLDERS = ["tag", "version", "module"] as const;

type ReleaseNameValues = Record<
  (typeof RELEASE_NAME_PLACEHOLDERS)[number],
  string
>;

const PLACEHOLDER = /\{([^{}]*)\}/g;

/**
 * Checks a release name template before anything is released, so a typo
 * such as `{verison}` fails the run instead of titling every release with it.
 * @throws If the template uses a placeholder other than {tag}, {version} and {module}
 */
export function validateReleaseName(template: string): void {
  const known: ReadonlyArray<string> = RELEASE_NAME_PLACEHOLDERS;
  const unknown = [...template.matchAll(PLACEHOLDER)]
    .map(([placeholder, key]) => ({ placeholder, key }))
    .filter(({ key }) => !known.includes(key!))
    .map(({ placeholder }) => placeholder);
  if (unknown.length > 0) {
    throw new Error(
      `Unknown placeholder(s) in release-name: ${unknown.join(", ")}. Expected ${RELEASE_NAME_PLACEHOLDERS.map((key) => `{${key}}`).join(", ")}`,
    );
  }
}

/** The release title: the template with its placeholders replaced. */
export function renderReleaseName(
  template: string,
  values: ReleaseNameValues,
): string {
  return template.replace(PLACEHOLDER, (placeholder, key: string) =>
    Object.hasOwn(values, key)
      ? values[key as keyof ReleaseNameValues]
      : placeholder,
  );
}

/**
 * Whether a version is a pre-release: valid semver with a pre-release part
 * (`1.2.0-rc.1`, `1.2.0-SNAPSHOT`). Build metadata alone (`1.2.0+abc`) is
 * not one, and neither is a version that isn't semver.
 */
export function isPrereleaseVersion(version: string): boolean {
  return isValidVersionString(version) && !isReleaseVersion(version);
}

export type PostReleaseResult = {
  readonly createdReleases: CreatedRelease[];
  /** One line per release that failed; empty when all succeeded. */
  readonly failures: string[];
};

/**
 * Runs the post-release steps for a release: the GitHub releases, when the
 * options enable them. Publishing is left to workflows triggered by the tag
 * pushes or the releases.
 */
export class PostReleaseRunner {
  constructor(private readonly client: GitHubClient) {}

  /**
   * Creates the GitHub releases for the tags a release created, in the
   * release's order (dependencies first). Every release is attempted: a
   * failure is recorded in `failures` and the rest still run, since the tags
   * are already pushed.
   *
   * In a dry run, only logs what it would do. A dry run creates no tags, so
   * this goes by the tags it would have created, and returns empty results.
   */
  async run(
    result: ReleaseResult,
    options: PostReleaseOptions,
  ): Promise<PostReleaseResult> {
    const { dryRun } = options;
    const createdReleases: CreatedRelease[] = [];
    const failures: string[] = [];

    if (!options.createReleases) {
      return { createdReleases, failures };
    }

    const tags = tagsOf(result, dryRun);
    if (tags.length === 0) {
      logger.info(
        dryRun
          ? "No tags would be created; no GitHub releases"
          : "No tags were created; no GitHub releases",
      );
    }

    for (const { moduleId, tag } of tags) {
      const change = changeOf(result, moduleId);
      const moduleName = change?.name ?? moduleId;

      if (options.excludeFromRelease.includes(moduleName)) {
        logger.info(
          dryRun
            ? "Would skip GitHub release, module is excluded"
            : "Skipping GitHub release, module is excluded",
          { tag, module: moduleName },
        );
        continue;
      }

      // Every tagged module is a changed one, so the tag is only a fallback.
      const version = change?.to ?? tag;
      const name = renderReleaseName(options.releaseName, {
        tag,
        version,
        module: moduleName,
      });
      const draft = options.draftReleases;
      const prerelease = isPrereleaseVersion(version);

      if (dryRun) {
        logger.info("Would create GitHub release", {
          tag,
          name,
          draft,
          prerelease,
        });
      } else {
        try {
          const body = await releaseNotesOf(result, moduleId, options.repoRoot);
          const { id, url } = await this.client.createRelease({
            tag,
            name,
            body,
            draft,
            prerelease,
          });
          createdReleases.push({ moduleId, tag, id, url, draft });
          logger.info("GitHub release created", {
            tag,
            name,
            url,
            draft,
            prerelease,
          });
        } catch (error) {
          failures.push(`GitHub release for ${tag}: ${reasonOf(error)}`);
        }
      }
    }

    return { createdReleases, failures };
  }
}

/**
 * The tags to act on: the ones the release created or, in a dry run, the
 * ones it would have created (by the same rule core uses to tag a module).
 */
function tagsOf(
  result: ReleaseResult,
  dryRun: boolean,
): ReadonlyArray<{ moduleId: string; tag: string }> {
  if (!dryRun) {
    return result.createdTags;
  }
  return result.changedModules.flatMap((change) =>
    change.declaredVersion && change.tagName
      ? [{ moduleId: change.id, tag: change.tagName }]
      : [],
  );
}

function changeOf(
  result: ReleaseResult,
  moduleId: string,
): ModuleChangeResult | undefined {
  return result.changedModules.find((change) => change.id === moduleId);
}

/** The module's release notes, or `undefined` when none were generated. */
async function releaseNotesOf(
  result: ReleaseResult,
  moduleId: string,
  repoRoot: string,
): Promise<string | undefined> {
  const notes = result.releaseNotesPaths.find(
    (entry) => entry.moduleId === moduleId,
  );
  return notes
    ? fs.readFile(path.resolve(repoRoot, notes.path), "utf8")
    : undefined;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
