
-- =============================================================================
-- YourPrinter - PRODUCTION REPAIR SCRIPT  (idempotent, additive only)
-- STATUS: NOT APPLIED. Review first; run ONE SECTION AT A TIME, verify, continue.
--
-- Maps to local migration files (unapplied in production per the audit):
--   A -> 0024_webhook_secret_optional      B, C, D, F -> 0025_order_delivery_fixes
--   E -> 0026_pricing_config               (E is a placeholder: 0026 not seen)
--
-- Guarantees: no DROP of tables/columns/policies/triggers, no CREATE OR REPLACE
-- of existing functions, no row rewrites, no RLS changes. Every statement that
-- changes anything is inside its own transaction and safe to re-run.
-- Anything optional or conditional is COMMENTED OUT so running the whole file
-- cannot apply it by accident.
-- =============================================================================


-- =============================================================================
-- PRE-FLIGHT (read-only). Run first and keep the output.
-- =============================================================================

-- P1. Table sizes: confirms plain (locking) index/column DDL is safe.
select 'orders' as tbl, count(*) from public.orders
union all select 'pricing', count(*) from public.pricing
union all select 'shop_payment_settings', count(*) from public.shop_payment_settings;

-- P2. Existing indexes and constraints on orders (look for equivalents before adding any).
select indexname, indexdef from pg_indexes
where schemaname = 'public' and tablename = 'orders' order by indexname;
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.orders'::regclass order by conname;

-- P3. Current state of every column this script touches (expect the audit's findings).
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'shop_payment_settings' and column_name like 'razorpay_webhook_secret_%')
    or (table_name = 'orders' and column_name = 'client_request_id')
    or (table_name = 'pricing' and column_name = 'config'))
order by table_name, column_name;

-- P4. Publication details. puballtables must be false, or ADD TABLE would error.
select pubname, puballtables, pubinsert, pubupdate, pubdelete
from pg_publication where pubname = 'supabase_realtime';


-- =============================================================================
-- SECTION A - Razorpay webhook secret columns become nullable   (file 0024)
-- WHY: the Payment Setup form lets the owner leave "Webhook Secret" blank. While
--      these columns are NOT NULL, saving without one fails with a constraint
--      violation. DROP NOT NULL on an already-nullable column is a harmless no-op.
-- ORDER: must be applied BEFORE deploying the code that saves a null secret.
-- =============================================================================
begin;
alter table public.shop_payment_settings
  alter column razorpay_webhook_secret_enc drop not null,
  alter column razorpay_webhook_secret_iv  drop not null,
  alter column razorpay_webhook_secret_tag drop not null;
commit;

-- A-verify: expect is_nullable = 'YES' on all three rows.
select column_name, is_nullable from information_schema.columns
where table_schema = 'public' and table_name = 'shop_payment_settings'
  and column_name like 'razorpay_webhook_secret_%' order by column_name;


-- =============================================================================
-- SECTION B - Order idempotency (double-submit / retry protection)  (file 0025)
-- WHY: orders.client_request_id is missing. Without it a double click or a retry
--      can create two orders and two Razorpay orders for one checkout.
-- SAFE: nullable column with no default is metadata-only (no table rewrite). All
--       existing rows stay NULL, and the partial unique index ignores NULLs, so
--       it cannot fail on existing data.
-- NOTE: has no effect until the app sends clientRequestId on POST /api/orders.
-- =============================================================================
begin;
alter table public.orders add column if not exists client_request_id text;
create unique index if not exists uq_orders_student_client_request
  on public.orders (student_id, client_request_id)
  where client_request_id is not null;
commit;

-- B-verify: expect 1 column row and 1 index row.
select column_name, data_type, is_nullable from information_schema.columns
where table_schema = 'public' and table_name = 'orders' and column_name = 'client_request_id';
select indexname from pg_indexes
where schemaname = 'public' and tablename = 'orders' and indexname = 'uq_orders_student_client_request';

-- B2 (OPTIONAL, off by default): dashboard sort indexes. Only worthwhile once the
-- orders table is large; check P2 for an equivalent index first, because
-- IF NOT EXISTS matches by NAME only and would not notice a duplicate definition.
-- create index if not exists idx_orders_shop_created    on public.orders (shop_id, created_at desc);
-- create index if not exists idx_orders_student_created on public.orders (student_id, created_at desc);


-- =============================================================================
-- SECTION C - Add orders + notifications to the Realtime publication  (file 0025)
-- WHY: the publication exists but contains no tables, so every postgres_changes
--      subscription (shop dashboard, student tracking, notifications) silently
--      receives nothing. Tables created by SQL are not added automatically.
-- SAFE: only adds membership; refuses to run if the publication is missing or is
--       FOR ALL TABLES. Realtime still applies each subscriber's RLS.
-- LIMIT: delivery works for Supabase-session users only. Staff PIN sessions are
--        not Supabase sessions and still need polling.
-- =============================================================================
begin;
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'supabase_realtime publication is missing - not creating it blindly';
  end if;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and puballtables) then
    raise exception 'supabase_realtime is FOR ALL TABLES - stopping, investigate first';
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders') then
    alter publication supabase_realtime add table public.orders;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;
commit;

-- C-verify: expect two rows, notifications and orders.
select tablename from pg_publication_tables
where pubname = 'supabase_realtime' and schemaname = 'public' order by tablename;
-- Functional check: subscribe as a shop owner, then update a test order's status.


