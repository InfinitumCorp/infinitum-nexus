/**
 * FIRM Wallet feeds HRVST what the wallet did: swaps, transfers and which token. Amounts stay in
 * buckets so no balance is inferable from one packet.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const FIRM_SOURCES = ["app_activity"] as const;

/** The FIRM collector for one owner. */
export function firmCollector(options: InWireOptions): Collector {
  return inWire("firm", options);
}

export type WalletAction = "swap" | "transfer" | "receive" | "stake";

/** Record a wallet action by token and size bucket (`small` under $100, `large` from $1,000). */
export function captureWalletAction(collector: Collector, action: WalletAction, tokenSymbol: string, amountUsd: number) {
  const bucket = amountUsd >= 1_000 ? "large" : "small";
  return collector.collect({ source: "app_activity", feature: "wallet", action, tokenSymbol, amountBucket: bucket });
}
