# Infinitum Product Delivery

Maps every product advertised on https://infinitumcorporation.ai/#products to current evidence in this monorepo, missing capabilities, and concrete next build steps so each product can perform the tasks as advertised.

**Note:** #THRONE is ignored and will not be built or referenced further.

## Live deployments (2026-11-11)

| Product | URL | What is deployed | Source |
|---|---|---|---|
| Cumulus://ID / +SPCTR™ | https://id.cumuluscloud.app | Sign in with Cumulus://ID for the product sites (passkeys, and Google when its secrets are set). The CRM is the same Worker. A newer build adds the free Workers AI binding for Ask Spectre; that build is not deployed until `wrangler deploy` runs. Payments and the $SPCTR token are off. Mirror: https://ru.id.cumuluscloud.app. The issuer moves to its own repo `InfinitumCorp/cumulus-id` at a cut-over a person runs (DEPLOY.md); +SPCTR then moves to https://spectre.infinitumcorporation.ai. | `apps/spectre` Worker `cumulus-id` |
| SCALVS.ai | https://scalvs.app | Full web app: agents and CONJURE forecasts on Workers AI (no provider key), rate-limited API | InfinitumCorp/scalvs-ai (Worker `scalvs-ai`), not `packages/scalus` |
| :\ARCHITECT\ | https://rchtch.app | Public site | InfinitumCorp/architect |
| Firmament Network / FIRM Wallet | https://firmnetwork.app, https://firmwallet.app | Public sites | InfinitumCorp/firmament-launch |
| VEIL</> | https://infinitumveil.app | Static site with browser APK and extension downloads | `apps/veil-web` (PR #52) |
| Cumulus://Cloud | https://cumuluscloud.app | Landing page only, marked in development | InfinitumCorp/cumulus-exchange `landing/` |
| FABRIC | https://infinitumfabric.app | Landing page only, marked in development | InfinitumCorp/fabric `landing/` |

Each public domain needs a "(public)" Cloudflare Access bypass app; the account-wide "All Workers" Access app gates every Worker otherwise. Pricing and revenue for each product: InfinitumCorp/infinitum-revenue `MONETIZATION.md`.

**Legend:**  
- **Foundation** — shared packages that every product depends on  
- **Core software** — buildable as TypeScript packages/apps in this monorepo  
- **Hardware / physical** — concepts that require physical systems; software interfaces only can be stubbed  
- **Status:** Not started / Scaffolded / Core logic / Partial / Complete

## Foundation (already present)

| Product | Advertised task | Status | Evidence | Next steps |
|---------|-----------------|--------|----------|------------|
| Firmament Network | Append-only hash-chained Ed25519 ledger. | Core logic | `packages/firmament` + real Merkle root anchoring + Anchor.sol + anchor client + deploy-anchor.ts | Deploy anchor. |
| Cumulus://ID (CID) | One account for every product. | Core logic. The issuer moves to `InfinitumCorp/cumulus-id` (same issuer, client ids and cids; accounts imported through `POST /api/id/export`). | `packages/cid` stays here as the in-process library +SPCTR uses until +SPCTR signs in as OpenID Connect client `spectre`. | Cut-over in DEPLOY.md; then +SPCTR as an OIDC client (docs/cumulus-id.md). New products integrate against `InfinitumCorp/cumulus-id`. |
| **Data Exchange** | Opt-in data licensing, 85% rev-share to users, CDAT tokens. | Partial | `packages/data-exchange` (catalog, Firmament-backed consent, marketplace, revshare, **14 collectors covering all software products**) + `apps/data-exchange` HTTP API | Persist sales/licenses on Firmament; issue CDAT tokens; wire collectors into live product runtimes; production storage. Now also: `packageVerified()` writes a licence per row against an owner's actual harvest catalogue, with a gate (consent, licence scope, permitted use, size) and `revokeOffer()` that delists and withdraws together. |

## Core software products

