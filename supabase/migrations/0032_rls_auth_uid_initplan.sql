-- ============================================================================
-- Migration PROPOSAL (NOT YET APPLIED): 0032_rls_auth_uid_initplan.sql
-- Purpose (Phase 1 / Supabase Performance Advisor):
--   Replace per-row `auth.uid()` calls inside RLS policies with
--   `(select auth.uid())` so Postgres evaluates the InitPlan once per
--   statement instead of once per scanned row.
-- Safety:
--   - Exact predicate logic preserved (zero weakening of RLS).
--   - Guards optional tables (e.g. `shop_pricing_internal`) with `to_regclass`.
--   - Safe to re-run inside a single transaction.
-- ============================================================================

begin;

-- 1. profiles
drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for select using (id = (select auth.uid()));

drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles
  for update using (id = (select auth.uid()));

-- 2. shops
drop policy if exists "public can view active shops" on public.shops;
create policy "public can view active shops" on public.shops
  for select using (status = 'active' or owner_id = (select auth.uid()));

-- 3. shop_staff
drop policy if exists "view own shop staff" on public.shop_staff;
create policy "view own shop staff" on public.shop_staff
  for select using (
    user_id = (select auth.uid())
    or shop_id in (select id from public.shops where owner_id = (select auth.uid()))
  );

drop policy if exists "owner manages shop staff" on public.shop_staff;
create policy "owner manages shop staff"
  on public.shop_staff for all
  using (shop_id in (select id from public.shops where owner_id = (select auth.uid())))
  with check (shop_id in (select id from public.shops where owner_id = (select auth.uid())));

-- 4. documents
drop policy if exists "view own or shop documents" on public.documents;
create policy "view own or shop documents" on public.documents
  for select using (
    uploaded_by = (select auth.uid())
    or shop_id in (select id from public.shops where owner_id = (select auth.uid()))
    or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active)
  );

-- 5. orders
drop policy if exists "view own or shop orders" on public.orders;
create policy "view own or shop orders" on public.orders
  for select using (
    student_id = (select auth.uid())
    or shop_id in (select id from public.shops where owner_id = (select auth.uid()))
    or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active)
  );

-- 6. order_status_history
drop policy if exists "view related order history" on public.order_status_history;
create policy "view related order history" on public.order_status_history
  for select using (
    order_id in (
      select id from public.orders where
        student_id = (select auth.uid())
        or shop_id in (select id from public.shops where owner_id = (select auth.uid()))
        or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active)
    )
  );

-- 7. notifications
drop policy if exists "own notifications" on public.notifications;
create policy "own notifications" on public.notifications
  for select using (user_id = (select auth.uid()));

drop policy if exists "mark own notifications read" on public.notifications;
create policy "mark own notifications read" on public.notifications
  for update using (user_id = (select auth.uid()));

-- 8. shop_payment_settings & platform_commission_ledger
drop policy if exists "owners can view own payment settings" on public.shop_payment_settings;
create policy "owners can view own payment settings"
  on public.shop_payment_settings for select
  using (
    shop_id in (select id from public.shops where owner_id = (select auth.uid()))
  );

drop policy if exists "owners can view own commission ledger" on public.platform_commission_ledger;
create policy "owners can view own commission ledger"
  on public.platform_commission_ledger for select
  using (
    shop_id in (select id from public.shops where owner_id = (select auth.uid()))
  );

-- 9. refunds & disputes
drop policy if exists "view own or shop refunds" on public.refunds;
create policy "view own or shop refunds" on public.refunds
  for select using (
    order_id in (
      select id from public.orders where
        student_id = (select auth.uid())
        or shop_id in (select id from public.shops where owner_id = (select auth.uid()))
        or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active)
    )
  );

drop policy if exists "view own or shop disputes" on public.disputes;
create policy "view own or shop disputes" on public.disputes
  for select using (
    raised_by = (select auth.uid())
    or shop_id in (select id from public.shops where owner_id = (select auth.uid()))
    or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active)
  );

-- 10. settlement_batches
drop policy if exists "owner views own settlement batches" on public.settlement_batches;
create policy "owner views own settlement batches" on public.settlement_batches
  for select using (
    shop_id in (select id from public.shops where owner_id = (select auth.uid()))
  );

-- 11. shop_agents & print_jobs
drop policy if exists "owner manages own agents" on public.shop_agents;
create policy "owner manages own agents" on public.shop_agents
  for all
  using (shop_id in (select id from public.shops where owner_id = (select auth.uid())))
  with check (shop_id in (select id from public.shops where owner_id = (select auth.uid())));

drop policy if exists "shop team views print jobs" on public.print_jobs;
create policy "shop team views print jobs" on public.print_jobs
  for select using (
    shop_id in (select id from public.shops where owner_id = (select auth.uid()))
    or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active)
  );

-- 12. Optional tables (guarded in case migration 0027 or 0028 is applied separately)
do $$
begin
  if to_regclass('public.shop_pricing_internal') is not null then
    execute 'drop policy if exists "shop team views internal pricing config" on public.shop_pricing_internal';
    execute $pol1$
      create policy "shop team views internal pricing config"
        on public.shop_pricing_internal for select
        using (
          shop_id in (select id from public.shops where owner_id = (select auth.uid()))
          or shop_id in (select shop_id from public.shop_staff where user_id = (select auth.uid()) and active = true)
        )
    $pol1$;

    execute 'drop policy if exists "shop owner manages internal pricing config" on public.shop_pricing_internal';
    execute $pol2$
      create policy "shop owner manages internal pricing config"
        on public.shop_pricing_internal for all
        using (shop_id in (select id from public.shops where owner_id = (select auth.uid())))
        with check (shop_id in (select id from public.shops where owner_id = (select auth.uid())))
    $pol2$;
  end if;

  if to_regclass('public.push_subscriptions') is not null then
    execute 'drop policy if exists "own push subscriptions" on public.push_subscriptions';
    execute $pol3$
      create policy "own push subscriptions"
        on public.push_subscriptions
        for all
        using (user_id = (select auth.uid()))
        with check (user_id = (select auth.uid()))
    $pol3$;
  end if;

  if to_regclass('public.notification_preferences') is not null then
    execute 'drop policy if exists "own notification preferences" on public.notification_preferences';
    execute $pol4$
      create policy "own notification preferences"
        on public.notification_preferences
        for all
        using (user_id = (select auth.uid()))
        with check (user_id = (select auth.uid()))
    $pol4$;
  end if;
end $$;

commit;
