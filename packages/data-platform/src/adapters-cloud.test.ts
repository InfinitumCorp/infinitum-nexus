// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CloudDriveAdapter } from "./adapters/cloud.ts";
import type { Collector } from "./sdk.ts";

type Tracked = Parameters<Collector["track"]>[0];

function fake() {
  const events: Tracked[] = [];
  const collector = { track: (e: Tracked) => (events.push(e), e.event_id ?? `evt_random${events.length}`) } as unknown as Collector;
  return { events, drive: new CloudDriveAdapter(collector) };
}

const base = { tenant_id: "org_a", file_id: "file_1", owner_cid: "cid_1", size_bytes: 5, media_type: "text/plain" };

test("uploaded v1 emits file.uploaded with optional fields only when present", () => {
  const { events, drive } = fake();
  drive.uploaded({ ...base, version: 1 });
  drive.uploaded({ ...base, version: 1, folder_id: "fld", sha256: "ab" });
  assert.equal(events[0].event_type, "file.uploaded");
  assert.deepEqual(events[0].payload, { size_bytes: 5, media_type: "text/plain", version: 1 });
  assert.deepEqual(events[1].payload, { size_bytes: 5, media_type: "text/plain", version: 1, folder_id: "fld", sha256: "ab" });
});

test("later versions emit file.version_added with a distinct, stable event id", () => {
  const { events, drive } = fake();
  const id1 = drive.uploaded({ ...base, version: 1 });
  const id2a = drive.uploaded({ ...base, version: 2 });
  const id2b = drive.uploaded({ ...base, version: 2 });
  assert.equal(events[1].event_type, "file.version_added");
  assert.deepEqual(events[1].payload, { size_bytes: 5, version: 2 });
  assert.equal(id2a, id2b);
  assert.notEqual(id1, id2a);
});

test("deleted is idempotent per file and tenant; occurred_at passes through only when given", () => {
  const { events, drive } = fake();
  const a = drive.deleted("org_a", "file_1", "cid_1", "2026-01-01T00:00:00Z");
  const b = drive.deleted("org_a", "file_1", "cid_1");
  const c = drive.deleted("org_b", "file_1", "cid_1");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(events[0].occurred_at, "2026-01-01T00:00:00Z");
  assert.ok(!("occurred_at" in events[1]));
});

test("share and unshare carry grantee details under service_operation", () => {
  const { events, drive } = fake();
  drive.shared("org_a", "file_1", "cid_1", "cid_2", "viewer");
  drive.unshared("org_a", "file_1", "cid_1", "cid_2");
  assert.deepEqual(events.map((e) => e.event_type), ["file.shared", "file.unshared"]);
  assert.deepEqual(events[0].payload, { grantee_cid: "cid_2", role: "viewer" });
  assert.deepEqual(events[1].payload, { grantee_cid: "cid_2" });
  assert.ok(events.every((e) => e.purpose === "service_operation" && e.subject_cid === "cid_1"));
});
