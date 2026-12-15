-- Operator-only read-only aggregate preflight; not a migration or API.
-- Run in approved QA or authorized Primary audit. No identifiers or amounts returned.
-- Legacy tax snapshots are review evidence, not permission to retroactively charge VAT.
-- Void reversals, tax eligibility, accounting amounts, GL posting and physical prints
-- need separate end-to-end UAT. Link presence does not establish GL completeness.
-- Empty data is NOT_EXERCISED, never a pass. Scope joins by tenant + branch + ID.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '10s';
WITH recent AS (
 SELECT id,tenant_id,branch_id,status,direction,total_minor,base_minor,vat_minor,tax_state,tax_snapshot,finance_document_id
 FROM public.recycling_transactions
 WHERE created_at >= now()-interval '30 days' AND created_at < now()
), entries AS (
 SELECT e.tenant_id,e.branch_id,e.transaction_id,count(*) AS n,sum(e.debit_minor) AS debit,sum(e.credit_minor) AS credit
 FROM public.recycling_accounting_entries e JOIN recent r
 ON (r.tenant_id,r.branch_id,r.id)=(e.tenant_id,e.branch_id,e.transaction_id)
 GROUP BY 1,2,3
), reviewed AS (
 SELECT r.*,e.n,e.debit,e.credit,d.id AS scoped_document_id
 FROM recent r LEFT JOIN entries e
 ON (r.tenant_id,r.branch_id,r.id)=(e.tenant_id,e.branch_id,e.transaction_id)
 LEFT JOIN public.finance_accounting_documents d
 ON (r.tenant_id,r.branch_id,r.finance_document_id)=(d.tenant_id,d.branch_id,d.id)
)
SELECT count(*) AS transactions_checked,
 count(*) FILTER(WHERE status='posted') AS posted_checked,
 count(*) FILTER(WHERE status='posted' AND direction='sell') AS posted_sales_checked,
 count(*) FILTER(WHERE status='posted' AND direction='buy') AS posted_purchases_checked,
 count(*) FILTER(WHERE status='posted' AND base_minor IS NULL AND vat_minor IS NULL AND tax_state IS NULL AND tax_snapshot IS NULL) AS legacy_tax_snapshot_review,
 count(*) FILTER(WHERE status='posted' AND NOT ((base_minor IS NULL AND vat_minor IS NULL AND tax_state IS NULL AND tax_snapshot IS NULL) OR
   (base_minor IS NOT NULL AND vat_minor IS NOT NULL AND tax_state IS NOT NULL AND tax_snapshot IS NOT NULL AND base_minor>0 AND vat_minor>=0 AND total_minor=base_minor+vat_minor AND tax_state IN ('no_vat','vat_recorded') AND (tax_state='vat_recorded' OR vat_minor=0)))) AS tax_shape_review,
 count(*) FILTER(WHERE status='posted' AND n IS NULL) AS missing_local_entries_review,
 count(*) FILTER(WHERE status='posted' AND n IS NOT NULL AND debit IS DISTINCT FROM credit) AS local_entry_balance_review,
 count(*) FILTER(WHERE finance_document_id IS NOT NULL AND scoped_document_id IS NULL) AS finance_scope_review,
 count(*) FILTER(WHERE status='posted' AND scoped_document_id IS NOT NULL) AS posted_finance_links,
 CASE WHEN count(*) FILTER(WHERE status='posted')=0 THEN 'NOT_EXERCISED' ELSE 'REVIEW_COUNTS_AND_RUN_UAT' END AS recycling_evidence,
 CASE WHEN count(*) FILTER(WHERE status='posted' AND scoped_document_id IS NOT NULL)=0 THEN 'NOT_EXERCISED' ELSE 'REVIEW_LINKS_AND_RUN_UAT' END AS finance_link_evidence
FROM reviewed;
ROLLBACK;
