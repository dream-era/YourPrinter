-- ============================================================================
-- Migration PROPOSAL (NOT YET APPLIED): 0034_shop_ratings.sql
-- Purpose:
--   Allow signed-in users to optionally give 1-5 stars to any active shop
--   directly from the Shops discovery or Shop details page (one rating per user
--   per shop, updatable/removable anytime).
-- Safety:
--   - Additive only; zero existing tables or rows modified.
--   - RLS uses `(select auth.uid())` InitPlan optimization cleanly.
-- ============================================================================

begin;

create table if not exists public.shop_ratings (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references public.shops(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  stars      smallint not null check (stars >= 1 and stars <= 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_shop_ratings_shop_user unique (shop_id, user_id)
);

create index if not exists idx_shop_ratings_shop_id on public.shop_ratings (shop_id);

drop trigger if exists trg_shop_ratings_updated_at on public.shop_ratings;
create trigger trg_shop_ratings_updated_at
  before update on public.shop_ratings
  for each row execute function set_updated_at();

alter table public.shop_ratings enable row level security;

drop policy if exists "public can view shop ratings" on public.shop_ratings;
create policy "public can view shop ratings"
  on public.shop_ratings for select
  using (true);

drop policy if exists "users can insert own shop rating" on public.shop_ratings;
create policy "users can insert own shop rating"
  on public.shop_ratings for insert
  with check (user_id = (select auth.uid()));

drop policy if exists "users can update own shop rating" on public.shop_ratings;
create policy "users can update own shop rating"
  on public.shop_ratings for update
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "users can delete own shop rating" on public.shop_ratings;
create policy "users can delete own shop rating"
  on public.shop_ratings for delete
  using (user_id = (select auth.uid()));

commit;
