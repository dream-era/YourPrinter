-- ============================================================================
-- 0029_performance_indexes.sql
-- Additive, non-destructive composite & partial indexes aligned with hot queries.
-- Safe to run online; uses IF NOT EXISTS throughout and preserves all RLS.
-- Review before applying to production.
-- ============================================================================

-- 1. Partial covering index for global 2-hour crowd calculation inside shops_nearby()
--    (`WHERE status IN ('accepted', 'printing') AND created_at > now() - interval '2 hours' GROUP BY shop_id`)
create index if not exists idx_orders_active_queue_window
  on public.orders (created_at desc, shop_id)
  where status in ('accepted', 'printing');

-- 2. Shop-scoped queue & order-count queries:
--    GET /api/shops/[shopId]/orders/queue & GET /api/shops/[shopId]
create index if not exists idx_orders_shop_status_created
  on public.orders (shop_id, status, created_at asc);

-- 3. Partial index for fast unread notification counts & unreadOnly fetches
create index if not exists idx_notifications_user_unread
  on public.notifications (user_id, created_at desc)
  where read_at is null;

-- 4. Staff membership lookups in middleware, resolveUserShop, requireShopAccess, and paid notifications
create index if not exists idx_shop_staff_user_active
  on public.shop_staff (user_id, active);

create index if not exists idx_shop_staff_shop_active
  on public.shop_staff (shop_id, active);

-- 5. Order timeline & order chat chronological lookups
create index if not exists idx_order_status_history_order_created
  on public.order_status_history (order_id, created_at asc);
