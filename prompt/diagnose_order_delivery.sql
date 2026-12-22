-- ============================================================================
-- diagnose_order_delivery.sql  -  READ-ONLY. Run each query in the Supabase
-- SQL editor on the PRODUCTION project and keep the output.
-- ============================================================================

-- Q1. Actual columns of the key tables (compare with 0007_core_schema.sql)
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in ('profiles','shops','orders','documents','shop_payment_settings')
order by table_name, ordinal_position;

-- Q2. Columns the backend REQUIRES on orders that are missing (empty = good)
select c as missing_orders_column
from unnest(array['shop_id','student_id','document_id','print_options','amount_paise',
                  'status','razorpay_order_id','razorpay_payment_id','paid_at','pickup_code']) c
where c not in (select column_name from information_schema.columns
                where table_schema = 'public' and table_name = 'orders');

-- Q3. Orders by status (are they piling up in pending_payment?)
select status, count(*) as n, min(created_at) as oldest, max(created_at) as newest
from orders group by status order by n desc;

-- Q4. Orders stuck waiting for payment confirmation (newest first)
select id, shop_id, student_id, created_at, razorpay_order_id, razorpay_payment_id
from orders where status = 'pending_payment'
order by created_at desc limit 20;

-- Q5. Orders pointing at a shop that does not exist (should be 0)
select count(*) as orphan_orders
from orders o left join shops s on s.id = o.shop_id
where s.id is null;

-- Q6. Status values the backend does not know (empty = good).
--     Valid: pending_payment, accepted, printing, ready, completed, cancelled, failed
select distinct status as unexpected_status from orders
where status not in ('pending_payment','accepted','printing','ready','completed','cancelled','failed');

-- Q7. Does every shop have an owner profile, with the right role?
select s.id as shop_id, s.name, s.status as shop_status, s.owner_id,
       p.id is null as owner_profile_missing, p.role as owner_role
from shops s left join profiles p on p.id = s.owner_id;

-- Q8. Google users with no profiles row (should be empty after migration 0017)
select u.id, u.email, u.created_at
from auth.users u left join profiles p on p.id = u.id
where p.id is null order by u.created_at desc;

-- Q9. Payment connection per shop (status must be 'active' to take orders)
select shop_id, status, last_verification_error,
       razorpay_webhook_secret_enc is not null as has_webhook_secret
from shop_payment_settings;

-- Q10. RLS state and policies on orders
select tablename, rowsecurity from pg_tables
where schemaname = 'public' and tablename in ('orders','shops','profiles','documents','notifications');
select policyname, cmd, qual from pg_policies where schemaname = 'public' and tablename = 'orders';

-- Q11. Realtime publication (orders + notifications must appear after 0017)
select tablename from pg_publication_tables
where pubname = 'supabase_realtime' and schemaname = 'public' and tablename in ('orders','notifications');

-- Q12. Replica identity on orders ('f' = full, after 0017)
select relname, relreplident from pg_class where relname = 'orders' and relkind = 'r';

-- Q13. Last 10 orders with the shop and the OWNER account that should see each.
--      The logged-in dashboard user's id must equal owner_id for the order to show.
select o.id, o.status, o.created_at, s.name as shop, s.owner_id,
       p.full_name as owner_name, o.student_id
from orders o
join shops s on s.id = o.shop_id
left join profiles p on p.id = s.owner_id
order by o.created_at desc limit 10;
