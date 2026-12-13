# @infinitum/nav

Shared vehicle-state Kalman filter for GNSS and GNSS-denied navigation. SLUG and the ORBIS confined-space survey in `@infinitum/drone-backend` both use it. The filter estimates a pose. It does not command a vehicle, approve a route, or engage.

State is position and velocity on two axes (ground) or three (air), with an optional heading. Prediction integrates acceleration or an odometry displacement. A velocity update — wheel speed, visual odometry, optical flow, ICP motion, or airspeed — corrects velocity and, through the position-velocity covariance, tightens position. That is the GNSS-denied path: position itself is not measured. Covariance uses the Joseph form. An innovation whose NIS exceeds the chi-square gate is rejected.

`navHealth` reports the 95% position error. At or above `degradedSigma95M` the state is `degraded`. `navigationMargins` grows clearance and lost-link standoff by that error.

```bash
pnpm --filter @infinitum/nav test
pnpm --filter @infinitum/nav typecheck
```

No third-party source is vendored. See [THIRD_PARTY.md](./THIRD_PARTY.md).
