# SLUG

Military ground vehicle software for resupply, casualty evacuation, reconnaissance and network relay inside ODIN. Outputs are advisory. SLUG has no engagement and no weapon interface.

```bash
pnpm --filter @infinitum/slug test
pnpm --filter @infinitum/slug typecheck
```

Perception, occupancy, sonar, slope and the ODIN/ARGUS report shapes are imported from `@infinitum/drone-backend`. Mission checks and the runtime interlock are imported from `@infinitum/autonomy`. The product notes are in [docs/SLUG.md](../../docs/SLUG.md). License notes are in [THIRD_PARTY.md](./THIRD_PARTY.md).
