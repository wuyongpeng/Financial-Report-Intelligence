#!/usr/bin/env bash
# Import Eva schema into the independent database financial_report only.
# Never targets other databases. Does not drop volumes or other schemas.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${DATABASE_URL:?Set DATABASE_URL to postgresql://finance_app:...@host:5432/financial_report}"

db_name="$(node -e 'const u=new URL(process.env.DATABASE_URL); if(u.pathname.replace(/^\//,"")!=="financial_report"){console.error("DATABASE_URL must use database financial_report"); process.exit(1)} console.log(u.pathname.slice(1))')"
if [[ "$db_name" != "financial_report" ]]; then
  echo "Refusing import: database must be financial_report" >&2
  exit 1
fi

echo "Importing db/init.sql into financial_report via DATABASE_URL …"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$ROOT/db/init.sql"
echo "Done. App schema ensureBackendSchema() will add later ALTER TABLE IF NOT EXISTS columns on boot."
