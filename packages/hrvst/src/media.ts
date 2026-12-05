/**
 * Media capture as facts.
 *
 * HRVST stores a description of a capture (shot type, frames, size, face counts), not the bytes. A
 * burst is summarised to one packet so a three-second burst is a single record.
 */
import type { FaceBox } from "@infinitum/sense";

export type Shot = "photo" | "burst" | "clip" | "voice_memo";

export interface CaptureFacts {
  shot: Shot;
  frames: number;
  durationMs?: number;
  width?: number;
  height?: number;
  byteSize: number;
}

export interface MediaPayload extends Record<string, unknown> {
  shot: Shot;
  frames: number;
  durationMs?: number;
  width?: number;
  height?: number;
  faces: number;
  facesRedacted: number;
  live: boolean;
}

const MAX_FRAMES = 600;

export function captureFacts(facts: CaptureFacts): CaptureFacts {
  if (!Number.isInteger(facts.frames) || facts.frames < 1 || facts.frames > MAX_FRAMES) {
    throw new Error(`frames must be an integer from 1 to ${MAX_FRAMES}`);
  }
  if (!Number.isFinite(facts.byteSize) || facts.byteSize <= 0) throw new Error("byteSize must be positive");
  if (facts.durationMs !== undefined && (!Number.isFinite(facts.durationMs) || facts.durationMs < 0)) {
    throw new Error("durationMs must be a non-negative number");
  }
  if ((facts.width !== undefined && !Number.isFinite(facts.width)) || (facts.height !== undefined && !Number.isFinite(facts.height))) {
    throw new Error("width and height must be numbers");
  }
  return { ...facts };
}

export function mediaPayload(facts: CaptureFacts, faces: readonly FaceBox[] = [], live = false): MediaPayload {
  const clean = captureFacts(facts);
  const redacted = faces.filter((f) => f.width > 0 && f.height > 0).length;
  const payload: MediaPayload = {
    shot: clean.shot,
    frames: clean.frames,
    faces: faces.length,
    facesRedacted: redacted,
    live,
  };
  if (clean.durationMs !== undefined) payload.durationMs = clean.durationMs;
  if (clean.width !== undefined) payload.width = clean.width;
  if (clean.height !== undefined) payload.height = clean.height;
  return payload;
}

/** Bytes per second of a clip, for a size sanity check. */
export function bitrate(facts: Pick<CaptureFacts, "frames" | "durationMs" | "byteSize">): number {
  if (!facts.durationMs) return 0;
  return Math.round((facts.byteSize * 8) / (facts.durationMs / 1000));
}
