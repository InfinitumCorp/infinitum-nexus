import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataExchange } from "./index.ts";
import { readSnapshot } from "./store.ts";

test("one failed snapshot write does not stop later ones", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "dx-recover-")), "exchange.json");
  const dx = new DataExchange(undefined, undefined, file);

  // A directory where the temp file goes makes the write fail.
  await mkdir(`${file}.tmp`);
  dx.marketplace.registerBroker({ name: "first", contact: "a", verified: true, allowedCategories: [] });
  await assert.rejects(dx.flush());

  await rmdir(`${file}.tmp`);
  dx.marketplace.registerBroker({ name: "second", contact: "b", verified: true, allowedCategories: [] });
  await dx.flush();

  const saved = await readSnapshot(file);
  assert.deepEqual(saved?.brokers.map((b) => b.name), ["first", "second"]);
});
