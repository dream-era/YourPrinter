-- ============================================================================
-- 0030_shops_nearby_optimization.sql
-- Optimizes shops_nearby() so discovery, crowd level, pricing presence, and
-- non-secret payment eligibility resolve in a single DB query (1 RTT total).
-- Review before applying to production; never exposes key secrets.
-- ============================================================================

drop function if exists public.shops_nearby(double precision, double precision, double precision);

create or replace function public.shops_nearby(
  lat double precision,
  lng double precision,
  radius_meters double precision default 3000
)
returns table (
  id uuid,
  name text,
  slug text,
  address text,
  logo_url text,
  latitude double precision,
  longitude double precision,
  distance_meters double precision,
  active_order_count bigint,
  crowd_level text,
  payment_ready boolean,
  payment_status text,
  payment_mode text,
  pricing_ready boolean,
  accepting_orders boolean,
  unavailable_reason text
)
language sql
stable
security definer
set search_path = public
as $$
  with ref as (
    select ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography as pt
  ),
  active_counts as (
    select o.shop_id, count(*)::bigint as active_order_count
    from public.orders o
    where o.status in ('accepted', 'printing')
      and o.created_at > now() - interval '2 hours'
    group by o.shop_id
  )
  select
    s.id,
    s.name,
    s.slug,
    s.address,
    s.logo_url,
    s.latitude,
    s.longitude,
    ST_Distance(s.location, ref.pt) as distance_meters,
    coalesce(ac.active_order_count, 0)::bigint as active_order_count,
    case
      when coalesce(ac.active_order_count, 0) >= s.crowd_threshold_high then 'high'
      when coalesce(ac.active_order_count, 0) >= s.crowd_threshold_medium then 'medium'
      else 'low'
    end as crowd_level,
    (
      s.status = 'active'
      and ps.status = 'active'
      and (ps.razorpay_key_id like 'rzp_test_%' or ps.razorpay_key_id like 'rzp_live_%')
    ) as payment_ready,
    coalesce(ps.status, 'not_configured') as payment_status,
    case
      when ps.razorpay_key_id like 'rzp_test_%' then 'test'
      when ps.razorpay_key_id like 'rzp_live_%' then 'live'
      else null
    end as payment_mode,
    (pr.id is not null) as pricing_ready,
    (
      s.status = 'active'
      and ps.status = 'active'
      and (ps.razorpay_key_id like 'rzp_test_%' or ps.razorpay_key_id like 'rzp_live_%')
      and pr.id is not null
    ) as accepting_orders,
    case
      when s.status = 'disabled' then 'This shop is currently offline and not accepting orders.'
      when s.status <> 'active' then 'This shop is completing onboarding verification and is not live yet.'
      when ps.status = 'failed' then 'This shop''s Razorpay credential verification failed. Please choose another shop.'
      when ps.status = 'disabled' then 'Payments are currently disabled for this shop.'
      when coalesce(ps.status, 'not_configured') <> 'active' then 'This shop is currently completing payment setup and cannot accept orders yet.'
      when not (ps.razorpay_key_id like 'rzp_test_%' or ps.razorpay_key_id like 'rzp_live_%') then 'This shop''s Razorpay Key ID is invalid. Please choose another shop.'
      when pr.id is null then 'This shop has not configured pricing yet.'
      else null
    end as unavailable_reason
  from ref
  join public.shops s
    on s.status = 'active'
   and ST_DWithin(s.location, ref.pt, radius_meters)
  left join active_counts ac on ac.shop_id = s.id
  left join public.shop_payment_settings ps on ps.shop_id = s.id
  left join public.pricing pr on pr.shop_id = s.id
  order by distance_meters asc;
$$;

grant execute on function public.shops_nearby(double precision, double precision, double precision)
  to anon, authenticated, service_role;
