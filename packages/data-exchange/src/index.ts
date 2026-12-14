export * from "./types.ts";
export * from "./consent.ts";
export * from "./catalog.ts";
export * from "./marketplace.ts";
export * from "./revshare.ts";
export * from "./collectors.ts";
export * from "./cdat.ts";

import { ConsentManager } from "./consent.ts";
import { DatasetCatalog } from "./catalog.ts";
import { DataMarketplace } from "./marketplace.ts";
import { RevShareEngine } from "./revshare.ts";
import { CdatIssuer } from "./cdat.ts";
import { encodeCdatMint } from "./abi.ts";
import { readSnapshot, writeSnapshot } from "./store.ts";
import type { Ledger, Signer } from "@infinitum/firmament";
import type { Dataset, ProductId } from "./types.ts";
import type { Payout } from "./revshare.ts";
import { createOffer, preview as previewOffer, revokeOffer as revokeOfferRows, type OfferInput, type OfferResult } from "./hrvst.ts";
import type { HarvestPacket } from "@infinitum/hrvst";

/**
 * Main Data Exchange service.
 * Products call collectors that feed into catalog after consent.
 * A completed sale mints one soulbound CDAT license and, when a ledger is
 * attached, records the license and the payment split on Firmament (contributor share per product: PRODUCT_REV_SHARE_PCT; default 85%, FABRIC 70%).
 */
export const DATA_LICENSING = "data_licensing";

export class ConsentRequiredError extends Error {
  code = "consent_required" as const;
  constructor() {
    super("Grant data-licensing consent for this product before packaging data");
  }
}

export class DataExchange {
  consent: ConsentManager;
  catalog = new DatasetCatalog();
  marketplace: DataMarketplace;
  revshare = new RevShareEngine();
  cdat: CdatIssuer;
  private file?: string;
  private ledger?: Ledger;
  private signer?: Signer;
  private loading = false;
  private pending = Promise.resolve();
  /** Sales whose license is still being issued; nothing is owed on them yet. */
  private selling = new Set<string>();
  private settling = new Set<string>();

  constructor(ledger?: Ledger, signer?: Signer, file?: string) {
    this.ledger = ledger;
    this.signer = signer;
    this.file = file;
    this.consent = new ConsentManager(ledger, signer);
    this.marketplace = new DataMarketplace(this.catalog);
    this.cdat = new CdatIssuer(ledger, signer);
    const touch = () => {
      if (!this.loading) this.persist();
    };
    this.catalog.changed = touch;
    this.consent.changed = touch;
    this.marketplace.changed = touch;
    this.revshare.changed = touch;
    this.cdat.changed = touch;
  }

  /**
   * Package a dataset from a product. Requires an existing active data-licensing consent; never creates one.
   * Records the grant on Firmament when ledger is configured.
   */
  async packageDataset(params: {
    cid: string;
    product: ProductId;
    title: string;
    description: string;
    schema: string;
    sizeEstimate: number;
    privacyLevel: "anonymized" | "pseudonymized" | "aggregated";
    licenseTerms: string;
    priceUsd: number;
    scopes: string[];
  }) {
    const consent = this.consent.findActive(params.cid, params.product, DATA_LICENSING);
    if (!consent) throw new ConsentRequiredError();

    const ds = this.catalog.create({
      ownerCid: params.cid,
      product: params.product,
      title: params.title,
      description: params.description,
      schema: params.schema,
      sizeEstimate: params.sizeEstimate,
      privacyLevel: params.privacyLevel,
      licenseTerms: params.licenseTerms,
      priceUsd: params.priceUsd,
      consentId: consent.id,
    });

    await this.flush();
    return { dataset: ds, consent };
  }

  /**
   * Package an owner's catalogue after HRVST has checked it, and write a licence for every row.
   *
   * Same consent rule as `packageDataset`, plus the gate: a dataset that cannot say who consented,
   * what backs it and what a buyer gets is refused rather than listed.
   */
  async packageVerified(input: OfferInput): Promise<OfferResult> {
    const result = await createOffer(this, input);
    await this.flush();
    return result;
  }

  /** What a catalogue would list as, before anything is created. */
  previewOffer(input: Parameters<typeof previewOffer>[1]) {
    return previewOffer(this, input);
  }

  /** Take a listing down and withdraw its licences in the same step. */
  async revokeOffer(datasetId: string, licences: readonly import("@infinitum/hrvst").Licence[]): Promise<{ delisted: boolean; withdrawn: number }> {
    const result = revokeOfferRows(this, datasetId, licences);
    await this.flush();
    return result;
  }

  /**
   * Revoke a consent and take down every draft or listed dataset that relied on it, even if the
   * ledger write fails. `delisted` counts the ones that were on sale.
   */
  async revokeConsent(consentId: string): Promise<{ revoked: boolean; delisted: number }> {
    // Runs up to its ledger write at once, so the consent is already withdrawn when we delist.
    const recorded = this.consent.revoke(consentId);
    let delisted = 0;
    if (this.consent.get(consentId)) {
      for (const ds of this.catalog.list()) {
        if (ds.consentId !== consentId || (ds.status !== "listed" && ds.status !== "draft")) continue;
        if (ds.status === "listed") delisted++;
        this.catalog.updateStatus(ds.id, "revoked");
      }
    }
    const revoked = await recorded;
    await this.flush();
    return { revoked, delisted };
  }

