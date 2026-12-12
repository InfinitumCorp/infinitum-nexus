/** SLUG callsign scheme. Position reports are refused without one of these. */

const PATTERN = /^SLUG-[0-9]{3}$/;

/** `1` → `SLUG-001`. Serials are 1–999. */
export function formatCallsign(serial: number): string {
  if (!Number.isInteger(serial) || serial < 1 || serial > 999) throw new Error("SLUG serial must be 1–999");
  return `SLUG-${String(serial).padStart(3, "0")}`;
}

export function isCallsign(value: string): boolean {
  return PATTERN.test(value);
}

/** In-memory registry. A serial is issued once. */
export class CallsignRegistry {
  private readonly used = new Set<string>();

  issue(serial: number): string {
    const callsign = formatCallsign(serial);
    if (this.used.has(callsign)) throw new Error(`callsign ${callsign} is already registered`);
    this.used.add(callsign);
    return callsign;
  }

  has(callsign: string): boolean {
    return this.used.has(callsign);
  }
}
