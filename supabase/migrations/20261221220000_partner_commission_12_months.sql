-- Partner commission: 40% of every payment during the customer's first 12 months.
-- Before: commission only on the first paid payment, default rate 30%.
-- Now: the first payment and every renewal paid within 12 months of it earn commission
-- (partners.report); new codes default to 40%. Safe to run again.
alter table partners.codes alter column rate_bps set default 4000;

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
      lp.last_at,
      -- A payment earns commission if it is the first paid one, or a renewal paid within
      -- 12 months of that first payment.
      (pm.kind = 'first' or (pm.kind = 'renewal' and exists (
        select 1 from partners.payments f
        where f.mode = pm.mode and f.subscription_id = pm.subscription_id and f.kind = 'first'
          and pm.paid_at < f.paid_at + interval '12 months'))) as earns
    from partners.payments pm
    left join lastpay lp on lp.partner_id = pm.partner_id and lp.currency = pm.currency
    where pm.mode = p_mode and pm.kind in ('first', 'renewal')
  ),
  calc as (
    select pay.*,
      case when earns then partners.net_minor(total_amount, tax, lost) else 0 end as base,
      case when earns and partner_id is not null
           then partners.commission_minor(total_amount, tax, lost, rate_bps) else 0 end as comm,
      case when earns and partner_id is not null and last_at is not null and paid_at <= last_at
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

alter function partners.report(text) set search_path = '';
