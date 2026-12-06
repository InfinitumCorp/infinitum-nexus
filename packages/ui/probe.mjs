// Report computed styles of the shell's key parts via headless Chrome, so the layout can be checked
// without a picture. Runs against preview.html.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(dir, "preview.html"), "utf8")
  .replace('<link rel="stylesheet" href="app-shell.css">', `<style>${readFileSync(join(dir, "app-shell.css"), "utf8")}</style>`);
const probe = html.replace("</body>", `<script>
const w = (sel, props) => {
  const el = document.querySelector(sel);
  if (!el) return sel + " MISSING";
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return sel + " " + props.map((p) => p + "=" + cs[p]).join(" ") + " w=" + Math.round(r.width) + " h=" + Math.round(r.height);
};
const out = [
  w(".app-bar", ["position", "backdropFilter", "backgroundColor"]),
  w(".app-nav a[aria-current]", ["fontSize", "borderBottomWidth"]),
  w(".app-nav a[aria-current]", ["borderBottomColor"]),
  w(".app-head h1", ["fontSize", "letterSpacing", "lineHeight"]),
  w(".app-head", ["flexDirection", "alignItems"]),
  w(".app-head p", ["fontSize", "color"]),
  w(".eyebrow", ["fontSize", "textTransform", "letterSpacing"]),
  w(".btn.primary", ["minHeight", "backgroundColor", "borderRadius"]),
  w(".field span", ["fontSize", "textTransform"]),
  w(".table th", ["fontSize", "borderBottomWidth", "textTransform"]),
  w(".app-main", ["paddingTop", "maxWidth"]),
  w(".app-footer", ["fontSize"]),
];
const pre = document.createElement("pre");
pre.id = "out";
pre.textContent = out.join("\\n");
document.body.appendChild(pre);
</script></body>`);
const file = join(dir, "probe.html");
writeFileSync(file, probe);
const dom = execFileSync("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", [
  "--headless=new", "--disable-gpu", "--window-size=1440,1000", "--dump-dom",
  "file:///" + file.replace(/\\/g, "/"),
], { encoding: "utf8", maxBuffer: 1 << 22 });
const m = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
console.log(m ? m[1] : "no output");
