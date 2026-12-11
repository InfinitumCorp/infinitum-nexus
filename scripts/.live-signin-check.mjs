// Confirm what the live host serves for /signin.js right now, several times over.
import { createHash } from "node:crypto";

for (let i = 0; i < 3; i++) {
  const r = await fetch("https://id.cumuluscloud.app/signin.js", { redirect: "manual" });
  const body = Buffer.from(await r.arrayBuffer());
  console.log(i, "status", r.status, "bytes", body.length, "sha", createHash("sha256").update(body).digest("hex").slice(0, 12), "rf", r.headers.get("x-spctr-version") ?? "-");
  await new Promise((r2) => setTimeout(r2, 600));
}
