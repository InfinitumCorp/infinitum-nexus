import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import type { DriveAuth } from "./auth.ts";
import { createDriveApp } from "./http.ts";
import type { DriveService } from "./service.ts";

const rawStatus = (port: number, method: string, path: string) => new Promise<number>((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, method, path, timeout: 5_000 }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
  req.on("timeout", () => req.destroy(new Error("no response")));
  req.on("error", reject);
  req.end();
});

describe("Cumulus://Cloud Drive request targets", () => {
  it("answers 400 to a target that is not a path, and keeps serving", async () => {
    // Neither is reached: the target is rejected before auth or storage.
    const server = createDriveApp({ service: {} as DriveService, auth: {} as DriveAuth }).server();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    try {
      assert.equal(await rawStatus(port, "GET", "//"), 400);
      assert.equal(await rawStatus(port, "GET", "//[bad"), 400);
      assert.equal(await rawStatus(port, "GET", "/v1/nothing"), 404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("answers 400 to a bad %-escape in a path id", async () => {
    // Rejected while reading the path, before auth or storage.
    const server = createDriveApp({ service: {} as DriveService, auth: {} as DriveAuth }).server();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    try {
      assert.equal(await rawStatus(port, "GET", "/v1/files/%E0%A4%A"), 400);
      assert.equal(await rawStatus(port, "DELETE", "/v1/folders/%"), 400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
