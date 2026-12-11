-- Hushblock partner promo codes.
--
-- 20% off the first paid month of Monthly Pro; the discount itself lives in Dodo Payments.
-- Sales are tied to a partner by the Dodo discount ID on the payment. Payment data always
-- comes from the Dodo API (webhooks are only a signal), and commission is earned once,
-- on the first paid payment of a subscription.
--
-- Everything lives in the private schema "partners": it is not exposed through the
-- Supabase REST API, and the anon / authenticated roles have no access to it. The Edge
-- Functions (partner-webhook, partner-admin, partner-track) connect with SUPABASE_DB_URL.
--
-- Money is stored in the currency's minor units (cents), exactly as Dodo sends it.
-- "mode" keeps Dodo test-mode data apart from live data.

create schema if not exists partners;
revoke all on schema partners from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema partners from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema partners from authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------- settings

-- Which Dodo product may carry a partner discount (Monthly Pro), and the Dodo webhook, per mode.
create table if not exists partners.settings (
  mode text primary key check (mode in ('test', 'live')),
  monthly_product_id text,
  yearly_product_id text,
  webhook_id text,
  updated_at timestamptz not null default now()
);

insert into partners.settings (mode, monthly_product_id, yearly_product_id)
values ('live', 'pdt_0NrmYGNB15mZohFfnClwT', 'pdt_0NrmYGRc2VuDUfbc9Rr93'),
       ('test', null, null)
on conflict (mode) do nothing;

-- ---------------------------------------------------------------- partners and codes

