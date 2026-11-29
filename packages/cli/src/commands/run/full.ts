import { Command } from "@oclif/core";
import { runReleaseStage } from "@versu/core";
import {
  dryRunFlags,
  finalizeFlags,
  prepareFlags,
  repositoryRootArgs,
  runReleaseCommand,
  toFinalizeOptions,
  toPrepareOptions,
} from "../../release-flags.js";

export default class Full extends Command {
  static override description =
    "Release in one go: compute and write the new versions, changelogs and release notes, then commit, push and tag";

  static override examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --adapter gradle",
    "<%= config.bin %> <%= command.id %> --dry-run",
    "<%= config.bin %> <%= command.id %> --prerelease-mode --prerelease-id alpha",
  ];

  static override args = repositoryRootArgs;

  static override flags = {
    ...dryRunFlags,
    ...prepareFlags,
    ...finalizeFlags,
  };

  async run(): Promise<void> {
    const { flags, args } = await this.parse(Full);

    await runReleaseCommand(this, () =>
      runReleaseStage({
        mode: "full",
        repoRoot: args.repositoryRoot,
        dryRun: flags["dry-run"],
        ...toPrepareOptions(flags),
        ...toFinalizeOptions(flags),
      }),
    );
  }
}