  listForSale() {
    return this.catalog.listListed().filter((ds) => !this.consentWithdrawn(ds));
  }

  private consentWithdrawn(ds: Dataset): boolean {
    return !!ds.consentId && this.consent.get(ds.consentId)?.granted === false;
  }

  async sell(datasetId: string, buyerId: string, amountUsd: number, licenseeAddress?: string) {
    const listing = this.catalog.get(datasetId);
    if (listing && this.consentWithdrawn(listing)) return null;
    const sale = this.marketplace.purchase({ datasetId, buyerId, amountUsd });
    if (!sale) return null;

    const ds = this.catalog.get(datasetId);
    if (!ds) return sale;

    const wallet = licenseeAddress ?? (/^0x[0-9a-fA-F]{40}$/.test(buyerId) ? buyerId : undefined);
    this.selling.add(sale.id);
    this.revshare.recordPayout(sale, ds.ownerCid);
    try {
      const token = await this.cdat.issue({
        datasetId,
        saleId: sale.id,
        licensee: buyerId,
        ownerCid: ds.ownerCid,
        terms: ds.licenseTerms,
        amountUsd: sale.amountUsd,
        userShareUsd: sale.userShareUsd,
        platformShareUsd: sale.platformShareUsd,
        licenseeAddress: wallet,
      });
      sale.cdatTokenId = token.tokenId;
      this.persist();
      await this.flush();
      return sale;
    } catch (err) {
      this.marketplace.voidSale(sale.id);
      // Consent can be withdrawn while the license is being issued; such a dataset stays off the market.
      // A listing taken down meanwhile is already "revoked", which updateStatus keeps.
      this.catalog.updateStatus(datasetId, this.consentWithdrawn(ds) ? "revoked" : "listed");
      this.revshare.drop(sale.id);
      throw err;
    } finally {
      this.selling.delete(sale.id);
    }
  }

  /**
   * Record the settlement of the owner's share (PRODUCT_REV_SHARE_PCT; default 85%, FABRIC 70%) on Firmament,
   * then mark it paid. If the record fails, the share stays owed and can be settled again.
   */
  async settlePayout(saleId: string): Promise<Payout | null> {
    const payout = this.revshare.get(saleId);
    if (!payout || payout.paid || this.selling.has(saleId) || this.settling.has(saleId)) return null;
    this.settling.add(saleId);
    try {
      const paidAt = new Date().toISOString();
      if (this.ledger && this.signer) {
        await this.ledger.append(
          {
            type: "payment",
            product: "data-exchange",
            actor: "data-exchange",
            subject: saleId,
            payload: {
              kind: "payout",
              cid: payout.cid,
              amountUsd: payout.amountUsd,
              paidAt,
            },
          },
          this.signer,
        );
      }
      this.revshare.markPaid(saleId, paidAt);
    } finally {
      this.settling.delete(saleId);
    }
    await this.flush();
    return this.revshare.get(saleId) ?? null;
  }

  mintCalldata(tokenId: string): string | undefined {
    const token = this.cdat.get(tokenId);
    if (!token) return undefined;
    const intent = this.cdat.mintIntent(token);
    if (!intent) return undefined;
    return encodeCdatMint(intent.args);
  }

  async load(): Promise<void> {
    if (!this.file) return;
    const snapshot = await readSnapshot(this.file);
    if (!snapshot) return;
    this.loading = true;
    try {
      this.catalog.importState(snapshot.datasets);
      this.consent.importState(snapshot.consents);
      this.marketplace.importState({ sales: snapshot.sales, brokers: snapshot.brokers });
      this.cdat.importState({ tokens: snapshot.tokens, nextOnchainId: snapshot.nextOnchainId });
      this.revshare.importState(snapshot.payouts);
    } finally {
      this.loading = false;
    }
  }

  private persist() {
    if (!this.file) return;
    const file = this.file;
    const snapshot = {
      datasets: this.catalog.exportState(),
      consents: this.consent.exportState(),
      sales: this.marketplace.exportState().sales,
      brokers: this.marketplace.exportState().brokers,
      tokens: this.cdat.exportState().tokens,
      nextOnchainId: this.cdat.exportState().nextOnchainId,
      payouts: this.revshare.exportState(),
    };
    // Each snapshot is complete, so an earlier failed write must not block this one.
    this.pending = this.pending.catch(() => {}).then(() => writeSnapshot(file, snapshot));
  }

  async flush(): Promise<void> {
    await this.pending;
  }
}

export { createCumulusExchangeLabyrinth } from "./labyrinth.ts";
export * from "./lifecycle.ts";
export * from "./products.ts";
export type { HarvestPacket } from "@infinitum/hrvst";
