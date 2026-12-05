// Resolve the hrvst packet merge: keep both sides (the type imports and main's randomUUID ids).
import { readFileSync, writeFileSync } from "node:fs";

const path = "packages/hrvst/src/packet.ts";
let t = readFileSync(path, "utf8").replace(/\r\n/g, "\n");

t = t.replace(
  /<<<<<<< HEAD\n([\s\S]*?)=======\n([\s\S]*?)>>>>>>> origin\/main\n/g,
  (_m, ours, theirs) => `${theirs.trimEnd()}\n${ours.trimEnd()}\n`,
);

writeFileSync(path, t);
console.log("markers left:", t.includes("<<<<<<<"));
