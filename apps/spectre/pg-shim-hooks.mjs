// Module hook translating `import "pg"` to a PGlite-backed stand-in (see pg-shim-state.mjs).
export function resolve(specifier, context, next) {
  if (specifier === "pg") return { url: "pg-shim:", shortCircuit: true };
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url === "pg-shim:") {
    const state = new URL("./pg-shim-state.mjs", import.meta.url).href;
    const source = `import { __pgShim } from ${JSON.stringify(state)}; export const Pool = __pgShim.Pool; export const types = __pgShim.types; export default __pgShim;`;
    return { format: "module", source, shortCircuit: true };
  }
  return next(url, context);
}
