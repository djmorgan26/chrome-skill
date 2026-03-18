/**
 * env.mjs — Environment validation for playwright-browser scripts
 *
 * Detects:
 *   - Project root (walks up from cwd looking for .git / package.json)
 *   - Framework (Next.js, Vite, Astro, etc.)
 *   - Running dev servers (probes common ports)
 *   - Output directory (project root → browser-captures/, or /tmp fallback)
 *   - Playwright availability
 *
 * Always call validateEnv() at startup and include result.env in all JSON output.
 */

import { existsSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { createRequire } from 'module';
import { get as httpGet } from 'http';

// ── Project root detection ────────────────────────────────────────────────────

/**
 * Walk up from startDir until we find a .git directory or package.json.
 * Returns the directory containing that marker, or null if we hit the fs root.
 */
export function findProjectRoot(startDir) {
  let dir = startDir;
  const MAX_DEPTH = 8;
  for (let i = 0; i < MAX_DEPTH; i++) {
    if (existsSync(join(dir, '.git'))) return { root: dir, marker: '.git' };
    if (existsSync(join(dir, 'package.json'))) return { root: dir, marker: 'package.json' };
    const parent = dirname(dir);
    if (parent === dir) break; // filesystem root
    dir = parent;
  }
  return null;
}

/**
 * Detect the frontend framework from package.json dependencies.
 */
export function detectFramework(projectRoot) {
  const pkgPath = join(projectRoot, 'package.json');
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps['next']) return { name: 'Next.js', version: deps['next'], defaultPort: 3000 };
    if (deps['vite']) return { name: 'Vite', version: deps['vite'], defaultPort: 5173 };
    if (deps['astro']) return { name: 'Astro', version: deps['astro'], defaultPort: 4321 };
    if (deps['nuxt']) return { name: 'Nuxt', version: deps['nuxt'], defaultPort: 3000 };
    if (deps['@sveltejs/kit']) return { name: 'SvelteKit', version: deps['@sveltejs/kit'], defaultPort: 5173 };
    if (deps['remix']) return { name: 'Remix', version: deps['remix'], defaultPort: 3000 };
    if (deps['gatsby']) return { name: 'Gatsby', version: deps['gatsby'], defaultPort: 8000 };
    if (deps['react']) return { name: 'React (CRA/custom)', version: deps['react'], defaultPort: 3000 };
    return null;
  } catch {
    return null;
  }
}

// ── Dev server detection ──────────────────────────────────────────────────────

const COMMON_PORTS = [3000, 3001, 5173, 4321, 8000, 8080, 8888, 4000];

/**
 * Probe a single HTTP port. Returns { port, url } if something responds, null otherwise.
 * Uses a short 800ms timeout to keep startup fast.
 */
function probePort(port) {
  return new Promise(resolve => {
    const req = httpGet(`http://localhost:${port}/`, { timeout: 800 }, res => {
      resolve({ port, url: `http://localhost:${port}`, statusCode: res.statusCode });
      res.resume();
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/**
 * Probe all common ports in parallel. Returns array of live servers.
 */
export async function detectDevServers(extraPorts = []) {
  const ports = [...new Set([...COMMON_PORTS, ...extraPorts])];
  const results = await Promise.all(ports.map(probePort));
  return results.filter(Boolean);
}

// ── Playwright check ──────────────────────────────────────────────────────────

export function checkPlaywright() {
  try {
    const req = createRequire(import.meta.url);
    const pkg = req('playwright/package.json');
    return { ok: true, version: pkg.version };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ── Output dir resolution ─────────────────────────────────────────────────────

/**
 * Resolve the best output directory:
 *   1. Explicit --output-dir arg (user override)
 *   2. projectRoot/browser-captures/<slug>  (ideal: lands in project)
 *   3. cwd/browser-captures/<slug>          (fallback: maybe inside project)
 *   4. /tmp/browser-captures/<slug>         (last resort: no project root found)
 */
export function resolveOutputDir({ outputDirArg, projectRoot, cwd, slug }) {
  if (outputDirArg) return { dir: outputDirArg, reason: 'explicit --output-dir' };
  const base = projectRoot || cwd;
  const isTemp = !projectRoot;
  const dir = join(base, 'browser-captures', slug);
  const reason = isTemp
    ? 'no project root found — using cwd/browser-captures/'
    : `project root (${base})`;
  return { dir, reason };
}

// ── Main validateEnv() ────────────────────────────────────────────────────────

/**
 * Run all checks and return a structured env object.
 * Always fast: dev server probing is parallelised, max 800ms.
 *
 * @param {object} opts
 * @param {string} opts.cwd           - process.cwd()
 * @param {string|null} opts.outputDirArg  - explicit --output-dir flag value (or null)
 * @param {string} opts.slug          - task slug for output dir naming
 * @param {boolean} [opts.skipDevServers] - skip port probing (for quick --url calls)
 * @returns {Promise<object>} env object to include in result JSON
 */
export async function validateEnv({ cwd, outputDirArg, slug, skipDevServers = false }) {
  const projectRootResult = findProjectRoot(cwd);
  const projectRoot = projectRootResult?.root ?? null;
  const framework = projectRoot ? detectFramework(projectRoot) : null;
  const playwright = checkPlaywright();

  // Probe dev servers unless the caller is hitting a remote URL
  let devServers = [];
  if (!skipDevServers) {
    const extraPorts = framework?.defaultPort ? [framework.defaultPort] : [];
    devServers = await detectDevServers(extraPorts);
  }

  const outputDirResult = resolveOutputDir({ outputDirArg, projectRoot, cwd, slug });

  const env = {
    cwd,
    projectRoot,
    projectRootMarker: projectRootResult?.marker ?? null,
    framework: framework ? `${framework.name} ${framework.version}` : null,
    devServers,                        // [{port, url, statusCode}] — live servers
    outputDir: outputDirResult.dir,
    outputDirReason: outputDirResult.reason,
    playwright: playwright.ok ? `v${playwright.version}` : `ERROR: ${playwright.error}`,
  };

  // Warn when cwd ≠ projectRoot — common when Claude runs from the skill dir
  if (projectRoot && cwd !== projectRoot) {
    env.warning = `cwd (${cwd}) differs from project root (${projectRoot}) — captures will land at project root`;
  }

  return env;
}
