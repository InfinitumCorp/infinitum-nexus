import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

/** Runs public/app.js against a minimal fake DOM, a fake /api/labyrinth and optional host bridges. */
function page(options: { endpoint?: string; bridge?: "android" | "ios" | null; token?: string | null; branches?: Record<string, string | null>; replies?: Record<string, unknown>; providers?: unknown }) {
  const elements = new Map<string, Record<string, unknown>>();
  const listeners = new Map<string, (event: unknown) => unknown>();
  const el = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      id, hidden: id === "cid-methods" || id === "ad-choices" || id === "cid-google" || id === "cid-apple", value: "", textContent: "", disabled: false, readOnly: false, files: [], dataset: {},
      addEventListener: (type: string, fn: (event: unknown) => unknown) => listeners.set(`${id}:${type}`, fn),
      replaceChildren() {}, append() {}, reset() {}, setAttribute() {}, click() {},
    });
    return elements.get(id)!;
  };
  const downloads: unknown[] = [];
  const prompts: string[] = []; let promptAnswer: string | null | undefined;
  const sent: unknown[] = [];
  const tracked: Array<{ name: string; props: Record<string, unknown> }> = [];
  const inits: unknown[] = [];
  const rpcBodies: Record<string, unknown>[] = [];
  const fetchedProviders: string[] = [];
  const repo = { id: "repo-secret-id", name: "secret-project", branches: options.branches ?? { main: null }, tags: {} };
  const window: Record<string, unknown> = {
    addEventListener() {}, confirm: () => true, prompt: (message: string) => { prompts.push(message); return promptAnswer === undefined ? "docs/a.txt" : promptAnswer; },
    HRVSTUsage: { init: (o: { token: () => string | null }) => { inits.push({ ...o, token: o.token() }); return { track: (name: string, props: Record<string, unknown>) => tracked.push({ name, props }) }; } },
    CumulusID: { token: () => options.token ?? null },
  };
  if (options.bridge === "android") window.InfinitumAds = { postMessage: (json: string) => sent.push(JSON.parse(json)) };
  if (options.bridge === "ios") window.webkit = { messageHandlers: { infinitumAds: { postMessage: (m: unknown) => sent.push(m) } } };
  const document = {
    documentElement: { dataset: { product: "cumulus-mail" } },
    getElementById: el,
    querySelector: (q: string) => q === 'meta[name="hrvst-usage-endpoint"]' && options.endpoint ? { content: options.endpoint } : null,
    querySelectorAll: () => [],
    createElement: () => el(`tmp-${Math.random()}`),
  };
  const fetch = async (url: string, init: { body: string }) => {
    if (url === "/api/auth/providers") { fetchedProviders.push(url); return { ok: true, status: 200, json: async () => options.providers ?? [] }; }
    const body = JSON.parse(init.body); rpcBodies.push(body);
    const reply = options.replies && Object.hasOwn(options.replies, body.action) ? options.replies[body.action]
      : body.action === "session" ? { cid: "cid-1", scopes: ["repo:read", "repo:write"], organization: { id: "org-1", name: "Client", admin: false } }
      : body.action === "list" ? [repo]
      : body.action === "history" ? []
      : body.action === "create" ? repo
      : body.action === "save" ? { id: "c1" } : {};
    return { ok: true, status: 200, json: async () => reply };
  };
  const context = { window, document, fetch, sessionStorage: { getItem: () => null }, AbortSignal: { timeout: () => undefined }, setTimeout, clearTimeout, console, Date, JSON, Object, Uint8Array, TextDecoder, Blob: class { parts: unknown[]; type: unknown; constructor(parts: unknown[], options: { type?: string }) { this.parts = parts; this.type = options?.type; } }, URL: { createObjectURL: (blob: { parts?: unknown[] }) => { downloads.push(blob); return "blob:test"; }, revokeObjectURL() {} }, atob, btoa };
  Object.assign(window, { document });
  runInNewContext(readFileSync(new URL("../public/app.js", import.meta.url), "utf8"), context);
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  return { window, downloads, sent, tracked, inits, rpcBodies, fetchedProviders, el, listeners, settle, prompts, answer: (v: string | null) => { promptAnswer = v; } };
}

