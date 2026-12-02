import * as fs from "fs/promises";
import * as path from "path";
import { ModuleChangeResult } from "../services/version-applier.js";
import {
  type TemplateContext,
  writeChangelogString,
} from "conventional-changelog-writer";
import { logger } from "../utils/logger.js";
import { Commit } from "conventional-commits-parser";
import { exists } from "../utils/file.js";
import {
  getCurrentRepoUrl,
  getModuleTagName,
  getModuleTagRegex,
  parseRepoUrl,
  parseTagName,
} from "../git/index.js";
import { ModuleChangesConfig, VersuTemplateContext } from "../config/types.js";
import { GitOptions } from "../git/types.js";
import type { ChangesRendererResult } from "../services/changes-renderer.js";

/** Context the templates render with: the writer's plus Versu's own values. */
type RenderContext = TemplateContext<Commit> & VersuTemplateContext;

/** Update or create changes file for a module. */
async function updateChangesFile(
  content: string,
  filePath: string,
  prependPlaceholder: string,
): Promise<void> {
  let fileContent = content;
  if (await exists(filePath)) {
    logger.info("Updating existing changes", { path: filePath });
    // Try to read existing changes
    const existingContent = await fs.readFile(filePath, "utf8");
    const newContent = `${prependPlaceholder}\n\n${content.trimEnd()}`;

    fileContent = existingContent.replace(prependPlaceholder, newContent);
  }
  await fs.writeFile(filePath, fileContent, "utf8");
}

type ContextRepository = {
  repoUrl: string;
  host: string;
  owner: string;
  repository: string;
};

async function buildContextRepository(
  options: GitOptions = {},
): Promise<ContextRepository> {
  const repoUrl = await getCurrentRepoUrl(options);
  const { host, owner, repo } = parseRepoUrl(repoUrl);
  return {
    repoUrl: `https://${host}/${owner}/${repo}`,
    host: `https://${host}`,
    owner,
    repository: repo,
  };
}

/** Generate changes for multiple modules. */
export async function generateChangesForModules(
  moduleResults: ModuleChangeResult[],
  getCommitsForModule: (
    moduleId: string,
  ) => Promise<{ commits: Commit[]; lastTag: string | null }>,
  repoRoot: string,
  dryRun: boolean,
  filename: string,
  multiModule: boolean,
  tagVersionPrefix: string,
  stripModulePrefix: boolean,
  config?: ModuleChangesConfig,
  provider?: string,
): Promise<ChangesRendererResult[]> {
  const renderedPaths: ChangesRendererResult[] = [];

  if (!config) {
    throw new Error(`Missing required changes rendering configuration`);
  }

  const prependPlaceholder = config?.context?.prependPlaceholder;

  if (!prependPlaceholder) {
    throw new Error(
      "Missing required changes rendering context property 'prependPlaceholder'",
    );
  }

  const contextRepository = await buildContextRepository({ cwd: repoRoot });

  for (const moduleResult of moduleResults) {
    if (moduleResult.type === "root" && multiModule) {
      logger.info(
        "Skipping root module for individual changes generation since multi-module changes enabled",
        { moduleId: moduleResult.id },
      );
      continue;
    }
    if (!moduleResult.declaredVersion) {
      logger.debug(
        "Module has no declared version, skipping changes generation",
        { moduleId: moduleResult.id },
      );
      continue;
    }

    const { commits, lastTag } = await getCommitsForModule(moduleResult.id);

    if (commits.length === 0) {
      logger.info("No commits found, skipping rendering changes", {
        moduleId: moduleResult.id,
      });
      continue;
    }

    const renderedPath = path.join(repoRoot, moduleResult.path, filename);

    let prepend = true;
    if (await exists(renderedPath)) {
      prepend = false;
    }

    // Only versions that get a tag get a heading and a link to it. That's
    // release versions, and pre-releases with tagPrereleases.
    const currentTag = moduleResult.tagName;
    const version = currentTag ? moduleResult.to : undefined;
    const previousTag = lastTag || undefined;

    const context: RenderContext = {
      version: version,
      previousTag: previousTag,
      previousTagVersion: previousTag
        ? parseTagName(previousTag, tagVersionPrefix).version
        : undefined,
      currentTag: currentTag,
      linkCompare: previousTag && currentTag ? true : false,
      ...contextRepository,
      ...config.context,
      prependPlaceholder,
      prepend,
      provider,
      moduleTagName: (moduleName, version) =>
        getModuleTagName(
          moduleName,
          version,
          tagVersionPrefix,
          stripModulePrefix,
        ),
    };
    const changesContent = await writeChangelogString(
      commits,
      context,
      config.options,
    );

    if (dryRun) {
      logger.info("Dry run enabled, skipping writing changes to file", {
        moduleId: moduleResult.id,
      });
      logger.debug("Generated changes content", { changesContent });
    } else {
      await updateChangesFile(changesContent, renderedPath, prependPlaceholder);
    }

    renderedPaths.push({ moduleId: moduleResult.id, path: renderedPath });
  }

  return renderedPaths;
}

