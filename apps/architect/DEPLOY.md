# Architect Deploy

1. `pnpm --filter @infinitum/architect typecheck`
2. `pnpm --filter @infinitum/architect start` (or use Dockerfile / vercel.json)
3. Health endpoint available if wired.

See root DEPLOY.md for full checklist.

## Social sign-in
Available to every product via `socialFromEnv()` from `@infinitum/cid`. Set the standard GOOGLE_*/GITHUB_*/CHATGPT_* env vars.

## API limits
`POST /api/perform` needs `content-type: application/json`, a body of at most 64 KiB and a non-empty `intent` of at most 16000 characters. The endpoint has no sign-in; use `apps/cndctr` where callers must be authenticated.

`ARCHITECT_ALLOWED_AUTONOMY` (comma separated: `rehearsal`, `accompaniment`, `autopilot`) caps what any request may run. Unset allows all three.
