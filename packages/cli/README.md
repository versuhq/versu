<!-- markdownlint-disable MD041 -->

![versu](../../docs/assets/images/versu-hero.png)

<!-- markdownlint-enable MD041 -->

# @versu/cli - Command-Line Interface

Command-line interface for Versu. This CLI provides all the power of Versu's semantic versioning engine through an easy-to-use command-line tool, perfect for local development and custom CI/CD systems.

For comprehensive documentation, examples, and configuration options, please refer to the our website <https://versuhq.github.io/>.

## Installation

### Global Installation

```bash
npm install -g @versu/cli
```

### Local Installation

```bash
npm install --save-dev @versu/cli
```

### Using npx (no installation)

```bash
npx @versu/cli run
```

## Usage

### Basic Usage

Navigate to your project root and run:

```bash
versu run
```

This will:

1. Detect your project type (Gradle, etc.)
2. Analyze commits since the last version
3. Calculate version bumps based on Conventional Commits
4. Update version files
5. Generate changelogs
6. Create git commits and tags
7. Push changes to remote

### Dry Run

Preview what would happen without making changes:

```bash
versu run --dry-run
```

### Specify Project Root

```bash
versu run /path/to/project
```

### Specify Adapter

If auto-detection fails or you want to be explicit:

```bash
versu run --adapter gradle
```

## Command Reference

### `versu run` subcommands

