# Third-party notices — `@infinitum/slug`

No third-party source is vendored in this package. No GPL, AGPL, unlicensed, ITAR/EAR-restricted, or Anduril Lattice SDK code is included. The Lattice SDK license forbids derivative works; it was not copied.

## Reused from this monorepo

| Module | What SLUG calls | Notice |
|---|---|---|
| `@infinitum/drone-backend` | Log-odds occupancy octree, LiDAR frame decode, sonar filter, near-field avoidance advice, Zevenbergen-Thorne slope, Horn ICP registration, ODIN `ExternalReport` / ARGUS observation publish, MCAP magic and `summarizeMcap` | [packages/drone-backend/THIRD_PARTY.md](../drone-backend/THIRD_PARTY.md). That file records the Apache-2.0 ports (Astrobee point-to-plane gates, Ames Stereo Pipeline slope, NASA cFE CCSDS, Anduril `mcap-rs` record framing). SLUG does not copy those sources again. |
| `@infinitum/autonomy` | `checkMission`, `evaluate`, geofence geometry, the SLUG energy envelope | First-party. |
| `@infinitum/nav` | Vehicle-state Kalman filter: prediction, Joseph-form update, NIS gate, 95% position error | First-party. See [packages/nav/THIRD_PARTY.md](../nav/THIRD_PARTY.md). No external filter library. |

The MCAP writer in `src/comms.ts` emits the same uncompressed record opcodes and magic the drone-backend reader already accepts. It is not a second copy of `mcap-rs`.

## Algorithms written here

| Behavior | Basis | What was not imported |
|---|---|---|
| A* | Hart, Nilsson and Raphael, 1968 | No library source |
| D*-Lite | Koenig and Likhachev, 2002 | No library source |
| MAVLink v2 signing | Published signing description at mavlink.io. HEARTBEAT id 0, CRC extra 50, ground-rover type 10, signature flag `0x01` | No generated MAVLink headers, no ArduPilot (GPL), no PX4 source |
| ROS 2 field names | `geometry_msgs/PoseStamped`, `nav_msgs/Path`, `diagnostic_msgs/DiagnosticStatus` | ROS 2 is Apache-2.0. No `rclcpp` or message generator output is copied |

The GNSS-denied branch predicts with odometry inside `@infinitum/nav` instead of returning an open-loop integral. `deadReckonPose` remains for comparison. The two-person CASEVAC rule, e-stop latch, personnel speed cap and watchdog are first-party.
