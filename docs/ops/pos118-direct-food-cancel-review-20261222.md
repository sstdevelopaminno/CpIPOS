# POS-118 direct confirmed food cancellation: review-only

Hua 002 / POS-118 only; existing direct confirmation candidate must be
installed in the disposable rehearsal before this extension. Prior exact
head c2c2902d4d passed all five workflows and Codex review.

One atomic manager action with own PIN and same shared throttle, exact bill
total, reason and explicit no cash or transfer received confirmation. A
different session must be terminal/expired and belong to the same device
and shift; a live cashier bill cannot be taken over. No money moves here.

- An untouched pending job (no attempts, claim, expiry, retry, ACK or failure)
  is marked failed before canonical void/stock restoration/table release.
- A job with an active or otherwise ambiguous queue state is rejected while
  it is in flight. An already terminal printed/failed job requires the manager
  to actually tell the kitchen to stop and affirm that fact; transport ACK
  is not proof that paper or food was produced. No automatic cancellation
  slip, because the original physical result may be uncertain.
- Original job, attempt, session and cancellation audit remain intact. A
  committed cancellation blocks requeue/delete/update of that original job
  and direct food clone. Same request replay only returns recorded outcome.
  Paid orders must use a separate refund workflow. No generic void bypass.

Read-only PRIMARY function shape checked for app.claim_print_jobs_v2,
app.ack_print_job_v2 and app.fail_print_job_v2: all lock the parent job before
recording/updating attempts. Claim uses FOR UPDATE SKIP LOCKED. The cancellation
adapter acquires the job lock before examining attempts so a concurrent claim
cannot be suppressed as untouched. Rehearsal here simulates those states;
full schema and actual competing worker calls plus physical UAT remain
required. No live print or DB mutation.

Still needed: guarded cashier UI/API with accurate manager wording and explicit
manual kitchen confirmation; never auto-replay unknown print. Manual verified
transfer, receipt/shift reconciliation, full schema/independent security
review, controlled migration and POS-118 UAT. The receipt device still needs
real verification. No release or change to other shops in this increment.