export async function generateRootChanges(
  moduleResults: ModuleChangeResult[],
  getCommitsForModule: (
    moduleId: string,
  ) => Promise<{ commits: Commit[]; lastTag: string | null }>,
  repoRoot: string,
  dryRun: boolean,
  filename: string,
  tagVersionPrefix: string,
  stripeModulePrefix: boolean,
  config?: ModuleChangesConfig,
  provider?: string,
): Promise<ChangesRendererResult | undefined> {
  const moduleResult = moduleResults.find((result) => result.type === "root");

  if (!moduleResult) {
    logger.info("No root module found, skipping root changes generation");
    return;
  }

  if (!config) {
    throw new Error(`Missing required changes rendering configuration`);
  }

  logger.info("Loading root changes configuration");

  const prependPlaceholder = config?.context?.prependPlaceholder;

  if (!prependPlaceholder) {
    throw new Error(
      "Missing required changes rendering context property 'prependPlaceholder'",
    );
  }

  const contextRepository = await buildContextRepository({ cwd: repoRoot });

  const { commits, lastTag } = await getCommitsForModule(moduleResult.id);

  if (commits.length === 0) {
    logger.info("No commits found, skipping root changes", {
      moduleId: moduleResult.id,
    });
    return;
  }

  const renderedPath = path.join(repoRoot, moduleResult.path, filename);

  let prepend = true;
  if (await exists(renderedPath)) {
    prepend = false;
  }

  // Only versions that get a tag get a heading and a link to it. That's
  // release versions, and pre-releases with tagPrereleases.
  const currentTag = moduleResult.tagName;
  const version = currentTag ? moduleResult.to : undefined;
  const previousTag = lastTag || undefined;

  // Each module's last tag, the start of its compare link in "Module
  // Releases". Only the module's own tag: a module without any falls back to
  // the repository's newest tag, which may belong to another module.
  const modulePreviousTags: Record<string, string> = {};
  for (const result of moduleResults) {
    const { lastTag: moduleLastTag } = await getCommitsForModule(result.id);
    const ownTag = getModuleTagRegex(
      result.name,
      tagVersionPrefix,
      stripeModulePrefix,
    );
    if (moduleLastTag && ownTag.test(moduleLastTag)) {
      modulePreviousTags[result.id] = moduleLastTag;
    }
  }

  const context: RenderContext = {
    moduleResults,
    modulePreviousTags,
    version: version,
    previousTag: previousTag,
    previousTagVersion: previousTag
      ? parseTagName(previousTag, tagVersionPrefix).version
      : undefined,
    currentTag: currentTag,
    linkCompare: previousTag && currentTag ? true : false,
    ...contextRepository,
    ...config.context,
    prependPlaceholder,
    prepend,
    provider,
    moduleTagName: (moduleName, version) =>
      getModuleTagName(
        moduleName,
        version,
        tagVersionPrefix,
        stripeModulePrefix,
      ),
  };
  const changesContent = await writeChangelogString(
    commits,
    context,
    config.options,
  );

  if (dryRun) {
    logger.info("Dry run enabled, skipping writing root changes to file", {
      moduleId: moduleResult.id,
    });
    logger.debug("Generated root changes content", { changesContent });
  } else {
    await updateChangesFile(changesContent, renderedPath, prependPlaceholder);
  }

  return { moduleId: moduleResult.id, path: renderedPath };
}
