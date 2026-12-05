// Compare the committed live-UI snapshot with what id.cumuluscloud.app serves right now.
// Read-only: prints per-path verdicts, writes nothing.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const app = new URL("../apps/spectre/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("live-ui.manifest.json", app), "utf8"));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const ORIGIN = "https://id.cumuluscloud.app";

const rows = [];
for (const row of manifest.files) {
  const r = await fetch(ORIGIN + row.urlPath, { redirect: "manual" });
  const body = Buffer.from(await r.arrayBuffer());
  const live = sha(body);
  const repo = sha(readFileSync(new URL("live-ui" + row.path, app)));
  rows.push({ path: row.path, status: r.status, liveMatchesManifest: live === row.sha256, liveMatchesRepo: live === repo, manifest: row.sha256, live });
}
for (const row of manifest.added) {
  const r = await fetch(ORIGIN + row.path, { redirect: "manual" });
  const body = Buffer.from(await r.arrayBuffer());
  rows.push({ path: `${row.path} (added)`, status: r.status, liveMatchesManifest: sha(body) === row.sha256, liveMatchesRepo: sha(body) === sha(readFileSync(new URL("../../" + row.source, app))), manifest: row.sha256, live: sha(body) });
}
const bad = rows.filter((r) => r.status !== 200 || !r.liveMatchesManifest);
console.log(`files=${rows.length} drift=${bad.length}`);
for (const r of bad) console.log(`${r.path} status=${r.status} liveEqualsManifest=${r.liveMatchesManifest} liveEqualsRepo=${r.liveMatchesRepo}\n   manifest=${r.manifest}\n   live    =${r.live}`);
