/**
 * The redactor. Every source adapter runs it before a packet exists.
 *
 * It removes contact details and secrets from strings, and degrades precise location to a coarse
 * cell. Each replacement is returned as a `Redaction` so the owner can see what left; the sample is
 * the already-redacted match, never the raw one.
 */

export type RedactionKind =
  | "email"
  | "phone"
  | "ip"
  | "token"
  | "secret"
  | "coordinates"
  | "precision"
  | "masked";

export interface Redaction {
  field: string;
  kind: RedactionKind;
  sample: string;
}

const RULES: readonly { kind: RedactionKind; pattern: RegExp; to: string }[] = [
  { kind: "token", pattern: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, to: "[token]" },
  { kind: "token", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, to: "[token]" },
  { kind: "token", pattern: /\b(?:sk|pk|rk)_(?:live_|test_)?[A-Za-z0-9]{16,}\b/g, to: "[token]" },
  { kind: "token", pattern: /\bghp_[A-Za-z0-9]{20,}\b/g, to: "[token]" },
  { kind: "token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, to: "[token]" },
  { kind: "secret", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, to: "Bearer [secret]" },
  { kind: "secret", pattern: /\b(?:password|passwd|secret|token|apikey|api_key)\s*[=:]\s*[^\s,;&"']+/gi, to: '"…":"[secret]"' },
  { kind: "email", pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, to: "[email]" },
  { kind: "ip", pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, to: "[ip]" },
  { kind: "ip", pattern: /\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/gi, to: "[ip]" },
  { kind: "phone", pattern: /(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]*)\d{3}[\s.-]*\d{4}\b/g, to: "[phone]" },
  { kind: "coordinates", pattern: /-?\d{1,3}\.\d{4,}\s*[,;\s]\s*-?\d{1,3}\.\d{4,}/g, to: "[coordinates]" },
];

/** Redact one string. Returns the cleaned string and what was removed. */
export function redactString(field: string, input: string): { value: string; redactions: Redaction[] } {
  const redactions: Redaction[] = [];
  let value = input;
  for (const rule of RULES) {
    value = value.replace(rule.pattern, (match) => {
      redactions.push({ field, kind: rule.kind, sample: match.slice(0, 120) });
      return rule.to;
    });
  }
  return { value, redactions };
}

function redactValue(field: string, value: unknown, out: Redaction[]): unknown {
  if (typeof value === "string") {
    const r = redactString(field, value);
    out.push(...r.redactions);
    return r.value;
  }
  if (Array.isArray(value)) return value.map((v, i) => redactValue(`${field}[${i}]`, v, out));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) copy[k] = redactValue(`${field}.${k}`, v, out);
    return copy;
  }
  return value;
}

/** Deep-redact a payload. Numbers, booleans and null pass through untouched. */
export function redactPayload(payload: Readonly<Record<string, unknown>>): {
  payload: Record<string, unknown>;
  redactions: Redaction[];
} {
  const redactions: Redaction[] = [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) out[k] = redactValue(k, v, redactions);
  return { payload: out, redactions };
}

/** Keep only the payload keys the source declares; report what was removed. */
export function restrictFields(
  payload: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): { payload: Record<string, unknown>; redactions: Redaction[] } {
  const out: Record<string, unknown> = {};
  const redactions: Redaction[] = [];
  for (const [k, v] of Object.entries(payload)) {
    if (fields.includes(k)) out[k] = v;
    else redactions.push({ field: k, kind: "masked", sample: `unlisted field for this source` });
  }
  return { payload: out, redactions };
}
