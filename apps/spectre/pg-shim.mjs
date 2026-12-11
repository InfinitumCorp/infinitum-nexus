// Test helper: run a Postgres-backed suite against PGlite (no server needed) by installing the
// pg -> PGlite module hook. Usage:
//   node --experimental-strip-types --import ./pg-shim.mjs --test <files>
import { register } from "node:module";

register(new URL("./pg-shim-hooks.mjs", import.meta.url).href);
