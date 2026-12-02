# ZynDiff

[![License: MIT](https://img.shields.io/github/license/praneethilluru/zyndiff)](LICENSE) [![Website](https://img.shields.io/badge/web-zyndiff.dev-10B981)](https://zyndiff.dev)

Local-first Git diff review workbench and stdio MCP server with deterministic risk scoring. ZynDiff opens your local `git diff` changes in a PR-style browser workspace, lets you leave inline comments and suggested edits, and exports structured feedback straight back to your coding agent via CLI or stdio MCP. No account, no forge, no hosted AI — served locally on `127.0.0.1`.

[Live Demo & Docs](https://zyndiff.dev) | [Contributing](CONTRIBUTING.md) | [Report a security issue](SECURITY.md)

## Why I built this

Agents write code faster than developers can review it, and the terminal is a poor environment for reading multi-file diffs. Pushing a branch to a remote forge just to leave three inline comments for a local coding agent is backwards. ZynDiff gives local `git diff` changes the PR review treatment and returns structured Markdown feedback straight to your agent.

## Install

You need `git` on your `PATH`. Nothing else: no Node, no checkout.

macOS and Linux:

```sh
curl -fsSL https://zyndiff.dev/install | sh
```

Windows needs PowerShell 7 (`pwsh`). Windows PowerShell 5.1 won't work, and `winget install --id Microsoft.PowerShell --source winget` gets you `pwsh`:

```powershell
pwsh -c "irm https://zyndiff.dev/install.ps1 | iex"
```

The installer downloads the binary for your OS and arch, checks its SHA-256 against the release's `checksums.txt`, and puts it in `~/.zyndiff/bin`. Then wire zyndiff into your agents:

```sh
zyndiff setup
```

`setup` finds the agents you have installed (Claude Code, Codex, Cursor, Gemini CLI, VS Code, Windsurf, OpenCode, Zed, GitHub Copilot CLI), shows what it will write, and asks before it writes anything. `zyndiff setup --remove` undoes it. Custom locations, uninstall and building from source are in the [installation guide](https://zyndiff.dev/getting-started/installation/).

## Your first review

```sh
cd path/to/your/repo
zyndiff                        # working tree vs HEAD, untracked files included
zyndiff show                   # the last commit, with its message and author
zyndiff --wait > feedback.md   # block until you return feedback, then write the prompt
```

zyndiff prints a `http://127.0.0.1:<port>` URL and opens it. With an agent wired up, skip the commands and ask it: `Review my current changes with zyndiff.` Leave comments, choose Return Feedback, and tell the agent to continue. The [quickstart](https://zyndiff.dev/getting-started/quickstart/) walks the whole loop.

## What it does

Review
- Any comparison: working tree, `staged`, a branch PR-style, a commit range, one commit with `zyndiff show`, or the whole codebase with `zyndiff browse`. Unified or side-by-side. [Reviewing changes](https://zyndiff.dev/guides/reviewing-changes/)
- Keyboard-first, vim style: `j`/`k` move a line cursor, `]`/`[` jump hunks, `10j` takes a count, `?` lists every key. [Keyboard review](https://zyndiff.dev/guides/keyboard-review/)

Comment
- Line, range or whole-file comments, tagged nit, issue, question or praise, with threaded replies. Unsent drafts survive a reload. [Inline comments](https://zyndiff.dev/guides/inline-comments/)
- Suggested changes: `Ctrl+G` in a comment drops in the lines to edit, and the agent gets the original and suggested text as structured data. [Suggested changes](https://zyndiff.dev/guides/suggested-changes/)

Hand back to the agent
- Over a local MCP server, the agent reads your feedback, replies in threads, marks comments addressed and asks for a re-review. Only you resolve. [Agent feedback](https://zyndiff.dev/guides/agent-feedback/)
- No MCP? `zyndiff --wait` works with any agent that can run a shell command: it blocks until you send feedback, then prints the prompt on stdout.

Triage
- The scorecard (`gc`) bands size, tests, public API, dependencies, hotspots and risk flags from fixed rules. No AI, so the same diff gets the same score every time (boring on purpose). C# is first-class. [Review scorecard](https://zyndiff.dev/guides/review-scorecard/)
- Review order (`m`) puts dependencies first and each file before its test. Lockfiles and generated files collapse, moved code is linked, and files the agent changed since your last round get a chip.

Navigate
- `Ctrl+p` jumps to a changed file, `/` searches the file, `g/` searches every changed file. [Searching](https://zyndiff.dev/guides/searching/)
- Go to definition, hover docs and references (`gd`, `gh`, `gA`) on added and removed lines, once a language server is installed for TypeScript, C#, Python, Go, Rust, Vue or Svelte. [Code navigation](https://zyndiff.dev/guides/code-navigation/)

Reviews live outside the repo in `~/.zyndiff/reviews/<id>/review.json`, and zyndiff never loads the reviewed repo's `.env` or `bunfig.toml`.

## Commands

| command | what it does |
| --- | --- |
| `zyndiff [ref]` | review a diff: none, `staged`, `<branch>`, `<ref1>..<ref2>`, `browse [path]` |
| `zyndiff show [rev]` | review one commit against its first parent (HEAD by default) |
| `zyndiff --wait [ref] [--json]` | block until feedback, print the prompt (or JSON) on stdout |
| `zyndiff setup` | wire zyndiff into your coding agents (`--remove` to undo) |
| `zyndiff update` | download, verify and install the latest release (`--check` to only look) |
| `zyndiff lsp` | show which language server each language gets, and override it |
| `zyndiff completion --shell <shell>` | tab completion for bash, zsh, fish or PowerShell |
| `zyndiff sessions` / `zyndiff cleanup` | list running reviews / stop stale and finished ones |
| `zyndiff mcp serve` | the stdio MCP server agents launch |
| `zyndiff doctor` | check agent plugin installs, leftover migrations and the release channel (`--fix` to repair) |

Every flag and the `--wait` exit codes are in the [CLI reference](https://zyndiff.dev/reference/cli/). `zyndiff <command> --help` prints the same.

<details>
<summary>Keyboard shortcuts</summary>

<!-- keymap:start (generated by scripts/keymap-docs.ts) -->

Press `?` in the UI for this list at any time; it is generated from the same key table the app uses. Keys follow one grammar, vim style: an optional count, then a key or a two-key chord such as `gg`, `dd` or `yy`. `10j` moves ten lines. A count waits until the next key or `Esc`. A half-typed chord is dropped after 1 second, and so is a chord with an unknown second key, without running anything. `Esc` cancels a pending count or chord first, then closes the open dialog. Keys are ignored while you type in a field.

### Move

| key | action |
| --- | --- |
| `j` | Next line (takes a count) |
| `k` | Previous line (takes a count) |
| `J` | Next file (takes a count) |
| `K` | Previous file (takes a count) |
| `]` | Next hunk (takes a count) |
| `[` | Previous hunk (takes a count) |
| `gg` | First line of the file |
| `G` | Last line of the file, or line N with a count (takes a count) |
| `gf` | Go to the file path on the cursor line |
| `zo` | Expand the current file |
| `zc` | Collapse the current file |
| `zO` | Expand every file |
| `zC` | Collapse every file |
| `Ctrl+d` | Half a page down (takes a count) |
| `Ctrl+u` | Half a page up (takes a count) |
| `h` | Side-by-side: old side |
| `l` | Side-by-side: new side |
| `Ctrl+o` | Jump back |
| `Ctrl+i` | Jump forward |

### Comment

| key | action |
| --- | --- |
| `c` | Comment on the cursor line |
| `V` | Start a visual range (j k ] [ extend it, Esc cancels) |
| `c` | Visual range: comment on the range |
| `C` | Comment on the cursor's file |
| `gv` | Reselect the last visual range |
| `e` | Edit the comment on the cursor line |
| `dd` | Delete the comment on the cursor line |
| `u` | Undo the last comment delete (offered for 8 seconds) |
| `R` | Resolve or reopen that comment |
| `yy` | Copy that comment, or the cursor line when it has none |
| `}` | Next comment on the cursor line |
| `{` | Previous comment on the cursor line |

### Search

| key | action |
| --- | --- |
| `Ctrl+p` | Go to a changed file (fuzzy) |
| `/` | Search the file |
| `n` | Next match (takes a count) |
| `N` | Previous match (takes a count) |
| `g/` | Search all changed files |

### View

| key | action |
| --- | --- |
| `m` | File list: tree / review order |
| `t` | Light / dark theme |
| `s` | Side-by-side / unified |
| `w` | Wrap long lines |
| `o` | Single-file / all files |
| `r` | Re-run the diff |

### Review

| key | action |
| --- | --- |
| `v` | Toggle viewed on the file |
| `P` | Preview review feedback |
| `gc` | Open the review scorecard |

### Code

| key | action |
| --- | --- |
| `gd` | Go to definition (on a definition: list references) |
| `gy` | Go to type definition |
| `gh` | Hover docs for the cursor word |
| `gA` | List references |
| `gs` | Symbols in this file |
| `gS` | Symbols in the repository |
| `Ctrl/⌘ + click` | Go to definition of the word under the pointer. Resting the pointer on a word shows its hover docs. |

### Help

| key | action |
| --- | --- |
| `gw` | What's new |
| `?` | Keyboard help |
| `Esc` | Cancel a count or chord, leave the mode, close the overlay |
| `Ctrl/⌘ + Enter` | Save the open comment |

The cursor is the highlighted row. Collapsed, binary and not-yet-loaded large files have no lines to rest on, so `j` and `k` skip them and `J` and `K` park on the file header.

Keys that changed: `j` / `k` used to step files (now `J` / `K`), the scorecard moved from `g` to `gc`, feedback preview from `c` to `P`, and what's new from `n` to `gw`.

<!-- keymap:end -->

</details>

## Upgrading from diffle

The first `zyndiff` run moves an old diffle install over in one pass (reviews, install dir, PATH, agent plugins, MCP configs, prefs). The [migration guide](https://zyndiff.dev/guides/migrating-from-diffle/) covers what moves and how to retry.

## Releases

See [CHANGELOG.md](CHANGELOG.md). zyndiff is [MIT licensed](LICENSE).
