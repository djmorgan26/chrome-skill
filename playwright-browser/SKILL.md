---
name: playwright-browser
version: 1.0.0
description: Browser automation skill using Playwright. Screenshot, act, verify loop for any web task.
metadata:
  triggers:
    - "verify the page"
    - "check the browser"
    - "take a screenshot"
    - "open the browser"
    - "test in browser"
    - "click the button"
    - "fill the form"
    - "navigate to"
    - "playwright"
    - "browser automation"
    - "does the page"
    - "is the page"
  filePattern: "**/*.spec.{ts,js,mjs}"
  priority: 80
---

# playwright-browser Skill

Browser automation for verifying, interacting with, and testing web applications.
Uses Playwright (Node.js) to control a real Chromium browser. Claude drives the loop externally — scripts output structured JSON, Claude reads and decides the next action.

## When to Use Browser vs. Read Source

| Question type | Approach |
|--------------|----------|
| Runtime behavior: "Does X show?", "Does login work?" | Browser |
| Static analysis: "What does this component return?", "Is this route defined?" | Read source files |
| "Why is the button not clickable?" | Browser (step mode + a11y tree) |
| After deploying: "Is it working?" | Browser |

## Setup (one-time per machine)

```bash
bash /Users/davidmorgan/.claude/skills/playwright-browser/scripts/setup.sh
```

This detects existing Playwright installations and installs Chromium if needed.

## Decision Matrix

| Situation | Script | Mode |
|-----------|--------|------|
| Quick "is it up?" check | `screenshot.mjs` | — |
| Check element exists / page content | `screenshot.mjs --a11y` | — |
| Multi-step flow (login, form, redirect) | `browser_agent.mjs` | step |
| Known repeatable sequence | `browser_agent.mjs` | plan |
| "Why won't the button click?" | `browser_agent.mjs` | step (a11y auto-escalation) |

---

## Script 1: screenshot.mjs — Quick one-shot capture

```bash
node /Users/davidmorgan/.claude/skills/playwright-browser/scripts/screenshot.mjs \
  --url <url> \
  [--output-dir <dir>]       # default: <cwd>/browser-captures/shot-<timestamp>/
  [--a11y]                   # include accessibility tree in output
  [--selector <css|role>]    # scope a11y to element
  [--headless]               # default: true
  [--headed]                 # show browser window
  [--viewport <WxH>]         # e.g. 1280x720
  [--wait <ms>]              # extra wait after load
  [--no-full-page]           # viewport-only screenshot
```

**Output (stdout JSON):**
```json
{
  "ok": true,
  "screenshot": "/path/to/screenshot.png",
  "a11y": { ... },           // only if --a11y
  "url": "https://...",
  "title": "Page Title",
  "outputDir": "/path/to/dir"
}
```

---

## Script 2: browser_agent.mjs — Agentic loop

### Step mode (Claude drives one action at a time)

**First call (navigate):**
```bash
node /Users/davidmorgan/.claude/skills/playwright-browser/scripts/browser_agent.mjs \
  --url <url> \
  --task "Describe what you're trying to accomplish" \
  --session /tmp/session-dir \
  --step 1 \
  [--headless | --headed]
```

**Subsequent calls (action):**
```bash
node .../browser_agent.mjs \
  --session /tmp/session-dir \
  --step 2 \
  --action '{"type":"click","selector":"role=button name=Submit"}'
```

**Step result JSON (stdout):**
```json
{
  "ok": true,
  "step": 2,
  "screenshot": "/path/to/step-002-screenshot.png",
  "url": "https://...",
  "title": "...",
  "nextActionHint": "Page redirected to /dashboard — verify success state",
  "a11y": null,               // populated on action failure
  "elementHtml": null         // populated on action failure (scoped HTML)
}
```

On failure, `ok: false` + `a11y` (scoped subtree) + `elementHtml` (failing element innerHTML) are auto-populated.

### Plan mode (pre-planned sequence)

```bash
node .../browser_agent.mjs \
  --url <url> \
  --task "Login and verify dashboard" \
  --plan '[
    {"type":"fill","selector":"label=Email","text":"user@example.com"},
    {"type":"fill","selector":"label=Password","text":"password"},
    {"type":"click","selector":"role=button name=Sign in"},
    {"type":"wait","for":"url","value":"*/dashboard*","timeout":5000},
    {"type":"screenshot"}
  ]' \
  --output-dir /tmp/login-test \
  [--headed]
```

---

## Supported Actions

| Type | Key Args | Notes |
|------|----------|-------|
| `navigate` | `url` | Waits for networkidle |
| `click` | `selector`, `force?` | force=true bypasses actionability |
| `type` | `selector`, `text`, `clear?`, `delay?` | Keystroke-by-keystroke |
| `fill` | `selector`, `text` | Fast programmatic fill |
| `pressKey` | `key`, `selector?` | e.g. "Enter", "Tab", "Escape" |
| `scroll` | `direction`, `amount`, `selector?` | direction: up/down/left/right |
| `wait` | `for`, `value?`, `timeout?` | for: selector/networkidle/url/timeout |
| `select` | `selector`, `value` | `<select>` dropdowns |
| `hover` | `selector` | Mouse hover |
| `screenshot` | — | No-op (screenshot always taken) |

## Selector Priority (use in this order)

1. `role=<role> name=<name>` — most robust (e.g. `role=button name=Submit`)
2. `label=<label text>` — form inputs by label
3. `placeholder=<text>` — inputs by placeholder
4. `text=<visible text>` — any element by visible text
5. CSS selector — last resort

## Agentic Loop Pattern

```
1. screenshot.mjs → read result JSON + view screenshot
2. Decide: task done? → stop. Need action? → build --action JSON
3. browser_agent.mjs --step N --action <json>
4. Read result:
   - ok=true → continue or declare done
   - ok=false → read a11y tree → adjust selector → retry
5. Repeat until verified or max steps reached
```

## A11y Tree Reading

When `ok=false`, the result includes `a11y` — a pruned accessibility snapshot:
- `role`: element type (button, textbox, link, heading, etc.)
- `name`: accessible name (label, aria-label, text content)
- `value`: current value (inputs)
- Use `role=<role> name=<name>` as the selector for next attempt

Example: a11y shows `{"role":"button","name":"Sign In"}` → use `role=button name=Sign In`

## Output Location

All captures land in `<cwd>/browser-captures/` (auto-gitignored):
- `screenshot.mjs`: `browser-captures/shot-<timestamp>/`
- `browser_agent.mjs`: `browser-captures/<task-slug>-<timestamp>/`

Files per step: `step-NNN-screenshot.png`, `step-NNN-result.json`
