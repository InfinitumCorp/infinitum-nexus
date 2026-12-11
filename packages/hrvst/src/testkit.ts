/**
 * Test kit for collectors and the monitor.
 *
 * `SinkTransport` collects every packet in memory. It records the last error instead of throwing, so
 * a fault inside a transport shows up as a failed test rather than a crash in the middle of a drain.
 */
import type { HarvestPacket } from "./packet.ts";
import type { Transport } from "./push.ts";

export class SinkTransport implements Transport {
  readonly packets: HarvestPacket[] = [];
  readonly errors: string[] = [];

  async send(packets: readonly HarvestPacket[]): Promise<{ ok: string[]; rejects: [] }> {
    try {
      this.packets.push(...packets);
    } catch (err) {
      this.errors.push(err instanceof Error ? (err.stack ?? err.message) : String(err));
      throw err;
    }
    return { ok: packets.map((p) => p.id), rejects: [] };
  }

  count(source?: string): number {
    return source ? this.packets.filter((p) => p.source === source).length : this.packets.length;
  }
}
