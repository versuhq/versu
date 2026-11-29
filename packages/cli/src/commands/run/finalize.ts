import { Command } from "@oclif/core";
import { runReleaseStage } from "@versu/core";
import {
  dryRunFlags,
  finalizeFlags,
  repositoryRootArgs,
  runReleaseCommand,
  stateFileFlags,
  toFinalizeOptions,
} from "../../release-flags.js";

export default class Finalize extends Command {
  static override description =
    "Second stage of a two-stage release: verify the prepared release, then commit everything (including changes made since prepare), push and tag";

  static override examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --no-push-changes",
  ];

  static override args = repositoryRootArgs;

  static override flags = {
    ...dryRunFlags,
    ...stateFileFlags,
    ...finalizeFlags,
  };

  async run(): Promise<void> {
    const { flags, args } = await this.parse(Finalize);

    await runReleaseCommand(this, () =>
      runReleaseStage({
        mode: "finalize",
        repoRoot: args.repositoryRoot,
        dryRun: flags["dry-run"],
        stateFile: flags["state-file"],
        ...toFinalizeOptions(flags),
      }),
    );
  }
}
