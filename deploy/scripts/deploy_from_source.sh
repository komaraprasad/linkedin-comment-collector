#!/bin/sh
# Builds the dashboard on the EC2 host (inside a temporary node container) from the updated App.jsx,
# then runs deploy_bundle.sh with the result. Usage:  sudo sh deploy_from_source.sh /tmp/cm_src.tgz
# Create the bundle from the project root with:  git archive --format=tgz -o cm_src.tgz HEAD
# The server folder and the container keep all Python files in one flat folder (no backend/).
set -e
SRC_BUNDLE="${1:?Usage: sh deploy_from_source.sh <source bundle .tgz>}"
APP_DIR=/home/ssm-user/commentminer/linkedin_comment_collector
SRC=/tmp/cm_src
FE=/tmp/cm_fe

rm -rf "$SRC" "$FE" && mkdir -p "$SRC"
tar -xzf "$SRC_BUNDLE" -C "$SRC"

echo "Building the dashboard (takes about 1-2 minutes)..."
mkdir -p "$FE"
cp "$APP_DIR/frontend/package.json" "$APP_DIR/frontend/package-lock.json" "$APP_DIR/frontend/index.html" "$APP_DIR/frontend/vite.config.js" "$FE/"
cp -r "$APP_DIR/frontend/src" "$APP_DIR/frontend/public" "$FE/" 2>/dev/null || cp -r "$APP_DIR/frontend/src" "$FE/"
cp "$SRC/frontend/src/App.jsx" "$FE/src/App.jsx"
docker run --rm -v "$FE":/build -w /build node:20-slim sh -c "npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm run build"
[ -f "$FE/dist/index.html" ] || { echo "!! Dashboard build failed - nothing was changed on the live app."; exit 1; }

mkdir -p "$SRC/frontend"
rm -rf "$SRC/frontend/dist" && cp -r "$FE/dist" "$SRC/frontend/dist"
( cp "$SRC"/backend/*.py "$SRC/" && cd "$SRC" && tar -czf /tmp/cm_built.tgz api_server.py collector_service.py apify_scraper.py company_enrichment.py contact_extraction.py db_manager.py frontend/dist )
cp "$SRC/frontend/src/App.jsx" "$APP_DIR/frontend/src/App.jsx"
sh "$SRC/deploy/scripts/deploy_bundle.sh" /tmp/cm_built.tgz
