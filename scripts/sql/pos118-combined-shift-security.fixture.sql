-- Disposable schema supplement for the exact #862 synthetic schema, not Production.
\set ON_ERROR_STOP on
ALTER TABLE public.shifts ADD COLUMN opened_by uuid;
ALTER TABLE public.orders ADD COLUMN created_at timestamptz;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS method text, ADD COLUMN IF NOT EXISTS received_by uuid;
ALTER TABLE public.pos_sessions ADD COLUMN user_id uuid, ADD COLUMN role text, ADD COLUMN expires_at timestamptz;
CREATE TABLE public.users_profiles(id uuid PRIMARY KEY,is_active boolean NOT NULL);
CREATE TABLE public.user_branch_roles(user_id uuid,tenant_id uuid,branch_id uuid,role text);
CREATE TABLE public.print_jobs(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,order_id uuid,idempotency_key text);
ALTER ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA app,public TO service_role;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO service_role;
