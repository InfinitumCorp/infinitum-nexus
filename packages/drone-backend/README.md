# Drone inventory and telemetry archive backend

By **Infinitum Corporation®**. Backend only; not deployed.

Administrative inventory and selected historical observations for **DAEMON, SLUG,
ORBIS, POLLEN and Flower**. Product definitions come from
`packages/hardware/src/catalog.ts` and `PRODUCT-DELIVERY.md`, not invented aircraft
specifications. Flower is a base station. A namespace is not a hardware integration.

This is **not** a ground-control station, autopilot, combat integration or flight
operations service. It has no outbound vehicle transport, commands, mission upload,
routing, targeting, swarm tasking, EW resilience or firmware actions. Military
product editions are not integrated. No existing mission/autonomy code is changed.
LiDAR and sonar support below is archival occupancy and advisory clearance. It
does not arm a vehicle, approve a course of action, or open a socket to ODIN or ARGUS.

## Real runtime

`+SPCTR` mounts `POST /api/drones/{daemon|slug|orbis|pollen|flower}` against its
existing operator-configured `suite.labyrinth`. Missing storage/auth/origin returns
503. No new listener, account provider or deployment is created.

For another Fetch-compatible host:

```ts
import { droneBackend } from "@infinitum/drone-backend";
const handle = droneBackend(suite.labyrinth); // trusted server-owned CidLabyrinth
const response = await handle(request);
```

The Node adapter `serveNodeDroneBackend(req, res, auth, origin)` takes a trusted
operator origin. It never trusts Host/forwarded headers to decide the origin.
HTTPS is required except loopback development.

## Authorization and state

Every call requires an **explicit opaque CID or short-lived repository bearer**
in Authorization. Cookies alone never authorize this API. The existing CID login
and `/api/labyrinth` consent/provision/token flow remain the onboarding boundary.
No new consent, role or paid-plan grant happens in this package.

`CidLabyrinth` rechecks session revocation/expiry, current org, repository role,
LBRNTH read/write consent and the separate paid-plan authority on each operation.
The product namespace comes from the URL, never a body org/CID/product claim.
Repository handles, keys and tokens are not persisted by this package. Operators
must use the authoritative CID host, not independently populated CID stores.

Inventory and log records are immutable versioned JSON artifacts in the existing
Labyrinth repository. Updating a logical file creates a new commit, not an in-place
mutation. All writes require `expectedHead` (null only at initial head); stale
updates return 409. No second in-memory fleet database is created.

## JSON actions

Each POST uses `Content-Type: application/json`. Unknown fields are rejected.
`repo` is an existing private Labyrinth repository ID; create it through the
existing authenticated repository API first.

| action | Additional fields | Result |
|---|---|---|
| `register` | `repo`, `vehicle`, `systemId`, `componentId`, `expectedHead` | Labyrinth commit of `fleet/<vehicle>.json`; domains are air/land/base |
| `fleet` | `repo` | Current main head and at most 64 inventory records |
| `telemetry` | `repo`, `vehicle`, `registrationCommit`, `log`, `frames`, `expectedHead` | Commit of `logs/<vehicle>/<log>.json`; `frames` is canonical base64 of complete MAVLink frames |
| `load` | `repo`, `vehicle`, `commit`, `kind: "fleet"` | Historical registration JSON |
| `load` | `repo`, `vehicle`, `commit`, `kind: "logs"`, `artifact` | Historical selected-observation JSON |
| `lineage` | `repo` | Product-filtered changed paths, author, time and commit/parent IDs within latest 100 main commits |
| `lidar` | `repo`, `vehicle`, `registrationCommit`, `log`, `expectedHead`, `frame` | Commit of `maps/<vehicle>.json`. `frame.model` is `generic` (metres `[x,y,z]`), `velodyne` (azimuth/elevation/range), `ouster` (ring, azimuth, range millimetres, beam altitudes) or `livox` (cartesian millimetres plus offset). At most 1024 returns, 0.3–40 m |
| `sonar` | `repo`, `vehicle`, `registrationCommit`, `log`, `expectedHead`, `phase`, `frame` | Same map file. `phase` is `cruise`, `low-altitude`, `landing` or `close-quarters`. Multi-beam ultrasonic ranges. Response includes an advisory |
| `map` | `repo`, `commit` (hash or null for latest head), `vehicle` (id or null to fuse), `format` (`json`, `pcd` or `ply`), `at` (`{x,y,z}` or null) | Occupancy query or ASCII PCD/PLY of occupied cell centres. Readable commits are the latest 100 on `main` |
| `publish` | `repo`, `commit`, `vehicle` (id or null to fuse) | ODIN external reports, ARGUS observations and a map layer. `transport` is `none`: nothing is sent |
| `confined` | `repo`, `vehicle`, `registrationCommit`, `log`, `expectedHead`, `survey` | ORBIS only. Archives `surveys/<vehicle>/<log>.json`. `survey.task` is `map_interior` or `structure_scan` and `survey.operatorId` is required. GNSS is not applied. A clearance under 0.4 m is a hold advisory. An optional `survey.datum` adds ODIN position reports and ARGUS observations; without it the survey stays in local metres. `transport` is `none` |

