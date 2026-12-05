/**
 * Survivor selection under a storage cap.
 *
 * Keep what covers the owner's target profile, drop the rest. Scores are integer points from
 * coverage, quality, non-location sources and recency, minus distance from the target: RR is chosen
 * per category, so a profile wanting many locations favours location packets while the others keep
 * raw-quality competition. Ties break on capture time so selection is deterministic.
 */

export interface SurvivorCandidate {
  id: string;
  /** Profile categories this packet counts for. */
  categories: readonly string[];
  source: string;
  quality: number;
  bytes: number;
  capturedAt: string;
  /** Already in the silo: counts for coverage, costs nothing. */
  stored?: boolean;
}

export interface Profile {
  /** How many packets the owner wants to keep from each category. */
  target: Readonly<Record<string, number>>;
}

export interface SurvivorPlan {
  keep: string[];
  drop: string[];
  /** For each kept packet, what won it its place. */
  reasons: Record<string, string>;
  bytes: number;
  over: boolean;
}

const RECENCY_MS = 7 * 86_400_000;

function recencyPoints(at: string, now: Date): number {
  const age = now.getTime() - Date.parse(at);
  if (!Number.isFinite(age)) return 0;
  return Math.max(0, 30 - Math.floor(age / RECENCY_MS) * 10);
}

function baseScore(c: SurvivorCandidate, now: Date): number {
  return Math.round(c.quality * 70) + (c.source === "location" ? 0 : 10) + recencyPoints(c.capturedAt, now);
}

export function selectSurvivors(candidates: readonly SurvivorCandidate[], profile: Profile, capBytes: number, now = new Date()): SurvivorPlan {
  if (!Number.isFinite(capBytes) || capBytes < 0) throw new Error("capBytes must be a non-negative number");
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.id)) throw new Error(`duplicate candidate ${c.id}`);
    seen.add(c.id);
  }
  const points = new Map<string, number>();
  for (const c of candidates) points.set(c.id, baseScore(c, now));

  const ranked: SurvivorCandidate[] = [];
  for (const [category, target] of Object.entries(profile.target)) {
    const inCategory = candidates
      .filter((c) => c.categories.includes(category))
      .sort((a, b) => (points.get(b.id)! - points.get(a.id)!) || a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
    for (const c of inCategory.slice(0, Math.max(0, target))) {
      if (!ranked.includes(c)) ranked.push(c);
    }
  }
  const rest = candidates
    .filter((c) => !ranked.includes(c))
    .sort((a, b) => (points.get(b.id)! - points.get(a.id)!) || a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
  ranked.push(...rest);

  const keep: string[] = [];
  const drop: string[] = [];
  const reasons: Record<string, string> = {};
  let bytes = 0;
  for (const c of ranked) {
    const cost = c.stored ? 0 : c.bytes;
    if (bytes + cost > capBytes) {
      drop.push(c.id);
      continue;
    }
    bytes += cost;
    keep.push(c.id);
    const hit = c.categories.find((cat) => reasons[`cat:${cat}`] !== "spent" && (profile.target[cat] ?? 0) > 0);
    if (hit) {
      reasons[`cat:${hit}`] = "spent";
      reasons[c.id] = `covers target ${hit}`;
    } else {
      reasons[c.id] = c.source === "location" ? "highest quality" : "diverse source";
    }
  }
  return { keep, drop, reasons, bytes, over: drop.some((id) => candidates.find((c) => c.id === id)?.stored === true) };
}

/** 0–1 coverage of the profile target by the kept set. */
export function coverage(kept: readonly SurvivorCandidate[], profile: Profile): number {
  const entries = Object.entries(profile.target).filter(([, n]) => n > 0);
  if (entries.length === 0) return 1;
  const got = entries.reduce((sum, [cat, want]) => sum + Math.min(want, kept.filter((c) => c.categories.includes(cat)).length) / want, 0);
  return Math.round((got / entries.length) * 1000) / 1000;
}
