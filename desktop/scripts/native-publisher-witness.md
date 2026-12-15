# Native interior edition witness | developer-only

A blank or image-only first page cannot manufacture a text edition identity. This separate local tool lets a trusted curator independently pin **one already observed physical title/publisher page** of the exact archived original, for example physical p4. It is not a page discovery routine. Search result snippets, a PDF hostname/name, OCR, a claimed title from a query, or a self-generated checksum do not establish publisher authority. A trusted curator must independently verify the canonical registered notice, publisher, actual attached PDF, exact title and term scope, observation time, and full original digest. Keep the immutable approved plan and its separately authenticated expected SHA-256 under that curator's control. The hash verifies the supplied bytes against the claimed binding; the human/source trust handoff is external to this tool.

`makeNativePublisherWitness(planJSONBytes, separatelyVerifiedPlanSHA256)` takes an exact schema-1 JSON with:

- `approval`: the existing valid approved edition, including exact publisher/notice/PDF URL, digest, trust and term or year-only scope.
- `attestation`: independent `kind:"independent-publisher-parent-attachment"` with the same publisher, parent, PDF, full SHA-256, edition title, and observation time.
- `witnessPage`: one physical page beyond 1, `witnessPublisherLine`: exact labeled publisher wording in that native page, and `observationPage`: one separately pinned physical page beyond 1, different from the witness.

All these settings are fixed before answering anything. `verify(originalBytes, signal)` reads only p1 and the fixed witness, after checking the full digest and 32 MiB cap. It permits an actually opaque p1, not unreadable or contradictory native text. At the witness it demands unique exact native title and role-bound publisher lines and rejects different academic years, editions, unknown cohort scope, competing publisher labels or mishandled title. It never OCRs/substitutes another page. A successful, process-local branded receipt cannot be reconstructed from JSON or accepted by the existing window/app. `observe(receipt, sameOriginalBytes, selectedLiteral, signal)` checks the full digest again and verifies the supplied literal only on the single separately pinned observation page. It returns a partial page observation with exact source and physical numbering, not a verified unique/current claim or a production citation. Both steps are independently time-bounded (12 seconds each) under the existing local worker limits and read no other evidence pages; after one attempt each the developer must stop.

`inspectQuarantinedPdfPage` is deliberately separate. From a separately authorized local file of the supplied exact digest, it may inspect one explicitly designated physical page for format feasibility with an opaque cover. It emits only physical page/count, native-text availability, bounded position count, and `officialAuthority:false`; no literals, sources, rows, thumbnail, links, or receipt accepted by the observation path. An unavailable parent cannot turn this into evidence.

Neither tool obtains a PDF, approves a source or edition, treats archived policy as current, updates/install the app, or uses OCR, external transport, or Gemini. Native text and the curated witness must actually be checked from appropriate approved bytes, not assumed from an index preview. There has been no verification of the real archived school PDF for this path.

From `desktop`, exercise the exact local synthetic suite including image-only p1, native p4 and p25:

```sh
node --test --test-name-pattern='native pinned interior edition|bounded PDF window|publisher PDF table|offline Korean OCR cover' test/publisher-edition-proof.test.mts
```
