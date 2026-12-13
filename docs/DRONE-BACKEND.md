# Drone backend scope, research and provenance

Infinitum Corporation® — research checked 2026-11-07. Repository work only.
No marketing-site modifications, Vercel changes, deployment or merge.

## Infinitum product mapping

Evidence: [`hardware/catalog.ts`](../packages/hardware/src/catalog.ts),
[`autonomy/platforms.ts`](../packages/autonomy/src/platforms.ts),
[`PRODUCT-DELIVERY.md`](../PRODUCT-DELIVERY.md).

| Product | Existing definition | Backend capability in this PR |
|---|---|---|
| DAEMON | Autonomous aircraft family | Air-domain inventory, selected observation archival, historical reads and provenance |
| SLUG | Autonomous land drone | Same, land-domain registration |
| ORBIS | Collision-tolerant spherical drone | Same, air-domain registration, plus confined-space interior surveys (`action: "confined"`) that coast on the shared GNSS-denied filter. `signal_sniff` is refused |
| POLLEN | Palm-sized drone swarm | Same, per-unit records only; no swarm-control implementation |
| Flower | Smart base station for POLLEN | Same, base-domain registration; no charging/docking firmware implementation |

NEMESIS appears among hardware concepts in the delivery document, but has no
concrete catalog/profile or planning envelope. No interface or purpose is invented
for it. EON is a wearable and ARGUS a separate sensor product, not fleet vehicles.
The supplied website-source product pages are now generic references rather than
usable specifications; only existing repository product definitions are used.

## Public Ukraine-war platform inventory — background only

This is a high-level, non-exhaustive inventory, not procurement, tactical advice
or operational analysis. It records public reporting, not independently verified
current deployment/availability. No combat source code was pulled or integrated.
“No verified stack found” means this review found none; it does not prove absence.

