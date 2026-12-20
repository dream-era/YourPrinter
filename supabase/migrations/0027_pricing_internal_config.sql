-- ============================================================================
-- Migration PROPOSAL (NOT APPLIED): 0027_pricing_internal_config.sql
-- Purpose (Audit S2): Move sensitive/internal pricing configuration (urgent_note
-- and future private rules) out of publicly readable `public.pricing.config`
-- without altering or breaking `"public can view pricing"` on `public.pricing`.
-- Review and approve before executing in Supabase SQL Editor.
-- ============================================================================

create table if not exists public.shop_pricing_internal (
  shop_id         uuid primary key references public.shops(id) on delete cascade,
  urgent_note     text not null default '',
  internal_config jsonb not null default '{}'::jsonb,
  updated_at      timestamptz not null default now()
);

drop trigger if exists trg_shop_pricing_internal_updated_at on public.shop_pricing_internal;
create trigger trg_shop_pricing_internal_updated_at
  before update on public.shop_pricing_internal
  for each row execute function set_updated_at();

alter table public.shop_pricing_internal enable row level security;

drop policy if exists "shop team views internal pricing config" on public.shop_pricing_internal;
create policy "shop team views internal pricing config"
  on public.shop_pricing_internal for select
  using (
    shop_id in (select id from public.shops where owner_id = auth.uid())
    or shop_id in (select shop_id from public.shop_staff where user_id = auth.uid() and active = true)
  );

drop policy if exists "shop owner manages internal pricing config" on public.shop_pricing_internal;
create policy "shop owner manages internal pricing config"
  on public.shop_pricing_internal for all
  using (shop_id in (select id from public.shops where owner_id = auth.uid()))
  with check (shop_id in (select id from public.shops where owner_id = auth.uid()));

-- Backfill existing urgent.note into protected table and scrub note from public config
insert into public.shop_pricing_internal (shop_id, urgent_note)
select
  p.shop_id,
  coalesce(p.config->'urgent'->>'note', '')
from public.pricing p
where p.config ? 'urgent'
on conflict (shop_id) do update
  set urgent_note = excluded.urgent_note;

update public.pricing
set config = config #- '{urgent,note}'
where config #> '{urgent,note}' is not null;