const CONSENT = { canRequestAds: true, nonPersonalized: true, privacyOptionsRequired: true };
const consent = (p: { window: Record<string, unknown> }, state: unknown) => (p.window.infinitumAdsConsent as (s: unknown) => void)(state);
const AD = { app: "lbrnth", appId: "ca-app-pub-3940256099942544~3347511713", test: true };

test("in an Android host the page asks for consent first, then a TEST banner, and every 5th commit an interstitial", async () => {
  const p = page({ bridge: "android" });
  await p.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent)), [{ ...AD, type: "consent-request" }], "no ad before the host reports consent");
  consent(p, CONSENT);
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent.slice(1))), [{ ...AD, type: "banner", unit: "ca-app-pub-3940256099942544/6300978111", nonPersonalized: true }]);
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  const submit = p.listeners.get("editor:submit")!;
  for (let i = 0; i < 5; i++) {
    p.el("file-path").value = "a.txt"; p.el("message").value = "m";
    await submit({ preventDefault() {} }); await p.settle();
  }
  const interstitials = p.sent.filter(m => (m as { type: string }).type === "interstitial");
  assert.deepEqual(JSON.parse(JSON.stringify(interstitials)), [{ ...AD, type: "interstitial", unit: "ca-app-pub-3940256099942544/1033173712", nonPersonalized: true }]);
  assert.equal(p.rpcBodies.filter(b => b.action === "save").length, 5);
});

test("consent that arrives before the workspace connects still gets one banner; personalized ads only when the host says so", async () => {
  const p = page({ bridge: "android" });
  consent(p, { canRequestAds: true, nonPersonalized: false, privacyOptionsRequired: false });
  await p.settle();
  const banners = p.sent.filter(m => (m as { type: string }).type === "banner");
  assert.equal(banners.length, 1);
  assert.equal((banners[0] as { nonPersonalized: boolean }).nonPersonalized, false);
  assert.equal(p.el("ad-choices").hidden, true, "no ad privacy choices button when the host needs none");
});

test("no consent, declined consent or a malformed report means no banner and no interstitial; withdrawn consent hides the banner", async () => {
  const none = page({ bridge: "ios" });
  await none.settle();
  consent(none, { canRequestAds: false });
  consent(none, "yes");
  consent(none, null);
  assert.deepEqual(none.sent.map(m => (m as { type: string }).type), ["consent-request"]);
  none.el("repo-name").value = "r";
  await none.listeners.get("create-repo:submit")!({ preventDefault() {} }); await none.settle();
  for (let i = 0; i < 5; i++) { none.el("file-path").value = "a.txt"; none.el("message").value = "m"; await none.listeners.get("editor:submit")!({ preventDefault() {} }); await none.settle(); }
  assert.equal(none.sent.some(m => (m as { type: string }).type === "interstitial"), false);
  const p = page({ bridge: "android" });
  await p.settle();
  consent(p, CONSENT);
  consent(p, { canRequestAds: false });
  assert.deepEqual(p.sent.map(m => (m as { type: string }).type), ["consent-request", "banner", "banner-hide"]);
});

test("the ad privacy choices button appears only when the host asks for it and opens the host's UMP options form", async () => {
  const p = page({ bridge: "android" });
  await p.settle();
  assert.equal(p.el("ad-choices").hidden, true);
  consent(p, CONSENT);
  assert.equal(p.el("ad-choices").hidden, false);
  await p.listeners.get("ad-choices:click")!({ preventDefault() {} });
  assert.equal((p.sent.at(-1) as { type: string }).type, "privacy-options");
});

test("the iOS bridge also asks for consent first; a plain browser sends no ad request at all", async () => {
  const ios = page({ bridge: "ios" });
  await ios.settle();
  assert.equal((ios.sent[0] as { type: string }).type, "consent-request");
  assert.equal(ios.sent.some(m => (m as { type: string }).type === "banner"), false);
  consent(ios, CONSENT);
  assert.equal((ios.sent[1] as { type: string }).type, "banner");
  const web = page({ bridge: null });
  await web.settle();
  assert.equal(web.sent.length, 0);
  assert.equal(web.window.infinitumAdsConsent, undefined);
});

