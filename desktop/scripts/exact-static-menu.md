# Exact static-menu registration validator (offline, development only)

A shared title is not an identity. A navigation listing for a type-5 page is not proof of a publicly readable body. The test helper validates those separately, using an independent, time-limited exact registry and already available captures. No app defaults, profile, cache, endpoint or network method are added or invoked.

## Minimum independent registration

The trusted curator or existing independently verified registry supplies the raw version-1 plan JSON and a separate trusted SHA-256 of those exact bytes. The plan names the exact HTTPS official owner, navigation URL, exact already witnessed canonical page URL, guide family/expected unauthenticated reader role, full ordered **numeric IDs and display labels of each ancestor and the leaf**, static type 5, exact response revision and HTML digest, and time of verification/expiry. Fresh/archived mode is explicit; archived receipts are not admissible in the fresh validator and neither claims that rules are current.

The first stage checks already-observed public, credential-free identical requested/final navigation metadata and a single bounded inline JSON `MENU_LIST` with nested `child_list`. Explicit numeric menu IDs and edges must be present, with no lost parent, repeated ancestor/cycle, globally duplicate ID, ambiguous JSON key, or wrong ancestry. It also requires a literal, visible-declared same-origin hyperlink in the returned navigation HTML that matches the independently pinned canonical address exactly (HTML escaping is allowed; never infer a `%25` page URL). No substring, singleton-type, inferred authority role or nearest-menu fallback. A genuine JavaScript-only navigation with no independently witnessed static link or a tree without stable ancestor IDs falls outside this proof; this experiment cannot assume those fields exist on the real site.

Only after that can a separately observed, exact same-origin public static menu envelope be confirmed. It must be for the already existing advertised read-only menu endpoint **as metadata only**, not an instruction to send a request. Use the native menu decoder's explicit availability, deletion, restriction, type and numeric ID gates, same title, exact independently pinned version with absolute offset, and HTML hash. It rejects claims about an ordinary display-page GET standing in for the menu response, omitted/changed revision or date, login/restriction, credentials, redirect, stale or future timestamps. Any source transport in a later project needs separate authorization; this validator provides none. Stale archived observations require an explicitly archived plan/as-of and still cannot establish today's policy, terms, truth or coverage.

## Offline fixture

```sh
cd desktop
node --test test/exact-static-menu.test.mts test/attested-native-html.test.mts
```

The generated navigation lists two identical displayed titles on different paths and types; it alone cannot choose without independent ancestry/ID and the exact observed href. A separate synthetic desktop action fixture applies the verifier before the existing in-memory guide search and proves same-row native date/amount literals through the real notice action. These tests do not show which real menu the school intended or that any real table was reached. No live source or prior discarded receipt was used.
