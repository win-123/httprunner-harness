# Environment profiles

The Workbench supports project-local HttpRunner environment profiles without requiring a separately installed CLI.

## Files

Place profile files in the selected workspace root:

- `.env` — default profile
- `.env.dev` — development profile
- `.env.test` — test profile
- `.env.staging` — staging profile

The Workbench scans these files and presents the available profiles in the run panel. Profile names are restricted to letters, digits, underscores, and hyphens.

## Runtime behavior

The selected profile is passed to the bundled HttpRunner process through the application-managed `HRP_ENV_FILE` setting. The bundled v5 source compatibility patch makes HttpRunner load that project-local file in place of the default `.env`. With no profile selected, normal HttpRunner `.env` behavior is preserved.

The profile file is read by HttpRunner when it loads the testcase. It is not copied into the operating-system environment and does not alter the user's global shell environment.

## Variable precedence verified by the smoke test

For the same key, the pinned HttpRunner source applies these layers:

1. Selected project `.env` profile values override `config.environs`.
2. `config.environs` values override `config.variables`.
3. If no environment value supplies `base_url`, HttpRunner falls back to testcase `config.base_url`.

The CI smoke test deliberately assigns conflicting values to all layers and verifies the selected profile's values reach a local HTTP server, including its `base_url`.

## Scope and limitations

- Profiles are project-local files in the workspace root; nested per-folder profiles are not currently discovered by the Workbench.
- Profile selection changes only the selected run. It does not edit, rename, or overwrite `.env` files.
- HttpRunner's other CLI runner flags remain separate from environment profile selection.