| Command | What it does |
| ------- | ------------ |
| `versu run full [repositoryRoot]` | Releases in one go: computes and writes the new versions, changelogs and release notes, then commits, pushes and tags. |
| `versu run [repositoryRoot]` | Same as `versu run full`. |
| `versu run prepare [repositoryRoot]` | First stage of a [two-stage release](#two-stage-release): writes versions, changelogs and release notes and saves the release state, without any git operations. |
| `versu run finalize [repositoryRoot]` | Second stage: checks the prepared release, then commits everything (including changes made since prepare), pushes and tags. |

`repositoryRoot` defaults to `.`. Each subcommand accepts only the flags its stage uses; passing another stage's flag is an error.

**Flags:**

| Flag | Description | Default | Used by |
| ------ | ------------- | --------- | ------- |
| `--dry-run` | Run without writing or pushing changes | `false` | all |
| `--state-file <value>` | Release state file shared by prepare and finalize | `.git/versu/release-state.json` | prepare, finalize |
| `--adapter <value>` | Language adapter (e.g., gradle). Auto-detected if not provided | - | full, prepare |
| `--from-ref <value>` | Git ref to compare from (e.g., previous tag or commit SHA) | - | full, prepare |
| `--provider <value>` | Version control provider (e.g., github, gitlab) | - | full, prepare |
| `--prerelease-mode` | Generate pre-release versions instead of final versions | `false` | full, prepare |
| `--prerelease-id <value>` | Pre-release identifier (e.g., alpha, beta, rc) | `alpha` | full, prepare |
| `--bump-unchanged` | In prerelease mode, bump modules even when no changes are detected | `false` | full, prepare |
| `--add-build-metadata` | Add build metadata with short SHA to the versions that change | `false` | full, prepare |
| `--timestamp-versions` | Use timestamp-based prerelease identifiers (requires prerelease-mode) | `false` | full, prepare |
| `--append-snapshot` | Add -SNAPSHOT suffix to all versions if supported by adapter | `false` | full, prepare |
| `--generate-changelog` | Generate or update changelog files for changed modules | `true` | full, prepare |
| `--changelog-filename <value>` | Filename for generated changelog | `CHANGELOG.md` | full, prepare |
| `--generate-release-notes` | Generate release notes summarizing all changes | `true` | full, prepare |
| `--release-notes-filename <value>` | Filename for generated release notes | `RELEASE.md` | full, prepare |
| `--tag-version-prefix <value>` | Prefix to add on tag versions (e.g., `v`) | - | full, prepare |
| `--strip-module-prefix` | Strip module name from tags when the project has a single module | `false` | full, prepare |
| `--tag-prereleases` | Tag pre-release versions too. -SNAPSHOT versions are never tagged | `false` | full, prepare |
| `--push-changes` | Commit and push version changes and changelogs to remote | `true` | full, finalize |
| `--create-tags` | Create git tags for new versions | `true` | full, finalize |
| `--sequential-tag-push` | Push tags sequentially instead of all at once | `false` | full, finalize |
| `--commit-release-notes` | Include release notes in the commit when pushing changes | `false` | full, finalize |

## Examples

### Release Version

Apply semantic versions based on commits:

```bash
versu run
```

### Pre-release Versions

Generate beta pre-release versions:

```bash
versu run --prerelease-mode --prerelease-id beta
```

### Timestamp Versions

Generate timestamp-based pre-release versions for CI builds:

```bash
versu run --prerelease-mode --prerelease-id alpha --timestamp-versions --add-build-metadata
```

This generates versions like: `1.2.3-alpha.20251208.1530.0+abc1234`, where the trailing `0` is the pre-release counter

### Gradle SNAPSHOT Versions

Generate Gradle SNAPSHOT versions:

```bash
versu run --append-snapshot
```

### Development Workflow

Bump all modules (even unchanged) for development:

```bash
versu run --prerelease-mode --bump-unchanged
```

### Local Testing

Test without committing or pushing:

```bash
versu run --dry-run --no-push-changes --no-create-tags
```

### Manual Git Operations

Calculate versions without automatic git operations:

```bash
versu run --no-push-changes --no-create-tags
```

Then manually review, commit, and push.

### Two-Stage Release

Run your own steps between writing the versions and committing them, so files that depend on the new version land in the release commit:

```bash
versu run prepare        # write versions, changelogs, release notes; no git
npm run codegen          # anything that needs the new versions
versu run finalize       # commit everything, push, tag
```

Naming and versioning flags (`--tag-version-prefix`, `--prerelease-mode`, ...) go to `prepare`; finalize reuses what prepare saved and doesn't accept them. Finalize stops without committing if HEAD moved or a version on disk no longer matches the plan. See the [Two-Stage Release guide](https://versuhq.github.io/guide/advanced/two-stage-release).

## Configuration

Versu CLI uses the same configuration system as the core library. Configuration files are automatically detected in your repository root.

You can provide configuration in any of the supported config files (e.g., `.versurc`, `versu.config.js`, etc.) or via `package.json` under the `versu` key. For the full list please refer to [cosmiconfig search places documentation](https://github.com/cosmiconfig/cosmiconfig?tab=readme-ov-file#searchplaces).

### Configuration Example

`.versurc.json`:

```json
{
  "versioning": {
    "breakingChange": {
      "stable": "major",
      "prerelease": "premajor"
    },
    "unknownCommitType": {
      "stable": "patch",
      "prerelease": "prepatch"
    },
    "commitTypes": {
      "feat": {
        "stable": "minor",
        "prerelease": "preminor"
      },
      "fix": {
        "stable": "patch",
        "prerelease": "prepatch"
      }
    },
    "cascadeRules": {
      "stable": {
        "major": "major",
        "minor": "minor",
        "patch": "patch"
      },
      "prerelease": {
        "premajor": "premajor",
        "preminor": "preminor",
        "prepatch": "prepatch",
        "prerelease": "prerelease"
      }
    }
  },
  "changelog": {
    "root": {
      "context": {
        "prependPlaceholder": "<!-- Next Version Placeholder -->"
      }
    },
    "module": {
      "context": {
        "prependPlaceholder": "<!-- Next Version Placeholder -->"
      }
    }
  }
}
```

For more configuration examples, see the [core package documentation](../core).

**Advanced Changelog Configuration:**

Versu supports [conventional-changelog-writer](https://github.com/conventional-changelog/conventional-changelog/tree/master/packages/conventional-changelog-writer) options for customizing changelog generation. For advanced customization with functions (transforms, sorting, templates), use JavaScript configuration files:

```javascript
// versu.config.js
module.exports = {
  versioning: {
    // ... version rules
  },
  changelog: {
    module: {
      options: {
        groupBy: 'type',
        commitsGroupsSort: (a, b) => {
          const order = { feat: 1, fix: 2, perf: 3 };
          return (order[a.title] || 99) - (order[b.title] || 99);
        },
        transform: (commit, context) => {
          // Custom commit transformation
          const commitPatch = {};
          return commitPatch;
        }
      }
    }
  }
};
```

## Build System Support

Build system support is provided by adapter plugins:

- **[@versu/plugin-gradle][plugin-gradle]** - Gradle (Groovy & Kotlin DSL)
- **[@versu/plugin-maven][plugin-maven]** - Maven
- **[@versu/plugin-node][plugin-node]** - Node.js (npm, yarn and pnpm workspaces)

For more details please refer to each plugin documentation.

## Commit Message Format

Versu uses [Conventional Commits](https://conventionalcommits.org/) to determine version bumps:

```text
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

**Examples:**

- `feat(api): add new endpoint` → **minor** bump
- `fix(core): resolve memory leak` → **patch** bump  
- `feat!: breaking API change` → **major** bump

### Breaking Changes

Breaking changes trigger **major** version bumps:

1. Using `!` after the type: `feat!: remove deprecated API`
2. Using `BREAKING CHANGE:` in the footer:

   ```text
   feat: update API
   
   BREAKING CHANGE: The old API is removed
   ```

## CI/CD Integration

### GitHub Actions

```yaml
- name: Install Versu CLI
  run: npm install -g @versu/cli

- name: Install Adapter
  run: |
    # install required adapters
    npm install -g @versu/plugin-gradle

- name: Version modules
  run: versu run
```

### GitLab CI

```yaml
version:
  script:
    - npm install -g @versu/cli
    - npm install -g @versu/plugin-gradle
    - versu run
```

### Jenkins

```groovy
stage('Version') {
  steps {
    sh 'npm install -g @versu/cli'
    sh 'npm install -g @versu/plugin-gradle'
    sh 'versu run'
  }
}
```

### Local Development

Add to your `package.json`:

```json
{
  "scripts": {
    "version": "versu run --dry-run",
    "version:release": "versu run"
  }
}
```

Then run:

```bash
npm run version        # Dry run
npm run version:release # Actual release
```

## Troubleshooting

### Command Not Found

If `versu` is not found after global installation:

1. Check npm global bin path: `npm bin -g`
2. Ensure it's in your PATH
3. Try using npx: `npx @versu/cli`

### Permission Denied on Push

If you get permission errors when pushing:

1. Ensure you have proper git credentials configured
2. Check if you have write access to the repository
3. Use `--no-push-changes --no-create-tags` to skip git operations

### No Version Bump Detected

If versions aren't bumping:

1. Check commit messages follow Conventional Commits format
2. Verify you have commits since the last version
3. Check configuration if certain commit types are ignored
4. Use `--dry-run` to see what Versu detects

### Adapter Not Detected

If auto-detection fails:

1. Verify your project has the expected build files
2. Explicitly specify the adapter: `--adapter gradle`
3. Check if your project structure is supported

## Development

### Building from Source

```bash
# From monorepo root
npm install
npm run build

# Or from CLI package
cd packages/cli
npm install
npm run build
```

### Running Locally

```bash
# After building
bin/dev.js --dry-run
```

### Publishing

```bash
npm publish --workspace packages/cli --access public
```

## Related Packages

- **[@versu/core](../core)** - Core library for custom integrations
- **[@versu/action](../action)** - GitHub Actions integration
- **[@versu/plugin-gradle][plugin-gradle]** - Gradle adapter plugin
- **[@versu/plugin-maven][plugin-maven]** - Maven adapter plugin
- **[@versu/plugin-node][plugin-node]** - Node.js adapter plugin

## License

MIT License - see [LICENSE](../../LICENSE) for details.

[plugin-gradle]: https://github.com/versuhq/plugin-gradle
[plugin-maven]: https://github.com/versuhq/plugin-maven
[plugin-node]: https://github.com/versuhq/plugin-node
