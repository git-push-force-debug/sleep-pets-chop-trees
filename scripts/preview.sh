#!/usr/bin/env bash
# Preview only the website. Chat uses the existing hosted API and shared data.
set -euo pipefail
cd "$(dirname "$0")/.."
commit=$(git rev-parse HEAD)
export VITE_API_URL=/support-api
npm run build -w apps/web
# Keep chat requests same-origin without changing the live API's CORS settings.
cat > apps/web/dist/vercel.json <<'JSON'
{
  "rewrites": [
    { "source": "/support-api/chat/:path*", "destination": "https://sleep-pets-chop-trees-api.vercel.app/chat/:path*" },
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
JSON
vercel link --yes --project sleep-pets-chop-trees --cwd apps/web/dist
vercel deploy --target preview --yes --cwd apps/web/dist --meta "sourceCommit=$commit"
