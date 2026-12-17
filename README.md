# AI Delivery Platform

A local application that turns software requirements written in plain language into implemented, tested, **human-approved** code in a GitHub repository, using AI agents.

- A **Requirements Agent** turns plain language into a structured requirements document with numbered requirements and a list of assumptions.
- A **Task Decomposition Agent** turns requirements into atomic tasks with dependencies, acceptance criteria and file ownership.
- A **Product Manager Agent** turns tasks into sprints and execution waves.
- Coding is done by an existing coding tool (**Claude Code** or **Codex CLI**) that the platform starts and supervises, one isolated Git worktree and branch per task.
- Every change arrives as a pull request. **A person approves every merge**; there is no setting that merges automatically.

Two ways of working share one engine and one state: **Guided** (plain language, one next step, mostly buttons) and **Expert** (dependency graph, logs, diffs, models, every control, plus a CLI).

> This repository is the **platform**. The applications it builds (**target projects**) live in their own GitHub repositories and in a separate workspace folder. The platform never writes target-project code into this repository.

---

## 1. Install

Requirements: **Node.js 20.11 or newer** (developed on 22) and **Git 2.38 or newer**. macOS, Linux and Windows 10/11 are supported. On Windows use [Git for Windows](https://git-scm.com/downloads/win) with its default options: the coding agent runs its commands in the Git Bash that comes with it. The Windows version is tested automatically, but has not been used on a real desktop computer yet (see Known limitations).

```bash
npm install
```

## 2. Run

```bash
npm start
```

This builds the web interface and starts the app at <http://127.0.0.1:4317> (localhost only) and opens your browser. On macOS you can also double-click **`Start App.command`**; on Windows **`start-app.bat`**.

Other entry points:

| Command | What it does |
| --- | --- |
| `npm run server -- --no-open` | Start the app without rebuilding the UI or opening a browser (`--port 4400`, `--home <dir>` also work) |
| `npm run dev` | API server plus Vite dev server with hot reload at <http://127.0.0.1:5173>. On Windows run `npm run server -- --no-open` and `npm run web:dev` in two terminals instead. |
| `npm run aidp -- <command>` or `node bin/aidp.mjs <command>` | The command line (see section 6). In Windows PowerShell use the second form; PowerShell swallows the `--`. |
| `npm test` | All automated tests |
| `npm run typecheck` | TypeScript checks for engine, server and UI |
| `npm run schemas` | Regenerate `schemas/*.schema.json` from `engine/src/schemas.ts` |

## 3. Configure

Everything is configured on the **Setup** and **Settings** screens (or with `aidp settings set`). The first run walks through it:

1. **Practice mode or real project.** Practice mode needs no accounts and costs nothing: it uses the built-in example plan (Mini Kanban), a simulated coding agent that writes placeholder files, and a stand-in for GitHub that lives on your computer. Use it to learn the flow or to demo without network access.
2. **Coding tool:** Claude Code or Codex CLI. The app shows whether each is installed and signed in, and offers to install it: it shows the exact official command and runs it only after you confirm. It never uses `sudo`.
3. **Billing mode per tool:** *subscription* (default) or *API key*. The app shows which mode is active, what it is likely to cost (as an estimate with a date and a link to the official price page) and, for API keys, the per-task budget.
4. **GitHub access:** sign in through the GitHub CLI (`gh auth login --web`) or paste a personal access token. The screen lists the exact permissions needed and reports exactly what is missing.

### Where things are stored

| What | Where |
| --- | --- |
| Settings, projects, plans, execution state, logs | `~/.ai-delivery/` (override with `AIDP_HOME` or `--home`) |
| Local copies of target projects and task worktrees | `~/ai-delivery-workspace/<project>/repo` and `.../worktrees/<task>` (setting `workspaceDir`) |
| GitHub token and API keys | macOS Keychain, the Linux desktop keyring (`secret-tool`), or on Windows `~/.ai-delivery/secrets.dpapi.json`, encrypted by Windows for your account; otherwise `~/.ai-delivery/secrets.json` with owner-only permissions. Set `AIDP_SECRET_STORE=file` to force the file. |

Secrets are never written to settings, state files, logs, prompts or pull requests, are never shown again after entry, and the GitHub token is never passed to a coding agent.

### Editable configuration files (`config/`)

Nothing below is hardcoded in the engine. Each file carries a `lastChecked` date (currently **2026-11-12**).

- `config/tools.json` — executables, **official install commands**, login commands, the flags and permission lists each adapter uses, environment variables to strip, links, GitHub token permissions, provider API endpoints.
- `config/models.json` — the model names offered per tool and per role.
- `config/pricing.json` — API prices, subscription plan names and prices, links, and the usage assumptions used for estimates until the app has recorded real usage.

### Billing safety

Both tools prefer an API key found in the environment over a subscription login. The app therefore builds each agent's environment explicitly: provider key variables (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, cloud-provider switches) and GitHub tokens are removed, and a key is added only when you chose API billing for that tool. The billing mode is recorded in every task's execution record.

## 4. How it works

```
engine/     pipeline (thin) + execution engine (deterministic) + CLI
  src/pipeline/     project setup, planning agents, validation with repair attempts, stage tracking
  src/plan/         schema adapter, validation rules, dependency graph, readiness
  src/execution/    start / run-all / retry / cancel / cleanup, publish, sync, review, merge, recovery
  src/runners/      one runner interface: mock, Claude Code, Codex CLI
  src/github/       REST client and the local practice stand-in, behind one interface
  src/messages/     every user-facing text in one place (ready for translation)
server/     local HTTP API on 127.0.0.1 (thin wrapper around the same functions as the CLI)
web/        React + Vite UI (React Flow for the dependency graph)
prompts/    the three planning-agent prompts and the change-summary prompt
schemas/    JSON Schema files generated from the versioned zod schemas
config/     tools, models, prices (editable, dated)
examples/   example requirements, hand-written example plan, example execution state
```

Rules the code follows:

- **LLMs only plan and write code.** Whether a dependency is satisfied, checks passed, a pull request is merged or a status changes is decided by program logic. The agent's final message never decides success.
- **Layers exchange files.** Requirements, task plan, sprint plan and execution state are plain JSON in the project folder. Any step can be done by hand: `aidp decompose --file my-plan.json`, `aidp plan-sprints --file my-sprints.json`.
- **Planner output is validated, never fixed in code.** Invalid output (not JSON, schema errors, cycles, uncovered requirements, missing file ownership, tasks before their dependencies, overlapping files in a wave, ...) is sent back to the model with the validation errors for a bounded number of repair attempts (default 2), then the step stops with a clear error and nothing is saved.
- **Readiness.** A task can start only if the plan is approved, its sprint has been started, every dependency is *verified as merged into the base branch*, it is not already in flight, its declared files do not overlap with a task in flight, and a slot is free. A finished agent run or an open pull request unlocks nothing.
- **Git safety.** One worktree and one branch (`task/T-06`) per task, created from the latest base branch. Never the base branch, no force-push, no hard reset, no silent branch switch, no overwriting of an existing branch or worktree. Failed worktrees are kept until an explicit cleanup. After a sync or merge the project folder itself is brought up to date with a fast-forward, but only when it is clean and on the base branch; otherwise it is left alone and the sync result says why.
- **Verification** after every agent run: exit status, branch, changes exist, changed files within declared ownership, the setup command, then the target project's verification command (from the task plan, editable in Settings). Failures are classified (test failure, lint/type failure, scope violation, timeout, limit reached, missing tooling, unexpected error). Acceptance criteria that tests do not cover are marked as needing a human.
- **Change rounds.** After a project is finished, a change request produces *delta* documents (new requirements, tasks, sprints) in `<project>/changes/current/`. They are validated against the existing plan (IDs continue, the verification command stays the same, every new requirement is covered, no cycles, no file overlap in a wave) and, on approval, appended to the project's documents; the plan hash is frozen again and the first new sprint becomes startable. Finished rounds are kept under `changes/round-<n>/`.
- **State** is one JSON file per project, written atomically under a cross-process lock, so the CLI and the app can work on the same project. After an interruption nothing is marked successful: the task becomes *failed / interrupted* with a note about the real process and Git state. Retries are explicit and bounded.

### Coding-tool adapters

Flags were taken from the official documentation on 2026-11-12 and live in `config/tools.json`:

- **Claude Code:** `claude --print --output-format stream-json --verbose --model … --max-turns … [--max-budget-usd …] --permission-mode acceptEdits --allowedTools … --disallowedTools … --setting-sources user --strict-mcp-config`, prompt on stdin. Planning calls use `--output-format json --system-prompt … --tools ""` (all tools disabled) in an empty folder.
- **Codex CLI:** `codex exec --json --sandbox workspace-write --cd <worktree> --model … --config sandbox_workspace_write.network_access=true -`, prompt on stdin. Planning calls use `--sandbox read-only --skip-git-repo-check --ephemeral` with shell and web search switched off. Codex has no turn or cost flag, so the turn limit is enforced by counting tool steps in the event stream and the token/cost budget is checked when usage is reported.

On each detection the app also reads the installed version's help output and warns if a flag it uses is not listed there.

**What has been run for real (2026-11-12):** Claude Code 2.1.322 with a subscription login and GitHub through the GitHub CLI login, for the complete Mini Kanban example: three planning calls (each valid on the first attempt), ten coding tasks, two of them in parallel, ten pull requests, merges and sync. `--max-turns` is accepted by that version although its help does not list it, so the Setup screen shows a note for it. **Codex CLI has not been run**; its adapter follows the documentation only. API-key billing has not been used with a real key.

## 5. Demo

The example target project is a small Kanban board: `examples/mini-kanban-requirements.md`.

### A. Guided mode (non-technical user)

1. `npm start`. On **Setup**, choose *Real project*, pick the coding tool, keep *Subscription*, install the tool if needed (confirm the shown command), press *Sign in*, then set up GitHub access. Press **Continue to your project**. (To rehearse without accounts choose *Practice mode* instead.)
2. **Project:** name it "Mini Kanban", keep *Create a new repository* and *Private*, press **Review and create**, check owner / name / visibility, press **Create repository**.
3. **Requirements:** press *Use the example (Mini Kanban)* or paste your own text, then **Turn this into requirements**. Read the structured version and the assumptions, edit if needed, press **Yes, these are my requirements**.
4. **Plan:** press **Create the plan**, read the sprints and tasks, press **Approve the plan**.
5. **Sprint:** press **Run all ready tasks with AI**. The page updates on its own ("1 of 4 tasks finished, 1 waiting for your approval").
6. Press **Review this task**: read the plain-language summary, the check result and the points to check yourself, then **Approve and merge**. The tasks that build on it unlock.

7. When a sprint is finished, press **Open the project**: the app starts what has been built (its start command, on a free port) and opens it in a new browser tab. **Stop it** ends it again; it also stops when the app is closed. From the command line: `aidp open`.

8. **Change rounds (the loop after "finished").** When all sprints are done, press **Request changes** on the Sprint screen (or open **Changes** in the top bar) and describe what should be different or what is missing. The app turns the request into new numbered requirements for you to confirm, plans new tasks and new sprints for them, and after you approve, adds those sprints after the finished ones. Run, review and merge them as before, open the project again, and repeat as often as you like. A request can be discarded at any point before approval; the approved plan is not touched until then.

### B. Expert mode (developer)

1. Switch to **Expert** (top right). The sprint graph now shows statuses, branch names and pull request numbers.
2. After the foundation task is merged, two independent tasks are ready (T-02 and T-04 in the example). Click **T-02**, choose **AI** (optionally another tool or model) and **Start**. Click **T-04**, choose **A developer**: no agent starts; the panel shows the branch to use (`task/T-04`).
3. As the developer: create `task/T-04` from `main`, commit, push, and open a pull request into `main` on GitHub.
4. Watch T-02 in the side panel: live agent log, tool events, verification, token usage and cost.
5. Press **Sync with GitHub**: the developer's pull request is found by branch name and verified with the same checks. Both tasks are now *Awaiting review* with two pull requests.
6. Review each one (diff, verification output, link to GitHub) and **Approve and merge**. Merge T-04 first: T-03 stays locked because it depends on T-02. Merge T-02 and sync: only now T-03 unlocks.

The same from the command line:

```bash
aidp doctor
aidp init --name "Mini Kanban" --repo <you>/mini-kanban --create --private
aidp requirements --file examples/mini-kanban-requirements.md
aidp decompose && aidp plan-sprints && aidp approve
aidp graph --sprint S1
aidp run --sprint S1 --max-parallel 2          # runs T-01
aidp review --task T-01 && aidp merge --task T-01
aidp start --task T-02 --assignee ai
aidp start --task T-04 --assignee developer
aidp sync --sprint S1 && aidp status
```

(`aidp` = `node bin/aidp.mjs`, or `npm link` once to get the `aidp` command.)

### Practice mode notes

In practice mode the "repository host" is a bare Git repository under `~/.ai-delivery/practice-github/`. There is no website to open a pull request on, so for a developer task **pushing the branch counts as opening the pull request**:

```bash
git clone ~/.ai-delivery/practice-github/<owner>/<repo>.git dev && cd dev
git checkout -b task/T-04
# ...create the files T-04 declares...
git add -A && git commit -m "T-04 by hand" && git push origin task/T-04
```

In Expert mode the start dialog also lets you choose a *simulated outcome* (checks fail, agent error, wrong file, no changes) to show how failures are explained and retried.

`examples/execution-state.example.json` is the state file of such a practice-mode run, and `examples/execution-state.real-run.json` is the state file of a real run with Claude Code and GitHub (see the `_about` field of each).

## 6. Command line

```
doctor | install-tool codex|claude|gh | login claude|codex|gh
settings show | settings set <key> <value>          (secrets are asked for; never given as an argument)
init --name <project> --repo <owner/name> [--create --private|--public] [--base main] [--dry-run]
requirements --file <file> | --text "<text>"  ->  decompose  ->  plan-sprints  ->  approve
graph --sprint S2 | status [--sprint S2]
start --task T-06 --assignee ai|developer [--runner mock|codex|claude] [--model <name>] [--dry-run]
run --sprint S2 [--max-parallel 2] [--dry-run]      start-sprint --sprint S2
review --task T-06 [--diff] | merge --task T-06 | send-back --task T-06 --note "..."
sync --sprint S2 | retry --task T-06 | cancel --task T-06 | cleanup --task T-06 | publish --task T-06
open                                                 (start the finished project and print its address)
changes request --text "..." | changes plan | changes approve | changes discard | changes show
logs --task T-06 [--which stdout|stderr|events|verification] | estimate | projects | use <id>
```

`doctor`, `settings show`, `graph`, `status`, `review`, `logs`, `estimate` and every `--dry-run` are previews: they start no agent, publish nothing and do not change the target repository. `install-tool`, `init --create`, `merge` and API-billed runs ask for confirmation (`--yes` answers it in scripts).

## 7. Tests

```bash
npm test
```

All tests run without live coding tools, live model calls or a real GitHub repository: they use temporary Git repositories, fake executables, a scripted fake provider, a fake `fetch`, and the local practice host with real `git merge`s. Covered areas: plan validation and readiness, state locking and recovery, Git safety, runners (argument arrays, event parsing, limits, timeouts), tool detection / install / login, billing environment and secrets, verification and failure kinds, publishing, sync, developer tasks, review and merge (including conflicts), project setup, planner repair loop and rule violations, provider adapters, the HTTP API, the CLI, and an end-to-end run of the example project.

## 8. Troubleshooting

| Symptom | What to do |
| --- | --- |
| "Port 4317 is already in use" | The app is already running, or set `AIDP_PORT` / `--port`. |
| Tool shows "Not installed" right after installing | The installer put it in a folder that is not on `PATH` yet. Restart the app from a new terminal, or add the folder to `extraSearchPaths` in `config/tools.json`. |
| Tool shows "Not signed in" although you use it in a terminal | It may be signed in with an API key instead of your subscription. Sign in again from Setup, or switch that tool to API billing. |
| A coding run fails immediately with an unknown-flag error | The tool changed its flags. Adjust the tool's entry in `config/tools.json` (`coding` / `planning` sections); no code change is needed. The Setup screen lists flags that the installed version's help does not mention. |
| Planning stops with "did not produce a valid …" | The model's answer stayed invalid after the repair attempts; the message lists the remaining problems. Try again, choose a stronger model for that role, or raise `repairAttempts`. |
| Task failed: "changed files it should not touch" | The agent edited files outside the task's declared files (or `node_modules`/build output is not in the target project's `.gitignore`). Retry, or add lock files to *Files every task may change* in Settings. |
| Task failed: "A needed tool or command is missing" | The verification or setup command cannot run on this machine, or the foundation task did not create it. |
| "The work is committed locally … but could not be published" | GitHub access is missing or the push was rejected. Fix access in Setup, then use *Try uploading again* (`aidp publish --task …`). The verified work is kept. |
| "Pull request … conflicts with main" on approve | The app reports conflicts and never resolves them. Send the task back and retry it, or hand it to a developer. |
| Sign-in from the app does not finish | Some tools ask you to paste a code, which needs a terminal. Run the command shown in the output (for example `claude auth login`) in a terminal, then press *Check again*. For GitHub the output shows an address and a one-time code to enter there. |
| "The host reports pull request … as merged, but the merge is not visible" | The app confirms every merge in the local repository after a fetch. Press *Sync* again; if it stays, check that the pull request was merged into the project's main branch. |
| A task says it was interrupted | The app stopped while it ran. Nothing was marked done. Choose *Try again* or clean up. |
| "Another process is changing this project's state" | The CLI and the app wrote at the same moment; retry. A lock left by a crashed process is replaced automatically. |
| Windows: "could not delete … because another program is using it" | Close editors, terminals and Explorer windows that are open in that task folder, then clean up again. |
| Windows: "Windows protected your PC" when opening `start-app.bat` | Windows shows this for files downloaded from the internet. Choose *More info* and *Run anyway*, or run `npm start` in a terminal. |
| macOS asks for keychain access | The app stores credentials through `/usr/bin/security`. Choose *Always allow*, or start with `AIDP_SECRET_STORE=file`. |

