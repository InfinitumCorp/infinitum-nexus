/**
 * ÆTHER MIL: the MIL edition of the mesh (docs/SPEC.md "ÆTHER™ MIL").
 *
 * A MIL node runs on military-owned servers and gateways and relays only MIL packets. MIL-ness rides in
 * the reserved `flags` byte (bit 0x01), so the wire format does not change. A MIL node still delivers
 * non-MIL packets addressed to itself; only relaying them is refused, and each refused relay is counted
 * in stats().dropped["non-mil"].
 */
import { BROADCAST, buildPacket, type BuildOptions, type Packet } from "./packet.ts";
import type { Identity } from "./identity.ts";
import { MeshNode, type NodeOptions } from "./node.ts";
import type { Transport } from "./transport.ts";

/** The `flags` bit that marks a packet as MIL. */
export const FLAG_MIL = 0x01;

export function isMilPacket(p: Packet): boolean {
  return (p.flags & FLAG_MIL) !== 0;
}

/**
 * Like buildPacket, with `FLAG_MIL` set. Signature and options are buildPacket's, including its
 * validation; `flags` is always FLAG_MIL regardless of `opts.flags`.
 */
export function buildMilPacket(identity: Identity, dst: Uint8Array, payload: Uint8Array, opts: BuildOptions = {}): Packet {
  return buildPacket(identity, dst, payload, { ...opts, flags: FLAG_MIL });
}

export interface MilNodeOptions extends NodeOptions {
  /** Unset means MIL; set `false` for a node on the MIL network that relays everything. */
  mil?: boolean;
}

export class MilNode extends MeshNode {
  readonly #mil: boolean;

  constructor(identity: Identity, transport: Transport, opts: MilNodeOptions = {}) {
    super(identity, transport, opts);
    this.#mil = opts.mil ?? true;
  }

  get mil(): boolean {
    return this.#mil;
  }

  /** Send a MIL packet to one node (32-byte public key). Returns the message id. */
  sendMil(dst: Uint8Array, payload: Uint8Array, ttl: number = this.defaultTtl): string {
    return this.originate(buildMilPacket(this.identity, dst, payload, { ttl, timestamp: this.now() }), true);
  }

  /** Broadcast a MIL packet. Broadcasts get no receipts. */
  broadcastMil(payload: Uint8Array, ttl: number = this.defaultTtl): string {
    return this.originate(buildMilPacket(this.identity, BROADCAST, payload, { ttl, timestamp: this.now() }), false);
  }

  /** Forward MIL packets only (unless constructed with `mil: false`). */
  protected override relays(packet: Packet): boolean {
    return !this.#mil || isMilPacket(packet);
  }

  /** MIL packets get MIL receipts, so a peer MIL node can carry the receipt back. */
  protected override buildReceipt(dst: Uint8Array, msgId: Uint8Array, opts: BuildOptions): Packet {
    return this.mil ? buildMilPacket(this.identity, dst, msgId, opts) : super.buildReceipt(dst, msgId, opts);
  }
}

export function milNode(id: Identity, transport: Transport, opts: MilNodeOptions = {}): MilNode {
  return new MilNode(id, transport, opts);
}
