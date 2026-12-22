-- ============================================================================
-- Migration PROPOSAL (NOT YET APPLIED): 0033_agent_key_sha256.sql
-- Purpose (Phase 1f):
--   Track whether a print-agent key uses legacy bcrypt or fast constant-time
--   SHA-256 (`sha256:<hex>`). Newly issued/rotated keys default to 'sha256';
--   existing rows keep 'bcrypt' and remain compatible until rotated.
-- ============================================================================

begin;

alter table public.shop_agents
  add column if not exists key_version text not null default 'bcrypt'
    check (key_version in ('bcrypt', 'sha256'));

update public.shop_agents
set key_version = 'sha256'
where agent_key_hash like 'sha256:%'
  and key_version <> 'sha256';

comment on column public.shop_agents.key_version is
  'Hash algorithm used in agent_key_hash: bcrypt (legacy) or sha256 (Phase 1f fast constant-time).';

commit;
