// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Collector, type Transport } from "./sdk.ts";
import { CloudDriveAdapter, type DriveFileMeta } from "./adapters/cloud.ts";

type Ev = { event_id: string; event_type: string; tenant_id: string; subject_cid?: string; object_id?: string; occurred_at: string; purpose: string; payload: Record<string, unknown> };

function setup() {
  const sent: Ev[] = [];
  const transport: Transport = async (_u, init) => {
    const evs = (JSON.parse(init.body) as { events: Ev[] }).events;
    sent.push(...evs);
    return { status: 200, json: async () => ({ accepted: evs.map((e) => e.event_id) }) };
  };
  const c = new Collector({ endpoint: "https://collect.example/v1/events", keyId: "k", secret: "test-only", product: "cumulus-cloud", transport, sleep: async () => {} });
  return { drive: new CloudDriveAdapter(c), flush: () => c.flush(), sent };
}

const file: DriveFileMeta = { tenant_id: "t1", file_id: "f1", owner_cid: "cid_a", size_bytes: 10, media_type: "text/plain", version: 1, folder_id: "fo1", sha256: "ab".repeat(32) };

test("first upload emits file.uploaded with full metadata", async () => {
  const s = setup();
  s.drive.uploaded(file, "2026-01-01T00:00:00.000Z");
  await s.flush();
  const e = s.sent[0]!;
  assert.equal(e.event_type, "file.uploaded");
  assert.equal(e.occurred_at, "2026-01-01T00:00:00.000Z");
  assert.equal(e.purpose, "service_operation");
  assert.deepEqual(e.payload, { size_bytes: 10, media_type: "text/plain", version: 1, folder_id: "fo1", sha256: "ab".repeat(32) });
});

test("optional folder and hash are omitted when absent", async () => {
  const s = setup();
  s.drive.uploaded({ ...file, folder_id: undefined, sha256: undefined });
  await s.flush();
  assert.deepEqual(s.sent[0]!.payload, { size_bytes: 10, media_type: "text/plain", version: 1 });
});

test("later versions emit file.version_added without name-like metadata", async () => {
  const s = setup();
  s.drive.uploaded({ ...file, version: 3, size_bytes: 99 });
  await s.flush();
  assert.equal(s.sent[0]!.event_type, "file.version_added");
  assert.deepEqual(s.sent[0]!.payload, { size_bytes: 99, version: 3 });
});

test("upload ids are deterministic per file/version and differ across versions", () => {
  const s = setup();
  const a = s.drive.uploaded(file);
  assert.equal(s.drive.uploaded(file), a);
  assert.notEqual(s.drive.uploaded({ ...file, version: 2 }), a);
  assert.notEqual(s.drive.uploaded({ ...file, file_id: "f2" }), a);
});

test("share, unshare and delete carry the right subject, object and payload", async () => {
  const s = setup();
  s.drive.shared("t1", "f1", "cid_a", "cid_b", "editor");
  s.drive.unshared("t1", "f1", "cid_a", "cid_b");
  const del = s.drive.deleted("t1", "f1", "cid_a");
  assert.equal(s.drive.deleted("t1", "f1", "cid_a"), del);
  await s.flush();
  const by = (t: string) => s.sent.find((e) => e.event_type === t)!;
  assert.deepEqual(by("file.shared").payload, { grantee_cid: "cid_b", role: "editor" });
  assert.deepEqual(by("file.unshared").payload, { grantee_cid: "cid_b" });
  assert.deepEqual(by("file.deleted").payload, {});
  for (const e of s.sent) {
    assert.equal(e.tenant_id, "t1");
    assert.equal(e.subject_cid, "cid_a");
    assert.equal(e.object_id, "f1");
  }
});
