# POS-118 floor status outlines — 2027-01-01 ICT

Scope: Ramkhamhaeng 118, sales screen floor-plan view only. The existing
`is-pos118-status-contrast` guard requires all visible table rows to match the
configured branch; the existing `is-hua-floor` class additionally limits
the override to floor view. Missing/mixed branch rows fail closed.

| Existing authoritative status | Floor outline | Status text |
| --- | --- | --- |
| available | light green `#4d9968` | green |
| occupied / ordering | orange `#ea580c` | dark orange |
| pending_payment | dark orange `#9a3412` | dark orange |
| reserved / disabled | existing purple / slate | existing text color |

White neutral table surfaces; unfilled status labels on each table. At the
customer's request, hide the redundant top status-color legend only in POS-118
sales floor view; retain individual table status text and all zone/view controls.
List view (including its legend) and all other branches retain their original
styles. The authoritative status, including return to available after
settlement/cleanup, is not changed or inferred from the frontend. Selection
outline, QR indicator, geometry, and click handlers are unchanged.

No database migration, API change, transaction change, print path change,
native binary change, or new network request. Roll back by reverting this
isolated CSS patch (and associated regression test/documentation). Verify on
a real POS-118 iPad before claiming physical acceptance.
