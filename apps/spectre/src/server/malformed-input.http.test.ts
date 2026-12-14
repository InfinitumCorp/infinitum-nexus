import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./test-harness.ts";

describe("+SPCTR malformed %-escapes", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let me: { cookie: string; cid: string };

  before(async () => {
    h = await harness();
    me = await h.signUp("lena");
  });
  after(() => h.close());

  it("ignores an unreadable cookie instead of failing the whole request", async () => {
    const r = await h.call("GET", "/api/me", undefined, `stray=50%; ${me.cookie}; other=%E0%A4%A`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const session = me.cookie.split("=")[0];
    assert.equal((await h.call("GET", "/api/me", undefined, `${session}=%`)).status, 401);
  });

  it("answers 400 to a bad %-escape in a path id", async () => {
    assert.equal((await h.call("GET", "/api/companies/%E0%A4%A", undefined, me.cookie)).status, 400);
    assert.equal((await h.call("GET", "/api/deals/%", undefined, me.cookie)).status, 400);
  });
});
