# Loop Patterns & Failure Playbook

Common patterns and failure responses for the playwright-browser agentic loop.

---

## Pattern 1: Quick Verification After Code Change

**Goal**: "Is the page up? Does the key UI element show?"

```bash
# One-shot: screenshot + a11y tree
node .../screenshot.mjs --url http://localhost:3000 --a11y
```

**Check result.json for**:
- `ok: true` — page loaded
- `title` — expected page title?
- `a11y.children` — key elements present (nav, main content, buttons)?

**If `ok: false`**: check `error` field. Common: `net::ERR_CONNECTION_REFUSED` → dev server not running.

---

## Pattern 2: Multi-Step Form Flow

**Goal**: Fill a form, submit it, verify redirect.

```bash
# Step 1: navigate
node .../browser_agent.mjs --url http://localhost:3000/signup --task "fill signup form" --session /tmp/s1 --step 1

# Step 2: fill email
node .../browser_agent.mjs --session /tmp/s1 --step 2 \
  --action '{"type":"fill","selector":"label=Email","text":"user@example.com"}'

# Step 3: fill password
node .../browser_agent.mjs --session /tmp/s1 --step 3 \
  --action '{"type":"fill","selector":"label=Password","text":"SecurePass123"}'

# Step 4: click submit
node .../browser_agent.mjs --session /tmp/s1 --step 4 \
  --action '{"type":"click","selector":"role=button name=Sign up"}'

# Step 5: wait for redirect and verify
node .../browser_agent.mjs --session /tmp/s1 --step 5 \
  --action '{"type":"wait","for":"url","value":"**/dashboard**","timeout":5000}'
```

After each step: read stdout JSON, view screenshot path, decide next action.

---

## Pattern 3: Known Login Flow (Plan Mode)

When you've done it before and know the selectors work:

```bash
node .../browser_agent.mjs \
  --url http://localhost:3000/login \
  --task "login and verify dashboard" \
  --plan '[
    {"type":"fill","selector":"label=Email","text":"user@example.com"},
    {"type":"fill","selector":"label=Password","text":"password"},
    {"type":"click","selector":"role=button name=Sign in"},
    {"type":"wait","for":"url","value":"**/dashboard**","timeout":5000},
    {"type":"screenshot"}
  ]'
```

Check `summary.json`: `completedSteps` == `totalSteps` means full success.

---

## Pattern 4: Verifying Deployed App After Deploy

```bash
# Quick check with a11y to confirm key content
node .../screenshot.mjs --url https://my-app.vercel.app --a11y
```

Look in `a11y` for:
- `role=navigation` — nav bar present
- `role=main` — main content area
- `role=heading` — page heading (correct text?)
- No `role=alert` with error content

---

## Failure Response Playbook

### Error: Element Not Found / Timeout

**Symptom**: `result.ok = false`, `error` contains "Timeout" or "not found"

**Response**:
1. Read `result.a11y` — the script auto-captures scoped a11y on failure
2. Find the target element by role/name in the tree
3. Build a new selector: `role=<role> name=<name>`
4. Retry the step with the corrected selector

**A11y tree reading example**:
```json
// result.a11y shows:
{"role":"button","name":"Create account"}

// Use as selector:
{"type":"click","selector":"role=button name=Create account"}
```

**Not in scoped tree?** The script falls back to full-page a11y. Scan for the element by role. If still not there, the element may be:
- Hidden / not rendered yet → add a `wait` step first
- In a shadow DOM → use CSS selector `[data-testid=...]` or `#id`
- Inside an iframe → Playwright locators don't cross iframes automatically

---

### Error: Page Not Loaded / Connection Refused

**Symptom**: `error: "net::ERR_CONNECTION_REFUSED"` or similar

**Response**:
- Verify dev server is running
- Check the port number
- For Vercel: use deployed URL instead of localhost

---

### Error: Dynamic Content Not Ready

**Symptom**: Element exists in DOM but is stale/loading spinner visible

**Response**: Add a wait step before the action:
```json
{"type":"wait","for":"selector","value":".my-loaded-element","timeout":5000}
```
Or wait for network:
```json
{"type":"wait","for":"networkidle","timeout":5000}
```

---

### Error: Click Intercepted / Not Actionable

**Symptom**: `error: "Element is not visible"` or `"intercepts pointer events"`

**Response**: Use `force: true` to bypass actionability (use sparingly — it can mask real issues):
```json
{"type":"click","selector":"role=button name=Submit","force":true}
```

Or scroll element into view first:
```json
{"type":"scroll","selector":"role=button name=Submit"},
{"type":"click","selector":"role=button name=Submit"}
```

---

### Error: Wrong Page / Unexpected Redirect

**Symptom**: `result.url` is not the expected URL after a navigation

**Response**:
1. Check the screenshot — what does the page actually show?
2. Check `result.title` — is it an error page?
3. Look for auth redirects (login page when you expected dashboard)
4. If session needed: check if `session-state.json` contains valid cookies

---

## Reading the A11y Tree

The pruned a11y tree uses these key fields:

| Field | Meaning |
|-------|---------|
| `role` | Element type (button, textbox, link, heading, ...) |
| `name` | Accessible name (label, aria-label, text content) |
| `value` | Current value (for inputs, checkboxes) |
| `disabled` | `true` if not interactive |
| `expanded` | Dropdown/accordion expanded state |
| `checked` | Checkbox/radio state |
| `focused` | Currently focused element |
| `level` | Heading level (1-6) |

**Converting a11y node to Playwright selector**:

| A11y node | Playwright selector string |
|-----------|--------------------------|
| `{"role":"button","name":"Submit"}` | `role=button name=Submit` |
| `{"role":"textbox","name":"Email"}` | `role=textbox name=Email` (or `label=Email`) |
| `{"role":"link","name":"Sign in"}` | `role=link name=Sign in` |
| `{"role":"checkbox","name":"Remember me"}` | `role=checkbox name=Remember me` |
| `{"role":"combobox","name":"Country"}` | `label=Country` |

---

## Token Efficiency: When to Use Each Approach

| Approach | Token cost | Use when |
|----------|-----------|----------|
| Screenshot only | ~1,000 | Visual check, "is it there?" |
| Screenshot + full a11y | ~2,000–4,000 | Need to find selectors |
| Scoped a11y (auto on failure) | ~50–300 | Debugging a specific element |
| Element innerHTML (last resort) | ~100–2,000 | CSS structure unknown |
| Full-page HTML | 5,000–50,000 | **Avoid** — use a11y instead |

The scripts never dump full HTML by default. `captureElementHtml()` is called only on failing elements.

---

## Max Steps Guidance

- Simple verification: 3–5 steps
- Login + verify: 5–8 steps
- Multi-step wizard: 10–15 steps
- Default plan mode max: 20 steps (`--max-steps 20`)

If you hit the limit, re-plan the remaining steps based on the last screenshot.
