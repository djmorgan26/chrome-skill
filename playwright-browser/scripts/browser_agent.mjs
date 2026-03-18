#!/usr/bin/env node
/**
 * browser_agent.mjs — Agentic browser loop (step mode + plan mode)
 *
 * STEP MODE (Claude drives one action at a time):
 *   First call:
 *     node browser_agent.mjs --url <url> --task <desc> --session <dir> --step 1
 *   Subsequent calls:
 *     node browser_agent.mjs --session <dir> --step 2 --action '{"type":"click","selector":"role=button name=Submit"}'
 *
 * PLAN MODE (pre-planned sequence):
 *   node browser_agent.mjs --url <url> --task <desc> \
 *     --plan '[{"type":"fill","selector":"label=Email","text":"user@example.com"},...]' \
 *     [--output-dir <dir>] [--max-steps 20]
 *
 * FLAGS:
 *   --headless     Run headless (default: true)
 *   --headed       Show browser window
 *   --viewport     e.g. 1280x720 (default)
 *
 * STDOUT: structured JSON result for each step
 * STDERR: diagnostic logs
 */

import { chromium } from 'playwright';
import {
  writeFileSync, mkdirSync, existsSync, readFileSync,
  appendFileSync
} from 'fs';
import { join, resolve } from 'path';
import { validateEnv } from './env.mjs';

// ── Arg parsing ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const get = (flag, def = null) => {
  const i = args.indexOf(flag);
  return i !== -1 && i + 1 < args.length ? args[i + 1] : def;
};
const has = (flag) => args.includes(flag);

const url = get('--url');
const task = get('--task', 'browser task');
const sessionDir = get('--session');
const stepNum = parseInt(get('--step', '1'), 10);
const actionJson = get('--action');
const planJson = get('--plan');
const outputDirArg = get('--output-dir');
const maxSteps = parseInt(get('--max-steps', '20'), 10);
const headless = !has('--headed');
const viewportStr = get('--viewport', '1280x720');
const [vpWidth, vpHeight] = viewportStr.split('x').map(Number);

const cwd = process.cwd();

// ── Helpers ───────────────────────────────────────────────────────────────────
function makeTaskSlug(taskStr) {
  return taskStr.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/-$/, '');
}

function makeTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '').slice(0, 15).replace('T', '-');
}

function ensureGitignore(dir) {
  const gitDir = join(dir, '.git');
  if (!existsSync(gitDir)) return;
  const gitignorePath = join(dir, '.gitignore');
  const entry = 'browser-captures/';
  try {
    const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
    if (!content.split('\n').some(l => l.trim() === entry)) {
      appendFileSync(gitignorePath, `\n${entry}\n`);
      console.error(`[browser_agent] Added ${entry} to .gitignore`);
    }
  } catch (e) {
    console.error(`[browser_agent] Could not update .gitignore: ${e.message}`);
  }
}

// ── Locator resolver ──────────────────────────────────────────────────────────
function resolveLocator(page, selector) {
  const roleMatch = selector.match(/^role=([^\s]+)(?:\s+name=(.+))?$/i);
  if (roleMatch) {
    const [, role, name] = roleMatch;
    return name ? page.getByRole(role, { name }) : page.getByRole(role);
  }
  if (selector.startsWith('label=')) return page.getByLabel(selector.slice(6));
  if (selector.startsWith('placeholder=')) return page.getByPlaceholder(selector.slice(12));
  if (selector.startsWith('text=')) return page.getByText(selector.slice(5));
  return page.locator(selector);
}

// ── A11y helpers (ariaSnapshot returns YAML text, not JSON) ───────────────────
async function captureA11y(page, failedSelector) {
  // Try scoped first (on the failing locator), fall back to full body
  if (failedSelector) {
    try {
      const loc = resolveLocator(page, failedSelector);
      const scoped = await loc.ariaSnapshot({ timeout: 3000 });
      if (scoped) return { scoped: true, tree: scoped };
    } catch {
      // fall through to full-page
    }
  }
  try {
    const full = await page.locator('body').ariaSnapshot();
    return { scoped: false, tree: full };
  } catch (e) {
    return { scoped: false, tree: null, error: e.message };
  }
}

