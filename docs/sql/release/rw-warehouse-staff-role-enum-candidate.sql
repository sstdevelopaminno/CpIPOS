-- Candidate only. Commit separately from dependent SQL before use. Do not install until all POS role ingress is reviewed.
alter type public.branch_role add value if not exists 'warehouse_staff';
