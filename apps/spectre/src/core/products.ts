/**
 * Products: a catalog of things the business sells (name, price, currency, description), so
 * invoices can be filled from saved items. Prices are in cents. Archived products stay on old
 * invoices (lines are copied, not linked) but no longer show up for new ones.
 */
import { randomUUID } from "node:crypto";
import type { SpectreCRM } from "./crm.ts";
import { SpectreError } from "./crm.ts";
import { CURRENCIES, INVOICE_LIMITS } from "./invoices.ts";

export interface Product {
  id: string;
  workspace: string;
  name: string;
  description?: string;
  priceCents: number;
  currency: string;
  /** e.g. "per month", "per seat"; shown next to the price. */
  unit?: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export const PRODUCT_LIMITS = { perWorkspace: 1000 };

function clean(raw: Record<string, unknown>) {
  const name = String(raw.name ?? "").trim().slice(0, 120);
  if (!name) throw new SpectreError("invalid", "Name the product");
  const priceCents = Number(raw.priceCents);
  if (!Number.isInteger(priceCents) || priceCents < 0 || priceCents > INVOICE_LIMITS.maxCents) throw new SpectreError("invalid", "Enter a price of zero or more");
  const currency = String(raw.currency ?? "").toUpperCase();
  if (!CURRENCIES.has(currency)) throw new SpectreError("invalid", "Pick a supported currency");
  const description = String(raw.description ?? "").trim().slice(0, 500) || undefined;
  const unit = String(raw.unit ?? "").trim().slice(0, 30) || undefined;
  return { name, priceCents, currency, description, unit };
}

export function listProducts(crm: SpectreCRM, ws: string, includeArchived = false) {
  return crm.list("products", ws).filter((p) => includeArchived || !p.archived).sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name));
}

export function getProduct(crm: SpectreCRM, ws: string, id: string) {
  const p = crm.store.products.get(id);
  if (!p || p.workspace !== ws) throw new SpectreError("not_found", "Product not found");
  return p;
}

export async function createProduct(crm: SpectreCRM, ws: string, actor: string, raw: Record<string, unknown>) {
  if (crm.list("products", ws).length >= PRODUCT_LIMITS.perWorkspace) throw new SpectreError("invalid", `A workspace can keep ${PRODUCT_LIMITS.perWorkspace} products`);
  const at = crm.now().toISOString();
  const p: Product = { id: `pr_${randomUUID()}`, workspace: ws, ...clean(raw), archived: false, createdAt: at, updatedAt: at };
  crm.store.products.set(p.id, p);
  await crm.record(actor, `product:${p.id}`, { event: "product.created" });
  return p;
}

export async function updateProduct(crm: SpectreCRM, ws: string, actor: string, id: string, raw: Record<string, unknown>) {
  const p = getProduct(crm, ws, id);
  const next = clean({ ...p, ...raw });
  Object.assign(p, next, { archived: raw.archived === undefined ? p.archived : Boolean(raw.archived), updatedAt: crm.now().toISOString() });
  if (!next.description) delete p.description;
  if (!next.unit) delete p.unit;
  await crm.record(actor, `product:${p.id}`, { event: "product.updated", archived: p.archived });
  return p;
}
