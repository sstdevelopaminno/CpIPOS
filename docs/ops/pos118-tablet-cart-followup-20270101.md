# POS-118 tablet cart follow-up — 2027-01-01 ICT

Owner requested the three screenshot follow-ups after the Production deployment
of PR #900. Verified main and previous Production commit:
`577bfee55f50efd5092f70ecbbceeab72d490284`.
Recovery deployment: `dpl_Hwh7sAQxdyxkm6E1N76jMx52scJz`.
New development scope is explicitly POS-118; this is not approval to deploy this
new work or bypass the release gates.

- In the existing server-scoped POS-118 cart drawer, enlarge edit/delete
  touch targets from 30px to 44px, separate them by 7px, and increase the
  quantity-edit pencil target to 40px. Existing click actions remain unchanged.
- Both kitchen and direct-print modes on the exact station use the Thai
  "ยืนยันการสั่งอาหาร" label, with neutral busy/no-new-items labels and
  consistent checkout/price-recovery instructions. No handler/disabled guard,
  order/print submission, payment, or KDS configuration changes.
- Browser-only tablets lacked the existing native-bridge-based drawer dismissal.
  Extend *only* table-browser drawer visibility/close to the exact tenant,
  branch, device ID and code, retaining the previous native behavior.
  Explicitly close on confirmed successful empty or approved active table bill
  cancellation; failures retain the cart/feedback. The existing cancellation
  endpoint, approval, table reset, refresh, and other table state remain intact.
- Additional owner screenshot follow-up: move the existing gray table/bill
  status feedback just below the bill number within the same summary frame.
  Preserve the print failed/unknown warning in that frame, accessible live
  status, original text/state, and no duplicate placement. A single optional
  presentation-only slot in the shared payment panel is populated exclusively
  by the exact POS-118 station; other and specialized workflows keep their
  prior placement and no extra elements. No payment, order or print handlers
  changed.

- Web and existing WebView UI only. No native contract or binary changes,
  database/migrations, polling changes, customer settings, or printer actions.

Owner-approved protected-source scope: the sales module blob changes
`33fcfea5d8abe56fb6dc7bde442f9bc59334dfb0` to
`c43696fe606deab15f8a2f0775c1114bccc415ef`. Only the corresponding Core
and print-critical manifest entries change. The additional screenshot
follow-up updates the same sales blob from
`c43696fe606deab15f8a2f0775c1114bccc415ef` to
`d31659d7ea3f55fcdcd4342c18909e73f69293b4` (the optional
summary slot is in the unpinned payment panel). Existing baseline provenance
and gate stay intact. No other protected source changed.

Local source-verified targeted tests: 43 pass (cart/quantity, checkout,
payment return, manual confirmation, print-only/ingredient scope, new
cancel-success/failure, scoped summary placement and cross-scope fixture tests). Git diff check.
Full project CI/typecheck/lint/build and real tablet visual/UAT remain
release gates. Verify portrait and landscape, both print modes, cancel empty
and approved active bills, rejected cancel, reopening a table, payment and
printing, and other tenant/device scope. Do not create live test sales;
use synthetic fixtures or owner-supervised controlled UAT. No Vercel Preview.
Deploy only after separately authorized and final main CI succeeds. Roll back
to the verified prior Production deployment if necessary; no business-data
rollback or replay of print jobs.
