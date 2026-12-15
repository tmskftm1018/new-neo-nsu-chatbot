# Offline Korean OCR cover observation | no authority or citations

This is a separate developer diagnostic. It only accepts independently approved, locally available PDF bytes already pinned to the existing publisher/parent/attachment/edition contract. A self-provided title, URL or checksum is not authority. The original is copied and hashed **before** any decoding. It never opens later pages, follows links, reads attachments, runs document action/script APIs, enables PDF annotations/XFA, or changes an app/index/answer. It returns closed status enums only, never OCR characters, an image, a link, a quote, an answer, or an edition receipt.

The isolated process opens **only physical page 1** in PDF.js. It rasterizes a maximum 1,600 pixels on a side / 1.9 million output pixels (PDF embedded image ceiling 4 million pixels; PNG output 8 MiB); local native canvas is required. PDF input is limited to 32 MiB, one OCR attempt per approved observer, a maximum 15 seconds, and a 192 MiB JavaScript old-generation heap limit (not an OS-level native/WASM memory guarantee). If the process errors or has not returned at the deadline it is terminated, including its same-process WASM worker.

The locally installed `@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz`, Tesseract.js Node worker and core are required and are already app dependencies/assets. Provide an explicit native local training directory, not a URI, no file cache/writes and no CDN/model downloads. The subprocess and nested worker inherit an HTTP/fetch/socket blocker. If the local runtime is missing, the result is `decoder-unavailable`, never a download. The Korean font requirement in the test is for drawing a **synthetic image**, not reading a real PDF.

An OCR line is only a corroboration if it compares exactly to the approved title after NFC and whitespace removal, occurs once, no extra OCR line appears to state another year, and recognized line and word confidences clear strict thresholds. This does not establish that every possible competing text was recognized adequately. Any unrelated, uncertain, conflicting, unsupported or too large result remains unverified. Even `corroborated` always reports `grantsAuthority:false` and `usableForCitation:false`. The observer has no route into verified publication evidence. The existing source policy, text-only window and title validator are unchanged.

```sh
cd desktop
node --test --test-name-pattern='offline Korean OCR cover' test/publisher-edition-proof.test.mts
```

That command draws real image-only Korean PDF fixtures locally; Windows needs its installed Malgun Gothic Bold to render the toy and cloud uses Noto Sans CJK. It is not a real school-copy, app launch, approval or coverage claim.

## Safer future native witness / quarantined layout checks

If independently authorized for the **same original** and fixed edition, an operator may pre-register one exact non-cover physical page as the publisher/title/year witness, in addition to the distinct parent/attachment/digest approval. Native literal PDF.js evidence on that exact page is stronger than OCR. Require the exact expected scope, physical page and text-native publisher/title/edition, and refuse opaque or conflicting witnesses. No search snippets, redirected URL identity, arbitrary page probing, nearest matching title, or classifier can create that approval. This helper does not implement or turn on such a route.

Without an independent native/curated binding, a separately approved quarantined check could inspect just the designated physical page for **format feasibility**, reporting only booleans or counts (native text available, opaque, positioned text runs, candidate structure) for the same byte digest. Do not emit page text, header or cell values, URLs, images or links, or register it in evidence/history. Do not use a positive OCR cover as authorization for the second check. No such page check or public request is executed here.
