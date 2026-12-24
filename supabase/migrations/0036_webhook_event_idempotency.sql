-- ============================================================================
-- Migration PROPOSAL (NOT YET APPLIED): 0036_webhook_event_idempotency.sql
-- Purpose:
--   Concurrency-safe, retryable idempotency tracking for per-shop Razorpay
--   webhook events (`x-razorpay-event-id`), scoped strictly per `shop_id`.
--
-- Lifecycle:
--   - `processing`: lock held while payment confirmation runs (with `locked_at`
--     lease timestamp so crashed workers can be recovered once stale).
--   - `processed`: payment confirmation / state update succeeded; subsequent
--     deliveries return HTTP 200 `{ received: true, duplicate: true }`.
--   - `failed`: transient error occurred; HTTP 500 returned so Razorpay retries
--     can atomically re-claim via CAS update.
--
-- Safety:
--   - Additive and idempotent (`create table if not exists` + `add column if not exists`).
--   - RLS enabled with zero policies for anon/authenticated (service_role only).
--   - Existing orders, payment settings, and commission records remain untouched.
-- ============================================================================

begin;

create table if not exists public.razorpay_webhook_events (
  id                  uuid primary key default gen_random_uuid(),
  shop_id             uuid not null references public.shops(id) on delete cascade,
  event_id            text not null,
  event_type          text not null,
  razorpay_order_id   text,
  razorpay_payment_id text,
  status              text not null default 'processing'
                        check (status in ('processing', 'processed', 'failed')),
  attempts            integer not null default 1 check (attempts >= 1),
  locked_at           timestamptz not null default now(),
  last_error          text,
  processed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint uq_razorpay_webhook_events_shop_event unique (shop_id, event_id)
);

-- Keep idempotent if re-run against an earlier pre-release schema draft
alter table public.razorpay_webhook_events
  add column if not exists status text not null default 'processing',
  add column if not exists attempts integer not null default 1,
  add column if not exists locked_at timestamptz not null default now(),
  add column if not exists last_error text,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

alter table public.razorpay_webhook_events
  alter column processed_at drop not null,
  alter column processed_at drop default;

-- Idempotent historical backfill when upgrading an earlier draft without `status`:
-- rows that already had a non-null `processed_at` must transition to `processed`
-- while leaving unfinished rows (`processed_at is null`) recoverable.
update public.razorpay_webhook_events
set status = 'processed',
    updated_at = coalesce(updated_at, processed_at, now())
where processed_at is not null
  and status = 'processing';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.razorpay_webhook_events'::regclass
      and conname = 'chk_razorpay_webhook_events_status'
  ) then
    alter table public.razorpay_webhook_events
      add constraint chk_razorpay_webhook_events_status
      check (status in ('processing', 'processed', 'failed'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.razorpay_webhook_events'::regclass
      and conname = 'chk_razorpay_webhook_events_attempts'
  ) then
    alter table public.razorpay_webhook_events
      add constraint chk_razorpay_webhook_events_attempts
      check (attempts >= 1);
  end if;
end $$;

-- Ensure (shop_id, event_id) uniqueness even if the table already existed before this migration.
-- Abort safely and report sample duplicates if historical duplicate rows exist (never auto-delete).
do $$
declare
  v_has_unique_idx boolean;
  v_dup_count integer;
  v_dup_sample text;
begin
  select exists (
    select 1
    from pg_catalog.pg_index i
    join pg_catalog.pg_attribute a1
      on a1.attrelid = i.indrelid and a1.attnum = i.indkey[0]
    join pg_catalog.pg_attribute a2
      on a2.attrelid = i.indrelid and a2.attnum = i.indkey[1]
    where i.indrelid = 'public.razorpay_webhook_events'::regclass
      and i.indisunique
      and i.indisvalid
      and i.indpred is null
      and i.indnkeyatts = 2
      and a1.attname = 'shop_id'
      and a2.attname = 'event_id'
  ) into v_has_unique_idx;

  if not v_has_unique_idx then
    with dup_groups as (
      select shop_id, event_id, count(*) as cnt
      from public.razorpay_webhook_events
      group by shop_id, event_id
      having count(*) > 1
    )
    select
      count(*),
      (
        select string_agg(
          format('(shop_id=%s, event_id=%s, count=%s)', s.shop_id, s.event_id, s.cnt),
          '; '
        )
        from (select * from dup_groups order by cnt desc, shop_id, event_id limit 5) s
      )
    into v_dup_count, v_dup_sample
    from dup_groups;

    if coalesce(v_dup_count, 0) > 0 then
      raise exception
        'Cannot enforce unique (shop_id, event_id) on public.razorpay_webhook_events: found % duplicate group(s). Sample: %. Clean up duplicates manually before re-running migration 0036.',
        v_dup_count, v_dup_sample
        using errcode = '23505';
    end if;

    execute 'create unique index if not exists uq_razorpay_webhook_events_shop_event_idx on public.razorpay_webhook_events (shop_id, event_id)';
  end if;
end $$;

create index if not exists idx_razorpay_webhook_events_shop_processed
  on public.razorpay_webhook_events (shop_id, processed_at desc);

create index if not exists idx_razorpay_webhook_events_inflight
  on public.razorpay_webhook_events (shop_id, status, locked_at)
  where status in ('processing', 'failed');

alter table public.razorpay_webhook_events enable row level security;

revoke all on table public.razorpay_webhook_events from public, anon, authenticated;
grant all on table public.razorpay_webhook_events to service_role;

notify pgrst, 'reload schema';

commit;
