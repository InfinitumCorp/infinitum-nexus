/**
 * How another Infinitum product collects through HRVST.
 *
 * One factory, `inWire`, gives any product a scoped collector backed by whatever transport its host
 * has: the HRVST service over HTTP, or an in-process sink. The per-product modules below are thin
 * on purpose — they fix the product id and leave everything else to the product's own code.
 *
 * Nothing here collects anything by itself. A product calls `capture()` at the moment its own work
 * happens; HRVST decides what survives.
 */
import { Collector, wire } from "./hub.ts";
import { HttpTransport, SinkTransport, type Transport } from "./push.ts";
import type { WireOptions } from "./hub.ts";

/** Where a product sends its packets. */
export type ProductTransport = Transport;

/** An in-process transport for tests and single-process hosts. */
export function inSink(): SinkTransport {
  return new SinkTransport();
}

/** The service's collector API. `baseUrl` is the service root, `token` its collector key. */
export function inHttp(baseUrl: string, token: string): HttpTransport {
  return new HttpTransport({ baseUrl, token });
}

export type InWireOptions = Omit<WireOptions, "product" | "transport"> & { transport: Transport };

/** Wire a product's collector. The product must exist in the registry. */
export function inWire(product: string, options: InWireOptions): Collector {
  return wire({ ...options, product });
}