async function captureElementHtml(page, selector) {
  try {
    const loc = resolveLocator(page, selector);
    return await loc.innerHTML({ timeout: 3000 });
  } catch {
    return null;
  }
}

// ── Action executor ───────────────────────────────────────────────────────────
async function executeAction(page, action) {
  const { type, selector, url: navUrl, text, key, direction, amount,
    value, force, clear, delay: typeDelay, for: waitFor, timeout: waitTimeout } = action;

  switch (type) {
    case 'navigate':
      await page.goto(navUrl || selector, { waitUntil: 'networkidle', timeout: 30000 });
      break;

    case 'click': {
      const loc = resolveLocator(page, selector);
      await loc.click(force ? { force: true } : {});
      break;
    }

    case 'type': {
      const loc = resolveLocator(page, selector);
      if (clear) await loc.clear();
      await loc.type(text, typeDelay ? { delay: typeDelay } : {});
      break;
    }

    case 'fill': {
      const loc = resolveLocator(page, selector);
      await loc.fill(text);
      break;
    }

    case 'pressKey': {
      if (selector) {
        const loc = resolveLocator(page, selector);
        await loc.press(key);
      } else {
        await page.keyboard.press(key);
      }
      break;
    }

    case 'scroll': {
      if (selector) {
        const loc = resolveLocator(page, selector);
        await loc.scrollIntoViewIfNeeded();
      } else {
        const amt = amount || 300;
        const deltaX = direction === 'left' ? -amt : direction === 'right' ? amt : 0;
        const deltaY = direction === 'up' ? -amt : direction === 'down' ? amt : 0;
        await page.mouse.wheel(deltaX, deltaY);
      }
      break;
    }

    case 'wait': {
      const timeout = waitTimeout || 5000;
      if (waitFor === 'networkidle') {
        await page.waitForLoadState('networkidle', { timeout });
      } else if (waitFor === 'url') {
        await page.waitForURL(value, { timeout });
      } else if (waitFor === 'selector') {
        await page.waitForSelector(value, { timeout });
      } else if (waitFor === 'timeout') {
        await page.waitForTimeout(timeout);
      } else if (waitFor) {
        // treat as a CSS selector
        await page.waitForSelector(waitFor, { timeout });
      } else {
        await page.waitForTimeout(timeout);
      }
      break;
    }

    case 'select': {
      const loc = resolveLocator(page, selector);
      await loc.selectOption(value);
      break;
    }

    case 'hover': {
      const loc = resolveLocator(page, selector);
      await loc.hover();
      break;
    }

    case 'screenshot':
      // no-op — screenshot always captured after every action
      break;

    default:
      throw new Error(`Unknown action type: "${type}"`);
  }
}

// ── Next action hint generator ────────────────────────────────────────────────
function generateHint(page, action, prevUrl) {
  const currentUrl = page.url();
  if (action?.type === 'navigate') return `Navigated to ${currentUrl}. Check screenshot and decide next action.`;
  if (currentUrl !== prevUrl) return `Page navigated to ${currentUrl} — verify expected destination, then continue.`;
  if (action?.type === 'click') return `Clicked "${action.selector}". Check if state changed, modal opened, or navigation occurred.`;
  if (action?.type === 'fill' || action?.type === 'type') return `Filled "${action.selector}". Verify value is set, then proceed to next field or submit.`;
  if (action?.type === 'wait') return `Wait complete. Check if expected element or state is now present.`;
  return `Action complete. Review screenshot and decide next action.`;
}

