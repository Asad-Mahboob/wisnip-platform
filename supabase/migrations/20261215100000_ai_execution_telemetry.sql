-- Detailed execution telemetry is additive. NULL means the provider did not report a metric;
-- it is never replaced with an estimate. Existing ai_usage rows remain valid.
alter table public.ai_usage add column if not exists reasoning_tokens integer;
alter table public.ai_usage add column if not exists cached_prompt_tokens integer;
alter table public.ai_usage add column if not exists first_token_ms integer;
alter table public.ai_usage add column if not exists estimated boolean not null default false;
alter table public.ai_usage add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.ai_usage add constraint ai_usage_telemetry_nonnegative check (
  (reasoning_tokens is null or reasoning_tokens >= 0) and
  (cached_prompt_tokens is null or cached_prompt_tokens >= 0) and
  (first_token_ms is null or first_token_ms >= 0)
);
