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

Each client address may call it 60 times a minute, then gets `429` with `retry-after`. `ARCHITECT_RATE_LIMIT` changes the number; `0` turns it off. The count is held in memory per process, and `X-Forwarded-For` is ignored, so behind a reverse proxy all callers share one limit.

## Outbound requests
The `http` instrument reaches public http(s) addresses only (no loopback, private, link-local or metadata ranges), does not follow redirects, and reads at most 8 KiB within 15 seconds. The `spectre` instrument stays on the `SPECTRE_URL` origin. In `rehearsal`, both send only `GET` and `HEAD`.