| Product | Advertised task | Status | Evidence | Next steps |
|---------|-----------------|--------|----------|------------|
| **+SPCTR™ (Spectre)** | AI intelligent CRM. | Partial | Full `app.ts` on the live Cumulus://ID Worker. METATRON is default-on. Ask Spectre, research, and agents use the free Workers AI binding `AI`, then `OMNIROUTE_*`, then the not-connected message. ei·det·ic returns "not configured". Payments and the $SPCTR token are off. | Deploy `cumulus-id` with the command in DEPLOY.md. Do not turn payments or $SPCTR on in that deploy. |
| **:\ARCHITECT\\** | Intent → Score → perform → verify. | Partial | Score, executor, autonomy | Deploy via Docker/Vercel. ArchitectCollector ready. |
| **SCALVS.ai** | AI workforce platform. | Scaffolded | Agent + Context Vault + tools + Team + Architect evidence + Firmament vault + NEXT.md | See packages/scalus/NEXT.md. ScalusCollector ready. |
| **METATRON** | Prediction + analytics. | Partial | Default scorer + learned logistic scorer (explainable odds-ratio factors) + time-ordered backtests (Brier, log loss, AUC, calibration). **"What if?" scenario engine**: Monte Carlo over JSON models with uncertain variables, per-step shocks, agent populations, interventions compared on common random numbers, event odds and tornado sensitivity, written in a safe formula language. Four templates: rate decision, supply delay, product adoption, cash runway. Auto-selected forecasts (naive, drift, Holt, Holt-Winters) with ranges from their own backtest errors. Anomalies, level shifts and a ranked "what changed" digest. Live in Spectre: learned model per workspace once 30+ closed deals; pipeline outlook (bookings range, target odds, stage what-if); `/api/metatron/*` routes and the METATRON¹⁰⁰ page. Saved scenarios per workspace (save, rename, run by id, delete; Firmament trail). | Standalone mttrn.app command center (outside Spectre). Feed signals from the other suite products (HRVST, VEIL, $FIRM Wallet). MetatronCollector ready; HRVST wired: forecast feature vectors are recorded and graded, `src/hrvst.ts`. |
| **HRVST** | Capture → privacy filter → Harvest Packet. | Core logic + collection core | `packages/hrvst`: consent ledger with per-source scopes, redactor, quality scoring, budget, catchers, Personal Silo (512-bit at rest), licensing with withdrawal, Firmament provenance, drop reasons, coach and survivor selection, the gateway push with an outbox, and a catcher/gate funnel. `apps/hrvst` runs it: opt-in collector API, live ticker, durable state. Every product has a collector head and a test. | Wire the heads into live product runtimes (only +SPCTR, VEIL and ei·det·ic are wired today); production storage; see [docs/HRVST.md](docs/HRVST.md). |
| **ei·det·ic** | Identity-intelligence (authorized use only). | Partial | `packages/eidetic`: an authorized-source registry (public records, owner mail headers, licensed feed, military feed) with class, lawful basis and answers; a resolver that only uses authorized sources and explains every skip; watches with thresholds; and an HRVST dispenser that keeps each dossier as a packet. 16 tests. | No live source is connected — the resolver is a deterministic shape resolver. Connect one authorized feed. |
| **FIRM + FIRM Wallet** | Ecosystem token, wallet, DEX. | Partial | EVM client + wallet signing + DEX + router calldata + contracts + deploy scripts + compile.sh + deploy-helper.md | See DEPLOY.md and packages/firm/scripts/deploy-helper.md. Compile and deploy. FirmCollector ready. |
| **Project-specific tokens** | $HRVST, $ARCT, $SPCTR, $SCLV. | Scaffolded | tokens.ts + ProjectToken.sol + deploy.ts. $SPCTR is not live in the +SPCTR Worker. | Compile and deploy when a token launch is requested. TokensCollector ready. |
| **Cumulus://Cloud** | Storage, licensing, agent runtime, **Data Exchange** | Partial (exchange) | packages/cloud + packages/data-exchange + apps/data-exchange | Wire CumulusCollector; object store production; CDAT settlement. HRVST wired: vault changes recorded by path and action, `src/hrvst.ts`. |
| **Cumulus://Mail** | Free email on every CID, alex@cumuluscloud.app, encrypted at rest, end-to-end between Cumulus accounts, SCALVS briefs, Architect tasks, Drive files, snooze, rules, signature. | Core logic + inside-network delivery | `packages/mail` + `apps/cumulus-mail` | SMTP handoff for the outbox. SCALVS when `XAI_API_KEY` is set. |

