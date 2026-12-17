#!/usr/bin/env bash
# Deploy this branch's site and API together. The shared services stay in place.
set -euo pipefail
cd "$(dirname "$0")/.."
export VITE_API_URL=""
npm run build -w apps/web
out=apps/web/dist
node_modules/.bin/esbuild apps/api/src/vercel.ts --bundle --platform=node --format=esm --target=node20 \
  --outfile="$out/api/index.mjs" --external:bufferutil --external:utf-8-validate \
  --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"

cat > "$out/vercel.json" <<'JSON'
{
  "regions": ["iad1"],
  "functions": { "api/index.mjs": { "maxDuration": 30 } },
  "rewrites": [
    { "source": "/chat/:path*", "destination": "/api" },
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
JSON
# Pass only the required runtime names to Vercel. Never copy .env into the upload.
keys=(SUPABASE_URL SUPABASE_SECRET_KEY GEMINI_API_KEY GEMINI_MODEL GEMINI_FALLBACK_MODEL
  DIFY_API_BASE DIFY_DATASET_API_KEY DIFY_PUBLIC_DATASET_ID DIFY_INTERNAL_DATASET_ID
  DIFY_ADMIN_FAQ_DOCUMENT_ID CHATWOOT_BASE_URL CHATWOOT_WEBSITE_TOKEN CHATWOOT_ACCOUNT_ID SITE_URL ADMIN_URL)
args=()
for key in "${keys[@]}"; do args+=(--env "$key"); done
vercel link --yes --project sleep-pets-chop-trees --cwd "$out"
node --env-file=.env.local "$(command -v vercel)" deploy --target preview --yes --cwd "$out" \
  --meta "sourceCommit=$(git rev-parse HEAD)" "${args[@]}"
