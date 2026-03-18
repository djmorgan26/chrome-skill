# Playwright Node.js API Reference

Key APIs used in the playwright-browser skill scripts.

---

## Launch & Context

```js
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  storageState: '/path/to/state.json',   // restore cookies/localStorage
});
const page = await context.newPage();

// Save session state (cookies, localStorage)
await context.storageState({ path: '/path/to/state.json' });

await browser.close();
```

---

## Navigation

```js
await page.goto('https://example.com', { waitUntil: 'networkidle', timeout: 30000 });
await page.goBack();
await page.goForward();
await page.reload();

// Wait for URL pattern
await page.waitForURL('**/dashboard**', { timeout: 5000 });

// Current URL and title
const url = page.url();
const title = await page.title();
```

---

## Locators (selector priority order)

```js
// 1. By role + accessible name — MOST ROBUST
page.getByRole('button', { name: 'Submit' })
page.getByRole('textbox', { name: 'Email' })
page.getByRole('link', { name: 'Sign in' })

// 2. By label text — great for form inputs
page.getByLabel('Email address')
page.getByLabel('Password')

// 3. By placeholder
page.getByPlaceholder('Enter your email')

// 4. By visible text
page.getByText('Welcome back')

// 5. CSS selector — last resort
page.locator('#submit-btn')
page.locator('.navbar > a:first-child')
page.locator('[data-testid="login-form"]')

// Chaining
page.locator('form').getByRole('button', { name: 'Submit' })
```

### Selector string format used in browser_agent.mjs

| Input string | Playwright equivalent |
|-------------|----------------------|
| `role=button name=Submit` | `page.getByRole('button', { name: 'Submit' })` |
| `label=Email` | `page.getByLabel('Email')` |
| `placeholder=Search` | `page.getByPlaceholder('Search')` |
| `text=Click here` | `page.getByText('Click here')` |
| `#my-id` or `.my-class` | `page.locator(...)` |

---

## Actions

```js
// Click
await locator.click();
await locator.click({ force: true });   // bypass actionability checks

// Type (key by key, respects delay)
await locator.type('Hello world', { delay: 50 });

// Fill (fast programmatic, clears first)
await locator.fill('user@example.com');

// Press key
await locator.press('Enter');
await page.keyboard.press('Tab');

// Select dropdown
await locator.selectOption('value');
await locator.selectOption({ label: 'Option text' });

// Hover
await locator.hover();

// Scroll
await page.mouse.wheel(0, 500);   // deltaY pixels
await locator.scrollIntoViewIfNeeded();
```

---

## Waits

```js
// Wait for element
await page.waitForSelector('.my-element', { timeout: 5000 });
await locator.waitFor({ state: 'visible', timeout: 5000 });

// Wait for navigation
await page.waitForURL('**/success**');
await page.waitForLoadState('networkidle');

// Wait for response
await page.waitForResponse(resp => resp.url().includes('/api/data'));

// Simple timeout
await page.waitForTimeout(1000);
```

---

## Screenshots

```js
// Full page
await page.screenshot({ path: 'shot.png', fullPage: true });

// Viewport only
await page.screenshot({ path: 'shot.png' });

// Element screenshot
await locator.screenshot({ path: 'element.png' });

// Buffer
const buffer = await page.screenshot({ fullPage: true });
```

---

## Accessibility Snapshot

```js
// Full page a11y tree
const snapshot = await page.accessibility.snapshot();

// Scoped to element
const handle = await page.locator('#sidebar').elementHandle();
const scoped = await page.accessibility.snapshot({ root: handle });

// snapshot shape:
// {
//   role: 'main',
//   name: '',
//   children: [
//     { role: 'heading', name: 'Welcome', level: 1 },
//     { role: 'button', name: 'Sign in', focused: true },
//     { role: 'textbox', name: 'Email', value: 'user@...' }
//   ]
// }
```

**Common roles**: `button`, `link`, `textbox`, `checkbox`, `radio`, `combobox`, `listbox`, `option`, `heading`, `banner`, `navigation`, `main`, `contentinfo`, `dialog`, `alert`, `img`, `figure`, `list`, `listitem`, `table`, `row`, `cell`, `columnheader`

---

## Element Inspection

```js
// Get inner HTML of element (diagnostic, not for scraping)
const html = await page.locator('#my-element').innerHTML();

// Get text content
const text = await page.locator('h1').textContent();
const text = await page.locator('h1').innerText();

// Check visibility / existence
const visible = await locator.isVisible();
const enabled = await locator.isEnabled();
const count = await page.locator('.items').count();
```

---

## Console & Errors

```js
page.on('console', msg => {
  if (msg.type() === 'error') console.error('Browser error:', msg.text());
});
page.on('pageerror', err => {
  console.error('Page exception:', err.message);
});
page.on('requestfailed', req => {
  console.error('Request failed:', req.url(), req.failure()?.errorText);
});
```

---

## Network Interception

```js
// Mock an API response
await page.route('**/api/data', route => {
  route.fulfill({ json: { key: 'value' } });
});

// Block certain requests
await page.route('**/*.{png,jpg,gif}', route => route.abort());
```

---

## Storage State (Session Persistence)

```js
// Save after login
await context.storageState({ path: './session/state.json' });

// Restore on next launch
const context = await browser.newContext({
  storageState: './session/state.json',
});
```
