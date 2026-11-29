/**
 * Custom values: workspace-wide placeholders such as {{custom.booking_link}} or
 * {{custom.office_phone}}. Change the value once and every message, campaign, template and
 * automation that uses it picks up the new text. Values aren't secret; don't store keys here.
 */
import { randomUUID } from "node:crypto";
import type { SpectreCRM } from "./crm.ts";
import { SpectreError } from "./crm.ts";

export interface CustomValue {
  id: string;
  workspace: string;
  /** Lowercase letters, digits and underscores; used as {{custom.<key>}}. */
  key: string;
  value: string;
  updatedAt: string;
}

export const CUSTOM_VALUE_LIMITS = { perWorkspace: 200, value: 1000 };
const KEY = /^[a-z][a-z0-9_]{0,39}$/;

function cleanKey(raw: unknown) {
  const key = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!KEY.test(key)) throw new SpectreError("invalid", "Use a key of letters, digits and underscores that starts with a letter (up to 40)");
  return key;
}
function cleanValue(raw: unknown) {
  const value = String(raw ?? "").trim().slice(0, CUSTOM_VALUE_LIMITS.value);
  if (!value) throw new SpectreError("invalid", "Enter a value");
  return value;
}

export const listCustomValues = (crm: SpectreCRM, ws: string) => crm.list("customValues", ws).sort((a, b) => a.key.localeCompare(b.key));

function get(crm: SpectreCRM, ws: string, id: string) {
  const v = crm.store.customValues.get(id);
  if (!v || v.workspace !== ws) throw new SpectreError("not_found", "Custom value not found");
  return v;
}
function taken(crm: SpectreCRM, ws: string, key: string, except?: string) {
  if (crm.list("customValues", ws).some((v) => v.key === key && v.id !== except)) throw new SpectreError("invalid", `{{custom.${key}}} already exists`);
}

export async function createCustomValue(crm: SpectreCRM, ws: string, actor: string, raw: Record<string, unknown>) {
  if (crm.list("customValues", ws).length >= CUSTOM_VALUE_LIMITS.perWorkspace) throw new SpectreError("invalid", `A workspace can keep ${CUSTOM_VALUE_LIMITS.perWorkspace} custom values`);
  const key = cleanKey(raw.key);
  taken(crm, ws, key);
  const v: CustomValue = { id: `cv_${randomUUID()}`, workspace: ws, key, value: cleanValue(raw.value), updatedAt: crm.now().toISOString() };
  crm.store.customValues.set(v.id, v);
  await crm.record(actor, `custom-value:${v.id}`, { event: "custom_value.created", key });
  return v;
}

export async function updateCustomValue(crm: SpectreCRM, ws: string, actor: string, id: string, raw: Record<string, unknown>) {
  const v = get(crm, ws, id);
  const key = raw.key === undefined ? v.key : cleanKey(raw.key);
  taken(crm, ws, key, v.id);
  Object.assign(v, { key, value: raw.value === undefined ? v.value : cleanValue(raw.value), updatedAt: crm.now().toISOString() });
  await crm.record(actor, `custom-value:${v.id}`, { event: "custom_value.updated", key });
  return v;
}

export async function deleteCustomValue(crm: SpectreCRM, ws: string, actor: string, id: string) {
  const v = get(crm, ws, id);
  crm.store.customValues.delete(v.id);
  await crm.record(actor, `custom-value:${v.id}`, { event: "custom_value.deleted", key: v.key });
  return { ok: true };
}

/** Replace {{custom.key}} with the workspace's value; unknown keys become empty. */
export function fillCustomValues(crm: SpectreCRM, ws: string, text: string) {
  if (!text.includes("{{")) return text;
  const values = new Map(crm.list("customValues", ws).map((v) => [v.key, v.value]));
  return text.replace(/\{\{\s*custom\.([a-z0-9_]+)\s*\}\}/gi, (_, k: string) => values.get(k.toLowerCase()) ?? "");
}
