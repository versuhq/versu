import type {
  FinalTemplateContext,
  Options,
  TemplateContext,
  TransformedCommit,
} from "conventional-changelog-writer";
import type { PrereleaseBumpType, StableBumpType } from "../semver/types.js";
import type { Commit } from "conventional-commits-parser";
import type { ModuleChangeResult } from "../services/version-applier.js";

export type CommitTypeConfig = {
  readonly stable: StableBumpType | "none";
  readonly prerelease: PrereleaseBumpType | "none";
};

export type VersuConfig = {
  readonly plugins?: string[];
  readonly versioning?: {
    readonly unknownCommitType?: CommitTypeConfig;
    readonly breakingChange?: CommitTypeConfig;
    readonly commitTypes?: Record<string, CommitTypeConfig>;
    readonly cascadeRules?: {
      readonly stable?:
        "match" | Record<StableBumpType, StableBumpType | "none">;
      readonly prerelease?:
        "match" | Record<PrereleaseBumpType, PrereleaseBumpType | "none">;
    };
  };
  readonly changelog?: ChangesConfig;
  readonly release?: ChangesConfig;
};

export type VersuConfigWithDefaults = Omit<
  Required<VersuConfig>,
  "changelog" | "release"
> & {
  readonly versioning: Required<VersuConfig["versioning"]>;
  readonly changelog?: ChangesConfig;
  readonly release?: ChangesConfig;
};

export type ModuleChangesConfig = {
  readonly context?: TemplateContext<Commit> & { prependPlaceholder: string };
  readonly options?: Options<Commit>;
};

/** Values Versu adds to the context changelogs and release notes render with. */
export type VersuTemplateContext = {
  /** Marker where the next entry is inserted into an existing file. */
  readonly prependPlaceholder: string;
  /** `true` when the file does not exist yet (render header and footer). */
  readonly prepend: boolean;
  /** Detected git provider, e.g. `github`. */
  readonly provider?: string;
  /** Version part of `previousTag`. */
  readonly previousTagVersion?: string;
  /** Every module's version change; root changelogs and release notes only. */
  readonly moduleResults?: readonly ModuleChangeResult[];
  /**
   * Each module's last tag before this release, by module id, for modules
   * that have one. Root changelogs and release notes only.
   */
  readonly modulePreviousTags?: Readonly<Record<string, string>>;
  /** Builds a module's tag name with this release's tag naming settings. */
  readonly moduleTagName: (moduleName: string, version: string) => string;
};

/** Context passed to the `template` option and to the partials. */
export type ChangesTemplateContext = FinalTemplateContext<Commit> &
  VersuTemplateContext;

/** A commit as the default templates see it, after the default transform. */
export type ChangesCommit = TransformedCommit<Commit>;

export type ChangesConfig = {
  readonly root?: ModuleChangesConfig;
  readonly module?: ModuleChangesConfig;
};
