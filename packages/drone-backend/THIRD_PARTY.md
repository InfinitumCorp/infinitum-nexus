# Third-party notice — `@infinitum/drone-backend` mapping

No third-party mapping source is vendored in this package.

## Tesla public GitHub (`github.com/teslamotors`)

Reviewed 2026-12-12. The public organization includes `light-show`,
`react-native-camera-kit`, `custom-wraps`, `linux`, `roadster`, `informed`,
`fleet-telemetry`, `buildroot`, `vehicle-command`, `ttpoe`, `fixed-containers`,
`dashcam`, `liblithium`, `coreboot`, `ansible_puller`, `kafka-helmsman`, `qt`,
`LVCS`, `express-pprof-middleware` and `helm-charts` (plus forks such as
`linux` and `buildroot`). A code search for LiDAR, sonar, ultrasonic, octomap
and point-cloud terms across `org:teslamotors` returned no hits. None of those
repositories is a permissive LiDAR, ultrasonic or occupancy-mapping library.

`teslamotors/linux` is a kernel tree (GPL-2.0). It was not copied. No Tesla
file, header or snippet is included here.

## Algorithms implemented here

| Behavior | What this package does | What was not imported |
|---|---|---|
| Occupancy octree | Independent log-odds octree (hit/miss, clamp, ray carve) | OctoMap (BSD-3-Clause) is not a dependency and its source is not copied |
| Scan registration | Horn point-to-point ICP, plus azimuth-ordered curvature counts | LOAM, PCL and Open3D are not dependencies and their source is not copied |
| PCD / PLY | ASCII headers and vertex rows from the published file layouts | PCL's writers are not copied |
| LiDAR frames | Generic cartesian metres, spherical range (Velodyne-style), range millimetres plus beam altitude (Ouster-style), cartesian millimetres plus offset (Livox-style) | Vendor SDKs are not imported. The names describe the sample layout only |
| Sonar | Multi-beam range, median/jump filter, advisory labels | No ultrasonic firmware is imported |
| ODIN / ARGUS feeds | JSON that matches the external report and observation fields those services already accept | No code from `InfinitumCorp/odin`, `odin-command-core`, `argus-odin-reference` or `argus-military-reference` is copied into this package |

MAVLink handling remains the independent decoder described in
[DRONE-BACKEND.md](../../docs/DRONE-BACKEND.md).
