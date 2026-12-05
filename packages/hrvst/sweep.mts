// Sweep the cap to find the smallest one where two real (test-shaped) keeps leave exactly one entry.
import { PersonalSilo } from "./src/silo.ts";
import { createPacket } from "./src/packet.ts";

const shape = (i) => {
  const p = createPacket("cid:alice", "application/json", `abc${i}`);
  p.payload = { tabCount: i, vitals: { cls: 0.1, lcp: 1200 }, url: "https://example.com" };
  p.observedAt = `2026-12-0${1 + i}T00:00:00.000Z`;
  return p;
};

for (const cap of [800, 1000, 1200, 1400, 1600, 1800, 2000]) {
  const s = new PersonalSilo(cap);
  const out = [];
  for (let i = 0; i < 2; i++) {
    try { s.keep(shape(i)); out.push("kept"); } catch (e) { out.push(e.constructor.name); }
  }
  console.log(cap, out.join(","), "count=", s.count("cid:alice"));
}

// What one entry actually occupies, straight from the accounting.
const s = new PersonalSilo(10 * 1024 * 1024);
s.keep(shape(0));
console.log("one entry bytes:", s.usedBytes("cid:alice"));