// ── Step mode ─────────────────────────────────────────────────────────────────
async function runStepMode() {
  const slug = sessionDir
    ? null   // session dir already set by caller
    : `${makeTaskSlug(task)}-${makeTimestamp()}`;

  const isRemoteUrl = url && !url.includes('localhost') && !url.includes('127.0.0.1');
  const env = await validateEnv({
    cwd,
    outputDirArg: outputDirArg || sessionDir || null,
    slug: slug ?? 'session',
    skipDevServers: isRemoteUrl || stepNum > 1,   // skip on subsequent steps (already running)
  });

  if (env.warning) console.error(`[step ${stepNum}] WARNING: ${env.warning}`);
  console.error(`[step ${stepNum}] env: projectRoot=${env.projectRoot ?? 'none'}, outputDir=${env.outputDir}`);
  if (env.devServers.length) {
    console.error(`[step ${stepNum}] dev servers: ${env.devServers.map(s => s.url).join(', ')}`);
  }

  const outputDir = resolve(env.outputDir);
  ensureGitignore(env.projectRoot || cwd);
  mkdirSync(outputDir, { recursive: true });

  const sessionStatePath = join(outputDir, 'session-state.json');
  const pad = String(stepNum).padStart(3, '0');
  const screenshotPath = join(outputDir, `step-${pad}-screenshot.png`);
  const resultPath = join(outputDir, `step-${pad}-result.json`);

  let browser;
  const result = { ok: false, step: stepNum, outputDir, env };

  try {
    browser = await chromium.launch({ headless });
    const contextOptions = { viewport: { width: vpWidth, height: vpHeight } };
    if (existsSync(sessionStatePath)) {
      contextOptions.storageState = sessionStatePath;
      console.error(`[step ${stepNum}] Restoring session from ${sessionStatePath}`);
    }
    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();

    page.on('console', msg => {
      if (msg.type() === 'error') console.error(`[browser error] ${msg.text()}`);
    });
    page.on('pageerror', err => console.error(`[browser pageerror] ${err.message}`));

    const prevUrl = page.url();

    // Step 1 always navigates; subsequent steps run the supplied action
    if (stepNum === 1 || (!actionJson && url)) {
      console.error(`[step ${stepNum}] Navigating to ${url}...`);
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    } else if (actionJson) {
      const action = JSON.parse(actionJson);
      console.error(`[step ${stepNum}] Executing action: ${JSON.stringify(action)}`);
      try {
        await executeAction(page, action);
        result.actionExecuted = action;
      } catch (actionErr) {
        console.error(`[step ${stepNum}] Action failed: ${actionErr.message}`);
        result.ok = false;
        result.error = actionErr.message;
        result.failedAction = action;

        // Auto-escalate: capture scoped a11y + element HTML
        const a11yResult = await captureA11y(page, action.selector);
        result.a11y = a11yResult.tree;
        result.a11yScoped = a11yResult.scoped;
        if (action.selector) {
          result.elementHtml = await captureElementHtml(page, action.selector);
        }
        result.nextActionHint = `Action failed on "${action.selector}". Check a11y tree for correct role/name, then retry with adjusted selector.`;

        await page.screenshot({ path: screenshotPath, fullPage: true });
        result.screenshot = screenshotPath;
        result.url = page.url();
        result.title = await page.title();

        await context.storageState({ path: sessionStatePath });
        writeFileSync(resultPath, JSON.stringify(result, null, 2));
        console.log(JSON.stringify(result, null, 2));
        return;
      }
    }

    // Wait for any animations to settle
    await page.waitForTimeout(300);

    await page.screenshot({ path: screenshotPath, fullPage: true });
    await context.storageState({ path: sessionStatePath });

    result.ok = true;
    result.screenshot = screenshotPath;
    result.url = page.url();
    result.title = await page.title();
    result.nextActionHint = generateHint(page, actionJson ? JSON.parse(actionJson) : null, prevUrl);
    result.sessionState = sessionStatePath;

  } catch (err) {
    result.ok = false;
    result.error = err.message;
    console.error(`[step ${stepNum}] Fatal error: ${err.message}`);
  } finally {
    if (browser) await browser.close();
  }

  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

// ── Plan mode ─────────────────────────────────────────────────────────────────
async function runPlanMode() {
  const plan = JSON.parse(planJson);
  const slug = `${makeTaskSlug(task)}-${makeTimestamp()}`;
  const isRemoteUrl = url && !url.includes('localhost') && !url.includes('127.0.0.1');
  const env = await validateEnv({ cwd, outputDirArg, slug, skipDevServers: isRemoteUrl });

  if (env.warning) console.error(`[plan] WARNING: ${env.warning}`);
  console.error(`[plan] env: projectRoot=${env.projectRoot ?? 'none'}, outputDir=${env.outputDir}`);
  if (env.devServers.length) {
    console.error(`[plan] dev servers: ${env.devServers.map(s => s.url).join(', ')}`);
  }

  const outputDir = resolve(env.outputDir);
  ensureGitignore(env.projectRoot || cwd);
  mkdirSync(outputDir, { recursive: true });

  const steps = [];
  let browser;
  const summary = { ok: false, task, url, outputDir, env, steps, totalSteps: 0, completedSteps: 0 };

  try {
    browser = await chromium.launch({ headless });
    const context = await browser.newContext({ viewport: { width: vpWidth, height: vpHeight } });
    const page = await context.newPage();

    page.on('console', msg => {
      if (msg.type() === 'error') console.error(`[browser error] ${msg.text()}`);
    });
    page.on('pageerror', err => console.error(`[browser pageerror] ${err.message}`));

    // Navigate first
    if (url) {
      console.error(`[plan] Navigating to ${url}...`);
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    }

    const allActions = plan.slice(0, maxSteps);
    summary.totalSteps = allActions.length;

    for (let i = 0; i < allActions.length; i++) {
      const action = allActions[i];
      const stepN = i + 1;
      const pad = String(stepN).padStart(3, '0');
      const screenshotPath = join(outputDir, `step-${pad}-screenshot.png`);
      const stepResult = { step: stepN, action, ok: false };

      console.error(`[plan step ${stepN}/${allActions.length}] ${action.type} ${action.selector || action.url || ''}`);

      try {
        await executeAction(page, action);
        await page.waitForTimeout(200);

        await page.screenshot({ path: screenshotPath, fullPage: true });
        stepResult.ok = true;
        stepResult.screenshot = screenshotPath;
        stepResult.url = page.url();
        stepResult.title = await page.title();
        summary.completedSteps++;

      } catch (actionErr) {
        console.error(`[plan step ${stepN}] Failed: ${actionErr.message}`);
        stepResult.ok = false;
        stepResult.error = actionErr.message;

        // Auto-escalate on failure
        try { await page.screenshot({ path: screenshotPath, fullPage: true }); } catch {}
        stepResult.screenshot = screenshotPath;
        stepResult.url = page.url();
        stepResult.title = await page.title();

        const a11yResult = await captureA11y(page, action.selector);
        stepResult.a11y = a11yResult.tree;
        stepResult.a11yScoped = a11yResult.scoped;
        if (action.selector) {
          stepResult.elementHtml = await captureElementHtml(page, action.selector);
        }
        stepResult.nextActionHint = `Plan stopped at step ${stepN}. Action "${action.type}" failed on "${action.selector}". Check a11y tree for correct selector.`;

        steps.push(stepResult);
        summary.failedStep = stepN;
        summary.failedAction = action;
        break;
      }

      steps.push(stepResult);
      writeFileSync(join(outputDir, `step-${pad}-result.json`), JSON.stringify(stepResult, null, 2));
    }

    summary.ok = summary.completedSteps === summary.totalSteps;

  } catch (err) {
    summary.ok = false;
    summary.error = err.message;
    console.error(`[plan] Fatal error: ${err.message}`);
  } finally {
    if (browser) await browser.close();
  }

  const summaryPath = join(outputDir, 'summary.json');
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.ok ? 0 : 1);
}

// ── Entry point ───────────────────────────────────────────────────────────────
if (planJson) {
  runPlanMode().catch(err => {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  });
} else {
  if (!url && stepNum === 1) {
    console.error(JSON.stringify({ ok: false, error: '--url is required for step 1' }));
    process.exit(1);
  }
  runStepMode().catch(err => {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  });
}
