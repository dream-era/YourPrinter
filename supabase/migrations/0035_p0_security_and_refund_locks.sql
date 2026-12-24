-- ============================================================================
-- Migration PROPOSAL (NOT YET APPLIED): 0035_p0_security_and_refund_locks.sql
-- Purpose (P0 Security & Concurrency Hardening):
--   1. Storage Security (Phase 2): Replace unrestricted `order_attachments`
--      storage.objects policies (0016) so anon has zero access and only
--      authorized shop owners/staff (or order students for read) can access
--      scoped objects.
--   2. Role Escalation Protection (Phase 4): Enforce `WITH CHECK` + trigger
--      guard on `public.profiles.role` so `authenticated`/`anon` users can never
--      self-promote to `owner`, `staff`, or `admin`.
--   3. Atomic Refund Locks & Commission Uniqueness (Phase 6): Add partial
--      unique index on in-flight refunds and `SELECT ... FOR UPDATE` RPCs
--      for concurrency-safe refunds + unique order commission ledger protection.
--
-- Safety:
--   - Additive/idempotent; does not drop tables or delete customer rows.
--   - Review before executing in Supabase SQL Editor.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Storage Security: Lock down `order_attachments` bucket in storage.objects
-- ----------------------------------------------------------------------------
update storage.buckets
set public = false
where id = 'order_attachments';

drop policy if exists "Shop staff can read order attachments" on storage.objects;
drop policy if exists "Shop staff can insert order attachments" on storage.objects;
drop policy if exists "Shop staff can delete order attachments" on storage.objects;
drop policy if exists "Authorized users can read order attachments" on storage.objects;
drop policy if exists "Shop team can upload order attachments" on storage.objects;
drop policy if exists "Shop team can delete order attachments" on storage.objects;

create policy "Authorized users can read order attachments"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'order_attachments'
    and (select auth.uid()) is not null
    and (
      (storage.foldername(name))[1] in (
        select id::text from public.shops where owner_id = (select auth.uid())
        union
        select shop_id::text from public.shop_staff where user_id = (select auth.uid()) and active = true
      )
      or (storage.foldername(name))[1] in (
        select id::text from public.orders where student_id = (select auth.uid())
      )
    )
  );

create policy "Shop team can upload order attachments"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'order_attachments'
    and (select auth.uid()) is not null
    and (storage.foldername(name))[1] in (
      select id::text from public.shops where owner_id = (select auth.uid())
      union
      select shop_id::text from public.shop_staff where user_id = (select auth.uid()) and active = true
    )
  );

create policy "Shop team can delete order attachments"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'order_attachments'
    and (select auth.uid()) is not null
    and (storage.foldername(name))[1] in (
      select id::text from public.shops where owner_id = (select auth.uid())
      union
      select shop_id::text from public.shop_staff where user_id = (select auth.uid()) and active = true
    )
  );

-- ----------------------------------------------------------------------------
-- 2. Role Escalation Protection on public.profiles
-- ----------------------------------------------------------------------------
drop policy if exists "update own profile" on public.profiles;
create policy "update own profile"
  on public.profiles
  for update
  to authenticated
  using (id = (select auth.uid()))
  with check (
    id = (select auth.uid())
    and role is not distinct from (
      select p.role from public.profiles p where p.id = (select auth.uid())
    )
  );

create or replace function public.prevent_profile_role_self_escalation()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_jwt_role text;
begin
  if new.role is distinct from old.role then
    v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
    if v_jwt_role <> 'service_role'
       and current_user not in ('postgres', 'service_role', 'supabase_admin') then
      raise exception 'Insufficient privileges to modify profile role'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_profile_role_escalation on public.profiles;
create trigger trg_prevent_profile_role_escalation
  before update on public.profiles
  for each row
  execute function public.prevent_profile_role_self_escalation();

-- ----------------------------------------------------------------------------
-- 3. Refund Concurrency Locks & Commission Uniqueness
-- ----------------------------------------------------------------------------
-- At most one in-flight ('processing') refund row per order at a time.
create unique index if not exists uq_refunds_one_processing_per_order
  on public.refunds (order_id)
  where status = 'processing';

-- Prevent duplicate commission rows for the same paid order.
create unique index if not exists uq_commission_ledger_order_id
  on public.platform_commission_ledger (order_id);

-- Atomic reservation of a refund slot under FOR UPDATE row lock.
create or replace function public.reserve_order_refund(
  p_order_id uuid,
  p_shop_id uuid,
  p_requested_amount_paise integer default null,
  p_reason text default null,
  p_initiated_by uuid default null,
  p_dispute_id uuid default null
)
returns table (
  refund_id uuid,
  amount_paise integer,
  payment_id text,
  student_id uuid,
  order_status text,
  order_amount_paise integer,
  previous_refunded_paise integer
)
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_dispute public.disputes%rowtype;
  v_remaining integer;
  v_amount integer;
  v_refund_id uuid;
begin
  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_order.shop_id <> p_shop_id then
    raise exception 'FORBIDDEN_SHOP_MISMATCH' using errcode = '42501';
  end if;

  if v_order.razorpay_payment_id is null or length(trim(v_order.razorpay_payment_id)) = 0 then
    raise exception 'ORDER_NOT_PAID' using errcode = 'P0001';
  end if;

  if p_dispute_id is not null then
    select * into v_dispute
    from public.disputes
    where id = p_dispute_id
      and order_id = p_order_id
    for update;

    if not found then
      raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_dispute.status <> 'open' then
      raise exception 'DISPUTE_ALREADY_RESOLVED' using errcode = 'P0001';
    end if;
  end if;

  v_remaining := coalesce(v_order.amount_paise, 0) - coalesce(v_order.refunded_amount_paise, 0);
  if v_remaining <= 0 then
    raise exception 'ORDER_ALREADY_FULLY_REFUNDED' using errcode = 'P0001';
  end if;

  v_amount := coalesce(p_requested_amount_paise, v_remaining);
  if v_amount <= 0 or v_amount > v_remaining then
    raise exception 'REFUND_EXCEEDS_REMAINING' using errcode = 'P0001';
  end if;

  insert into public.refunds (
    order_id,
    shop_id,
    amount_paise,
    reason,
    initiated_by,
    status
  )
  values (
    p_order_id,
    p_shop_id,
    v_amount,
    p_reason,
    p_initiated_by,
    'processing'
  )
  returning id into v_refund_id;

  return query
  select
    v_refund_id,
    v_amount,
    v_order.razorpay_payment_id,
    v_order.student_id,
    v_order.status,
    v_order.amount_paise,
    coalesce(v_order.refunded_amount_paise, 0);
end;
$$;

revoke all on function public.reserve_order_refund(uuid, uuid, integer, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_order_refund(uuid, uuid, integer, text, uuid, uuid)
  to service_role;

notify pgrst, 'reload schema';

commit;
