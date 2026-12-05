#!/bin/sh
#
# Scheduled PostgreSQL backup loop for the optional `backup` Compose service
# (docker/compose.yaml, profile `backup`; start it with `pnpm docker:backup:up`).
#
# It is bind-mounted into the container and started with `/bin/sh`, so it must
# stay POSIX-shell and busybox compatible: the container runs `postgres:18-alpine`
# (Alpine, busybox userland), which is the only place this project ships a
# PostgreSQL 18 `pg_dump`/`pg_restore`.
#
# One cycle:
#   1. dump to a hidden `.part` file, then verify the archive is readable with
#      `pg_restore --list` and only then rename it into place. A partial or
#      corrupt dump is therefore never visible to retention, the healthcheck or
#      an operator's `backups/` listing.
#   2. prune `custotal-*.dump` files older than BACKUP_RETENTION_DAYS — after a
#      successful dump only, so retention can never be the reason no backup
#      survives.
#   3. sleep BACKUP_INTERVAL_HOURS; a failed cycle retries after
#      BACKUP_RETRY_SECONDS instead, so a database restart does not widen the
#      gap to a whole interval.
#
# Credentials arrive as libpq's PG* variables (docker/compose.yaml), never in
# argv, and nothing here reads or prints PGPASSWORD. The container exposes no
# port and gets `no-new-privileges`, matching the api/web services.
#
# Dumps are written into the host directory bound at /backups (compose:
# BACKUP_HOST_DIR, default ../backups from docker/), deliberately outside the
# Docker volume so `docker compose down -v` cannot delete them. Dumps are still
# on the same host: copying them off-box is the operator's job, documented in
# docs/self-hosting.md#backups.
set -eu

backup_dir=${BACKUP_DIR:-/backups}
retention_days=${BACKUP_RETENTION_DAYS:-30}
interval_hours=${BACKUP_INTERVAL_HOURS:-24}
retry_seconds=${BACKUP_RETRY_SECONDS:-300}

log() {
  echo "[backup] $*"
}

fail() {
  echo "[backup] $*" >&2
  exit 1
}

# Fail fast on a malformed setting instead of crashing later inside arithmetic.
case "$retention_days" in '' | *[!0-9]*) fail "BACKUP_RETENTION_DAYS must be a whole number, got '$retention_days'" ;; esac
case "$interval_hours" in '' | *[!0-9]*) fail "BACKUP_INTERVAL_HOURS must be a whole number, got '$interval_hours'" ;; esac
case "$retry_seconds" in '' | *[!0-9]*) fail "BACKUP_RETRY_SECONDS must be a whole number, got '$retry_seconds'" ;; esac
[ "$retention_days" -ge 1 ] || fail "BACKUP_RETENTION_DAYS must be at least 1"
[ "$interval_hours" -ge 1 ] || fail "BACKUP_INTERVAL_HOURS must be at least 1"
[ "$retry_seconds" -ge 1 ] || fail "BACKUP_RETRY_SECONDS must be at least 1"

# Dumps are customer data: owner-only inside the directory. On Linux the
# container writes as root, so the host copy is mode 600 and is retrieved with
# `docker compose cp` (or read as root) rather than by the operator's account.
umask 077
mkdir -p "$backup_dir"

# A `.part` file survives only a hard kill mid-dump; it can never be renamed in
# (the rename is the commit point) and is never matched by retention, so sweep
# the stale ones once per container start.
find "$backup_dir" -maxdepth 1 -name '.custotal-*.dump.part' -type f -mtime +1 -exec rm -f {} \;

log "target ${PGDATABASE:-?} on ${PGHOST:-?}, every ${interval_hours}h, keeping ${retention_days}d, writing ${backup_dir}"

while :; do
  stamp=$(date -u +%Y-%m-%dT%H-%M-%SZ)
  part="$backup_dir/.custotal-$stamp.dump.part"
  final="$backup_dir/custotal-$stamp.dump"

  # `--format=custom --no-owner` matches the host-side backup path and the
  # restore procedure; `pg_restore --list` reads the archive's table of contents
  # without a database, so it proves the dump is at least structurally readable.
  if pg_dump --format=custom --no-owner --file="$part" && pg_restore --list "$part" >/dev/null 2>&1; then
    mv "$part" "$final"
    log "created $final"
    find "$backup_dir" -maxdepth 1 -name 'custotal-*.dump' -type f -mtime +"$retention_days" -exec rm -f {} \;
    log "retention applied (keeping ${retention_days}d); next run in ${interval_hours}h"
    sleep_seconds=$((interval_hours * 3600))
  else
    rm -f "$part"
    log "FAILED to dump ${PGDATABASE:-?} from ${PGHOST:-?} — retrying in ${retry_seconds}s" >&2
    sleep_seconds=$retry_seconds
  fi

  sleep "$sleep_seconds"
done