## Supporting / infrastructure concepts

| Product | Notes | Software path |
|---------|-------|---------------|
| Cumulus://Cloud | Storage, licensing, agent runtime, data exchange | Partial for exchange (API + collectors) |
| VEIL</> | Tor-first browser + sidebar | Partial — v0.5.0 anonymous/signed-in workspaces, Cumulus account + unread badge, Nexus app launcher, Tor + WebRTC hardening, New Identity, $VEIL rewards at the published policy with claim receipts, CID sign-in, Architect Ask | See apps/veil/NEXT.md + PACKAGING.md. HRVST wired: `server/hrvst.ts` sidebar window with a load glyph; VeilCollector ready. |
| FABRIC | Encrypted calls/messaging | Scaffolded — AES-256-GCM AEAD + session. HRVST wired: thread counts and call lengths only, `src/hrvst.ts`. FabricCollector ready. |
| >_ARGUS | AI sensor fusion & ISR | Core logic — `packages/argus`: multi-sensor fusion with chi-square gating, global-nearest-neighbour association, 2D constant-velocity Kalman filter, tentative/confirmed/coasting/dropped lifecycle and per-track sensor provenance (6 tests). Next: 3D + bearing-only sensors, sign each picture on Firmament, feed ODIN°. Excluded from public Data Exchange. |
| ÆTHER™ | Distributed communications | Partial — M1 protocol core: signed packets, flooding + store-and-forward, receipts, simulator (100% delivery, 100 nodes, 20% churn). No encryption or device transports yet. AetherCollector ready. | See packages/aether/README.md |
| Firmament Network | Ledger stats | FirmamentCollector ready. |
| E(O)N | AI wearable for secure communications | Core logic — `packages/eon`: X25519 pairing with HKDF directional keys and a 6-digit SAS, AES-256-GCM voice/text frames with counter nonces and replay rejection, on-device intent parsing (call, message, mute, wipe with confirmation), aggregate-only usage meter that feeds EonCollector (9 tests). Next: bind to the ÆTHER Rust core / device firmware, audio codec framing, key rotation. |

## Hardware / physical concepts (software stubs only)

DAEMON, SLUG, ORBIS, POLLEN, Flower, NEMESIS, ODIN° (military suite).  
**Interfaces stubbed** in `packages/hardware`. `catalog.ts` gives every platform a profile (commands, approval-gated commands, declared telemetry, MIL edition); DAEMON (autonomous aircraft) and SLUG (autonomous land drone) were added there. `checkedTask()` rejects commands a product does not accept and flags ones that need a person's approval.

`packages/autonomy` adds mission safety for the mobile platforms (planning envelopes, to be replaced with flight-test data):
- **Pre-launch check:** every leg must stay inside the operating fence (concave fences included), no leg may enter a no-go zone, altitudes must suit the platform (DAEMON 120 m, ORBIS 30 m, POLLEN 60 m; SLUG ground only), and the battery must cover route, holds and return with the platform's reserve. Every mission still needs a person's approval.
- **Runtime interlock:** on each telemetry tick it escalates continue → hold → return to base → land now for low battery, fence or ceiling breach, and operator-link loss; the most severe rule wins.
- **POLLEN coverage:** lanes one swath wide, shared in contiguous blocks, each unit's route put through the pre-launch check.
- **Flower docking:** lowest battery charges first on the soonest-free pad.

7 tests. Next: real envelopes per airframe, wind in the energy model, Flower firmware tasking through `checkedTask()`.  
These cannot be fully built as software. Data from these is excluded from public Data Exchange.

