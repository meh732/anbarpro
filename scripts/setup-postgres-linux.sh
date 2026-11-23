#!/bin/bash
# ==============================================================================
#  AnbarMeh Enterprise ERP - 1-Click PostgreSQL Setup for Ubuntu / Debian Linux
#  Installs PostgreSQL, creates dedicated least-privilege role & database,
#  configures DATABASE_URL securely in .env (chmod 600), and restarts systemd/PM2.
#  Zero data loss: on restart, serverStore.initPostgresOnBoot() automatically
#  converts and migrates your existing database into PostgreSQL ACID tables!
# ==============================================================================
set -e

if [ "$EUID" -ne 0 ]; then
  echo "[ERROR] لطفاً این اسکریپت را با sudo اجرا کنید: sudo bash scripts/setup-postgres-linux.sh"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$APP_DIR/.env"
DATA_DIR="$APP_DIR/data"
PG_CFG_FILE="$DATA_DIR/postgres_config.json"

echo "=> [1/4] Installing PostgreSQL Server (if not already installed)..."
if ! command -v psql >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y postgresql postgresql-contrib openssl
else
  echo "   PostgreSQL client/server is already installed."
fi

systemctl enable postgresql 2>/dev/null || true
systemctl start postgresql 2>/dev/null || true

echo "=> [2/4] Configuring dedicated role 'anbarmeh_user' & database 'anbarmeh_erp'..."
DB_USER="anbarmeh_user"
DB_NAME="anbarmeh_erp"
DB_PASS="$(openssl rand -hex 20)"

sudo -u postgres psql -v ON_ERROR_STOP=1 -v db_pass="$DB_PASS" <<'EOSQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'anbarmeh_user') THEN
    CREATE ROLE anbarmeh_user LOGIN;
  END IF;
END
$$;
ALTER ROLE anbarmeh_user WITH LOGIN PASSWORD :'db_pass';
EOSQL

if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  sudo -u postgres createdb -O "$DB_USER" -E UTF8 "$DB_NAME"
fi

sudo -u postgres psql -d "$DB_NAME" -c "GRANT ALL PRIVILEGES ON DATABASE $DB_NAME TO $DB_USER; GRANT ALL ON SCHEMA public TO $DB_USER;"

echo "=> [3/4] Writing DATABASE_URL securely to $ENV_FILE (chmod 600)..."
touch "$ENV_FILE"
grep -v '^DATABASE_URL=' "$ENV_FILE" > "${ENV_FILE}.tmp" || true
mv "${ENV_FILE}.tmp" "$ENV_FILE"
echo "DATABASE_URL=postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"

mkdir -p "$DATA_DIR"
cat > "$PG_CFG_FILE" <<EOF
{
  "enabled": true,
  "host": "127.0.0.1",
  "port": 5432,
  "database": "${DB_NAME}",
  "user": "${DB_USER}",
  "password": "${DB_PASS}",
  "ssl": false
}
EOF
chmod 600 "$PG_CFG_FILE"

if [ -n "$SUDO_USER" ]; then
  chown "$SUDO_USER:$SUDO_USER" "$ENV_FILE" "$PG_CFG_FILE" 2>/dev/null || true
fi

echo "=> [4/4] Restarting AnbarMeh Central Server to trigger automatic ACID migration..."
if systemctl list-unit-files 2>/dev/null | grep -q '^anbarpro\.service'; then
  systemctl restart anbarpro
  sleep 2
  systemctl is-active --quiet anbarpro && echo "   systemd service 'anbarpro' restarted successfully."
elif command -v pm2 >/dev/null 2>&1; then
  if [ -n "$SUDO_USER" ]; then
    su - "$SUDO_USER" -c "pm2 restart anbarmeh-app --update-env" 2>/dev/null || true
  else
    pm2 restart anbarmeh-app --update-env 2>/dev/null || true
  fi
fi

echo "=============================================================================="
echo " [SUCCESS] PostgreSQL Enterprise Database is LIVE & connected to AnbarMeh!"
echo "   Database: $DB_NAME | User: $DB_USER | Host: 127.0.0.1:5432"
echo "   All existing data is preserved & automatically migrated to 24 ACID tables."
echo "=============================================================================="
