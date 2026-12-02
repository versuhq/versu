import {
  each,
  heading,
  link,
  list,
  segments,
  url,
} from "conventional-changelog-writer";
import type { ChangesTemplateContext } from "../types.js";

/** Renders text as inline code. */
export function code(text: string): string {
  return `\`${text}\``;
}

/** Renders a link to `href`, or just the text when there is no URL. */
export function linkOrText(text: string, href: string | undefined): string {
  return href ? link(text, href) : text;
}

/**
 * URL of a commit.
 *
 * @returns The URL, or `undefined` when the repository URL is unknown.
 */
export function commitUrl(
  repoUrl: string | undefined,
  hash: string,
): string | undefined {
  if (!repoUrl) return undefined;
  return url(repoUrl, "commit", hash);
}

/**
 * URL comparing two refs (tags, or `HEAD`).
 *
 * @returns The URL, or `undefined` when the repository URL or a ref is
 * unknown.
 */
export function compareUrl(
  repoUrl: string | undefined,
  from: string | null | undefined,
  to: string | null | undefined,
): string | undefined {
  if (!repoUrl || !from || !to) return undefined;
  return url(repoUrl, "compare", `${from}...${to}`);
}

/**
 * URL of the release created for a tag.
 *
 * @returns The URL, or `undefined` when the repository URL or the tag is
 * unknown.
 */
export function releaseUrl(
  repoUrl: string | undefined,
  tag: string | null | undefined,
): string | undefined {
  if (!repoUrl || !tag) return undefined;
  return url(repoUrl, "releases/tag", tag);
}

/**
 * Renders each commit group as a heading followed by a list of its commits.
 * A group whose commits all render as empty text is left out, so no heading
 * is rendered without entries.
 */
export function commitGroups(
  context: ChangesTemplateContext,
  headingLevel: number,
): string {
  return each(
    context.commitGroups,
    (group) => {
      const entries = list(group.commits, (commit) =>
        context.commitPartial(context, commit),
      );
      return entries && segments(heading(headingLevel, group.title), entries);
    },
    "\n\n",
  );
}

/**
 * Renders the "Module Releases" section of the root changelog and release
 * notes: one entry per module with a declared version, linking its
 * changelog and, for a release, comparing its previous and new tags.
 *
 * @param includeRoot - Whether to list the root module too.
 * @returns The section, or `false` when there is no module to list.
 */
export function moduleReleases(
  context: ChangesTemplateContext,
  includeRoot: boolean,
): string | false {
  const { moduleResults, modulePreviousTags, repoUrl } = context;
  const entries = list(
    moduleResults?.filter(
      (result) =>
        result.declaredVersion && (includeRoot || result.type !== "root"),
    ),
    ({ id, name, path, to, tagName }) => {
      // Only versions that get a tag have a version and a link: compared
      // with the module's last tag, or its release when it has none.
      const previousTag = modulePreviousTags?.[id];
      const version = tagName
        ? linkOrText(
            to,
            previousTag
              ? compareUrl(repoUrl, previousTag, tagName)
              : releaseUrl(repoUrl, tagName),
          )
        : "Unreleased";
      return `${link(name, url(path, "CHANGELOG.md"))} - ${version}`;
    },
  );
  return entries && segments(heading(3, "🚀 Module Releases"), entries);
}

/**
 * Renders the "Full Changelog" line closing a release note: the version
 * range compared between the previous and new tags, or the new version
 * linked to its release when there is no previous tag.
 *
 * @returns The line, or `false` when there is no version (no release).
 */
export function fullChangelog(context: ChangesTemplateContext): string | false {
  const { version, previousTag, previousTagVersion, currentTag, repoUrl } =
    context;
  if (!version) return false;

  const target =
    context.linkCompare && previousTag
      ? linkOrText(
          code(`${previousTagVersion || previousTag}...${version}`),
          compareUrl(repoUrl, previousTag, currentTag),
        )
      : linkOrText(code(version), releaseUrl(repoUrl, currentTag));
  return `**Full Changelog:** ${target}`;
}

/**
 * Renders the changelog file header and the placeholder where later entries
 * are inserted; only for a new file.
 */
export function changelogHeader(
  context: ChangesTemplateContext,
): string | false {
  return (
    context.prepend &&
    segments(context.headerPartial(context), context.prependPlaceholder)
  );
}

/** Renders the changelog file footer; only for a new file. */
export function changelogFooter(
  context: ChangesTemplateContext,
): string | false {
  return context.prepend && context.footerPartial(context);
}