`arm`, `launch`, `navigate`, `mission`, `target`, `setMode` and `signal_sniff` stay rejected.
Map artifacts set `controlAuthority: false`, `senderVerified: false`,
`engagement: "none"` and `operatorApprovalRequired: true`. A sonar advisory
(`clear`, `hold`, `abort-landing`) is a label for an operator. It does not grant
approval and it is not a vehicle command.

## LiDAR and sonar mapping

Perception lives in `src/mapping/` and is archived beside fleet records. A scan
is decoded into a sensor-frame cloud, registered to the previous cloud with
point-to-point ICP (Horn), and inserted into an octree occupancy map (log-odds
hits and misses, 0.5 m leaves, 128 m cube). Curvature splits the scan into edge
and planar points in the LOAM style; those counts are stored, and the aligner
itself is ICP. Sonar beams are median- and jump-filtered, then carved into the
same octree. Near-field, landing and close-quarters returns become obstacles.

Several vehicles fuse by adding log-odds in one shared local east-north-up frame.
This package does not estimate a global datum. The uploader supplies
`frame.datum` (`originLat`, `originLon`, `originAltM`) when a geographic feed is
required. Poses are unverified uploads (`senderVerified: false`).

`publish` also attaches a landing-slope advisory (`candidate` or `no-site`).
That advisory uses the Ames Stereo Pipeline centered slope and does not command
a landing. `registerPointToPlane` is the Astrobee-style point-to-plane aligner.
`decodeSpacePacket` reads a CCSDS telemetry primary header and refuses command
packets. `summarizeMcap` reads an uncompressed MCAP using the record layout
from Anduril `mcap-rs` (Apache-2.0). Lattice SDK files were not copied: that
license is not Apache, BSD, or MIT. Sources, commits and licenses are in
[THIRD_PARTY.md](THIRD_PARTY.md).

## GNSS-denied vehicle state

LiDAR registration feeds `@infinitum/nav`. Each converged scan after the first is a velocity measurement (`velocity:icp`) from the pose delta over the timestamp gap. A scan that does not converge is predicted and not corrected, so the covariance keeps growing. A downward sonar beam (elevation below about −60°) is an altitude measurement on a 3D filter, treated as height above the local datum plane. SLUG uploads use the 2D filter. The filter does not move the occupancy rays; those still use the registered pose. It does not command the vehicle.

`publish` copies the position covariance, the 95% error ellipse, and the last Kalman gain onto the ODIN position report. Command-core drops unknown fields, so the same summary is also in `detail` (`sigma95`, `nav`, `ellipse95`). `navMcapBase64` is an uncompressed MCAP with `/nav/pose`, `/nav/covariance`, and `/nav/kalman_gain`. `summarizeMcap` lists those channels. A 95% position error at or above the filter threshold is `navState: "degraded"`.

`publish` builds three payloads and stops:

- **ODIN command-core** `ExternalReport` records (`json:drone-lidar` position for
  a callsign that ODIN already knows, plus one `contact` at confidence 0.5).
  Command-core opens an unidentified-contact decision only at confidence 0.55
  after reports fuse, and only a commander signature approves a course of action.
  One contact at 0.5 is drawn as a track and does not open that decision. This
  service never emits `approve`.
