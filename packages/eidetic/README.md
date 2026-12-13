# @infinitum/eidetic

ei·det·ic identity intelligence for authorized sources. This package does not implement biometrics. A subject is stored as a pseudonymous key.

Sources declare a class, a lawful basis, and what they can answer. A source that is unauthorized, stale, or the wrong kind is skipped and the resolution says why. The military feed (`mil-feed`) answers a handle only after a person is named in `reviewer`. Until then the outcome is `human-review` and nothing from that feed is copied into the attributes.

`releaseMilitaryMatch` returns no match unless consent was recorded and a reviewer id is present. It still returns an empty list: there is no biometric comparator here.

```bash
pnpm --filter @infinitum/eidetic test
pnpm --filter @infinitum/eidetic typecheck
```
