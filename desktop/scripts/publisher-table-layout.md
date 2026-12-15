# Local PDF table proof | separate development observation

The inline app and the ordinary PDF window preserve physical pages but return flattened text. That text does not prove that a value and a column header or row key are related. This pilot adds a strictly opt-in positioned observation for **one** explicitly selected page within the existing approved, digest-matched PDF window. No app startup, index, launch, site read, OCR, model, or existing excerpt contract changes.

A developer with an already approved unsplit original, and an independently identified table design, requests an ordinary window with an additional `tablePage` inside that interval. The developer must know the **exact caption, the exact subsequent end marker, each exact displayed header in display order (two or three), and all displayed row keys in that bounded section**. None are treated as asserted values; the worker must observe them in the original. Example shape, for an imagined table:

```ts
const result = await reader.readWindow(id, approvedOriginalBytes,
  {scope, start: 50, end: 50, tablePage: 50}, signal);
if (result.state === "partial-window") {
  const row = reader.tableRow(result.receipt, {
    page: 50, section: "Example caption", closing: "Next exact heading",
    headers: ["Group", "Check-in time", "Location"],
    rowKeys: ["A", "B"], rowKey: "A",
  });
}
```

The trial uses native PDF.js horizontal text-item coordinates, not decoded reading order. Header X positions anchor each body cell; baselines must have a real gap, cells must left-align and not overlap, and all bounded rows must match their observed keys with every cell present. A multiword item may only be reconstructed through a short **observed PDF.js spacer** with both geometric edges on the same baseline; never by concatenating across an implicit gap. Rotated, nonhorizontal/RTL runs, malformed geometry, big or opaque pages, repeated labels/keys, extra or incomplete rows, merged or wrapped cells, and nonunique section anchors are refused by this strict layout or marked unavailable. This is deliberately not a general PDF-table parser: numeric cells right-aligned under left-aligned headers, marked tables without a known end, cross-page tables, arbitrary columns, and many valid complex documents are unsupported. Only geometry is observed, not style rules or semantic meaning from surrounding pages.

`positioned-row-observation` returns exact per-cell PDF.js literals with the observed header, specific row key, section caption, physical page and approved source/digest. It never combines rows or declares a current, unique, comprehensive or school-wide claim. Its proof binds one true historical reading, not a value from an adjacent row or a policy in another semester. This is not a production evidence decision or an accuracy figure.

To verify on synthetic PDFs only, run from `desktop`:

```sh
node --test --test-name-pattern='publisher PDF table|bounded PDF window' test/publisher-edition-proof.test.mts
```
