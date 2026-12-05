// Finish the data-platform package.json: strip the stash markers, keeping the directory form.
import { readFileSync, writeFileSync } from "node:fs";

const path = "packages/data-platform/package.json";
let text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
text = text.replace(/<<<<<<< Updated upstream\n[\s\S]*?>>>>>>> Stashed changes\n/g, '    "test": "node --test --experimental-strip-types src"\n');
writeFileSync(path, text);
const parsed = JSON.parse(text);
console.log("test:", parsed.scripts.test);
console.log("markers left:", text.includes("<<<<<<<"));
console.log("deps:", JSON.stringify(parsed.dependencies ?? {}));
