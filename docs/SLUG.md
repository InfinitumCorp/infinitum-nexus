# SLUG

SLUG is the military ground vehicle: resupply, casualty evacuation, reconnaissance and network relay. It keeps soldiers off the ground that the mission is trying to avoid. This package is the vehicle software. It does not drive hardware and it does not engage.

The land-domain registration in `packages/drone-backend` is unchanged. SLUG calls that package for perception and for the ODIN/ARGUS feed.

## What it does

| Area | Module | Behavior |
|---|---|---|
| Callsigns | `callsign.ts` | `SLUG-001` … `SLUG-999`. A position report without a callsign is refused. |
| State machine | `vehicle.ts` | `idle`, `mission-loaded`, `en-route`, `holding`, `loading`, `unloading`, `returning`, `e-stop`, `fault`. Mission start and every route change wait for an operator. |
| Missions | `missions.ts` | Resupply (manifest and drops), CASEVAC (litter, priority, medic handoff), reconnaissance (route and observation log), relay (minimum link quality). |
| Navigation | `nav.ts` | 2D cost map, no-go raster, A*, D*-Lite repair, GNSS or the vehicle-state Kalman filter, sonar hold / replan. |
| Perception | `perception.ts` | Shared LiDAR occupancy and sonar filter. Ground class adds slope, step height and negative obstacles. ICP registration is the shared scan matcher, used when GNSS is denied. |
| Comms | `comms.ts` | Signed MAVLink v2 heartbeats, ROS 2-shaped pose and diagnostic messages, mesh health. Lost link holds, then returns on the timer. |
| ODIN / ARGUS | `odin.ts` | Position, mission, cargo, CASEVAC and degraded-link reports. Obstacle contacts stay at the drone-backend confidence cap. ARGUS observations are not threats. Status is also an uncompressed MCAP the shared reader can summarize. |
| Safety | `safety.ts` | E-stop latch, geofence, personnel speed cap, watchdog, two-person CASEVAC release, append-only audit. |
| Fleet API | `api.ts` | `GET` for agent keys. `POST` only for operator keys. A body that names a weapon is refused. |

## Navigation without GNSS

`fuseNavigation` predicts from wheel odometry. While the fix is valid it corrects position. While the fix is denied it does not reuse the stale sample. A velocity measurement — wheel speed, visual odometry, optical flow, ICP motion, or airspeed — is applied with a Kalman gain. Prediction correlates position and velocity errors, so that velocity correction also tightens position. The covariance update is the Joseph form. An innovation whose NIS exceeds the chi-square gate is rejected.

The 95% position error is the largest semi-axis of the position covariance. Past `degradedSigma95M` (25 m unless a vehicle is constructed with another threshold) the vehicle raises `navState: "degraded"` and holds if it was driving and the link is up. Geofence checks inset the fence by that error. A* and D*-Lite take a clearance in metres; pass the same error so blocked cells grow as confidence falls. A lost-link hold reports `holdMarginM` equal to its configured standoff plus the 95% error, and the fence inset grows by that standoff while the link is down.

The filter is an estimate. It does not approve a route and it does not engage.

## Lost link

Silence past the hold timer stops the vehicle. Silence past the return timer drives the already approved home leg. Station-keeping is refused while the link is down. A new waypoint list still needs an operator. The hold standoff widens with position uncertainty, as described above.

## CASEVAC

Pickup is a normal load. Release at the medic handoff needs two distinct operators. One person, or the same person twice, does not release the litter.

## Fleet routes

All routes are under `/api/slug`. Authorization is `Bearer` token. The host supplies the token map. This package does not ship a key.

| Method | Path | Who |
|---|---|---|
| GET | `/api/slug/vehicles`, `/api/slug/vehicles/SLUG-001`, `/api/slug/audit` | agent or operator |
| POST | `/api/slug/vehicles` | operator, body `{ "serial": 1 }` |
| POST | `/api/slug/vehicles/SLUG-001/mission` | operator |
| POST | `/api/slug/vehicles/SLUG-001/approve` | operator, `mission-start` or `route-change` |
| POST | `/api/slug/vehicles/SLUG-001/route` | operator, holds until approval |
| POST | `/api/slug/vehicles/SLUG-001/estop` and `/clear-estop` | operator |
| POST | `/api/slug/vehicles/SLUG-001/ack-fault` | operator |
| POST | `/api/slug/vehicles/SLUG-001/casevac-release` | operator, two ids |
| POST | `/api/slug/vehicles/SLUG-001/tick` | operator, simulation step |

## Tests

`pnpm --filter @infinitum/slug test` runs the unit modules and one scripted resupply, CASEVAC and relay mission against `MockOdin`. Nothing is sent on a network.

## ODIN follow-ups

- Command-core drops a position whose callsign is not one of its assets. Register `SLUG-###` there before treating the feed as an ownship track.
- The occupancy map layer is still advisory. The exercise picture does not ingest it as a layer, same gap the drone-backend feed already documents.
- `@infinitum/drone-backend` archives a signed MAVLink v2 frame only when the request includes `signingKey` and the 13-byte trailer matches this package's heartbeat signature. Without the key, a signed frame is still rejected. `senderVerified` stays false: the check is the archive trailer, not device enrollment. The key is not written into the log.
- Do not task SLUG with intercept or engagement. This package will refuse a body that names one, and it has no such command.
