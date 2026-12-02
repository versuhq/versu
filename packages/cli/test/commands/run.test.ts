import { Config } from "@oclif/core";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REMOTE_URL = "https://github.com/acme/demo.git";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A repo released at v1.0.0 with a `feat:` commit on top, pushing to a local bare remote. */
function createRepo(tmp: string): string {
  const remote = join(tmp, "remote.git");
  const repo = join(tmp, "work");
  git(tmp, "init", "--bare", "-b", "main", remote);
  git(tmp, "init", "-b", "main", repo);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ]) {
    git(repo, "config", key!, value!);
  }
  git(repo, "remote", "add", "origin", REMOTE_URL);
  git(repo, "config", `url.${remote}.pushInsteadOf`, REMOTE_URL);

  fs.mkdirSync(join(repo, ".versu"));
  fs.writeFileSync(
    join(repo, ".versu", "project-information.json"),
    JSON.stringify({
      data: {
        ":": { name: "demo", path: ".", affectedModules: [], version: "1.0.0", type: "root", declaredVersion: true },
      },
      capabilities: { supportsSnapshots: false },
    }),
  );
  git(repo, "add", ".");
  git(repo, "commit", "-m", "chore: initial commit");
  git(repo, "tag", "-a", "v1.0.0", "-m", "v1.0.0");
  git(repo, "push", "-u", "origin", "main", "--follow-tags");

  fs.writeFileSync(join(repo, "feature.txt"), "feature\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "feat: add feature");
  return repo;
}

const NAMING = ["--adapter", "manual", "--strip-module-prefix", "--tag-version-prefix", "v"];

describe("run subcommands", () => {
  let config: Config;
  let tmp: string;

  beforeAll(async () => {
    config = await Config.load({ root });
  });

  beforeEach(() => {
    // Keep command output out of the test log.
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(console, "log").mockImplementation(() => {});
    tmp = fs.mkdtempSync(join(os.tmpdir(), "versu-cli-run-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("registers run, run full, run prepare and run finalize", () => {
    for (const id of ["run", "run:full", "run:prepare", "run:finalize"]) {
      expect(config.findCommand(id), id).toBeDefined();
    }
  });

  it.each([
    ["run:prepare", "--push-changes"],
    ["run:prepare", "--create-tags"],
    ["run:finalize", "--tag-version-prefix"],
    ["run:finalize", "--adapter"],
    ["run:full", "--state-file"],
    ["run", "--state-file"],
  ])("%s rejects %s, which belongs to another stage", async (id, flag) => {
    await expect(config.runCommand(id, [".", flag, "x"])).rejects.toThrow(/Nonexistent flag/);
  });

  it("prepare then finalize releases, including files written in between", async () => {
    const repo = createRepo(tmp);

    await config.runCommand("run:prepare", [repo, ...NAMING]);
    expect(git(repo, "tag", "--list")).toBe("v1.0.0");

    fs.writeFileSync(join(repo, "generated.txt"), "1.1.0\n");
    await config.runCommand("run:finalize", [repo]);

    expect(git(repo, "tag", "--list").split("\n")).toEqual(["v1.0.0", "v1.1.0"]);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n")).toContain("generated.txt");
  });

  it("tags a pre-release with --tag-prereleases", async () => {
    const repo = createRepo(tmp);

    await config.runCommand("run", [repo, ...NAMING, "--prerelease-mode", "--prerelease-id", "rc", "--tag-prereleases"]);

    expect(git(repo, "tag", "--list").split("\n")).toEqual(["v1.0.0", "v1.1.0-rc.0"]);
  });

  it("plain run releases in one go, like run full", async () => {
    const repo = createRepo(tmp);

    await config.runCommand("run", [repo, ...NAMING]);

    expect(git(repo, "tag", "--list").split("\n")).toEqual(["v1.0.0", "v1.1.0"]);
    expect(git(repo, "log", "-1", "--format=%s")).toBe("chore(release): demo 1.1.0");
  });
});
