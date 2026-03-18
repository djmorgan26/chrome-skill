#!/usr/bin/env bash
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "playwright-browser setup — skill dir: $SKILL_DIR"

# ── 1. Check if playwright is already resolvable ──────────────────────────────
if node -e "require('playwright')" 2>/dev/null; then
  echo "✓ Playwright found in existing Node resolution path"
  PLAYWRIGHT_CMD="npx playwright"
elif node -e "require('$SKILL_DIR/node_modules/playwright')" 2>/dev/null; then
  echo "✓ Playwright found in skill-local node_modules"
  PLAYWRIGHT_CMD="$SKILL_DIR/node_modules/.bin/playwright"
else
  echo "→ Playwright not found — installing locally at skill root..."
  cd "$SKILL_DIR"

  # Create package.json if it doesn't exist
  if [ ! -f "$SKILL_DIR/package.json" ]; then
    cat > "$SKILL_DIR/package.json" <<'EOF'
{
  "name": "playwright-browser-skill",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "description": "Local Playwright installation for playwright-browser skill",
  "dependencies": {
    "playwright": "latest"
  }
}
EOF
    echo "✓ Created package.json"
  fi

  npm install --prefer-offline 2>&1 | tail -5
  PLAYWRIGHT_CMD="$SKILL_DIR/node_modules/.bin/playwright"
  echo "✓ Playwright installed locally"
fi

# ── 2. Ensure Chromium binary is present ─────────────────────────────────────
echo "→ Checking Chromium browser binary..."
if $PLAYWRIGHT_CMD install chromium --dry-run 2>&1 | grep -q "already installed\|up to date\|is installed" 2>/dev/null; then
  echo "✓ Chromium already installed"
else
  echo "→ Installing Chromium..."
  $PLAYWRIGHT_CMD install chromium
  echo "✓ Chromium installed"
fi

# ── 3. Verify everything works ────────────────────────────────────────────────
PLAYWRIGHT_VERSION=$(node -e "
try {
  const p = require('playwright');
  console.log(require('playwright/package.json').version);
} catch {
  try {
    console.log(require('$SKILL_DIR/node_modules/playwright/package.json').version);
  } catch(e) {
    console.log('unknown');
  }
}" 2>/dev/null || echo "unknown")

echo ""
echo "✓ Setup complete!"
echo "  Playwright version : $PLAYWRIGHT_VERSION"
echo "  Scripts ready      :"
echo "    node $SKILL_DIR/scripts/screenshot.mjs --url https://example.com"
echo "    node $SKILL_DIR/scripts/browser_agent.mjs --url https://example.com --task 'verify page'"
