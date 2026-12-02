/**
 * Conservative line-level three-way merge for UTF-8 text artifacts.
 *
 * Returns the merged bytes when every region changed on at most one side (or identically on both), and
 * null otherwise: binary or non-UTF-8 content, overlapping edits, or inputs over the size caps. Lines keep
 * their own terminators, so CRLF, LF and a missing final newline survive byte for byte.
 */
export const TEXT_MERGE_MAX_BYTES = 1024 * 1024;
export const TEXT_MERGE_MAX_LINES = 20000;
/** Edit distance budget per side; larger rewrites are left to the person. */
export const TEXT_MERGE_MAX_EDITS = 2000;

const decoder = new TextDecoder("utf-8", { fatal: true });
function lines(bytes: Uint8Array): string[] | null {
  if (bytes.byteLength > TEXT_MERGE_MAX_BYTES || bytes.includes(0)) return null;
  let text: string;
  try { text = decoder.decode(bytes); } catch { return null; }
  const out = text === "" ? [] : text.split(/(?<=\n)/);
  return out.length > TEXT_MERGE_MAX_LINES ? null : out;
}

/**
 * Myers O(ND) diff. Returns, for each index of `a`, the matching index in `b` (or -1), using a longest
 * common subsequence. null when the edit distance exceeds `maxEdits`.
 */
export function matchLines(a: readonly string[], b: readonly string[], maxEdits = TEXT_MERGE_MAX_EDITS): Int32Array | null {
  const n = a.length; const m = b.length; const max = n + m; const offset = max + 1;
  const v = new Int32Array(2 * max + 3); const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, maxEdits); d++) {
    // Keep only the diagonals this round can read: k in [-d-1, d+1].
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  const match = new Int32Array(n).fill(-1);
  let x = n; let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d]; // v before round d, window [-d-1, d+1]
    const at = (k: number) => prev[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK); const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x--; y--; match[x] = y; }
    x = prevX; y = prevY;
  }
  while (x > 0 && y > 0) { x--; y--; match[x] = y; }
  return match;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i]);

/** Three-way merge of `ours` and `theirs` against `base`. null means a real conflict (or not mergeable text). */
export function mergeText(base: Uint8Array, ours: Uint8Array, theirs: Uint8Array): Uint8Array | null {
  const o = lines(base); const a = lines(ours); const b = lines(theirs);
  if (!o || !a || !b) return null;
  const ma = matchLines(o, a); const mb = matchLines(o, b);
  if (!ma || !mb) return null;
  const out: string[] = [];
  let i = 0; let ja = 0; let jb = 0;
  for (;;) {
    if (i < o.length && ma[i] === ja && mb[i] === jb) { out.push(o[i]); i++; ja++; jb++; continue; }
    // Next base line kept by both sides closes the unstable region.
    let next = i;
    while (next < o.length && (ma[next] < 0 || mb[next] < 0)) next++;
    const endA = next < o.length ? ma[next] : a.length;
    const endB = next < o.length ? mb[next] : b.length;
    const chunkO = o.slice(i, next); const chunkA = a.slice(ja, endA); const chunkB = b.slice(jb, endB);
    if (!chunkO.length && !chunkA.length && !chunkB.length) break;
    if (same(chunkA, chunkO)) out.push(...chunkB);
    else if (same(chunkB, chunkO) || same(chunkA, chunkB)) out.push(...chunkA);
    else return null;
    i = next; ja = endA; jb = endB;
  }
  return new TextEncoder().encode(out.join(""));
}

/**
 * Unified line patch (3 lines of context) between two versions of a text artifact; null = added/removed side
 * absent. Returns null when either side is not mergeable text by the same rules as `mergeText`.
 * No file headers: callers already know the path.
 */
export function unifiedPatch(before: Uint8Array | null, after: Uint8Array | null, context = 3): string | null {
  const a = before ? lines(before) : []; const b = after ? lines(after) : [];
  if (!a || !b) return null;
  const match = matchLines(a, b);
  if (!match) return null;
  type Op = { kind: " " | "-" | "+"; text: string; i: number; j: number };
  const ops: Op[] = []; let j = 0;
  for (let i = 0; i < a.length; i++) {
    if (match[i] < 0) { ops.push({ kind: "-", text: a[i], i, j }); continue; }
    while (j < match[i]) { ops.push({ kind: "+", text: b[j], i, j }); j++; }
    ops.push({ kind: " ", text: a[i], i, j }); j++;
  }
  while (j < b.length) { ops.push({ kind: "+", text: b[j], i: a.length, j }); j++; }
  const out: string[] = [];
  let k = 0;
  while (k < ops.length) {
    while (k < ops.length && ops[k].kind === " ") k++;
    if (k >= ops.length) break;
    const start = Math.max(0, k - context); let end = k;
    // Extend while the next change is within 2*context unchanged lines.
    for (;;) {
      while (end < ops.length && ops[end].kind !== " ") end++;
      let gap = end; while (gap < ops.length && ops[gap].kind === " ") gap++;
      if (gap < ops.length && gap - end <= 2 * context) { end = gap; continue; }
      end = Math.min(ops.length, end + context); break;
    }
    const hunk = ops.slice(start, end);
    const oldCount = hunk.filter(o => o.kind !== "+").length; const newCount = hunk.filter(o => o.kind !== "-").length;
    const oldStart = hunk[0].i + (oldCount ? 1 : 0); const newStart = hunk[0].j + (newCount ? 1 : 0);
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`);
    for (const op of hunk) out.push(op.kind + (op.text.endsWith("\n") ? op.text : `${op.text}\n\\ No newline at end of file\n`));
    k = end;
  }
  return out.join("");
}

/**
 * Line blame for UTF-8 text. `versions` runs newest first, one entry per version of the file along a single
 * history line (null = the file is absent in that version). Returns, for each line of `versions[0]`, the index
 * into `versions` of the version that introduced it. Lines that cannot be traced past a version (binary
 * content, size caps, or a rewrite beyond the edit budget) are attributed to that version.
 * Returns null when the newest version is absent or not mergeable text.
 */
export function blameText(versions: ReadonlyArray<Uint8Array | null>): number[] | null {
  if (!versions.length || !versions[0]) return null;
  let cur = lines(versions[0]);
  if (!cur) return null;
  const result: number[] = new Array(cur.length).fill(0);
  let target: number[] = cur.map((_, i) => i); // line of `cur` -> index in the newest version, -1 = already settled
  for (let k = 0; k < versions.length && cur.length; k++) {
    const parentBytes = k + 1 < versions.length ? versions[k + 1] : null;
    const parent = parentBytes ? lines(parentBytes) : null;
    const match = parent ? matchLines(parent, cur) : null;
    if (!parent || !match) { for (const t of target) if (t >= 0) result[t] = k; break; }
    const carried = new Set<number>(); const next: number[] = new Array(parent.length).fill(-1);
    for (let i = 0; i < parent.length; i++) if (match[i] >= 0) { carried.add(match[i]); next[i] = target[match[i]]; }
    for (let j = 0; j < cur.length; j++) if (!carried.has(j) && target[j] >= 0) result[target[j]] = k;
    cur = parent; target = next;
  }
  return result;
}
