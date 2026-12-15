#!/bin/sh
# Dumps the production Postgres database to ./backups and keeps the newest 14 dumps.
# Usage (on the EC2 host, from the project root):  sh deploy/scripts/backup_db.sh
set -e
cd "$(dirname "$0")/../.."
mkdir -p backups
FILE="backups/commentminer_$(date +%Y-%m-%d_%H%M).sql.gz"
docker exec commentminer_db pg_dump -U commentminer commentminer | gzip > "$FILE"
echo "Backup written: $FILE"
ls -1t backups/commentminer_*.sql.gz | tail -n +15 | xargs -r rm --
