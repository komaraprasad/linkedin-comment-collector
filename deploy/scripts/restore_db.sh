#!/bin/sh
# Restores a backup made by backup_db.sh. WARNING: replaces all current data.
# Usage (from the project root): sh deploy/scripts/restore_db.sh backups/commentminer_YYYY-MM-DD_HHMM.sql.gz
set -e
[ -f "$1" ] || { echo "Usage: $0 <backup.sql.gz>"; exit 1; }
docker exec commentminer_db psql -U commentminer -d commentminer -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
gunzip -c "$1" | docker exec -i commentminer_db psql -U commentminer -d commentminer
docker restart commentminer_app
echo "Restored from $1"