create table if not exists partners.partners (
  id bigint generated always as identity primary key,
  name text not null unique check (length(btrim(name)) between 1 and 120),
  contact text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists partners.codes (
  code text primary key
    check (code ~ '^HB-[A-Z0-9]{2,10}-20$' and length(code) <= 16),
  partner_id bigint references partners.partners (id),
  -- reserved: held for a named partner
  -- free:     nobody has it yet; can be given to a blogger later
  -- assigned: given to a partner
  -- retired:  no longer handed out (history is kept)
  status text not null check (status in ('reserved', 'free', 'assigned', 'retired')),
  rate_bps integer not null default 3000 check (rate_bps between 0 and 10000), -- 3000 = 30%
  rate_agreed boolean not null default false,                                 -- false = preliminary
  discount_id_test text unique,
  discount_id_live text unique,
  dodo_times_used integer,          -- redemptions as counted by Dodo
  dodo_synced_at timestamptz,
  assigned_at timestamptz,
  first_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint codes_partner_matches_status check (
    (status = 'free' and partner_id is null)
    or (status in ('reserved', 'assigned') and partner_id is not null)
    or status = 'retired'
  )
);

-- A code that has been used stays with its partner for good; codes are never renamed or deleted once used.
create or replace function partners.codes_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.first_used_at is not null then
      raise exception 'Код % уже использовали, его нельзя удалить', old.code;
    end if;
    return old;
  end if;
  if new.code <> old.code then
    raise exception 'Код нельзя переименовать (%)', old.code;
  end if;
  if old.first_used_at is not null and new.partner_id is distinct from old.partner_id then
    raise exception 'Кодом % уже пользовались, его нельзя передать другому партнёру', old.code;
  end if;
  if old.first_used_at is not null and new.status = 'free' then
    raise exception 'Кодом % уже пользовались, его нельзя вернуть в свободные', old.code;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists codes_guard on partners.codes;
create trigger codes_guard before update or delete on partners.codes
  for each row execute function partners.codes_guard();

-- Fills the registry with the 50 starting codes. Safe to run again: nothing is duplicated or changed.
create or replace function partners.seed_codes() returns integer
language plpgsql as $$
declare
  r record;
  pid bigint;
begin
  for r in select * from (values
      ('HB-LILACH-20', 'Lilach'), ('HB-KYLE-20', 'Kyle'), ('HB-DAPHNE-20', 'Daphne'),
      ('HB-TIAGO-20', 'Tiago'), ('HB-AAKASH-20', 'Aakash'), ('HB-ROHAN-20', 'Rohan')) v(code, name)
  loop
    insert into partners.partners (name) values (r.name) on conflict (name) do nothing;
    select id into pid from partners.partners where name = r.name;
    insert into partners.codes (code, partner_id, status) values (r.code, pid, 'reserved')
    on conflict (code) do nothing;
  end loop;

  insert into partners.codes (code, status)
  select format('HB-P%s-20', lpad(n::text, 3, '0')), 'free'
  from generate_series(7, 50) n
  on conflict (code) do nothing;

  -- How many of the 50 starting codes are in the registry (custom codes added later are not counted).
  return (select count(*) from partners.codes
          where code in ('HB-LILACH-20', 'HB-KYLE-20', 'HB-DAPHNE-20', 'HB-TIAGO-20', 'HB-AAKASH-20', 'HB-ROHAN-20')
             or code ~ '^HB-P0(0[7-9]|[1-4][0-9]|50)-20$');
end $$;

select partners.seed_codes();

-- ---------------------------------------------------------------- sales ledger

create table if not exists partners.webhook_events (
  mode text not null check (mode in ('test', 'live')),
  webhook_id text not null,
  event_type text,
  object_id text,                 -- payment_id or subscription_id
  result text,
  received_at timestamptz not null default now(),
  primary key (mode, webhook_id)
);

-- One row per Dodo payment that belongs to a partner code (first payment, renewal, ...).
create table if not exists partners.payments (
  mode text not null check (mode in ('test', 'live')),
  payment_id text not null,
  subscription_id text,
  customer_id text,
  product_id text,
  code text not null references partners.codes (code),
  discount_id text,
  partner_id bigint references partners.partners (id),
  -- first:        first paid payment of the subscription -> commission
  -- renewal:      later payments of that subscription -> shown, no commission
  -- trial:        a 0-amount payment (Dodo-side trial) -> waits for the first paid one
  -- not_eligible: discount seen but no commission (wrong product, repeat customer)
  kind text not null check (kind in ('first', 'renewal', 'trial', 'not_eligible')),
  reason text,
  total_amount bigint not null check (total_amount >= 0), -- incl. tax, minor units
  tax bigint not null default 0 check (tax >= 0),
  currency text not null,
  rate_bps integer,
  paid_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (mode, payment_id)
);

-- Commission once per subscription, and once per buyer.
create unique index if not exists payments_one_first_per_subscription
  on partners.payments (mode, subscription_id) where kind = 'first' and subscription_id is not null;
create unique index if not exists payments_one_first_per_customer
  on partners.payments (mode, customer_id) where kind = 'first' and customer_id is not null;
create index if not exists payments_by_code on partners.payments (code);
create index if not exists payments_by_subscription on partners.payments (mode, subscription_id);

-- Refunds and chargebacks, copied from the payment as Dodo reports it.
create table if not exists partners.adjustments (
  mode text not null check (mode in ('test', 'live')),
  adj_id text not null,                       -- refund_id or dispute_id
  payment_id text not null,
  kind text not null check (kind in ('refund', 'dispute')),
  amount bigint not null check (amount >= 0), -- minor units
  status text,
  counted_since timestamptz,                  -- when it started reducing the commission
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (mode, adj_id),
  foreign key (mode, payment_id) references partners.payments (mode, payment_id)
);

-- Subscriptions started with a partner code, with their current Dodo status.
create table if not exists partners.subscriptions (
  mode text not null check (mode in ('test', 'live')),
  subscription_id text not null,
  code text not null references partners.codes (code),
  partner_id bigint references partners.partners (id),
  customer_id text,
  status text,               -- Dodo: pending, active, on_hold, paused, cancelled, failed, expired, past_due
  cancel_at_next_billing boolean,
  next_billing_date timestamptz,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (mode, subscription_id)
);
create index if not exists subscriptions_by_code on partners.subscriptions (code);

-- Visits through partner links (hushblock.app/?code=…) and clicks on "Get Pro monthly". No personal data.
create table if not exists partners.visits (
  code text not null references partners.codes (code),
  day date not null,
  visits integer not null default 0,
  checkouts integer not null default 0,
  primary key (code, day)
);

-- Where the Dodo API sync stopped last time.
create table if not exists partners.sync_state (
  mode text primary key check (mode in ('test', 'live')),
  payments_since timestamptz not null default now() - interval '1 day',
  refunds_since timestamptz not null default now() - interval '1 day',
  disputes_since timestamptz not null default now() - interval '1 day',
  last_run_at timestamptz,
  last_ok boolean,
  last_message text
);
insert into partners.sync_state (mode) values ('live'), ('test') on conflict (mode) do nothing;

-- Payouts are marked by hand.
create table if not exists partners.payouts (
  id bigint generated always as identity primary key,
  mode text not null default 'live' check (mode in ('test', 'live')),
  partner_id bigint not null references partners.partners (id),
  paid_on date not null,
  amount bigint not null check (amount > 0), -- minor units
  currency text not null,
  note text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- money helpers

create or replace function partners.currency_exp(cur text) returns integer
language sql immutable as $$
  select case
    when upper(cur) in ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') then 0
    when upper(cur) in ('BHD','IQD','JOD','KWD','LYD','OMR','TND') then 3
    else 2 end
$$;

create or replace function partners.to_major(minor numeric, cur text) returns numeric
language sql immutable as $$
  select round(coalesce(minor, 0)::numeric / power(10::numeric, partners.currency_exp(cur)), partners.currency_exp(cur))
$$;

-- Dodo sends dispute amounts as text. Accept "463" (minor units) or "4.63" (major units).
create or replace function partners.parse_minor(v text, cur text) returns bigint
language sql immutable as $$
  select case
    when v ~ '^\s*[0-9]+\s*$' then btrim(v)::bigint
    when v ~ '^\s*[0-9]+\.[0-9]+\s*$' then round(btrim(v)::numeric * power(10::numeric, partners.currency_exp(cur)))::bigint
    else null end
$$;

-- Commission base = what the buyer actually paid for the first month, without tax,
-- minus refunded or charged-back money (the tax share of a refund is taken out pro rata).
create or replace function partners.net_minor(total numeric, tax numeric, lost numeric) returns bigint
language sql immutable as $$
  select case when coalesce(total, 0) <= 0 then 0 else
    round(greatest(total - coalesce(tax, 0), 0)::numeric
          * (total - least(greatest(coalesce(lost, 0), 0), total)) / total)::bigint end
$$;

create or replace function partners.commission_minor(total numeric, tax numeric, lost numeric, rate_bps integer) returns bigint
language sql immutable as $$
  select round(partners.net_minor(total, tax, lost)::numeric * coalesce(rate_bps, 0) / 10000)::bigint
$$;

-- ---------------------------------------------------------------- recording payments

-- Updates the stored status of a partner subscription from a Dodo subscription object.
create or replace function partners.update_subscription(p_mode text, p_subscription jsonb) returns boolean
language plpgsql as $$
declare v_rows integer;
begin
  if p_subscription is null or coalesce(p_subscription ->> 'subscription_id', '') = '' then
    return false;
  end if;
  update partners.subscriptions set
    status = coalesce(nullif(p_subscription ->> 'status', ''), status),
    cancel_at_next_billing = coalesce((p_subscription ->> 'cancel_at_next_billing_date')::boolean, cancel_at_next_billing),
    next_billing_date = coalesce((p_subscription ->> 'next_billing_date')::timestamptz, next_billing_date),
    checked_at = now()
  where mode = p_mode and subscription_id = p_subscription ->> 'subscription_id';
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

-- Records one Dodo payment as Dodo's API reports it (plus its subscription, if any).
-- Classifies a new payment, stores it with its refunds / chargebacks, and tracks the
-- subscription. Safe to call again with the same payment: refunds are set, never added.
create or replace function partners.upsert_payment(p_mode text, p_payment jsonb, p_subscription jsonb default null)
returns jsonb
language plpgsql as $$
declare
  v_pid text;
  v_sub text;
  v_cust text;
  v_total bigint;
  v_tax bigint;
  v_cur text;
  v_paid_at timestamptz;
  v_product text;
  v_ids text[];
  v_code partners.codes%rowtype;
  v_has_code boolean := false;
  v_disc text;
  v_prev partners.payments%rowtype;
  v_has_prev boolean := false;
  v_monthly text;
  v_kind text;
  v_reason text;
  v_partner bigint;
  v_rate integer;
  v_result text;
  r jsonb;
begin
  if p_mode not in ('test', 'live') then
    raise exception 'Unknown mode %', p_mode;
  end if;
  if p_payment is null or coalesce(p_payment ->> 'payment_id', '') = '' then
    return jsonb_build_object('result', 'ignored');
  end if;

  v_pid := p_payment ->> 'payment_id';
  v_sub := nullif(p_payment ->> 'subscription_id', '');
  v_cust := nullif(p_payment #>> '{customer,customer_id}', '');
  v_cur := upper(coalesce(p_payment ->> 'currency', ''));
  v_product := nullif(p_subscription ->> 'product_id', '');

  -- Serialize work on the same payment, subscription and buyer.
  perform pg_advisory_xact_lock(hashtextextended('hbp:' || p_mode || ':pay:' || v_pid, 0));
  if v_sub is not null then
    perform pg_advisory_xact_lock(hashtextextended('hbp:' || p_mode || ':sub:' || v_sub, 0));
  end if;
  if v_cust is not null then
    perform pg_advisory_xact_lock(hashtextextended('hbp:' || p_mode || ':cus:' || v_cust, 0));
  end if;

  if exists (select 1 from partners.payments where mode = p_mode and payment_id = v_pid) then
    v_result := 'updated';
  else
    if coalesce(p_payment ->> 'status', '') <> 'succeeded' then
      return jsonb_build_object('result', 'not_succeeded');
    end if;

    v_total := coalesce((p_payment ->> 'total_amount')::bigint, 0);
    v_tax := coalesce((p_payment ->> 'tax')::bigint, 0);
    v_paid_at := coalesce((p_payment ->> 'created_at')::timestamptz, now());
    select monthly_product_id into v_monthly from partners.settings where mode = p_mode;

    -- Discount IDs Dodo applied to this payment.
    select coalesce(array_agg(x), '{}') into v_ids from (
      select e ->> 'discount_id' as x
      from jsonb_array_elements(case when jsonb_typeof(p_payment -> 'discounts') = 'array'
                                     then p_payment -> 'discounts' else '[]'::jsonb end) e
      union
      select p_payment ->> 'discount_id'
    ) s where x is not null and x <> '';

    select * into v_code from partners.codes c
    where (p_mode = 'live' and c.discount_id_live = any (v_ids))
       or (p_mode = 'test' and c.discount_id_test = any (v_ids))
    limit 1;
    v_has_code := found;

    if v_sub is not null then
      select * into v_prev from partners.payments p
      where p.mode = p_mode and p.subscription_id = v_sub and p.kind in ('first', 'trial')
      order by (p.kind = 'first') desc, p.paid_at
      limit 1;
      v_has_prev := found;
    end if;

    if not v_has_code then
      if not v_has_prev then
        return jsonb_build_object('result', 'not_partner');
      end if;
      -- A later payment of a partner subscription.
      select * into v_code from partners.codes where code = v_prev.code;
      v_disc := v_prev.discount_id;
    else
      v_disc := case when p_mode = 'live' then v_code.discount_id_live else v_code.discount_id_test end;
    end if;

    v_partner := v_code.partner_id;
    v_rate := v_code.rate_bps;

    if v_has_prev and v_prev.kind = 'first' then
      v_kind := 'renewal';
      v_partner := v_prev.partner_id;
      v_rate := v_prev.rate_bps;
    elsif v_total <= 0 then
      v_kind := 'trial';
      v_reason := 'zero_amount';
    elsif v_monthly is null or v_product is distinct from v_monthly then
      v_kind := 'not_eligible';
      v_reason := 'product';
    elsif v_cust is not null and exists (
      select 1 from partners.payments
      where mode = p_mode and customer_id = v_cust and kind = 'first'
    ) then
      v_kind := 'not_eligible';
      v_reason := 'repeat_customer';
    else
      v_kind := 'first';
      if v_partner is null then
        v_reason := 'unassigned_code';
      end if;
    end if;

    insert into partners.payments (
      mode, payment_id, subscription_id, customer_id, product_id, code, discount_id, partner_id,
      kind, reason, total_amount, tax, currency, rate_bps, paid_at
    ) values (
      p_mode, v_pid, v_sub, v_cust, v_product, v_code.code, v_disc, v_partner,
      v_kind, v_reason, v_total, v_tax, v_cur, v_rate, v_paid_at
    );

    if v_sub is not null and v_kind in ('first', 'trial') then
      insert into partners.subscriptions (mode, subscription_id, code, partner_id, customer_id)
      values (p_mode, v_sub, v_code.code, v_partner, v_cust)
      on conflict (mode, subscription_id) do nothing;
    end if;

    update partners.codes set first_used_at = coalesce(first_used_at, now())
    where code = v_code.code and first_used_at is null;

    v_result := v_kind;
  end if;

  -- Refunds and chargebacks (the snapshot is authoritative: set, never add).
  for r in select * from jsonb_array_elements(case when jsonb_typeof(p_payment -> 'refunds') = 'array'
                                                   then p_payment -> 'refunds' else '[]'::jsonb end)
  loop
    continue when coalesce(r ->> 'refund_id', '') = '';
    insert into partners.adjustments as a (mode, adj_id, payment_id, kind, amount, status, counted_since)
    values (p_mode, r ->> 'refund_id', v_pid, 'refund',
            least(coalesce((r ->> 'amount')::bigint, 0), (select total_amount from partners.payments where mode = p_mode and payment_id = v_pid)),
            r ->> 'status',
            case when r ->> 'status' = 'succeeded' then now() end)
    on conflict (mode, adj_id) do update set
      amount = excluded.amount,
      status = excluded.status,
      counted_since = case when excluded.status = 'succeeded' then coalesce(a.counted_since, now()) end,
      updated_at = now();
  end loop;

  for r in select * from jsonb_array_elements(case when jsonb_typeof(p_payment -> 'disputes') = 'array'
                                                   then p_payment -> 'disputes' else '[]'::jsonb end)
  loop
    continue when coalesce(r ->> 'dispute_id', '') = '';
    insert into partners.adjustments as a (mode, adj_id, payment_id, kind, amount, status, counted_since)
    select p_mode, r ->> 'dispute_id', v_pid, 'dispute',
           least(coalesce(partners.parse_minor(r ->> 'amount', p.currency), p.total_amount), p.total_amount),
           r ->> 'dispute_status',
           case when r ->> 'dispute_status' in ('dispute_lost', 'dispute_accepted') then now() end
    from partners.payments p where p.mode = p_mode and p.payment_id = v_pid
    on conflict (mode, adj_id) do update set
      amount = excluded.amount,
      status = excluded.status,
      counted_since = case when excluded.status in ('dispute_lost', 'dispute_accepted')
                           then coalesce(a.counted_since, now()) end,
      updated_at = now();
  end loop;

  perform partners.update_subscription(p_mode, p_subscription);
  update partners.payments set updated_at = now() where mode = p_mode and payment_id = v_pid;
  return jsonb_build_object('result', v_result, 'payment_id', v_pid,
                            'code', (select code from partners.payments where mode = p_mode and payment_id = v_pid));
end $$;

-- Webhook entry point: drops repeated deliveries (same webhook-id), then records the payment
-- or the subscription that the partner-webhook function re-read from the Dodo API.
create or replace function partners.ingest(
  p_mode text, p_webhook_id text, p_event_type text, p_payment jsonb, p_subscription jsonb
) returns jsonb
language plpgsql as $$
declare
  v_rows integer;
  v_out jsonb;
begin
  if p_mode not in ('test', 'live') then
    raise exception 'Unknown mode %', p_mode;
  end if;
  if coalesce(p_webhook_id, '') = '' then
    raise exception 'webhook-id is required';
  end if;

  insert into partners.webhook_events (mode, webhook_id, event_type, object_id)
  values (p_mode, p_webhook_id, p_event_type,
          coalesce(p_payment ->> 'payment_id', p_subscription ->> 'subscription_id'))
  on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('result', 'duplicate');
  end if;

  if p_payment is not null then
    v_out := partners.upsert_payment(p_mode, p_payment, p_subscription);
  elsif p_subscription is not null then
    v_out := jsonb_build_object('result',
      case when partners.update_subscription(p_mode, p_subscription) then 'updated' else 'not_partner' end);
  else
    v_out := jsonb_build_object('result', 'ignored');
  end if;

  update partners.webhook_events set result = v_out ->> 'result'
  where mode = p_mode and webhook_id = p_webhook_id;
  return v_out;
end $$;

-- ---------------------------------------------------------------- partner links

-- Counts a visit through a partner link or a click on "Get Pro monthly". Only for codes in use.
create or replace function partners.track(p_code text, p_event text) returns boolean
language plpgsql as $$
declare c text := upper(btrim(coalesce(p_code, '')));
begin
  if p_event not in ('visit', 'checkout') then
    return false;
  end if;
  if not exists (select 1 from partners.codes where code = c and status in ('reserved', 'assigned')) then
    return false;
  end if;
  insert into partners.visits as v (code, day, visits, checkouts)
  values (c, (now() at time zone 'utc')::date, (p_event = 'visit')::int, (p_event = 'checkout')::int)
  on conflict (code, day) do update set
    visits = v.visits + excluded.visits,
    checkouts = v.checkouts + excluded.checkouts;
  return true;
end $$;

-- ---------------------------------------------------------------- owner actions

-- Give a code to a blogger. Works for free codes and for a reserved code's own partner.
create or replace function partners.assign_code(
  p_code text, p_partner text, p_rate_bps integer default 3000, p_rate_agreed boolean default false,
  p_contact text default null
) returns partners.codes
language plpgsql as $$
declare
  c partners.codes%rowtype;
  pid bigint;
  pname text := btrim(coalesce(p_partner, ''));
begin
  if pname = '' then raise exception 'Укажите имя партнёра'; end if;
  if p_rate_bps is null or p_rate_bps < 0 or p_rate_bps > 10000 then
    raise exception 'Ставка должна быть от 0 до 100%%';
  end if;
  select * into c from partners.codes where code = upper(btrim(p_code)) for update;
  if not found then raise exception 'Нет такого кода: %', p_code; end if;
  if c.status = 'retired' then raise exception 'Код % отключён', c.code; end if;

  insert into partners.partners (name, contact) values (pname, nullif(btrim(coalesce(p_contact, '')), ''))
  on conflict (name) do update set contact = coalesce(excluded.contact, partners.partners.contact);
  select id into pid from partners.partners where name = pname;

  if c.partner_id is not null and c.partner_id <> pid then
    raise exception 'Код % уже принадлежит партнёру «%»', c.code,
      (select name from partners.partners where id = c.partner_id);
  end if;
  if c.first_used_at is not null and c.partner_id is null then
    raise exception 'Кодом % уже воспользовались до выдачи — выдайте другой код', c.code;
  end if;

  update partners.codes set partner_id = pid, status = 'assigned', rate_bps = p_rate_bps,
    rate_agreed = p_rate_agreed, assigned_at = coalesce(assigned_at, now())
  where code = c.code returning * into c;
  if c.rate_agreed is false then
    update partners.payments set rate_bps = p_rate_bps where code = c.code;
  end if;
  return c;
end $$;

-- Adds a promo code for a blogger: the next free code from the pool, or a custom one
-- (HB-NAME-20). A custom code that does not exist yet is added to the registry.
create or replace function partners.add_code(
  p_partner text, p_contact text default null, p_rate_bps integer default 3000,
  p_rate_agreed boolean default false, p_code text default null
) returns partners.codes
language plpgsql as $$
declare c text;
begin
  if coalesce(btrim(p_partner), '') = '' then raise exception 'Укажите имя партнёра'; end if;
  if coalesce(btrim(p_code), '') = '' then
    select code into c from partners.codes
    where status = 'free' and first_used_at is null
    order by code limit 1 for update skip locked;
    if c is null then raise exception 'Свободные коды закончились — задайте свой код'; end if;
  else
    c := upper(btrim(p_code));
    if c !~ '^HB-[A-Z0-9]{2,10}-20$' or length(c) > 16 then
      raise exception 'Код должен выглядеть как HB-ИМЯ-20: латинские буквы и цифры, всего до 16 символов';
    end if;
    insert into partners.codes (code, status) values (c, 'free') on conflict (code) do nothing;
  end if;
  return partners.assign_code(c, p_partner, p_rate_bps, p_rate_agreed, p_contact);
end $$;

-- Change or confirm a code's rate. While the rate is not agreed, it is applied to that
-- code's past sales too (their commission was preliminary); an agreed rate applies to new sales only.
create or replace function partners.set_rate(p_code text, p_rate_bps integer, p_rate_agreed boolean)
returns partners.codes
language plpgsql as $$
declare c partners.codes%rowtype;
begin
  if p_rate_bps is null or p_rate_bps < 0 or p_rate_bps > 10000 then
    raise exception 'Ставка должна быть от 0 до 100%%';
  end if;
  select * into c from partners.codes where code = upper(btrim(p_code)) for update;
  if not found then raise exception 'Нет такого кода: %', p_code; end if;
  if not c.rate_agreed then
    update partners.payments set rate_bps = p_rate_bps where code = c.code;
  end if;
  update partners.codes set rate_bps = p_rate_bps, rate_agreed = p_rate_agreed
  where code = c.code returning * into c;
  return c;
end $$;

-- Put an unused code back into the free pool (for example a reserved code nobody took).
create or replace function partners.release_code(p_code text) returns partners.codes
language plpgsql as $$
declare c partners.codes%rowtype;
begin
  update partners.codes set partner_id = null, status = 'free', assigned_at = null,
    rate_bps = 3000, rate_agreed = false
  where code = upper(btrim(p_code)) returning * into c;
  if not found then raise exception 'Нет такого кода: %', p_code; end if;
  return c;
end $$;

-- Stores the Dodo discount behind a code (set by the partner-admin function).
create or replace function partners.set_discount(p_mode text, p_code text, p_discount_id text, p_times_used integer default null)
returns void
language sql as $$
  update partners.codes set
    discount_id_live = case when p_mode = 'live' then coalesce(p_discount_id, discount_id_live) else discount_id_live end,
    discount_id_test = case when p_mode = 'test' then coalesce(p_discount_id, discount_id_test) else discount_id_test end,
    dodo_times_used = coalesce(p_times_used, dodo_times_used),
    dodo_synced_at = now()
  where code = upper(btrim(p_code));
$$;

-- Mark a payout by hand. amount is in normal units (12.34), not cents.
create or replace function partners.record_payout(
  p_partner text, p_paid_on date, p_amount numeric, p_currency text,
  p_note text default null, p_mode text default 'live'
) returns partners.payouts
language plpgsql as $$
declare
  pid bigint;
  p partners.payouts%rowtype;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'Сумма выплаты должна быть больше нуля'; end if;
  if coalesce(btrim(p_currency), '') !~ '^[A-Za-z]{3}$' then raise exception 'Валюта — три буквы, например EUR'; end if;
  select id into pid from partners.partners where name = btrim(p_partner);
  if pid is null then raise exception 'Нет такого партнёра: %', p_partner; end if;
  insert into partners.payouts (mode, partner_id, paid_on, amount, currency, note)
  values (p_mode, pid, p_paid_on,
          round(p_amount * power(10::numeric, partners.currency_exp(p_currency)))::bigint,
          upper(btrim(p_currency)), p_note)
  returning * into p;
  return p;
end $$;

-- ---------------------------------------------------------------- owner report

-- One row per partner + code + currency, plus a "partner_total" row per partner + currency
-- with payouts, corrections after the last payout and the amount still to pay.
create or replace function partners.report(p_mode text default 'live')
returns table (
  row_type text, partner text, code text, code_status text, rate_percent numeric, rate_status text,
  currency text, first_paid_subscriptions integer, payments_total numeric, taxes numeric,
  refunds_and_chargebacks numeric, commission_base numeric, commission numeric, commission_status text,
  renewals integer, renewals_total numeric, paid_out numeric, adjustment_after_last_payout numeric,
  last_payout_on text, to_pay numeric
)
language sql stable as $$
  with lastpay as (
    select partner_id, currency, max(created_at) as last_at, max(paid_on) as last_on, sum(amount) as paid
    from partners.payouts where mode = p_mode
    group by partner_id, currency
  ),
  pay as (
    select pm.*,
      least(pm.total_amount, coalesce((
        select sum(ad.amount) from partners.adjustments ad
        where ad.mode = pm.mode and ad.payment_id = pm.payment_id and ad.counted_since is not null), 0)) as lost,
      lp.last_at
    from partners.payments pm
    left join lastpay lp on lp.partner_id = pm.partner_id and lp.currency = pm.currency
    where pm.mode = p_mode and pm.kind in ('first', 'renewal')
  ),
  calc as (
    select pay.*,
      case when kind = 'first' then partners.net_minor(total_amount, tax, lost) else 0 end as base,
      case when kind = 'first' and partner_id is not null
           then partners.commission_minor(total_amount, tax, lost, rate_bps) else 0 end as comm,
      case when kind = 'first' and partner_id is not null and last_at is not null and paid_at <= last_at
           then partners.commission_minor(total_amount, tax, least(total_amount, coalesce((
                  select sum(ad.amount) from partners.adjustments ad
                  where ad.mode = pay.mode and ad.payment_id = pay.payment_id
                    and ad.counted_since is not null and ad.counted_since <= pay.last_at), 0)), rate_bps)
                - partners.commission_minor(total_amount, tax, lost, rate_bps)
           else 0 end as reduced_after_payout
    from pay
  ),
  by_code as (
    select c.code, c.status as code_status, c.rate_bps, c.rate_agreed, c.partner_id,
      coalesce(pa.name, '—') as partner_name, x.currency,
      count(*) filter (where x.kind = 'first')::int as firsts,
      coalesce(sum(x.total_amount) filter (where x.kind = 'first'), 0) as gross,
      coalesce(sum(x.tax) filter (where x.kind = 'first'), 0) as tax,
      coalesce(sum(x.lost) filter (where x.kind = 'first'), 0) as lost,
      coalesce(sum(x.base), 0) as base,
      coalesce(sum(x.comm), 0) as comm,
      count(*) filter (where x.kind = 'renewal')::int as renewals,
      coalesce(sum(x.total_amount) filter (where x.kind = 'renewal'), 0) as renewals_total,
      coalesce(sum(x.reduced_after_payout), 0) as reduced
    from partners.codes c
    left join calc x on x.code = c.code
    left join partners.partners pa on pa.id = coalesce(x.partner_id, c.partner_id)
    where c.status <> 'free' or x.code is not null
    group by c.code, c.status, c.rate_bps, c.rate_agreed, c.partner_id, pa.name, x.currency
  ),
  code_rows as (
    select 'code'::text as row_type, partner_name as partner, b.code, b.code_status,
      round(b.rate_bps / 100.0, 2) as rate_percent,
      case when b.rate_agreed then 'agreed' else 'preliminary' end as rate_status,
      b.currency, b.firsts,
      partners.to_major(b.gross, b.currency), partners.to_major(b.tax, b.currency),
      partners.to_major(b.lost, b.currency), partners.to_major(b.base, b.currency),
      partners.to_major(b.comm, b.currency),
      case when b.partner_id is null then 'no partner'
           when b.rate_agreed then 'final' else 'preliminary' end,
      b.renewals, partners.to_major(b.renewals_total, b.currency),
      null::numeric, null::numeric, null::text, null::numeric
    from by_code b
  ),
  partner_cur as (
    select b.partner_id, b.currency,
      sum(b.firsts)::int as firsts, sum(b.gross) as gross, sum(b.tax) as tax, sum(b.lost) as lost,
      sum(b.base) as base, sum(b.comm) as comm, sum(b.renewals)::int as renewals,
      sum(b.renewals_total) as renewals_total, sum(b.reduced) as reduced,
      bool_and(b.rate_agreed) as all_agreed
    from by_code b
    where b.partner_id is not null and b.currency is not null
    group by b.partner_id, b.currency
  ),
  totals as (
    select coalesce(pc.partner_id, lp.partner_id) as partner_id, coalesce(pc.currency, lp.currency) as currency,
      coalesce(pc.firsts, 0) as firsts, coalesce(pc.gross, 0) as gross, coalesce(pc.tax, 0) as tax,
      coalesce(pc.lost, 0) as lost, coalesce(pc.base, 0) as base, coalesce(pc.comm, 0) as comm,
      coalesce(pc.renewals, 0) as renewals, coalesce(pc.renewals_total, 0) as renewals_total,
      coalesce(pc.reduced, 0) as reduced, coalesce(pc.all_agreed, true) as all_agreed,
      coalesce(lp.paid, 0) as paid, lp.last_on
    from partner_cur pc
    full join lastpay lp on lp.partner_id = pc.partner_id and lp.currency = pc.currency
  ),
  total_rows as (
    select 'partner_total'::text, pa.name, null::text, null::text, null::numeric, null::text,
      t.currency, t.firsts,
      partners.to_major(t.gross, t.currency), partners.to_major(t.tax, t.currency),
      partners.to_major(t.lost, t.currency), partners.to_major(t.base, t.currency),
      partners.to_major(t.comm, t.currency),
      case when t.all_agreed then 'final' else 'preliminary' end,
      t.renewals, partners.to_major(t.renewals_total, t.currency),
      partners.to_major(t.paid, t.currency),
      -partners.to_major(t.reduced, t.currency),
      to_char(t.last_on, 'YYYY-MM-DD'),
      partners.to_major(t.comm - t.paid, t.currency)
    from totals t join partners.partners pa on pa.id = t.partner_id
  )
  select * from (
    select * from code_rows
    union all
    select * from total_rows
  ) r
  order by r.partner, (r.row_type = 'partner_total'), r.code nulls last, r.currency nulls first
$$;

-- Everything the admin panel shows, in one JSON document.
create or replace function partners.overview(p_mode text default 'live') returns jsonb
language sql stable as $$
  with rep as (
    select * from partners.report(p_mode)
  ),
  vis as (
    select code,
      sum(visits)::int as visits, sum(checkouts)::int as checkouts,
      (sum(visits) filter (where day >= (now() at time zone 'utc')::date - 29))::int as visits_30d,
      (sum(checkouts) filter (where day >= (now() at time zone 'utc')::date - 29))::int as checkouts_30d
    from partners.visits group by code
  ),
  pay as (
    select code,
      count(*) filter (where kind = 'first')::int as buyers,
      count(*) filter (where kind = 'renewal')::int as renewals,
      count(*) filter (where kind = 'not_eligible')::int as not_eligible,
      max(paid_at) as last_sale_at
    from partners.payments where mode = p_mode group by code
  ),
  sub as (
    select code,
      count(*) filter (where status = 'active' and coalesce(cancel_at_next_billing, false) = false)::int as active,
      count(*) filter (where status = 'active' and cancel_at_next_billing)::int as cancelling,
      count(*) filter (where status in ('cancelled', 'expired', 'failed'))::int as ended
    from partners.subscriptions where mode = p_mode group by code
  ),
  codes as (
    select c.code, pa.name as partner, pa.contact, c.status, c.rate_bps, c.rate_agreed,
      (case when p_mode = 'live' then c.discount_id_live else c.discount_id_test end) is not null as active_in_dodo,
      c.dodo_times_used, c.dodo_synced_at, c.assigned_at, c.first_used_at,
      coalesce(v.visits, 0) as visits, coalesce(v.visits_30d, 0) as visits_30d,
      coalesce(v.checkouts, 0) as checkouts, coalesce(v.checkouts_30d, 0) as checkouts_30d,
      coalesce(p.buyers, 0) as buyers, coalesce(p.renewals, 0) as renewals,
      coalesce(p.not_eligible, 0) as not_eligible, p.last_sale_at,
      coalesce(s.active, 0) as active_subscriptions, coalesce(s.cancelling, 0) as cancelling_subscriptions,
      coalesce(s.ended, 0) as ended_subscriptions,
      coalesce((select jsonb_agg(jsonb_build_object(
          'currency', r.currency, 'paid', r.payments_total, 'taxes', r.taxes,
          'refunds', r.refunds_and_chargebacks, 'commission', r.commission,
          'renewals_total', r.renewals_total, 'status', r.commission_status) order by r.currency)
        from rep r where r.row_type = 'code' and r.code = c.code and r.currency is not null), '[]'::jsonb) as money
    from partners.codes c
    left join partners.partners pa on pa.id = c.partner_id
    left join vis v on v.code = c.code
    left join pay p on p.code = c.code
    left join sub s on s.code = c.code
  )
  select jsonb_build_object(
    'mode', p_mode,
    'generated_at', now(),
    'codes', coalesce((select jsonb_agg(to_jsonb(codes) order by (codes.status = 'free'), codes.code) from codes), '[]'::jsonb),
    'partners', coalesce((select jsonb_agg(to_jsonb(r)) from rep r where r.row_type = 'partner_total'), '[]'::jsonb),
    'free_codes', (select count(*) from partners.codes where status = 'free' and first_used_at is null),
    'next_free_code', (select code from partners.codes where status = 'free' and first_used_at is null order by code limit 1),
    'sync', (select to_jsonb(s) from partners.sync_state s where s.mode = p_mode),
    'webhook_id', (select webhook_id from partners.settings where mode = p_mode),
    'monthly_product_id', (select monthly_product_id from partners.settings where mode = p_mode)
  )
$$;

-- Nothing in this schema is reachable from the public API roles.
revoke all on all tables in schema partners from public;
revoke all on all functions in schema partners from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema partners from anon';
    execute 'revoke all on all functions in schema partners from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all tables in schema partners from authenticated';
    execute 'revoke all on all functions in schema partners from authenticated';
  end if;
end $$;
