# ZynDiff integrations

These adapters launch the local stdio MCP server and provide review-session
context. Review Records and the browser remain ZynDiff's source of truth.

Codex and Claude Code each ship two packages:

- `zyndiff-review` — the explicit skill plus local MCP configuration.

Install the explicit package by default. Add the hook package only when automatic
completion review is desired; a user interrupt bypasses the hook, and an existing
active Review Record prevents duplicate launches.

## Local installation

`zyndiff setup` installs these for you (and wires the MCP server into other agents); the commands below are the manual equivalent.

Register the marketplace, then install the explicit review plugin:

```text
codex plugin marketplace add praneethilluru/zyndiff
codex plugin add zyndiff-review@zyndiff-local

claude plugin marketplace add praneethilluru/zyndiff
claude plugin install zyndiff-review@zyndiff-local --scope user
```


The plugin was called `diffle-review` before the rename (formerly diffle). zyndiff replaces it on first run.

Newly installed Codex plugins load in a new task. Claude Code loads them in a new
session or after `/reload-plugins`.