- **ARGUS Observe** observations in the reference detector shape (`detection_id`,
  `sensor`, `lat`, `lon`, `alt_m`, `raw_class`, `confidence`, `is_potential_threat`).
  Obstacles are `unknown` and `is_potential_threat: false`, so the reference
  fusion engine does not raise a defense alert. `localArgus.detections` matches
  `@infinitum/argus` (`x` east, `y` north, label `obstacle`) for the in-repo tracker.
- **Map layer** `infinitum.drone-backend.map-layer.v1`: occupied cell centres in
  local metres and WGS84. ODIN's current feed gate drops unknown fields, so this
  layer is not ingested until ODIN adds one. See [DRONE-BACKEND.md](../../docs/DRONE-BACKEND.md).

No Open3D, PCL or OctoMap package is linked. The octree, ICP and exporters are
independent. Tesla's public GitHub organization had no reusable LiDAR, sonar or
mapping source; nothing from it is vendored. See [THIRD_PARTY.md](THIRD_PARTY.md).

All paths have the server prefix `products/<product>/`. Identifiers contain only
ASCII letters/digits/underscore/hyphen, maximum 64 characters. Device IDs must be
1–255. Fleet registration references are historical bindings, **not proof of
hardware identity**; authorized callers can update them. Source IDs in an uploaded
packet must match the selected registration version.

## Protocol subset

Independent receive-only MAVLink v1/v2 decoding supports:

- HEARTBEAT (0; CRC_EXTRA 50): reported mode/status, not permission to act.
- SYS_STATUS (1; CRC_EXTRA 124): battery percentage, voltage and current, preserving
  unknown sentinels as JSON null.
- GLOBAL_POSITION_INT (33; CRC_EXTRA 104): degrees, MSL and relative metres,
  NED metres/second, null unknown heading. Relative altitude is **not** assumed AGL.

CRC and lengths are checked before decoding; v2 truncated trailing zeros are
restored. Unknown messages and all v2 incompatibility flags, **including signed
frames**, are rejected unless the request also sends `signingKey` (canonical
base64 of 32 bytes) and the trailer matches. The check is the first-party SLUG
heartbeat trailer. A mismatch, a missing key, or any other incompat bit is
rejected. `signatureVerified` is true only when every frame in the batch
matched. `senderVerified` stays false, and the key is not stored.

A telemetry submission is a bounded datagram of complete frames, **not a raw TCP
stream** or a `.ulg`/`.bin` flight log importer. A batch fails atomically on any bad
or unsupported frame. Limit: 32 KiB/64 frames per batch; HTTP JSON cap: 128 KiB,
enforced on streamed/chunked bodies too. No decompression or network connection to
a vehicle occurs. Logs contain normalized selected observations, not raw radio
packets; records explicitly state `senderVerified: false`, `controlAuthority: false`.
Sequence numbers and boot time are observations only: replay/ordering is **not**
used as live flight authority, and an authorized user may archive the same batch
again at a newer CAS head. There is no anti-replay guarantee for physical sources.

## Deployment and assurance limits

- TLS ingress, upload deadlines, connection limits and rate limiting must be
  configured by the host. Body-size limits do not replace those controls.
- Real trusted gateways/device enrollment, transport signing verification,
  field/SITL tests, durable multi-writer storage, billing, backup/KMS operations and
  organization onboarding remain operator work.
- Existing Labyrinth single-writer/capacity/storage constraints apply. A persistent
  snapshot must never be placed on ephemeral Vercel storage.
- Lineage is recorded provenance, not an externally anchored attestation or a
  claim that the uploaded physical observations are truthful. A parent outside the
  100-commit window is omitted from path-change comparisons.
- No raw telemetry is exported to the public Data Exchange.

Run `pnpm --filter @infinitum/drone-backend test` and
`pnpm --filter @infinitum/drone-backend typecheck`. Runtime route regressions are in
`apps/spectre/src/server/drone.http.test.ts`. Research/license notes:
[DRONE-BACKEND.md](../../docs/DRONE-BACKEND.md).