| Publicly reported platform | Maker / attribution | Public reusable aircraft stack verified in this review? | Evidence / repository |
|---|---|---|---|
| SHARK / PD-2 | Ukrspecsystems | No permissively licensed model-specific stack verified | [Reported makers](https://kyivindependent.com/10-ukrainian-drone-makers-to-watch/); [2026 reporting](https://www.france24.com/en/live-news/20260312-from-kyiv-to-uk-ukrainian-drone-production-spans-europe) |
| Raybird | Skyeton | No permissively licensed model-specific stack verified | [Reported makers](https://kyivindependent.com/10-ukrainian-drone-makers-to-watch/) |
| Vampire, often called Baba Yaga | Skyfall | No permissively licensed model-specific stack verified | [Reported makers](https://kyivindependent.com/10-ukrainian-drone-makers-to-watch/) |
| Vector | Quantum Systems | No permissively licensed model-specific stack verified | [Public reporting](https://www.politico.eu/article/germany-drone-quantum-systems-ukraine/); this is not a claim that Vector uses our selected upstream stacks |
| Lancet | ZALA | No reusable permissive aircraft stack verified; no code sought | [Reuters inventory](https://www.reuters.com/world/europe/russia-parade-drones-it-uses-against-ukraine-red-square-state-tv-reports-2025-05-09/) |
| Orlan-10 / Orlan-30; Geran-2 | Russian systems; model/vendor mapping not independently established here | No reusable permissive aircraft stack verified; no code sought | [Reuters inventory](https://www.reuters.com/world/europe/russia-parade-drones-it-uses-against-ukraine-red-square-state-tv-reports-2025-05-09/) |

The implementation below is generic administrative inventory and retrospective
telemetry storage. It does not extend combat drones, operational reconnaissance,
EW-resilient flight, targeting, guidance, autonomy or weapons delivery.

## Public stack review and exact provenance

Only public PX4 and MAVSDK repositories were cloned, sparsely, into a research
scratch directory outside Nexus; no submodules/vendor code were imported. We
studied telemetry unit conventions and unknown-value handling, not operational
control plugins. No upstream runtime dependency was added.

| Source | Revision / license reviewed | What was applied |
|---|---|---|
| [PX4/PX4-Autopilot](https://github.com/PX4/PX4-Autopilot) | `95a0c23482329183d932ac99da00faa7e8d63143`, root BSD-3-Clause; individual file header reviewed | [GLOBAL_POSITION_INT stream](https://github.com/PX4/PX4-Autopilot/blob/95a0c23482329183d932ac99da00faa7e8d63143/src/modules/mavlink/streams/GLOBAL_POSITION_INT.hpp) confirms degree/metre/NED wire scaling. No code copied. |
| [mavlink/MAVSDK](https://github.com/mavlink/MAVSDK) | `3bde667fc2bf5f621bd14a48451a467f3efe6a38`, BSD-3-Clause | [Telemetry implementation](https://github.com/mavlink/MAVSDK/blob/3bde667fc2bf5f621bd14a48451a467f3efe6a38/cpp/src/mavsdk/plugins/telemetry/telemetry_impl.cpp) confirms position units and unknown-heading handling. Independent TS decoder uses null. No code copied. |
| [MAVLink serialization specification](https://mavlink.io/en/guide/serialization.html) and [common messages](https://mavlink.io/en/messages/common.html) | Published wire-format facts; [FAQ](https://mavlink.io/en/about/faq.html) distinguishes MIT generated headers | Independent bounded v1/v2 parsing with CRC_EXTRA and v2 zero restoration. No generated headers, XML files or generator code vendored. Test CRC oracle uses a separate bit-at-a-time recurrence and standard check value. |
| [ArduPilot](https://github.com/ArduPilot/ardupilot) | GPLv3 family; excluded | No source copied, dependency added or firmware adaptation made. |
| [QGroundControl](https://github.com/mavlink/qgroundcontrol) / [Auterion](https://github.com/Auterion) | Not assumed permissive as a whole; review file-specific licenses before any future reuse | No source/dependency imported and no proprietary Auterion product code sought. |

Root repo licensing does not guarantee every submodule is identically licensed.
The two research checkouts were not vendored. Attribution here acknowledges source
review, not endorsement or aircraft compatibility certification.

## Requested company survey: public does not mean reusable

| Company | Verified public surface | Decision |
|---|---|---|
| Palantir | [Official collection](https://palantir.github.io/), [Blueprint Apache-2.0 license](https://github.com/palantir/blueprint/blob/master/LICENSE) | Blueprint is UI and irrelevant to backend-only work. No Palantir dependency/source copied. Simple typed inventory records and commit lineage are independent generic data-management patterns, not a Foundry/Ontology implementation. |
| Anduril | [Public organization](https://github.com/anduril), [Lattice SDK license](https://raw.githubusercontent.com/anduril/lattice-sdk-python/master/LICENSE) | Reviewed license limits SDK use to compatible Lattice implementations; not a permissive open-source license. No SDK or military task/entity application code copied, cloned or integrated. |
| SpaceX | [SpaceExplorationTechnologies](https://github.com/SpaceExplorationTechnologies), [Starlink router repository](https://github.com/SpaceExplorationTechnologies/starlink-wifi) | Search results identify GPL router releases; the indexed gen2 release URL and raw-file lookups returned 404 during direct checks, so current gen2 contents were not verified. No router code is imported or treated as permissive; no proprietary payload application code was sought. `github.com/spacex` is an unrelated personal account, not provenance for SpaceX technology. No Starlink/mesh-routing implementation claimed. |
| Mach Industries | [Public verified organization](https://github.com/machindustries) showed zero public repositories in this review | No code available to reuse was verified; no similarly named company/person repository substituted. |

## Capability-level provenance

- Inventory and product namespaces: existing Infinitum hardware catalog plus
  independent JSON schema/API code; no third-party implementation copied.
- Selected flight observations: published MAVLink protocol facts, cross-checked
  against permissive PX4/MAVSDK telemetry source; independent decoder, no new
  external dependency or license notice copied into production source.
- Versioned storage and provenance: existing CID/Labyrinth commit/CAS model from
  PR #26; independent product-filtered lineage view. Not Palantir or Anduril code.
- Authorization: existing opaque CID session verification plus explicit repository
  roles, consent and separate paid-plan authority. No identity-header shortcuts.

Operational mission planning, autonomous deconfliction, swarm control, combat
sensor/entity fusion, EW-resilient communications and weapon-specific adaptations
are deliberately not implemented. Existing autonomy packages remain unchanged.
LiDAR and sonar occupancy added later is archival and advisory; it does not
command a vehicle or approve an engagement. See the mapping section below.

## LiDAR, sonar and ODIN / ARGUS feeds (2026-12-12)

Scope stayed in `@infinitum/drone-backend`. Sister repositories were cloned
read-only under `/tmp` for their message shapes and were not modified:

| Repository | What was read | What this package emits |
|---|---|---|
| `InfinitumCorp/odin-command-core` | `ExternalReport` in `src/core/feeds.ts` (`source`, `kind`, `lat`, `lon`, `detail`, optional `callsign`, `confidence`, `affiliation`, `time`). `checkReport` drops unknown fields. `orient.ts` opens an unidentified-contact decision only when fused confidence is at least `0.55`. `decide.ts` `approve` requires a commander and a signature before any task. | `publish` → `odin.reports`: one `position` per vehicle and at most one `contact` at confidence `0.5`. No `approve`, no task, no socket. |
| `InfinitumCorp/odin` | Exercise picture tracks are grid strings (`TrackView`). Feeds project those tracks. There is no occupancy layer. Human approval remains `decide(role, course, "approve")` for a commander. | No exercise-picture writer. Command-core is the feed boundary. |
| `InfinitumCorp/argus-odin-reference` and `InfinitumCorp/argus-military-reference` | `sim/feeds.py` / `datasets/sample_observations.jsonl` observations: `detection_id`, `sensor`, `lat`, `lon`, `alt_m`, `velocity_mps`, `heading_deg`, `raw_class`, `confidence`, `spectrum_anomaly`, `is_potential_threat`. `SimulatedDetector.detect` reads those fields. `ArgusFusionEngine` raises a defense alert only for `is_threat` or class `uas`, and the alert text stays advisory. | `publish` → `argus.observations` with `is_potential_threat: false`. Obstacles use `raw_class: "unknown"`. Own pose uses `raw_class: "vehicle"`. |
| `packages/argus` in this repo | `Detection` is `{ sensorId, t, x, y, label? }` into `FusionEngine.ingest`. The engine has no engagement API. | `publish` → `localArgus.detections` with label `obstacle` or `vehicle`. |

`mapLayer` (`infinitum.drone-backend.map-layer.v1`) carries occupied cell centres.
ODIN will ignore it until the follow-ups below exist. Geographic conversion uses
the same equirectangular scale as command-core `project` (110574 m/deg latitude,
111320 m/deg longitude) so a datum inside the default exercise area stays inside
that area. The formula is reimplemented here; the command-core file is not copied.

### Changes required on the ODIN / ARGUS side (not made here)

1. **Occupancy overlay.** Command-core should accept `infinitum.drone-backend.map-layer.v1` as a picture layer and draw it without calling `orient.ingest`, so voxels do not become unidentified-contact decisions.
2. **Callsign registry.** A `position` report is rejected unless `callsign` is already an own asset (`no own asset called …`). Register the drone callsign in ODIN. This package does not create assets.
3. **Optional obstacle class.** ARGUS reference fusion has no occupancy class. `unknown` plus `is_potential_threat: false` is the compatible feed. A dedicated `obstacle` class would be an ARGUS change.
4. **Exercise ODIN picture.** `InfinitumCorp/odin` still has no voxel track. Wiring the command-core map layer into that picture is separate work.
5. **Approval stays put.** Do not auto-approve decision points that a later, higher-confidence feed might open. `approve` remains a commander action.

### Tesla and other mapping code

Public `github.com/teslamotors` repositories were listed and searched for LiDAR,
sonar, ultrasonic, octomap and point-cloud terms. No reusable permissive mapping
source was found. GPL kernel trees were not copied. OctoMap, PCL, Open3D and
LOAM were not added as dependencies; the octree, ICP and PCD/PLY writers in
`src/mapping/` are independent. Details: [THIRD_PARTY.md](../packages/drone-backend/THIRD_PARTY.md).

### Verification for this slice

`pnpm --filter @infinitum/drone-backend test` and `typecheck`. Synthetic clouds
and sonar returns cover decode, occupancy, ICP, fusion, export, advisories, the
HTTP archive/publish actions, and a fixture of the ODIN feed gate plus
`@infinitum/argus` `FusionEngine`. No vehicle, radio or ODIN deployment was contacted.

## Space-software survey (2026-12-12)

Only Apache-2.0, BSD, MIT and NOSA-compatible code was eligible. Nothing
ITAR/EAR-marked was copied. GPL, MPL, ISC and unlicensed trees were not copied.

| Source | Commit | License | What was ported |
|---|---|---|---|
| [nasa/astrobee](https://github.com/nasa/astrobee) `localization/point_cloud_common/include/point_cloud_common/point_to_plane_icp_params.h` | `bf43a42d5f89bf0679e51ab25e7a9b7800313e9c` | Apache-2.0 | Median-distance and surface-normal correspondence gates, plus a point-to-plane linear step, in `src/mapping/point-to-plane.ts`. PCL is not linked. |
| [NeoGeographyToolkit/StereoPipeline](https://github.com/NeoGeographyToolkit/StereoPipeline) `src/asp/PcAlign/SlopeAspect.cc` | `f028d112ae32cc4643f568c136fd4e779d1f54f5` | Apache-2.0 | Zevenbergen-Thorne slope (the file's GDAL MIT approximation) in `src/mapping/landing.ts`. Advisory only. |
| [nasa/cFE](https://github.com/nasa/cFE) `modules/msg/fsw/src/cfe_msg_ccsdspri.c` | `7a319cd2e18cf77dc6d854962935b2b0d2cc654a` | Apache-2.0 | CCSDS primary-header masks and size offset in `src/ccsds.ts`. Command packets are rejected. |

Reviewed and not ported: `github.com/spacex` is a personal account (not SpaceX) with no mapping code. `esa/pykep` is MPL-2.0. `AVSLab/basilisk` is ISC. `nasa/trick` and `nasa/nos3` have no SPDX license. `nasa/GMAT` and `CS-SI/orekit` (Apache-2.0) are mission-design libraries and were not copied. `nasa/fprime` `Svc/Health` is a component ping watchdog, not a mapping algorithm. ESA GPL trees (`pagmo2`, `polyhedral-gravity-model`) were skipped. No Ingenuity flight-software repository was found under `nasa` or `nasa-jpl`. DLR-RM public repos reviewed in this pass are robotics utilities, not a permissive hazard or LiDAR library to vendor.

Anduril Lattice SDKs were re-read on 2026-12-12. Their LICENSE is the Lattice SDK Agreement (not Apache/BSD/MIT): use is limited to Lattice-compatible implementations, derivative works of the SDK are forbidden, and section 14.5 states US export restrictions. No Lattice file was copied. `anduril/mcap-rs` `LICENSE.md` is Apache-2.0; `summarizeMcap` follows its magic, opcodes, and little-endian record framing and does not decompress chunks. Palantir Blueprint, Plottable, Conjure, and the Foundry/Gotham SDKs were not added: the UI and chart libraries do not serve this backend, and the service clients expect Palantir credentials. The MIT alerting-strategy framework maps detections to MITRE ATT&CK and was not applied to occupancy advisories.

## Verification and remaining work

The new package tests protocol corruption/length/signature rejection, units,
sentinels, caps, real CID passkey sessions, revocation/expiry, paid-plan denial,
consent denial, cross-org/product isolation, CAS conflicts and historical artifact
reads. Two real HTTP host regressions cover mounted routes and unconfigured fail-
closed behavior. Final verification: **449 workspace tests pass**, including **18**
new package tests and **2** new host-route tests; all workspace typechecks pass.
Semgrep `p/typescript` + `p/security-audit`: **0 findings**, 89 applicable rules
across all 9 changed/new TypeScript files; no scan errors. Commands exited 0.

No aircraft, radio, device, fleet, SITL or external CID service was contacted.
Only simulator/admin backend behavior is verified. Hardware gateway enrollment,
protocol signing support, other dialects, `.ulg`/`.bin` import, durable distributed
storage, KMS/backups, ingress controls and production operations remain gaps.
