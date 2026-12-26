-- =============================================================================
-- mahsah_tdaul SaaS Multi-Tenant Schema (Supabase / PostgreSQL + Strict RLS)
-- Non-custodial analytics, alerts, subscriptions, and isolated paper portfolios.
-- NO real exchange withdrawal keys or live custody columns are permitted here.
-- =============================================================================

create extension if not exists "pgcrypto";

-- 1) Profiles (one row per authenticated Supabase user)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  preferred_lang text not null default 'ar' check (preferred_lang in ('ar', 'en')),
  role text not null default 'subscriber' check (role in ('subscriber', 'operator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2) Plans catalog (read-only for authenticated users; managed by service_role)
create table if not exists public.plans (
  id text primary key,
  name_ar text not null,
  monthly_price_usd numeric(10, 2) not null check (monthly_price_usd >= 0),
  max_alerts integer not null default 5,
  max_paper_portfolios integer not null default 1,
  ai_requests_per_day integer not null default 20,
  allow_exports boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 3) Subscriptions (server-enforced entitlements; updated only by verified webhooks)
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  plan_id text not null references public.plans (id),
  status text not null check (status in ('trialing', 'active', 'past_due', 'canceled', 'expired')),
  provider text not null,
  provider_customer_id text,
  provider_subscription_id text unique,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

-- 4) Idempotent Billing Webhook Events (event_id PRIMARY KEY prevents duplicate replay)
create table if not exists public.billing_webhook_events (
  event_id text primary key,
  provider text not null,
  event_type text not null,
  payload jsonb not null,
  processed_at timestamptz not null default now()
);

-- 5) Isolated User Paper Portfolios (always strictly paper-only)
create table if not exists public.paper_portfolios (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  engine_version text not null default 'v9' check (engine_version in ('fixed', 'v1', 'v3', 'v6', 'v8', 'v9', 'v10')),
  system_state text not null default 'OFF' check (system_state in ('OFF', 'PAPER', 'HALT')),
  initial_budget_usdt numeric(18, 2) not null default 10000 check (initial_budget_usdt > 0),
  cash_usdt numeric(18, 2) not null default 10000 check (cash_usdt >= 0),
  max_drawdown_pct numeric(8, 4) not null default 0,
  halt_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_paper_portfolios_user_id on public.paper_portfolios (user_id);

-- 6) Paper Portfolio Events / Audit Log
create table if not exists public.paper_portfolio_events (
  id bigserial primary key,
  portfolio_id uuid not null references public.paper_portfolios (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (action in ('BUY', 'SELL', 'PARTIAL', 'CONTROL', 'RISK', 'FEED', 'SKIP')),
  symbol text,
  price numeric(24, 8),
  quantity numeric(24, 8),
  pnl_usdt numeric(18, 4),
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists idx_paper_events_user_portfolio on public.paper_portfolio_events (user_id, portfolio_id, created_at desc);

-- 7) User Price / Regime Alerts
create table if not exists public.user_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  symbol text not null,
  condition text not null check (condition in ('price_above', 'price_below', 'regime_change')),
  target_value numeric(24, 8),
  is_active boolean not null default true,
  triggered_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_user_alerts_user_id on public.user_alerts (user_id);

-- =============================================================================
-- STRICT ROW LEVEL SECURITY (RLS)
-- Every tenant-owned table enforces auth.uid() isolation.
-- =============================================================================

alter table public.profiles enable row level security;
alter table public.plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.billing_webhook_events enable row level security;
alter table public.paper_portfolios enable row level security;
alter table public.paper_portfolio_events enable row level security;
alter table public.user_alerts enable row level security;

-- Profiles: users read/update only their own row (cannot escalate role).
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id)
  with check (auth.uid() = id and role = (select p.role from public.profiles p where p.id = auth.uid()));

-- Plans: readable by authenticated users only.
create policy "plans_read_active" on public.plans
  for select to authenticated using (is_active = true);

-- Subscriptions: users can ONLY read their own subscription; writes strictly restricted to service_role.
create policy "subscriptions_select_own" on public.subscriptions
  for select using (auth.uid() = user_id);

-- Billing webhooks: NO direct access for anon/authenticated; service_role only.
create policy "billing_webhooks_service_only" on public.billing_webhook_events
  for all to authenticated using (false) with check (false);

-- Paper portfolios: strict per-user isolation; halt/control always allowed even if subscription expires.
create policy "paper_portfolios_select_own" on public.paper_portfolios
  for select using (auth.uid() = user_id);
create policy "paper_portfolios_insert_own" on public.paper_portfolios
  for insert with check (auth.uid() = user_id);
create policy "paper_portfolios_update_own" on public.paper_portfolios
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "paper_portfolios_delete_own" on public.paper_portfolios
  for delete using (auth.uid() = user_id);

-- Paper portfolio events: strict per-user isolation.
create policy "paper_events_select_own" on public.paper_portfolio_events
  for select using (auth.uid() = user_id);
create policy "paper_events_insert_own" on public.paper_portfolio_events
  for insert with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.paper_portfolios p
      where p.id = portfolio_id and p.user_id = auth.uid()
    )
  );

-- User alerts: strict per-user isolation.
create policy "user_alerts_all_own" on public.user_alerts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
