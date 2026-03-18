#!/usr/bin/env node
/**
 * screenshot.mjs — Quick one-shot browser screenshot + optional a11y dump
 *
 * Usage:
 *   node screenshot.mjs --url <url> [options]
 *
 * Options:
 *   --url <url>            URL to navigate to (required)
 *   --output-dir <dir>     Output directory (default: <cwd>/browser-captures/shot-<timestamp>/)
 *   --a11y                 Include accessibility tree in output
 *   --selector <str>       Scope a11y snapshot to this element (CSS or role= selector)
 *   --headless             Run headless (default: true)
 *   --headed               Show browser window
 *   --viewport <WxH>       Viewport size, e.g. 1280x720 (default: 1280x720)
 *   --wait <ms>            Extra wait in ms after page load
 *   --no-full-page         Viewport-only screenshot (default: full page)
 *
 * Outputs:
 *   stdout: structured JSON result
 *   files: screenshot.png, a11y.json (if --a11y), result.json
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, existsSync, readFileSync, appendFileSync } from 'fs';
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
if (!url) {
  console.error(JSON.stringify({ ok: false, error: '--url is required' }));
  process.exit(1);
}

const cwd = process.cwd();
const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19).replace('T', '-');
const outputDirArg = get('--output-dir');
const includeA11y = has('--a11y');
const selector = get('--selector');
const headless = !has('--headed');
const viewportStr = get('--viewport', '1280x720');
const [vpWidth, vpHeight] = viewportStr.split('x').map(Number);
const waitMs = parseInt(get('--wait', '0'), 10);
const fullPage = !has('--no-full-page');

// Skip dev server probing when navigating to a non-localhost URL
const isRemoteUrl = url && !url.includes('localhost') && !url.includes('127.0.0.1');

// ── Gitignore injection ───────────────────────────────────────────────────────
function ensureGitignore(dir) {
  const gitDir = join(dir, '.git');
  if (!existsSync(gitDir)) return;
  const gitignorePath = join(dir, '.gitignore');
  const entry = 'browser-captures/';
  try {
    const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
    if (!content.split('\n').some(l => l.trim() === entry)) {
      appendFileSync(gitignorePath, `\n${entry}\n`);
      console.error(`[screenshot] Added ${entry} to .gitignore`);
    }
  } catch (e) {
    console.error(`[screenshot] Could not update .gitignore: ${e.message}`);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  // ── Environment validation ──────────────────────────────────────────────────
  const env = await validateEnv({
    cwd,
    outputDirArg,
    slug: `shot-${timestamp}`,
    skipDevServers: isRemoteUrl,
  });

  if (env.warning) console.error(`[screenshot] WARNING: ${env.warning}`);
  console.error(`[screenshot] env: projectRoot=${env.projectRoot ?? 'none'}, outputDir=${env.outputDir}`);
  if (env.devServers.length) {
    console.error(`[screenshot] dev servers: ${env.devServers.map(s => s.url).join(', ')}`);
  }

  const outputDir = resolve(env.outputDir);
  ensureGitignore(env.projectRoot || cwd);
  mkdirSync(outputDir, { recursive: true });

  const screenshotPath = join(outputDir, 'screenshot.png');
  const a11yPath = join(outputDir, 'a11y.json');
  const resultPath = join(outputDir, 'result.json');

  let browser;
  const result = { ok: false, url, outputDir, env };

  try {
    browser = await chromium.launch({ headless });
    const context = await browser.newContext({
      viewport: { width: vpWidth, height: vpHeight },
    });
    const page = await context.newPage();

    // Capture console errors to stderr for debugging
    page.on('console', msg => {
      if (msg.type() === 'error') console.error(`[browser console error] ${msg.text()}`);
    });
    page.on('pageerror', err => console.error(`[browser page error] ${err.message}`));

    console.error(`[screenshot] Navigating to ${url}...`);
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });

    if (waitMs > 0) {
      await page.waitForTimeout(waitMs);
    }

    const pageTitle = await page.title();
    const pageUrl = page.url();

    console.error(`[screenshot] Taking screenshot...`);
    await page.screenshot({ path: screenshotPath, fullPage });

    result.ok = true;
    result.screenshot = screenshotPath;
    result.url = pageUrl;
    result.title = pageTitle;
    result.outputDir = outputDir;

    if (includeA11y) {
      console.error(`[screenshot] Capturing accessibility tree...`);
      try {
        let a11yText;
        if (selector) {
          try {
            a11yText = await resolveLocator(page, selector).ariaSnapshot({ timeout: 5000 });
          } catch {
            console.error(`[screenshot] Selector "${selector}" not found for a11y scope, using full page`);
            a11yText = await page.locator('body').ariaSnapshot();
          }
        } else {
          a11yText = await page.locator('body').ariaSnapshot();
        }
        result.a11y = a11yText;
        writeFileSync(a11yPath, a11yText);
      } catch (a11yErr) {
        console.error(`[screenshot] a11y capture failed: ${a11yErr.message}`);
        result.a11y = null;
      }
    }

  } catch (err) {
    result.ok = false;
    result.error = err.message;
    console.error(`[screenshot] Error: ${err.message}`);
  } finally {
    if (browser) await browser.close();
  }

  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

// ── Locator resolver (shared with browser_agent.mjs) ─────────────────────────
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

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err.message }));
  process.exit(1);
});
