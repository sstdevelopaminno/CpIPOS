# CPI cloud PostgreSQL preflight — draft infrastructure for #720

This PR deliberately does not change the frozen #720 candidate, register a migration, deploy or post stock. The unprivileged job tests a schema-only restore with synthetic data and RLS on PostgreSQL 17. It is not production-equivalent restore evidence.

Before merging/dispatching the protected authentication job, the owner must review the exact workflow, verify GitHub Actions quota, configure environment `pos-schema-readonly` with required reviewer and main-only deployment branch restriction (no admin bypass), and set environment-scoped variable `CPI_SCHEMA_PREFLIGHT_ENABLED=true` only after verification. Configure `CPI_SCHEMA_DATABASE_URL` exclusively in that protected environment, using a least-privilege read-only database identity, correct project and TLS verify-full with trusted CA. Never share the URL in chat, logs or repository. A missing environment secret or enablement must fail. No automatic production dispatch.

Authentication preflight only checks connectivity and read-only transaction mode. It does not assert that the role can export every required object or that SQL cannot override transaction settings. Before adding a production schema dump job, independently review the role's privileges, pg_dump 17 binary provenance, schema/extension dependencies, role/ACL restore strategy, isolation and secure disposal. Never upload raw production schema or data to public artifacts; keep schema only in ephemeral restricted storage. Do not replay divergent migration history.

IT #245 remains separate. Existing IT #243 preflight proves original target identity only, not secure preview. No production release is authorized by this PR.
