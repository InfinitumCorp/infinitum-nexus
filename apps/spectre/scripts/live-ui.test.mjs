import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { filesFromAssets, workerEntrySource } from "./build-cloudflare.mjs";
import { extractAssetRefs, LIVE_ORIGIN } from "./live-ui.mjs";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(app, "live-ui.manifest.json"), "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

describe("live public UI snapshot", () => {
  it("ignores an example path that appears only in a comment", () => {
    const sample = "/* <script src=\"/assets/cumulus-id.js\"></script> */\nimport x from \"/i18n.js\";";
    const found = extractAssetRefs("/id/button.js", sample, "text/javascript");
    assert.deepEqual(found.refs, ["/i18n.js"]);
    assert.deepEqual(found.dynamic, []);
  });

  it("embeds the captured live bytes and not the repository copy of the home page", () => {
    const files = filesFromAssets(join(app, "live-ui"));
    assert.equal(Object.keys(files).length, manifest.files.length + manifest.added.length);
    // Files the live host doesn't serve yet, embedded from the repository (the account bar).
    for (const row of manifest.added) {
      const body = Buffer.from(files[row.path].body, "base64");
      assert.equal(sha256(body), row.sha256, row.path);
      // The committed (LF) form, as for the home page below: a Windows checkout turns these into CRLF.
      const source = Buffer.from(readFileSync(join(app, "../..", row.source), "utf8").replace(/\r\n/g, "\n"));
      assert.equal(sha256(source), row.sha256, `${row.path} is the repository copy`);
    }
    for (const row of manifest.files) {
      const embedded = files[row.path];
      assert.ok(embedded, row.path);
      const body = Buffer.from(embedded.body, "base64");
      assert.equal(sha256(body), row.sha256, row.path);
      assert.equal(body.length, row.bytes);
    }
    // The committed (LF) form: a Windows checkout with core.autocrlf turns it into CRLF, which
    // happens to be byte-for-byte what the live host serves.
    const repoHome = Buffer.from(readFileSync(join(app, "public/index.html"), "utf8").replace(/\r\n/g, "\n"));
    const liveHome = manifest.files.find((file) => file.path === "/index.html");
    assert.notEqual(sha256(repoHome), liveHome.sha256);
    const source = workerEntrySource(files);
    assert.match(source, /export \{ NexusStore \}/);
    assert.match(source, /id\/bar\.js/, "the account bar is served");
  });

  it("matches a fresh download of every captured public URL", async () => {
    assert.equal(manifest.origin, LIVE_ORIGIN);
    // Restyled in this repo. The live host still serves the previous bytes until the next deploy.
    const redesigned = new Set(["/app.css", "/brand.css", "/embed.css", "/id/button.js", "/id/bar.js"]);
    const previousLive = {
      "/id/bar.js": "6f66396b77bc5c509b40dfa669cb84f9232df0cda2e3698bc5d3e0d3137e93c8",
      // firm-suite.js in the snapshot now shows /CNDCTR/; the live host serves the previous bytes until the next deploy.
      "/firm-suite.js": "285530d1e898852086af9220d46175ffeff0d2eed575302bca66c1be1ce63dd2",
    };
    const pendingDeploy = new Set(["/firm-suite.js"]);
    for (const row of manifest.files) {
      const response = await fetch(LIVE_ORIGIN + row.urlPath, { redirect: "manual" });
      assert.equal(response.status, 200, row.urlPath);
      assert.equal(response.headers.get("location"), null);
      if (redesigned.has(row.urlPath)) continue;
      const body = Buffer.from(await response.arrayBuffer());
      if (pendingDeploy.has(row.urlPath)) {
        // Either already deployed (snapshot bytes) or still the recorded previous live bytes.
        assert.ok(sha256(body) === row.sha256 || sha256(body) === previousLive[row.urlPath], `${row.urlPath} is neither the snapshot nor the previous live bytes`);
        continue;
      }
      assert.equal(sha256(body), row.sha256, row.urlPath);
    }
    for (const row of manifest.excluded) {
      const response = await fetch(LIVE_ORIGIN + row.path, { redirect: "manual" });
      const added = manifest.added.find((a) => a.path === row.path);
      // An added file: the old answer until the next deploy, then exactly the embedded bytes (compared in
      // their committed form, as above: a Windows checkout makes the repository copy CRLF). The answer is
      // the old bytes while the host still serves them; the empty answer is a 404 until the deploy.
      if (added && response.status === 200) {
        const live = Buffer.from(await response.arrayBuffer());
        const liveNorm = sha256(Buffer.from(live.toString("utf8").replace(/\r\n/g, "\n")));
        const liveRaw = sha256(live);
        if (liveNorm !== added.sha256 && row.status !== 200) {
          const prior = previousLive[row.path];
          assert.ok(liveRaw === added.sha256 || liveNorm === prior || liveRaw === prior, `${row.path} is neither the previous live bytes nor the restyle`);
        }
      } else assert.equal(response.status, row.status, row.path);
    }
  });
});
