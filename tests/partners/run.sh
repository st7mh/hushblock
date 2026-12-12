#!/usr/bin/env bash
# Local test environment for partner promo codes:
# a throwaway Postgres 16 cluster with Supabase's API roles, the migration applied twice
# (to prove it can be re-run), then the end-to-end tests in Deno.
#
#   tests/partners/run.sh            (needs postgresql-16 and deno on PATH or DENO=...)
set -euo pipefail
cd "$(dirname "$0")/../.."

PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
DENO="${DENO:-deno}"
PORT="${PORT:-54331}"
DIR="$(mktemp -d)"
RUNAS=()
if [ "$(id -u)" = "0" ]; then chown postgres "$DIR"; RUNAS=(su postgres -c); fi
run() { if [ ${#RUNAS[@]} -gt 0 ]; then "${RUNAS[@]}" "$*"; else bash -c "$*"; fi; }

cleanup() { run "$PGBIN/pg_ctl -D $DIR/data -m fast stop" >/dev/null 2>&1 || true; rm -rf "$DIR"; }
trap cleanup EXIT

run "$PGBIN/initdb -D $DIR/data -A trust -U postgres" >/dev/null
run "$PGBIN/pg_ctl -D $DIR/data -o '-p $PORT -k $DIR -c listen_addresses=127.0.0.1' -l $DIR/log -w start" >/dev/null

PSQL=(psql -h 127.0.0.1 -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -c "create role anon nologin; create role authenticated nologin; create role service_role nologin;"
# Stand-in for Supabase Vault (same functions and view names; no encryption locally).
"${PSQL[@]}" <<'SQL'
create schema vault;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text not null, description text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret, description from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null)
  returns uuid language sql as $$ insert into vault.secrets (name, secret, description) values (new_name, new_secret, new_description) returning id $$;
create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default '', new_key_id uuid default null)
  returns void language sql as $$ update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name) where id = secret_id $$;
SQL
for i in 1 2; do
  cat supabase/migrations/20261211220000_partner_promo_codes.sql supabase/migrations/20261212100000_partners_search_path.sql \
    | "${PSQL[@]}" -1 -f - >/dev/null 2>"$DIR/migrate.err" \
    || { cat "$DIR/migrate.err"; exit 1; }
  echo "migration applied (run $i)"
done

PARTNERS_TEST_DB_URL="postgres://postgres@127.0.0.1:$PORT/postgres" \
  "$DENO" test --allow-net --allow-env --allow-read --allow-write=tests/partners tests/partners/e2e_test.ts
