# Archived PDF page-window reader | developer-only, not an answer route

Use only with an independently approved, already-local, byte-identical published original and the existing [edition approval](publisher-edition-proof.md). The custodian must bind the actual public publisher/notice/PDF attachment, exact edition title, observation time, exact SHA-256 and trust independently of the requester. A user-supplied URL, fake cover/title, digest alone, renamed ordinary upload, unsupported guide alias, or semantically related edition does not establish that authority. A synthetic approval is always labeled as such. The workspace has no real school PDF for this reader.

Node 24+ developer API, after obtaining a qualifying PDF through a separate authorized process:

```ts
const reader = makePublisherWindowReader([independentlyApprovedEdition]);
const result = await reader.readWindow(independentlyApprovedEdition.id, authorizedOriginalBytes, {
  start: 48, end: 54, // inclusive, the original physical PDF numbering
  scope: {mode: "fixed-edition", publisher: independentlyApprovedEdition.publisher,
    kind: independentlyApprovedEdition.kind, year: independentlyApprovedEdition.year,
    semester: independentlyApprovedEdition.semester},
}, signal);
if (result.state === "partial-window") {
  // No page text is printed merely by asking to inspect the selected window.
  // For a locally identified candidate quote, verify it on that exact page:
  const checked = reader.excerpt(result.receipt, {page: 50, quote: selectedLiteral});
}
```

The supplied original is capped at 32 MiB and copied and SHA-256 checked in full before starting the parser. There is no file discovery, remote loader, environment secret, OCR, page rendering, document script/form/action API, attachment handling or publisher URL request. PDF.js reads a text stream from the original physical page 1 to compare its title, then only the explicitly selected physical pages via `getPage(n)`. Local installed font/CMap data are the only available support; the worker refuses HTTP/fetch. Node worker budgets include 192 MiB old and 32 MiB young JS heap, stack 4 MiB (not an OS-level native allocation sandbox), at most 2,000 declared physical pages per PDF, 8 requested physical pages per window, 3 decode attempts/24 physical page reads including covers per reader, and 12s per window / 25s aggregate decoding time. Each page is bounded by 12,000 extracted characters, each decode by 48,000; a clipped, opaque, unavailable or restricted page never yields an excerpt. The worker is terminated on deadline or cancellation. This does not prove a large PDF fits the byte/page/decoding constraints until independently observed.

All results remain explicitly **partial**, even if the requested interval happens to span the whole PDF. An excerpt is a literal from a checked page, not a verified unique value or a response to a question. A competing value could be on an unchecked page (or explicitly in another checked window). There is no command to combine results into an asserted answer, infer the latest version or claim absence/coverage outside the requested pages; no history, index, bookmark, installed QA launcher or production route accepts these receipts. The standard inline path retains 8 MiB/45 pages and is unchanged. Neither a PDF's printed page label nor splitting the file can move an original page citation; the authoritative parent and exact PDF URL plus its physical page are bound to the unsplit digest.

Run the deterministic gate without any school file, network, provider, or app installation:

```sh
cd desktop
node --test --test-name-pattern='bounded PDF window' test/publisher-edition-proof.test.mts
```
