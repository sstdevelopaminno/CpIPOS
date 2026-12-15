-- Operator-only aggregate reconciliation preflight, NOT a migration.
-- Run manually in an approved isolated QA environment or authorized read-only Primary audit.
-- Never add this script to migration runners or expose it through the Data API.
-- No tenant identifiers, order identifiers, personal records or amounts are returned.
-- Review counts are diagnostic, not automatic stock refunds, write-offs or accounting entries.
-- A zero journal count means NOT_EXERCISED, not a passing Finance release.
-- Rolling 30-day window; stock/payment rows are associated with orders in that window.
-- Cross-scope joins use tenant + branch + object ID (and currency for journals).
-- Payment status 'paid' and current grand_total/subtotal fields verified in Primary.
-- Requires existing canonical tables. Do not manufacture missing tables to pass this check.
-- A nonzero count requires evidence review; zero counts never replace tenant-isolation,
-- historical recipe snapshots, credit-note/VAT, AR/AP and authenticated browser UAT.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '10s';
WITH
recent_orders AS (
  SELECT id, tenant_id, branch_id, status, subtotal, grand_total, total_amount
  FROM public.orders
  WHERE created_at >= now() - interval '30 days' AND created_at < now()
),
line_totals AS (
  SELECT i.tenant_id, i.branch_id, i.order_id, sum(i.line_total) AS total
  FROM public.order_items i
  JOIN recent_orders o ON (o.tenant_id, o.branch_id, o.id) = (i.tenant_id, i.branch_id, i.order_id)
  GROUP BY 1, 2, 3
),
paid_totals AS (
  SELECT p.tenant_id, p.branch_id, p.order_id, sum(p.amount) AS total, count(*) AS n
  FROM public.payments p
  JOIN recent_orders o ON (o.tenant_id, o.branch_id, o.id) = (p.tenant_id, p.branch_id, p.order_id)
  WHERE p.status = 'paid'
  GROUP BY 1, 2, 3
),
cancelled_net AS (
  SELECT m.tenant_id, m.branch_id, m.ref_id, m.ingredient_id
  FROM public.stock_movements m
  JOIN recent_orders o ON (o.tenant_id, o.branch_id, o.id) = (m.tenant_id, m.branch_id, m.ref_id)
  WHERE o.status = 'cancelled' AND m.ref_table = 'orders'
    AND m.movement_type IN ('sale_deduction', 'sale_void_restore')
  GROUP BY 1, 2, 3, 4
  HAVING sum(m.quantity_delta) <> 0
),
journal_totals AS (
  SELECT j.id, j.tenant_id, j.branch_id, j.currency, j.debit_total_minor, j.credit_total_minor,
    count(l.id) AS n, coalesce(sum(l.debit_minor), 0) AS debit,
    coalesce(sum(l.credit_minor), 0) AS credit
  FROM public.finance_accounting_journals j
  LEFT JOIN public.finance_accounting_journal_lines l
    ON (j.tenant_id, j.branch_id, j.id, j.currency) = (l.tenant_id, l.branch_id, l.journal_id, l.currency)
  WHERE j.posted_at >= now() - interval '30 days' AND j.posted_at < now()
  GROUP BY j.id, j.tenant_id, j.branch_id, j.currency, j.debit_total_minor, j.credit_total_minor
),
duplicate_postings AS (
  SELECT tenant_id, branch_id, posting_key
  FROM public.finance_accounting_journals
  WHERE posted_at >= now() - interval '30 days' AND posted_at < now()
  GROUP BY 1, 2, 3
  HAVING count(*) > 1
)
SELECT
  (SELECT count(*) FROM recent_orders) AS orders_checked,
  (SELECT count(*) FROM recent_orders WHERE status = 'completed') AS completed_orders_checked,
  (SELECT count(*) FROM recent_orders o LEFT JOIN line_totals l
    ON (o.tenant_id, o.branch_id, o.id) = (l.tenant_id, l.branch_id, l.order_id)
    WHERE o.subtotal IS NULL OR abs(coalesce(l.total, 0) - o.subtotal) > 0.01) AS subtotal_review,
  (SELECT count(*) FROM recent_orders o LEFT JOIN paid_totals p
    ON (o.tenant_id, o.branch_id, o.id) = (p.tenant_id, p.branch_id, p.order_id)
    WHERE o.status = 'completed' AND p.n IS NULL) AS completed_missing_paid_rows,
  (SELECT count(*) FROM recent_orders o LEFT JOIN paid_totals p
    ON (o.tenant_id, o.branch_id, o.id) = (p.tenant_id, p.branch_id, p.order_id)
    WHERE o.status = 'completed' AND (coalesce(o.grand_total, o.total_amount) IS NULL
      OR abs(coalesce(p.total, 0) - coalesce(o.grand_total, o.total_amount)) > 0.01)) AS payment_total_review,
  (SELECT count(*) FROM cancelled_net) AS cancelled_order_ingredient_pairs_review,
  (SELECT count(*) FROM (SELECT DISTINCT tenant_id, branch_id, ref_id FROM cancelled_net) s) AS cancelled_orders_review,
  (SELECT count(*) FROM journal_totals) AS journals_checked,
  (SELECT count(*) FROM journal_totals
    WHERE n = 0 OR debit <> credit OR debit <> debit_total_minor OR credit <> credit_total_minor) AS journal_balance_review,
  (SELECT count(*) FROM duplicate_postings) AS duplicate_posting_keys_review,
  CASE WHEN EXISTS (SELECT 1 FROM journal_totals) THEN 'REVIEW_COUNTS_AND_RUN_UAT' ELSE 'NOT_EXERCISED' END AS finance_evidence;
ROLLBACK;
