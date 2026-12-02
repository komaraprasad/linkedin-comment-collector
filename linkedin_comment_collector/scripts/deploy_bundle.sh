#!/bin/sh
# Applies a CommentMiner update bundle to the running container on the EC2 host, then saves it into the image.
# Usage (on the EC2 host):  sudo sh deploy_bundle.sh /tmp/commentminer_update.tgz
# Safe to re-run. Rolls back automatically if the app does not come back healthy.
set -e
BUNDLE="${1:?Usage: sh deploy_bundle.sh <bundle.tgz>}"
APP_DIR=/home/ssm-user/commentminer/linkedin_comment_collector
WORK=/tmp/cm_update
STAMP=$(date +%Y%m%d%H%M%S)

rm -rf "$WORK" && mkdir -p "$WORK"
tar -xzf "$BUNDLE" -C "$WORK"

echo "1/6 Backing up the database..."
if [ -f "$APP_DIR/scripts/backup_db.sh" ]; then (cd "$APP_DIR" && sh scripts/backup_db.sh) || echo "   (backup script failed - continuing, image backup still taken)"; fi

echo "2/6 Saving the current image as commentminer:backup-$STAMP ..."
docker commit commentminer_app "commentminer:backup-$STAMP" >/dev/null

echo "3/6 Copying new code into the container (and the host folder)..."
for f in api_server.py collector_service.py apify_scraper.py company_enrichment.py contact_extraction.py db_manager.py; do
  docker cp "$WORK/$f" "commentminer_app:/app/$f"
  cp "$WORK/$f" "$APP_DIR/$f"
done
docker cp "$WORK/frontend/dist/." commentminer_app:/app/frontend/dist/

echo "4/6 Restarting the app..."
docker restart commentminer_app >/dev/null
ok=0
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1/api/health >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
if [ "$ok" != 1 ] || ! curl -fsS http://127.0.0.1/api/runs >/dev/null 2>&1; then
  echo "!! App did not come back healthy. Rolling back to commentminer:backup-$STAMP"
  docker logs --tail 40 commentminer_app || true
  docker tag "commentminer:backup-$STAMP" commentminer:latest
  docker rm -f commentminer_app >/dev/null
  (cd "$APP_DIR" && docker-compose -f docker-compose.prod.yml up -d commentminer)
  exit 1
fi

echo "5/6 Saving the update into commentminer:latest ..."
docker commit commentminer_app commentminer:latest >/dev/null

echo "6/6 Check:"
docker exec commentminer_app grep -c "def _run_streaming" apify_scraper.py
curl -fsS http://127.0.0.1/api/health && echo
echo "DEPLOY OK (rollback image: commentminer:backup-$STAMP)"
