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

## NASA, Ames, cFE and other space software (reviewed 2026-12-12)

Eligible licenses were Apache-2.0, BSD, MIT and NOSA. No ITAR/EAR-marked file
was copied. GPL, MPL and unlicensed trees were not copied.

### Ported

| Repo | Path | Commit | License | Port |
|---|---|---|---|---|
| [nasa/astrobee](https://github.com/nasa/astrobee) | `localization/point_cloud_common/include/point_cloud_common/point_to_plane_icp_params.h` (gates used by `point_to_plane_icp.h`) | `bf43a42d5f89bf0679e51ab25e7a9b7800313e9c` | Apache-2.0 | `src/mapping/point-to-plane.ts`. Median-distance factor, normal-angle rejection, fitness limit, and a point-to-plane solve. Astrobee and PCL are not dependencies. |
| [NeoGeographyToolkit/StereoPipeline](https://github.com/NeoGeographyToolkit/StereoPipeline) | `src/asp/PcAlign/SlopeAspect.cc` | `f028d112ae32cc4643f568c136fd4e779d1f54f5` | Apache-2.0 | `src/mapping/landing.ts`. Slope is `atan(hypot(dx, dy) / 2)` in degrees, the file's Zevenbergen-Thorne / GDAL (MIT) approximation. The landing result is advisory and does not command a landing. |
| [nasa/cFE](https://github.com/nasa/cFE) | `modules/msg/fsw/src/cfe_msg_ccsdspri.c` and `modules/msg/fsw/inc/ccsds_hdr.h` | `7a319cd2e18cf77dc6d854962935b2b0d2cc654a` | Apache-2.0 | `src/ccsds.ts`. Primary-header masks and `length + 7` sizing. Docket GSC-19,200-1. Command packets are rejected. |

### Reviewed and not reused

| Source | License seen | Why it was not copied |
|---|---|---|
| `github.com/spacex` | n/a | Personal account (Michael Williams), not SpaceX. No LiDAR, sonar or mapping repository in the public listing. |
| `github.com/teslamotors` | mixed | No LiDAR/sonar/mapping library. `linux` is GPL-2.0 and was not copied. See the Tesla section above. |
| `esa/pykep`, `esa/pygmo2` | MPL-2.0 | Not in the allowed license set. Interplanetary design, not drone occupancy. |
| `esa/pagmo2`, `esa/polyhedral-gravity-model`, `esa/NASA-breakup-model-cpp` | GPL-3.0 | GPL. Not copied. |
| `AVSLab/basilisk` | ISC | Not in the allowed license set. |
| `nasa/trick`, `nasa/nos3` | no SPDX (`NOASSERTION`) | No license to rely on. Not copied. |
| `nasa/GMAT`, `CS-SI/orekit` | Apache-2.0 | Mission-design / orbit libraries. Not copied into this backend. |
| `nasa/fprime` `Svc/Health` | Apache-2.0 | Component ping watchdog. Not a mapping or range filter. Not copied. |
| `nasa/astrobee` PCL ICP class | Apache-2.0 wrapper around PCL | The wrapper was not vendored. Only the rejection gates and the point-to-plane objective were ported. |
| Ingenuity / Mars Helicopter | none found | No public flight-software repository under `nasa` or `nasa-jpl` in this search. |
| DLR-RM public repos sampled | various | No permissive LiDAR occupancy or hazard library vendored. |
| `nasa-gibs`, `NASA-AMMOS/MMGIS` | Apache-2.0 for MMGIS | Map viewers, not a point-cloud registerer. Not copied. |

