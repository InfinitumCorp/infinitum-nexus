// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALICE, BOB, kit, TENANT } from "./testkit.test-util.ts";

type K = ReturnType<typeof kit>;
const sub = (k: K, cid: string) => k.platform.pseudonymizer.subject(TENANT, cid);
const track = async (k: K, event_type: string, subject_cid: string, payload: Record<string, unknown>, object_id = "file_1") => {
  k.collector.track({ event_type, tenant_id: TENANT, subject_cid, object_id, purpose: "service_operation", payload });
  await k.collector.flush();
};
const upload = (k: K, who: string, size: number) => track(k, "file.uploaded", who, { size_bytes: size, media_type: "text/plain" });

test("only the owner can overwrite, share or delete a file", async () => {
  const k = kit();
  await upload(k, ALICE, 5);
  await upload(k, BOB, 999); // not the owner: ignored
  await track(k, "file.shared", BOB, { grantee_cid: BOB, role: "viewer" });
  await track(k, "file.deleted", BOB, {});
  const f = k.platform.ontology.raw("File", "file_1", TENANT);
  assert.ok(f);
  assert.equal(f.owner, sub(k, ALICE));
  assert.equal(f.properties.size_bytes, 5);
  assert.deepEqual(f.readers, []);
});

test("share and unshare maintain readers; the owner always stays a reader", async () => {
  const k = kit();
  await upload(k, ALICE, 5);
  await track(k, "file.shared", ALICE, { grantee_cid: BOB, role: "viewer" });
  assert.deepEqual(new Set(k.platform.ontology.raw("File", "file_1", TENANT)!.readers), new Set([sub(k, ALICE), sub(k, BOB)]));
  await track(k, "file.unshared", ALICE, { grantee_cid: BOB });
  assert.deepEqual(k.platform.ontology.raw("File", "file_1", TENANT)!.readers, [sub(k, ALICE)]);
});

test("replay is idempotent and the owner's delete removes the file everywhere", async () => {
  const k = kit();
  await upload(k, ALICE, 5);
  const before = (await k.platform.lakehouse.normalized.scan()).length;
  const s = await k.platform.pipeline.replay();
  assert.equal(s.normalized, 0);
  assert.equal(s.skipped, 1);
  assert.equal((await k.platform.lakehouse.normalized.scan()).length, before);
  await track(k, "file.deleted", ALICE, {});
  assert.equal(k.platform.ontology.raw("File", "file_1", TENANT), undefined);
  assert.equal((await k.platform.lakehouse.curatedFiles.scan()).length, 0);
});
