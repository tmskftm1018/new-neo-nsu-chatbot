# Offline reviewed-edition QA command | development only

New Neo's installed app, normal desktop/local-server startup, UI, private profile and network settings are not involved. This command creates no listening service, reads no history/credentials, makes no source/provider calls, does not navigate to any link, and never updates the original files or your app. It checks the real desktop `notice` and `open` handlers with in-memory test adapters. The run without a reviewed capability deliberately has no approved dataset; the difference is **offline wiring**, not a school accuracy score or a production launch.

## What the operator needs

1. A **separately trusted curator** must independently verify each publisher-owned exact attachment, parent notice, title, edition, and observation timestamp; supply a version-1 approvals JSON and its expected lowercase SHA-256 via an **independently trusted handoff**. This is the same approval contract as [publisher-edition-proof.md](publisher-edition-proof.md), wrapped as `{"schema":1,"editions":[...]}`. Per-document `sha256` values inside that pinned registry bind the exact approved bytes. An upload, self-declared URL/checksum, or registry and checksum from the same unverified bundle is not acceptable. Digests are not school signatures. The CLI has no automated way to identify the human curator. Use `synthetic-fixture` for test data, never label it `curator-verified`.
2. Keep this registry **outside** the separate locally stored originals directory. Use canonical absolute native local paths, not symlinks, junctions, UNC, network-mounted folders or alternate data streams. Use a directory you control and that another process cannot mutate during the run; the tool is not a filesystem sandbox or a scanner. Copies in the directory use the exact `id.pdf` name from the curator, not the display filename. It does not enumerate unapproved filenames or read anything other than exact approved names. No registry is pulled from the app or network. Limit: 8 approved entries, 64 KiB registry, 8 MiB and 45 text-only physical pages per PDF, 24 MiB combined.

## Run

From `desktop`, with the normal dependencies already available, run `npm run build` to build the existing native parser, then run with Node 24+:

```sh
node scripts/local-edition-qa.mts --registry "/absolute/pinned-approval.json" --registry-sha256 "<independently-provided-64-hex-pin>" --originals "/absolute/approved-originals" --trust curator-verified --year 2025 --semester 2
```

The operator chooses only a year and semester. It repeats one typed, explicitly archival question about the first application deadline in the saved course-registration handbook. No arbitrary prompt or URL can be supplied. If any approved original is unreadable, incomplete, mismatched, over the limits or unsupported, QA is blocked rather than quietly treating other candidates as the only versions. If all admissions succeed but the requested term is absent, lacks the supporting field, or has competing versions, there is no claim. A saved edition never establishes current rules.

Output is one JSON record containing only readiness, aggregate counts and closed enums. `ready / archived-evidence / proof-added / page-authorized` means the equivalent offline default query had no proof, the opted-in real handler had one verified passage, its exact physical page was authorized by the open handler, and another page was denied. `ready` by itself can mean an honest miss; read `decision` and `proofs`. Any blocked internal transport/provider/credential attempt is a QA failure, never a retry. The built parser's logs, literal text, filenames, notices and links are not printed. Exit `0` indicates QA completed as designed (including an honest miss), not that a document answered a question. At exit the isolated capability, in-memory index and optional test history disappear.

To demonstrate with generated Korean PDFs, without official documents or outward requests:

```sh
npm run build
node --test --test-name-pattern='offline CLI|offline QA executable' test/publisher-edition-proof.test.mts
```

That test starts this command and checks that output contains no sensitive strings. The synthetic literal and exact source/page checks were originally established in the desktop action tests. None of these results claims real school corpus coverage, unknown-question accuracy or a live Windows UI check.