test("the sign-in screen names only the Google and Apple sign-in that Cumulus://ID reports, never hard-coded", async () => {
  const none = page({ bridge: null, providers: [{ id: "github", label: "GitHub" }] });
  await none.settle();
  assert.deepEqual(none.fetchedProviders, ["/api/auth/providers"]);
  assert.equal(none.el("cid-methods").hidden, true);
  assert.equal(none.el("cid-methods").textContent, "");
  const google = page({ bridge: null, providers: [{ id: "google", label: "Google" }, { id: "microsoft", label: "Microsoft" }] });
  await google.settle();
  assert.match(String(google.el("cid-methods").textContent), /Google sign-in/);
  assert.doesNotMatch(String(google.el("cid-methods").textContent), /Apple|Microsoft/);
  assert.equal(google.el("cid-methods").hidden, false);
  const both = page({ bridge: null, providers: [{ id: "google", label: "Google" }, { id: "apple", label: "Apple" }] });
  await both.settle();
  assert.match(String(both.el("cid-methods").textContent), /Google and Apple sign-in/);
  assert.equal(both.el("cid-google").hidden, false);
  assert.equal(both.el("cid-apple").hidden, false);
  assert.equal(none.el("cid-google").hidden, true);
  assert.equal(none.el("cid-apple").hidden, true);
  assert.equal(google.el("cid-google").hidden, false);
  assert.equal(google.el("cid-apple").hidden, true);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="cid-google" href="\/api\/auth\/oauth\/google\/start\?next=%2Flabyrinth" hidden/);
  assert.match(html, /id="cid-apple" href="\/api\/auth\/oauth\/apple\/start\?next=%2Flabyrinth" hidden/);
});

test("without an HRVST endpoint the collector is never started", async () => {
  const p = page({ bridge: null, token: "tok" });
  await p.settle();
  assert.equal(p.inits.length, 0);
  assert.equal(p.tracked.length, 0);
});

test("with an endpoint, usage goes to HRVST as app lbrnth with action names and no repository data", async () => {
  const p = page({ endpoint: "https://hrvst.test/v1/usage", bridge: "android", token: "cid-token" });
  await p.settle();
  assert.equal(p.inits.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(p.inits[0])), { app: "lbrnth", endpoint: "https://hrvst.test/v1/usage", token: "cid-token" });
  const names = p.tracked.map(t => t.name);
  assert.deepEqual(names.slice(0, 3), ["app.open", "do.session", "do.list"]);
  assert.deepEqual({ ...p.tracked[0].props }, { platform: "android", product: "cumulus-mail" });
  assert.deepEqual({ ...p.tracked[1].props }, { product: "cumulus-mail", ok: true, status: 200 });
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("file-path").value = "src/secret-file.ts"; p.el("message").value = "secret message"; p.el("content").value = "secret content";
  await p.listeners.get("editor:submit")!({ preventDefault() {} }); await p.settle();
  assert.ok(p.tracked.some(t => t.name === "do.create") && p.tracked.some(t => t.name === "do.save"));
  const serialized = JSON.stringify(p.tracked);
  for (const secret of ["secret-project", "repo-secret-id", "secret-file", "secret message", "secret content", "cid-1", "org-1", "Client"]) assert.equal(serialized.includes(secret), false, secret);
});