## 9. Safety

- Requirements, task text and repository content are treated as data: they reach models only inside a framed JSON input, plans are validated by code, verification commands must be plain single commands (no shell operators, never `sudo`) and are run without a shell.
- File paths from plans must be relative and may not leave the repository; project folders may not leave the workspace.
- The HTTP API listens on 127.0.0.1, rejects non-local `Host` headers and cross-site requests, and never returns a stored secret.
- Installing tools, creating repositories, merging, and API-billed runs happen only after an explicit confirmation by the user.

## 10. Known limitations

- **Windows has only been tested on GitHub's Windows machines** (Windows Server): the whole test suite, also under a user folder with spaces and Turkish letters, starting the app with `start-app.bat`, and installing and starting the real coding tools. Not tested there, because it needs a person: signing in, and a real coding run (for Codex CLI this includes its own Windows sandbox). [docs/windows-checklist.md](docs/windows-checklist.md) lists what to try on a real computer.
- Failure classification between "tests" and "lint/type" is a heuristic on the check output.
- For Codex CLI, token and cost budgets are checked after a turn reports usage, not continuously; the turn limit counts tool steps.
- Cost estimates use working assumptions until the app has recorded real usage; subscription usage limits are not measured.
- Fine-grained GitHub tokens do not reveal their permissions up front; a missing permission is reported when it is first needed.
- Practice mode's planner always returns the Mini Kanban example, whatever is typed.
- Whether a project is a practice project or a real one is fixed when it is created; the practice-mode setting only applies to new projects.
- A merged task cannot be reopened from the app. Ask for the correction in a change round instead (or revert it in the repository).
- Change rounds can be requested only when all current sprints are finished, and they have been run with the simulated planner and agent only, not yet with a real model.
- Settings are shared by the app and the CLI. Changing the coding tool or billing mode in the app while a CLI run is in progress affects the tasks that start afterwards.
- One user on one machine; the UI has no authentication beyond being bound to localhost.

## 11. Future work (out of scope for this version)

LLM-based failure diagnosis, automatic replanning, multi-user accounts, remote workers, cloud deployment, fully automatic merges, and an own API-based coding agent loop.
