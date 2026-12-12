// Root "prepare" hook: build the vendored inf512-v1 dist (see packages/inf512) after install.
// A filtered install (e.g. the SCALVS Docker image: pnpm install --filter @infinitum/scalus...)
// does not install packages/inf512's devDependencies, so there is no tsc and nothing needs the
// dist; skip quietly then instead of failing the install.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const tsc = join(root, "packages", "inf512", "node_modules", ".bin", "tsc");
if (!existsSync(tsc)) {
  console.log("prepare: packages/inf512 is not installed in this (filtered) install; skipping inf512-v1 dist build");
  process.exit(0);
}
const r = spawnSync("pnpm", ["--filter", "@infinitum/inf512", "run", "build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
process.exit(r.status ?? 1);
