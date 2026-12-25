# Contributing

Thank you for helping improve **Delivery Desk**.

## Reporting issues

Open an issue at <https://github.com/oddieradhie/orca-delivery-desk/issues> with steps to reproduce, expected vs. actual behavior, and your Orca / Node.js versions.

- **Never** include tokens, API keys, private server URLs, internal hostnames, or real ticket data in issues or pull requests.
- Real-account testing for **Jira** and **Linear** (currently **Beta**, tested only with simulated data so far) is especially welcome.

## Running checks locally

Run the tests, plugin validation, and whitespace check from the repository root:

```sh
npm test
orca plugin validate . --json
orca plugin check . --json
git diff --check
```

- `npm test` runs the synthetic unit/worker tests and headless Chromium panel tests (Chromium tests are skipped automatically if `chrome-headless-shell` is not installed; set `CHROME_HEADLESS_SHELL` to override its path).
- `orca plugin validate` and `orca plugin check` verify the manifest and plugin structure.

## Pull request workflow

1. Fork this repository on GitHub.
2. Create a topic branch from `main`.
3. Make a focused change with tests for any new or changed behavior.
4. Run the checks above and ensure they pass.
5. Open a pull request against `main` describing the change and how you tested it.
