# Offline acquisition planner | simulation only

The production catalogue already refreshes listings against saved revisions, caps concurrent lookups, and preserves previous results after a failed refresh. Guide coverage also prioritizes outstanding sites and can later retry failed entries. The question investigation budget is for missing answer fields. None of those mechanisms authorizes a new run, counts pre-reserved physical attempts under a pre-approved intake scope, or applies this experiment's explicit stop policy. This module does not replace or extend any of them. It neither fetches nor grants permission to fetch.

## Independent inputs

Supply two independent curator handoffs: (1) versioned registry bytes and expected SHA-256 for exact official authorities/known canonical source identities; (2) a distinct, time-limited run plan and independently approved expected SHA-256, including registry digest, unique run ID, scope grants, physical and per-authority ceilings, plus whether control signals stop the whole batch or that exact authority. These are trust handoffs out of band; a self-computed digest or search result is not authority. A synthetic fixture may be used in development only. This plan currently handles exact existing scope-pinned static HTML/menu identities. It automates selection **among them**, not approval of new arbitrarily observed endpoints. Supporting a whole new list or board would require its own independently approved bounded scope/identity contract, not a wildcard here.

Supply bounded metadata snapshots only: previously verified original identities and versions with observed times, and fresh independently confirmed exact identity, public visibility and publisher revision or pinned original-body hash. An unclear listing or day-only HTML date isn't enough for a version. Actual body text, external URLs in results, credentials, request construction, profile, statistics about school coverage, and schedule/automatic retry are all outside this module.

## Behavior and offline audit

- Exact unchanged, fresh verified originals are skipped. A truly new identity, changed version, or exact unchanged but stale **body** schedules one opaque slot only under a fresh confirmed public observation. A stale listing/unknown visibility does not authorize a body refresh. Historical metadata remains separately available; the planner never asserts current policy. An archive-only run makes no plan. Canonical aliases, conflicting duplicates, incorrect owner and unresolved sightings cannot donate work slots; identical observations collapse to one.
- Ordering is deterministic: changed version, then new document, then stale body; ties use exact authority and source ID. The specific ceiling(s) are applied before reservations, with no replacements after failure. Same pinned run and same metadata (even reversed input order) return the same in-memory audit and attempt ledger. A changed input for the same run ID is rejected. The cap is per-process; there is no durable execution/restart ledger, process scheduling, app bootstrap or network integration.
- Reserving a planned slot charges a physical attempt **before** a simulated call even if it fails. Only one slot can be in flight. There is no refund, retry or newly planned alternate. Simulated auth, CAPTCHA, denial or 429 freezes the batch unless the distinct run explicitly chose an authority-only stop. In that case only the distinct already-approved and already-planned other authority may proceed; the frozen authority never resumes, and a second name on the same origin is not a new authority.

From `desktop` use an offline generated test:
```sh
node --test test/offline-acquisition-plan.test.mts test/exact-static-menu.test.mts test/attested-native-html.test.mts
```

A fixed synthetic candidate set has six approved public identities. Comparing an eager one-read-per-identity plan to this one gives **6 → 3 planned slots** (three unchanged skipped; one changed, one new, one stale body). There are zero real reads; this is a scheduling demonstration, not accuracy, real-source coverage, saved cost, a new collection approval or a production rollout.
