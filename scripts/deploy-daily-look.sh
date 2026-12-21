#!/usr/bin/env bash
# Deploys daily-look-admin to Supabase (L'Écrin Virtuel project).
# Prerequisites: authenticated Supabase CLI; DAILY_LOOK_ADMIN_SECRET already created
# by the owner in Dashboard → Edge Functions → Secrets.
set -euo pipefail

PROJECT_REF="vffafgzlsmfecqejoytw"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

cd "$ROOT"

if ! command -v supabase >/dev/null 2>&1; then
  echo "supabase CLI not found. Install: brew install supabase/tap/supabase"
  exit 1
fi

if [[ -z "${SUPABASE_ACCESS_TOKEN:-}" ]] && ! supabase projects list >/dev/null 2>&1; then
  echo "Not authenticated. Run once (interactive):"
  echo "   supabase login"
  exit 1
fi

echo "-> Deploying daily-look-admin to $PROJECT_REF ..."
supabase functions deploy daily-look-admin --no-verify-jwt --project-ref "$PROJECT_REF"

URL="https://${PROJECT_REF}.supabase.co/functions/v1/daily-look-admin"
echo ""
echo "-> Auth check: missing secret and wrong secret must return the same 401 body."
BODY_MISSING=$(curl -s -w " HTTP %{http_code}" -X POST "$URL" -H "Content-Type: application/json" \
  -d '{"action":"list_drafts"}')
BODY_WRONG=$(curl -s -w " HTTP %{http_code}" -X POST "$URL" -H "Content-Type: application/json" \
  -H "x-admin-secret: not-the-secret" -d '{"action":"list_drafts"}')
echo "   no header:    $BODY_MISSING"
echo "   wrong secret: $BODY_WRONG"
if [[ "$BODY_MISSING" != "$BODY_WRONG" || "$BODY_MISSING" != *"HTTP 401" ]]; then
  echo "Expected identical 401 responses."
  exit 1
fi

echo ""
echo "Model secrets (Dashboard → Edge Functions → Secrets). A look is refused with 503 not_configured,"
echo "before any provider call, when the model or price it needs is missing:"
echo "  looks without reference image: DAILY_LOOK_MODEL_TEXT, DAILY_LOOK_UNIT_COST_USD"
echo "  looks with reference images:   DAILY_LOOK_MODEL_EDIT, DAILY_LOOK_UNIT_COST_EDIT_USD"
echo "Done."
