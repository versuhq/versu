import { heading, segments } from "conventional-changelog-writer";
import type { ChangesTemplateContext } from "../types.js";
import {
  changelogFooter,
  changelogHeader,
  commitGroups,
  compareUrl,
  linkOrText,
  releaseUrl,
} from "./shared.js";

/**
 * Renders the heading of a module's changelog entry:
 *
 * - a release links its version to the comparison with the previous tag, or
 *   to its release when there is no previous tag;
 * - otherwise, "Unreleased", linked to the changes since the previous tag
 *   and dated when there is one.
 *
 * Without the repository URL, the version or "Unreleased" is not linked.
 */
function versionHeading(context: ChangesTemplateContext): string {
  const { version, previousTag, currentTag, repoUrl, date } = context;

  if (version) {
    const target =
      context.linkCompare && previousTag
        ? compareUrl(repoUrl, previousTag, currentTag)
        : releaseUrl(repoUrl, currentTag);
    return heading(2, `${linkOrText(version, target)} - ${date}`);
  }

  if (!previousTag) return heading(2, "Unreleased");

  const unreleased = linkOrText(
    "Unreleased",
    compareUrl(repoUrl, previousTag, "HEAD"),
  );
  return heading(2, `${unreleased} - ${date}`);
}

/** Renders a module's changelog entry. */
export function mainModuleTemplate(context: ChangesTemplateContext): string {
  return segments(
    changelogHeader(context),
    versionHeading(context),
    commitGroups(context, 3),
    changelogFooter(context),
  );
}