-- =============================================================================
-- SECTION D - Orders replica identity   (file 0025)   ** RECOMMEND: SKIP **
-- CORRECTION to my earlier note: UPDATE events always include the NEW row, so a
-- shop_id-filtered subscription works with the default identity. FULL only adds
-- the OLD row on UPDATE/DELETE (payload.old, or filtering DELETE events). It also
-- writes the whole old row (incl. print_options jsonb) to WAL on every update.
-- Enable only if the frontend actually reads payload.old.
-- notifications does not need it.
-- =============================================================================
-- begin;
-- alter table public.orders replica identity full;
-- commit;

-- D-verify: 'd' = default, 'f' = full.
select relname, relreplident from pg_class
where relkind = 'r' and relname in ('orders', 'notifications') order by relname;


-- =============================================================================
-- SECTION E - pricing.config   (file 0026)   ** PLACEHOLDER: 0026 NOT SEEN **
-- I cannot write this honestly without the column type and default from 0026.
-- If it is jsonb with an empty-object default, the safe idempotent form is:
-- begin;
-- alter table public.pricing add column if not exists config jsonb not null default '{}'::jsonb;
-- commit;
-- A constant default on an existing table is metadata-only on Postgres 11+.
-- CHECK BEFORE APPLYING: pricing has a public-read policy (using true), so any
-- column added here is readable by anonymous users. Confirm config holds nothing
-- private. server price calculation (lib/pricing/calculate.ts) must also be
-- updated if config changes how prices are computed; SQL alone does nothing.
-- =============================================================================
-- E-verify:
select column_name, data_type, is_nullable, column_default from information_schema.columns
where table_schema = 'public' and table_name = 'pricing' and column_name = 'config';


-- =============================================================================
-- SECTION F - Profile creation mechanism   ** INVESTIGATE FIRST; NO TRIGGER YET **
-- Zero rows from your auth.users trigger query means no trigger creates profiles
-- today. So either app code does it (callback route, POST /api/profile, a
-- middleware upsert), or some users have no profile. F-1..F-6 are read-only.
-- =============================================================================

-- F-1. Triggers on auth.users, including non-internal ones (re-confirms the audit).
select tgname, pg_get_triggerdef(oid) as definition
from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal;

-- F-2. Any function in public/auth that writes to profiles (a hidden creation path).
select n.nspname as schema, p.proname as function
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'auth') and p.prosrc ilike '%profiles%';

-- F-3. Real-world coverage: Google users WITHOUT a profile (the real test).
select u.id, u.email, u.created_at, u.raw_app_meta_data->>'provider' as provider
from auth.users u left join public.profiles p on p.id = u.id
where p.id is null order by u.created_at desc;

-- F-4. Totals and role distribution.
select (select count(*) from auth.users) as auth_users,
       (select count(*) from public.profiles) as profiles;
select role, count(*) from public.profiles group by role order by 2 desc;

-- F-5. Can the browser create its own profile? If profiles has no INSERT policy
--      for authenticated users, client-side inserts fail by RLS and creation must
--      be server-side with the service role.
select policyname, cmd, roles, qual, with_check from pg_policies
where schemaname = 'public' and tablename = 'profiles' order by cmd, policyname;

-- F-6. Profile constraints (is role limited to student/owner/staff? is full_name required?).
select conname, pg_get_constraintdef(oid) from pg_constraint
where conrelid = 'public.profiles'::regclass order by conname;

-- ---- CODE-SIDE CHECK (Antigravity, read-only): ----
--   grep -rn "from(\"profiles\")" src | grep -E "insert|upsert"
--   find the OAuth callback (exchangeCodeForSession) and /api/profile usage
--   find where role='owner' is set during shop registration

-- DECISION RULE
--   F-3 empty AND a code path creates profiles reliably -> add NO trigger.
--   F-3 shows users missing profiles                    -> fix that code path first.
--   A trigger is only for the case where code cannot be fixed. RISKS if added:
--     (1) a trigger inserts the row first, so app code using plain INSERT then fails
--         with a duplicate key and breaks sign-in; it must use upsert;
--     (2) the staff-invite route inserts its own role='staff' profile, so the
--         trigger must skip synthetic identities (guarded below);
--     (3) trigger default role is 'student'; owner promotion stays server-side.

-- F-7 (CONDITIONAL, commented out). Apply only after F-1..F-6 call for it.
-- Refuses to overwrite an existing function of the same name.
-- begin;
-- do $$
-- begin
--   if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--              where n.nspname = 'public' and p.proname = 'handle_new_user') then
--     raise exception 'public.handle_new_user already exists - inspect it, do not overwrite';
--   end if;
-- end $$;
-- create function public.handle_new_user() returns trigger
-- language plpgsql security definer set search_path = public as $fn$
-- begin
--   if coalesce(new.raw_user_meta_data->>'synthetic', '') = 'true'
--      or coalesce(new.email, '') like '%@printq.internal' then
--     return new;
--   end if;
--   insert into public.profiles (id, role, full_name, avatar_url)
--   values (new.id, 'student',
--           coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
--           coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'))
--   on conflict (id) do nothing;
--   return new;
-- end $fn$;
-- do $$
-- begin
--   if not exists (select 1 from pg_trigger
--                  where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created') then
--     create trigger on_auth_user_created after insert on auth.users
--       for each row execute function public.handle_new_user();
--   end if;
-- end $$;
-- commit;

-- F-8 (CONDITIONAL). Backfill existing users. This WRITES rows to production:
-- run the preview SELECT (F-3) and get approval first. Never overwrites a profile.
-- insert into public.profiles (id, role, full_name, avatar_url)
-- select u.id, 'student',
--        coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name'),
--        coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture')
-- from auth.users u left join public.profiles p on p.id = u.id
-- where p.id is null
--   and coalesce(u.raw_user_meta_data->>'synthetic', '') <> 'true'
--   and coalesce(u.email, '') not like '%@printq.internal';
