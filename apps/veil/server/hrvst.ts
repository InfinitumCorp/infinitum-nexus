/**
 * HRVST for the VEIL</> sidebar.
 *
 * The sidebar window opens on the first reading and reports the browser's own load. A window is
 * counted once; repeated calls inside the minimum interval are cheap no-ops rather than errors,
 * because a sidebar renders far faster than HRVST's rate rule.
 */
import { veilCollector, captureBrowserWorkload } from "@infinitum/hrvst";
import type { BrowserVitals, CollectResult, GrantStore, Transport } from "@infinitum/hrvst";

export interface SidebarWindow {
  owner: string;
  transport: Transport;
  consent: GrantStore;
  now?: () => Date;
  /** Minimum gap between pushes. Defaults to HRVST's own rate. */
  minGapMs?: number;
}

export interface SidebarReport {
  opened: boolean;
  last?: CollectResult;
  skipped?: "too_soon";
}

const DEFAULT_GAP_MS = 60_000;

export class Sidebar {
  private readonly target: SidebarWindow;
  private lastAt = 0;
  private opened = false;
  private last?: CollectResult;

  constructor(target: SidebarWindow) {
    this.target = target;
  }

  /** True once a window has been drawn, which is what starts collection. */
  get isOpen(): boolean {
    return this.opened;
  }

  get lastResult(): CollectResult | undefined {
    return this.last;
  }

  private collector() {
    return veilCollector({
      owner: this.target.owner,
      transport: this.target.transport,
      consent: this.target.consent,
      ...(this.target.now ? { now: this.target.now } : {}),
    });
  }

  private now(): number {
    return (this.target.now?.() ?? new Date()).getTime();
  }

  /** Report a sidebar render. The first report opens the window. */
  async draw(vitals: BrowserVitals): Promise<SidebarReport> {
    const at = this.now();
    const gap = this.target.minGapMs ?? DEFAULT_GAP_MS;
    if (this.opened && at - this.lastAt < gap) return { opened: true, skipped: "too_soon" };
    this.opened = true;
    this.lastAt = at;
    const result = await captureBrowserWorkload(this.collector(), vitals);
    this.last = result.load;
    return { opened: true, last: result.load };
  }

  /** Close the window: nothing is sent again until `draw` is called once more. */
  hide(): void {
    this.opened = false;
  }

  /** The frames the sidebar shows while a report is in flight. */
  static readonly FRAME: readonly string[] = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

  /** A one-word load word and a bar, from the report: what the tiny footer can hold. */
  static glyph(vitals: BrowserVitals): { word: "calm" | "busy" | "strained"; bar: string } {
    const tabs = vitals.tabCount ?? 0;
    const ratio = vitals.heapMb != null && vitals.heapLimitMb ? vitals.heapMb / vitals.heapLimitMb : 0;
    const word = tabs >= 40 || ratio > 0.8 ? "strained" : tabs >= 15 || ratio > 0.5 ? "busy" : "calm";
    const fill = word === "strained" ? 7 : word === "busy" ? 4 : 1;
    return { word, bar: Sidebar.FRAME[fill]!.repeat(3) };
  }
}
