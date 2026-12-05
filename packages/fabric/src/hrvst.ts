/**
 * HRVST for FABRIC.
 *
 * FABRIC's message is sealed before it ever leaves the app; HRVST only ever learns the shape. A
 * thread is a count, a call is its length, and a topic is a short label the sender chose. Nothing
 * here can read a message, which is what makes the record safe to keep.
 */
import { fabricCollector, captureCall, captureThread } from "@infinitum/hrvst/fabric";
import type { GrantStore, Transport } from "@infinitum/hrvst";

export interface ThreadTarget {
  owner: string;
  transport: Transport;
  consent: GrantStore;
  now?: () => Date;
}

export interface ThreadFact {
  threadId: string;
  messages: number;
}

function collectorFor(target: ThreadTarget) {
  return fabricCollector({
    owner: target.owner,
    transport: target.transport,
    consent: target.consent,
    ...(target.now ? { now: target.now } : {}),
  });
}

/** Record that a thread moved, by count. */
export function noteThread(target: ThreadTarget, fact: ThreadFact) {
  return captureThread(collectorFor(target), fact.threadId, fact.messages);
}

/** Record a finished call by its thread and length. */
export function noteCall(target: ThreadTarget, threadId: string, seconds: number) {
  return captureCall(collectorFor(target), threadId, seconds);
}

/** Never send a message body: this is the reminder for callers who have the plaintext in hand. */
export function isMetadataOnly(body: string): boolean {
  return body.length > 0 && !body.startsWith("{");
}

/**
 * A thread id is a server-side name; the record should not carry one that has a person's name in it.
 * A short opaque id is used as is; anything longer is reduced to its first six characters.
 */
export function threadKey(threadId: string): string {
  const clean = threadId.trim();
  if (clean.length <= 8) return clean;
  return clean.slice(0, 6);
}

/** Group recorded facts the way the sidebar shows them, newest thread first by count. */
export function summarise(facts: readonly ThreadFact[]): { threads: number; messages: number } {
  return { threads: facts.length, messages: facts.reduce((n, f) => n + f.messages, 0) };
}
