import { words } from "conventional-changelog-writer";
import { getShortSha } from "../../git/index.js";
import type { ChangesCommit, ChangesTemplateContext } from "../types.js";
import { commitUrl, linkOrText } from "./shared.js";

/**
 * Renders the commit's short hash in parentheses, linked to the commit when
 * the repository URL is known. Uses the `shortHash` the default transform
 * adds, or shortens the full hash (a custom transform may not add it).
 *
 * @returns The rendered hash, or `undefined` when the commit has no hash.
 */
function commitHash(
  repoUrl: string | undefined,
  commit: ChangesCommit,
): string | undefined {
  const { hash } = commit;
  if (!hash) return undefined;

  const shortHash = commit.shortHash || getShortSha(hash);
  return `(${linkOrText(shortHash, commitUrl(repoUrl, hash))})`;
}

/**
 * Renders a single commit entry: subject, short hash and scope, separated by
 * spaces. The main template renders the entries as a list, adding the bullet.
 *
 * - The subject falls back to the commit header (its first line) when the
 *   commit has none, e.g. a commit that doesn't follow Conventional Commits
 *   kept by a custom transform.
 * - The hash is left out when the commit has none.
 * - The scope is left out when the commit has none.
 * - A commit with none of these renders as empty text, which the list skips.
 */
export function commitPartial(
  context: ChangesTemplateContext,
  commit: ChangesCommit,
): string {
  const { subject, header, scope } = commit;

  return words(
    subject || header,
    commitHash(context.repoUrl, commit),
    scope && `(${scope})`,
  );
}