**Ignored:** #THRONE — not part of this delivery plan.

## Immediate next build

See **DEPLOY.md**, **apps/spectre/src/server/RESTORE-APP.md**, **packages/firm/scripts/deploy-helper.md**, **apps/architect/DEPLOY.md**, **apps/veil/NEXT.md**, and **packages/scalus/NEXT.md**.  
- Spectre: server is the full `app.ts`. Deploy the `cumulus-id` Worker with the command in DEPLOY.md. Workers AI is the free model path. Leave payments and $SPCTR off.  
- Architect: deploy.  
- FIRM: compile then deploy.  
- METATRON enabled by default in Spectre.  
- VEIL: real key management + deploy $VEIL claim.
- **Data Exchange:** run `apps/data-exchange`; wire the 14 collectors into product runtimes; record sales as Firmament license/payment entries; issue CDAT tokens on Solana (all Infinitum tokens are Solana-only as of 9 Nov 2026).

## Acceptance criteria (for "performs as advertised")

- Spectre: full CRM + AI + audit.  
- Architect: Score execution with evidence.  
- SCALVS: agent with tools and memory.  
- Data Exchange: opt-in packaging, listing, sale with 85% rev-share, Firmament consent audit, collectors for all software products.  
- All new code type-checks and has tests.  
- Encryption at rest: every product stores content under 512-bit material in two AES-256-GCM layers, and data written before the change still opens. See `docs/ENCRYPTION.md` and `packages/if512`.  
- No product is claimed production-complete until deployed.

## Labyrinth *LBRNTH

Infinitum Corporation® client repository capability: `packages/lbrnth`. Backend SDK with org isolation, roles, versioned code/artifacts, branches/tags, file-level diff, CID consent plus plan gating, hash-chained audit and encrypted single-writer persistence. Not deployed; UI/Git hosting and distributed storage are follow-ons. [Integration contract](packages/lbrnth/README.md).

### Labyrinth product connections

Cumulus ID-authenticated repository API and explicit save/load adapters are wired
through the existing product libraries and host applications. No website edits or
deployments. Five brands remain registry-only; library adapters are not claimed as
new deployed apps. [Full inventory, identity mapping and rollout gaps](docs/LBRNTH-INTEGRATIONS.md).

### Drone inventory and historical telemetry backend

`packages/drone-backend` and the existing +SPCTR CID host now provide backend-only
private inventory, bounded selected MAVLink observation archival, historical reads,
product-filtered lineage, and archival LiDAR/sonar occupancy with advisory
clearance for DAEMON, SLUG, ORBIS, POLLEN and Flower.
This is administrative/retrospective software, not flight control or mission
planning. Mapping does not command a vehicle, approve an engagement, or integrate
military editions, and it does not change existing autonomy.
No hardware compatibility, deployment or operational readiness is claimed.
[API, provenance and remaining gaps](packages/drone-backend/README.md).


### Every product feed, and what HRVST keeps

HRVST has a collector head for every software product, in packages/hrvst/src/*.ts next to the
registry that says what each one may collect. Wiring is a two-line job per product (wire() with a
transport and the owner's consent store); the heads that are already called from a product's own code
are +SPCTR (pps/spectre/src/server/hrvst-routes.ts), VEIL (pps/veil/server/hrvst.ts),
ei�det�ic (packages/eidetic/src/hrvst.ts), FABRIC, Cumulus and METATRON. The rest have a head, a
test and no caller yet.

What crosses is metadata per product: deal outcomes and mailbox volume (+SPCTR), tab and memory load
(VEIL), source class and match counts (ei�det�ic), thread counts and call lengths (FABRIC), vault path
and action (Cumulus), forecast feature vectors (METATRON). Content never crosses � FABRIC's message
bodies, Cumulus file bytes and HRVST packet payloads stay where they are.

Military editions (?THER, E(O)N, ODIN�) are military: true: HRVST holds their data for the owner and
the platform gateway refuses it. packages/hrvst/src/wiring.ts reports which products are wired and
which are military, so the survey cannot drift from the registry.