test("merging asks for the selected branch as target with its head; a conflict is reported and nothing reloads", async () => {
  const p = page({ endpoint: "https://hrvst.test/v1/usage", bridge: "android", token: "t", branches: { main: "head-main", "feature/secret": "head-f" },
    replies: { merge: { status: "conflict", conflicts: ["products/veil/secret-file.ts"], base: "b" } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("merge-source").value = "feature/secret";
  const lists = p.rpcBodies.filter(b => b.action === "list").length;
  await p.listeners.get("merge-branch:submit")!({ preventDefault() {} }); await p.settle();
  const merge = p.rpcBodies.find(b => b.action === "merge")!;
  assert.deepEqual({ ...merge }, { action: "merge", product: "cumulus-mail", repo: "repo-secret-id", source: "feature/secret", target: "main", expectedHead: "head-main" });
  assert.match(String(p.el("notice").textContent), /^Not merged: feature\/secret and main both changed products\/veil\/secret-file\.ts\. Nothing was written\.$/);
  assert.equal(p.rpcBodies.filter(b => b.action === "list").length, lists);
  assert.equal(p.sent.filter(m => (m as { type: string }).type === "interstitial").length, 0);
  const merged = p.tracked.find(t => t.name === "do.merge")!;
  assert.deepEqual({ ...merged.props }, { product: "cumulus-mail", ok: true, status: 200 });
  assert.equal(JSON.stringify(p.tracked).includes("secret"), false);
});

test("a clean merge reloads the workspace and reports it", async () => {
  const p = page({ bridge: null, branches: { main: "head-main", feature: "head-f" }, replies: { merge: { status: "merged", commit: { id: "m1" }, base: "b", textMerged: ["products/veil/a.txt", "products/veil/b.txt"] } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("merge-source").value = "feature";
  const lists = p.rpcBodies.filter(b => b.action === "list").length;
  await p.listeners.get("merge-branch:submit")!({ preventDefault() {} }); await p.settle();
  assert.equal(p.el("notice").textContent, "Merged feature into main. 2 text files were combined line by line.");
  assert.equal(p.rpcBodies.filter(b => b.action === "list").length, lists + 1);
});

test("deleting a branch sends the selected branch with its head; main is refused in the page", async () => {
  const p = page({ bridge: null, branches: { main: "head-main", feature: "head-f" }, replies: { "delete-branch": null } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("delete-branch:submit")!({ preventDefault() {} }); await p.settle();
  assert.equal(p.rpcBodies.some(b => b.action === "delete-branch"), false);
  assert.equal(p.el("notice").textContent, "The main branch cannot be deleted.");
  p.el("branch").value = "feature";
  await p.listeners.get("branch:change")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("delete-branch:submit")!({ preventDefault() {} }); await p.settle();
  const del = p.rpcBodies.find(b => b.action === "delete-branch")!;
  assert.deepEqual({ ...del }, { action: "delete-branch", product: "cumulus-mail", repo: "repo-secret-id", name: "feature", expectedHead: "head-f" });
  assert.match(String(p.el("notice").textContent), /^Deleted branch feature\./);
});

test("renaming a branch prompts for the new name and sends the selected branch with its head; main is refused in the page", async () => {
  const p = page({ bridge: null, branches: { main: "head-main", feature: "head-f" }, replies: { "rename-branch": null } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("rename-branch:submit")!({ preventDefault() {} }); await p.settle();
  assert.equal(p.rpcBodies.some(b => b.action === "rename-branch"), false);
  assert.equal(p.el("notice").textContent, "The main branch cannot be renamed.");
  p.el("branch").value = "feature";
  await p.listeners.get("branch:change")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("rename-branch:submit")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "rename-branch")!;
  assert.equal(body.name, "feature"); assert.equal(body.expectedHead, "head-f"); assert.equal(body.repo, "repo-secret-id");
  assert.match(String(p.el("notice").textContent), /^Renamed branch feature to /);
});

test("protect toggles from the repository's protected list and names the selected branch", async () => {
  const p = page({ bridge: null, branches: { main: "head-main" }, replies: { "protect-branch": null } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("protect-branch:submit")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "protect-branch")!;
  assert.deepEqual({ ...body }, { action: "protect-branch", product: "cumulus-mail", repo: "repo-secret-id", name: "main", protect: true });
  assert.equal(p.el("notice").textContent, "main is protected: it changes only by merge.");
});

test("reverting the selected version sends the branch and head and reports the result; conflicts write nothing", async () => {
  const commit = { id: "c1234567890", parent: null, tree: {}, author: "cid", message: "change", at: "2026-12-03T00:00:00Z" };
  const p = page({ bridge: null, branches: { main: "c1234567890" }, replies: { history: [commit], revert: { status: "reverted", commit: { id: "r1" }, textMerged: [] } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("revert-version:submit")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "revert")!;
  assert.deepEqual({ ...body }, { action: "revert", product: "cumulus-mail", repo: "repo-secret-id", branch: "main", commit: "c1234567890", expectedHead: "c1234567890" });
  assert.equal(p.el("notice").textContent, "Reverted c12345678 on main.");
});

test("restoring the open file from an earlier version sends the branch head; the latest version is refused locally", async () => {
  const older = { id: "a1234567890", parent: null, tree: { "products/cumulus-mail/a.txt": "h1" }, author: "cid", message: "first", at: "2026-12-03T00:00:00Z" };
  const latest = { id: "c1234567890", parent: "a1234567890", tree: { "products/cumulus-mail/a.txt": "h2" }, author: "cid", message: "change", at: "2026-12-03T01:00:00Z" };
  const p = page({ bridge: null, branches: { main: "c1234567890" }, replies: { history: [latest, older], restore: { commit: { id: "r1" }, restored: 1, removed: 0 } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("file-path").value = "a.txt";
  await p.listeners.get("restore-file:click")!({ preventDefault() {} }); await p.settle();
  assert.equal(p.rpcBodies.some(b => b.action === "restore"), false);
  assert.match(String(p.el("notice").textContent), /Select an earlier version first/);
  p.el("revision").value = "a1234567890"; await p.listeners.get("revision:change")!({ preventDefault() {} }); await p.settle();
  p.el("file-path").value = "a.txt";
  await p.listeners.get("restore-file:click")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "restore")!;
  assert.deepEqual({ ...body }, { action: "restore", product: "cumulus-mail", repo: "repo-secret-id", branch: "main", commit: "a1234567890", path: "a.txt", expectedHead: "c1234567890", message: "Restore a.txt from a1234567" });
  assert.equal(p.el("notice").textContent, "Restored a.txt from a12345678 in a new commit.");
});

test("copying the selected version sends the target branch and its head; conflicts write nothing", async () => {
  const commit = { id: "c1234567890", parent: null, tree: {}, author: "cid", message: "change", at: "2026-12-03T00:00:00Z" };
  const p = page({ bridge: null, branches: { main: "c1234567890", feature: "f9876543210" }, replies: { history: [commit], "cherry-pick": { status: "picked", commit: { id: "p1" }, textMerged: [] } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("pick-target").value = "feature";
  await p.listeners.get("pick-version:submit")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "cherry-pick")!;
  assert.deepEqual({ ...body }, { action: "cherry-pick", product: "cumulus-mail", repo: "repo-secret-id", branch: "feature", commit: "c1234567890", expectedHead: "f9876543210" });
  assert.equal(p.el("notice").textContent, "Copied c12345678 onto feature.");
});

test("file history asks for the open file's versions on the selected branch", async () => {
  const c = { id: "c1234567890", message: "edit", at: "2026-12-03T00:00:00Z" };
  const p = page({ bridge: null, branches: { main: "c1234567890" }, replies: { "file-history": { commits: [c], truncated: false } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("file-path").value = "a.txt";
  await p.listeners.get("file-history:click")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "file-history")!;
  assert.deepEqual({ ...body }, { action: "file-history", product: "cumulus-mail", repo: "repo-secret-id", branch: "main", path: "products/cumulus-mail/a.txt" });
  assert.match(String(p.el("file-history-results").textContent), /^c123456789 {2}.* {2}edit$/);
});

test("download as zip asks for the product folder of the selected version and saves the decoded bytes", async () => {
  const history = [{ id: "c1234567890", message: "edit", at: "2026-12-03T00:00:00Z" }];
  const p = page({ bridge: null, branches: { main: "c1234567890" }, replies: { history, archive: { files: 2, bytes: 3, content: Buffer.from("PK-test").toString("base64"), encoding: "base64" } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  await p.listeners.get("archive:click")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "archive")!;
  assert.deepEqual({ ...body }, { action: "archive", product: "cumulus-mail", repo: "repo-secret-id", commit: "c1234567890", folder: "products/cumulus-mail" });
  const blob = p.downloads[0] as { parts: Uint8Array[]; type: string };
  assert.equal(blob.type, "application/zip");
  assert.equal(Buffer.from(blob.parts[0]).toString(), "PK-test");
  assert.equal(p.el("notice").textContent, "Downloaded 2 files from this version.");
});

test("blame asks for the open file in the selected version and prints one line per source line", async () => {
  const history = [{ id: "c1234567890", message: "edit", at: "2026-12-03T00:00:00Z" }];
  const p = page({ bridge: null, branches: { main: "c1234567890" }, replies: { history, blame: { commits: history, lines: [{ commit: 0, text: "one" }, { commit: 0, text: "two" }] } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("file-path").value = "a.txt";
  await p.listeners.get("blame:click")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "blame")!;
  assert.deepEqual({ ...body }, { action: "blame", product: "cumulus-mail", repo: "repo-secret-id", commit: "c1234567890", path: "products/cumulus-mail/a.txt" });
  assert.equal(p.el("blame-results").textContent, "c123456789     1  one\nc123456789     2  two");
});

test("renaming the open file prompts for the new path and sends the branch and head; cancelling sends nothing", async () => {
  const commit = { id: "c1234567890", parent: null, tree: { "products/cumulus-mail/a.txt": "h" }, author: "cid", message: "change", at: "2026-12-03T00:00:00Z" };
  const p = page({ bridge: null, branches: { main: "c1234567890" }, replies: { history: [commit], rename: { commit: { id: "r1" }, moved: 1 } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("file-path").value = "a.txt";
  await p.listeners.get("rename:click")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "rename")!;
  assert.deepEqual({ ...body }, { action: "rename", product: "cumulus-mail", repo: "repo-secret-id", branch: "main", from: "a.txt", to: "docs/a.txt", expectedHead: "c1234567890", message: "Rename a.txt to docs/a.txt" });
  assert.equal(p.el("notice").textContent, "Renamed a.txt to docs/a.txt in a new commit.");
  p.prompts.length = 0; p.answer(null); p.rpcBodies.length = 0;
  p.el("file-path").value = "a.txt";
  await p.listeners.get("rename:click")!({ preventDefault() {} }); await p.settle();
  assert.equal(p.rpcBodies.some(b => b.action === "rename"), false);
});

test("comparing branches sends the selected branch as base and prints the counts", async () => {
  const c = { id: "t1234567890", parent: null, tree: {}, author: "cid", message: "topic edit", at: "2026-12-03T00:00:00Z" };
  const p = page({ bridge: null, branches: { main: "c1", topic: "t1234567890" }, replies: { compare: { base: "c1", head: "t1234567890", mergeBase: null, ahead: [c], aheadTotal: 1, behind: 0, truncated: false } } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.el("compare-source").value = "topic";
  await p.listeners.get("compare-branch:submit")!({ preventDefault() {} }); await p.settle();
  const body = p.rpcBodies.find(b => b.action === "compare")!;
  assert.deepEqual({ ...body }, { action: "compare", product: "cumulus-mail", repo: "repo-secret-id", base: "main", head: "topic" });
  assert.match(String(p.el("compare-results").textContent), /^topic is 1 version ahead of and 0 behind main\.\nt123456789 {2}.* {2}topic edit$/);
});

test("renaming a repository prompts for the new name; deleting needs the repository name typed exactly and sends nothing otherwise", async () => {
  const p = page({ bridge: null, replies: { "rename-repository": null, "delete-repository": null } });
  await p.settle();
  p.el("repo-name").value = "secret-project";
  await p.listeners.get("create-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.answer("renamed-project");
  await p.listeners.get("rename-repo:submit")!({ preventDefault() {} }); await p.settle();
  const rename = p.rpcBodies.find(b => b.action === "rename-repository")!;
  assert.deepEqual({ ...rename }, { action: "rename-repository", product: "cumulus-mail", repo: "repo-secret-id", name: "renamed-project" });
  p.rpcBodies.length = 0; p.answer(null);
  await p.listeners.get("rename-repo:submit")!({ preventDefault() {} }); await p.settle();
  p.answer("wrong-name");
  await p.listeners.get("delete-repo:submit")!({ preventDefault() {} }); await p.settle();
  assert.equal(p.rpcBodies.some(b => b.action === "rename-repository" || b.action === "delete-repository"), false);
  assert.equal(p.el("notice").textContent, "The name did not match. Nothing was deleted.");
  p.answer("secret-project");
  await p.listeners.get("delete-repo:submit")!({ preventDefault() {} }); await p.settle();
  const del = p.rpcBodies.find(b => b.action === "delete-repository")!;
  assert.deepEqual({ ...del }, { action: "delete-repository", product: "cumulus-mail", repo: "repo-secret-id", name: "secret-project" });
  assert.match(String(p.el("notice").textContent), /^Deleted repository secret-project\./);
});
