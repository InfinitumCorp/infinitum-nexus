/**
 * `wire()` for each product: the one-liner a product calls.
 *
 * Each head fixes the product id (and so its policy) and takes the owner and the transport. A
 * transport is any `{ send }`; `inProcess()` pushes straight into a monitor's sink for tests and
 * single-process hosts, `http()` to the service.
 */
import { Collector } from "./hub.ts";
import type { WireOptions } from "./hub.ts";
import { HttpTransport, SinkTransport, type Transport } from "./push.ts";

export type HeadOptions = Omit<WireOptions, "product" | "owner" | "transport">;

/** What every head takes after the owner and the transport. `consent` is required. */
type ExtraOptions = Omit<HeadOptions, "consent">;

function head(product: string) {
  return (owner: string, transport: Transport, options: HeadOptions): Collector =>
    new Collector({ ...options, product, owner, transport });
}

/** Transport backed by a monitor's sink, for in-process hosts. */
export function inProcess(sink: SinkTransport = new SinkTransport()): SinkTransport {
  return sink;
}

/** Transport to the HRVST service collector API. */
export function http(baseUrl: string, token: string): HttpTransport {
  return new HttpTransport({ baseUrl, token });
}

export const wireVeil = head("veil");
export const wireSpectre = head("spectre");
export const wireFabric = head("fabric");
export const wireEon = head("eon");
export const wireAether = head("aether");
export const wireArchitect = head("architect");
export const wireScalvs = head("scalvs");
export const wireMetatron = head("metatron");
export const wireCumulus = head("cumulus");
export const wireFirm = head("firm");
export const wireFirmament = head("firmament");
export const wireEidetic = head("eidetic");
export const wireExchange = head("cumulus-exchange");
export const wireOdin = head("odin");

/** Product id → its head. */
export const WIRE = Object.freeze({
  veil: wireVeil,
  spectre: wireSpectre,
  fabric: wireFabric,
  eon: wireEon,
  aether: wireAether,
  architect: wireArchitect,
  scalvs: wireScalvs,
  metatron: wireMetatron,
  cumulus: wireCumulus,
  firm: wireFirm,
  firmament: wireFirmament,
  eidetic: wireEidetic,
  "cumulus-exchange": wireExchange,
  odin: wireOdin,
} as const);

export type WiredProduct = keyof typeof WIRE;

/** Wire any product by id. */
export function wireAny(product: WiredProduct, owner: string, transport: Transport, options: HeadOptions): Collector {
  const fn = WIRE[product];
  if (!fn) throw new Error(`No HRVST head for ${product}`);
  return fn(owner, transport, options);
}

export type { ExtraOptions };
