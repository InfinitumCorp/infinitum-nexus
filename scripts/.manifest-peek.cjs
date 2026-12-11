const m = JSON.parse(require("fs").readFileSync("apps/spectre/live-ui.manifest.json", "utf8"));
console.log("added:", m.added.map((r) => r.path + " " + r.bytes + " " + r.sha256.slice(0, 12)).join(" | "));
console.log("excluded has signin.js:", m.excluded.some((r) => r.path === "/signin.js"));
console.log("excluded has signin.html:", m.excluded.some((r) => r.path === "/signin.html"));
console.log("files has signin.js:", m.files.some((r) => r.path === "/signin.js"));
console.log("files has signin.html:", m.files.some((r) => r.path === "/signin.html"));
