# demoguard

**Demo-environment feature verification for client sign-off.** Point it at a running URL, describe checks in English YAML, get annotated screenshots and a summary you can attach to a go-live email.

demoguard is **not** a Playwright replacement. Engineers keep Playwright for CI regression. Use this when the question is: *can we tell the client this demo build works?* — without writing selectors or needing the app’s source.

- **No selectors** — steps are plain English (`the 'Sign in' button`)
- **No cloud** — Playwright locally; optional vision via [Ollama](https://ollama.com)
- **Evidence pack** — JSON report, client markdown, per-step screenshots (failures annotated)
- **Any stack** — only input is a URL + goals file

---

## Why not just Playwright?

| | Playwright | demoguard |
|---|---|---|
| Who writes checks | Developers / QA | Anyone who can write English YAML |
| Needs | Locators, repo access, CI | URL + goals file |
| Output | Trace for engineers | Client summary + screenshots |
| Job | “Does our suite still pass?” | “Is this demo safe to sign off?” |

Under the hood, demoguard **uses Playwright**. The product is the sign-off workflow: discover drafts, curated goals, visual evidence.

---

## Prerequisites

- Node.js 20+
- [Ollama](https://ollama.com) locally (skip with `--no-vision`)
- Chromium: `npx playwright install chromium`

## Setup

```bash
ollama pull moondream
npm install
npx playwright install chromium
npm run build
```

On Ollama 0.40.x, `qwen2.5vl:3b` often fails (`unknown model architecture: 'qwen25vl'`). demoguard defaults to **moondream** and falls back if the requested model cannot load. Pick another with `--vlm`, or use `--no-vision` for DOM-only.

---

## Workflow

```
discover (draft)  →  humans curate goals  →  run (gate)  →  attach summary
```

### 1. Sign in seed (if the app is behind login)

```bash
cp login.yaml.example login.yaml
# edit credentials — login.yaml is gitignored
```

```bash
node dist/index.js discover --url http://localhost:3000 --seed-goals ./login.yaml --headed
```

Review `demoguard.discovered.yaml`. Discover is a **draft**, not a sign-off suite. Fill values may be `TODO_VALUE`. Destructive labels (logout, delete, pay, …) are skipped.

### 2. Curate outcome goals

Keep nested nav (expand parent, then child), unique page text, search/filters, and action buttons. Avoid “page titled Admins”-style asserts and do not click destructive actions.

Copy the public example and adapt:

```bash
cp demoguard.yaml demoguard.run.yaml   # gitignored; may contain login
```

### 3. Run the gate

```bash
node dist/index.js run --url http://localhost:3000 --goals ./demoguard.yaml
```

Watch it live:

```bash
node dist/index.js run --url http://localhost:3000 --goals ./demoguard.yaml --headed
```

One goal:

```bash
node dist/index.js run --goals ./demoguard.yaml --headed --only "Export CSV"
```

Faster DOM-only (no Ollama):

```bash
node dist/index.js run --goals ./demoguard.yaml --no-vision
```

### 4. Report

```bash
node dist/index.js report --dir ./demoguard_artifacts
```

Artifacts (default `./demoguard_artifacts`, gitignored):

| File | Purpose |
|---|---|
| `demoguard_report.json` | Machine-readable results, timings, resolution method |
| `demoguard_client_summary.md` | Email-ready pass/fail |
| `screenshots/<goal-slug>/` | Per-step PNGs; failures get a red banner |

---

## CLI

```
demoguard run      Run goals against a URL
demoguard discover Crawl a URL and emit draft YAML
demoguard report   Print a summary from demoguard_report.json
```

### `run`

| Flag | Default | Description |
|---|---|---|
| `--url <url>` | `base_url` in YAML | Target app |
| `--goals <path>` | `./demoguard.yaml` | Goals file |
| `--out <dir>` | `./demoguard_artifacts` | Reports and screenshots |
| `--headed` | off | Visible Chromium |
| `--only <name>` | — | Exact goal name |
| `--vlm <model>` | `moondream` | Ollama vision model |
| `--no-vision` | off | DOM only |
| `--viewport <WxH>` | `1280x800` | Viewport |

### `discover`

| Flag | Default | Description |
|---|---|---|
| `--url <url>` | required | App to crawl |
| `--out <path>` | `./demoguard.discovered.yaml` | Draft YAML (`--force` to overwrite) |
| `--seed-goals <path>` | — | e.g. login, same browser session |
| `--max-pages <n>` | `12` | Unique pages |
| `--max-goals <n>` | `10` | Emitted goals |
| `--headed` / `--no-vision` / `--vlm` / `--viewport` | same as `run` | |

---

## Goals file

Default path: `./demoguard.yaml`. `--url` overrides `base_url`.

```yaml
base_url: "http://localhost:3000"

goals:
  - name: "Export CSV"
    steps:
      - { action: "click", description: "the 'Export' button in the toolbar" }
      - { action: "expect_visible", description: "a success toast saying 'Export started'" }
      - { action: "expect_download", filename_contains: ".csv" }

  - name: "Edit profile"
    steps:
      - { action: "click", description: "the 'Profile' link in the sidebar" }
      - { action: "fill", description: "the 'Display Name' input", value: "Test User" }
      - { action: "click", description: "the 'Save' button" }
      - { action: "expect_text", text: "Test User" }
```

### Fields

| Field | Where | Required | Description |
|---|---|---|---|
| `base_url` | top-level | no | Default URL |
| `goals` | top-level | yes | Non-empty list |
| `name` | goal | yes | Unique, case-sensitive |
| `steps` | goal | yes | Non-empty list |
| `action` | step | yes | See below |
| `description` | step | click, fill, expect_visible | English element description |
| `value` | step | fill | Text to type |
| `text` | step | expect_text | Visible text (not input *values*) |
| `filename_contains` | step | expect_download | Substring of download name |

### Actions

| Action | Required | Behaviour |
|---|---|---|
| `click` | `description` | Resolve, click, require a visual change |
| `fill` | `description`, `value` | Resolve input, fill, verify it stuck |
| `expect_visible` | `description` | DOM first; VLM yes/no if vision on |
| `expect_text` | `text` | Visible DOM text only (no vision) |
| `expect_download` | `filename_contains` | Wait up to 15s for a matching download |

`expect_download` registers at the start of that step; the download must fire in this or a prior step within 15 seconds.

**Writing goals that hold up**

- Expand nested sidebar parents, then click the child.
- Assert unique headings, columns, toasts — not a shared chrome title.
- `expect_text` does not see values inside inputs (e.g. “Super Admin” in a disabled field). Assert labels or table cells instead.
- Prefer `'Add New Client'` over `'+ Add New Client'` if the plus is an icon.
- Dismiss cookie / session-timeout modals with an explicit `click` (e.g. Resume).

---

## How it works

1. **Stage A — DOM.** Playwright semantic locators (`getByRole`, `getByLabel`, `getByText`, …) from the English description.
2. **Stage B — Vision (fallback).** If Stage A fails and vision is on, a viewport screenshot goes to a local VLM. It returns `{x, y}`; demoguard clicks with `page.mouse.click`. **HTML is never sent.**

On an M1 MacBook Air (16GB): DOM steps are typically sub-second; each vision call is about 2–8 seconds. A 10-goal suite with little vision is often 1–3 minutes.

---

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `DEMOGUARD_VLM` | `moondream` | Model; `--vlm` wins. Auto-fallback if load fails |
| `DEMOGUARD_VLM_URL` | `http://localhost:11434` | Ollama |
| `DEMOGUARD_VLM_TIMEOUT_MS` | `30000` | Per VLM call |
| `DEMOGUARD_GOAL_TIMEOUT_MS` | `120000` | Per goal |
| `DEMOGUARD_NAV_TIMEOUT_MS` | `30000` | First navigation |
| `DEMOGUARD_EXPECT_TIMEOUT_MS` | `15000` | `expect_*` waits |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | All goals passed (`report` succeeded) |
| `1` | At least one goal failed |
| `2` | Setup error (URL down, Ollama/model missing, bad YAML/flags, no Chromium) |

---

## Secrets and git

**Do not commit passwords, emails, or session files.**

| Path | Role |
|---|---|
| `login.yaml.example` | Safe template — copy to `login.yaml` |
| `login.yaml` | Local credentials — **gitignored** |
| `demoguard.run.yaml` | Local curated suite (often includes login) — **gitignored** |
| `demoguard.discovered.yaml` | Auto draft — **gitignored** |
| `demoguard_artifacts/` | Screenshots / reports (may include PII) — **gitignored** |
| `.env`, `storageState.json`, `credentials.json` | **gitignored** |

Public example without secrets: `demoguard.yaml`.

---

## Limitations

- Small VLMs can misread dense UIs; re-run one goal with `--only` after tightening the description.
- `--no-vision` misses canvas, many iframes, and DOM-invisible controls.
- Coordinates are viewport-relative; `--viewport` changes results. `deviceScaleFactor` is `1` so screenshot pixels map to CSS pixels.
- Session timeout and cookie banners intercept clicks — dismiss them in YAML.
- `expect_download` only sees downloads in its 15s window.

## Roadmap

- `--storage-state <path>` for Playwright auth state
- `--viewports 375,768,1440` for the same goals at multiple breakpoints
- `--baseline <dir>` visual regression against a previous run
