-- Daily activity collection, no message contents or video titles.
create table if not exists loopa_private.analytics_daily_activity (
 user_id uuid not null references auth.users(id) on delete cascade,
 activity_day date not null,
 primary key(user_id,activity_day)
);
alter table loopa_private.analytics_daily_activity enable row level security;
revoke all on loopa_private.analytics_daily_activity from public,anon,authenticated;
create table if not exists loopa_private.analytics_collection_start (
 singleton boolean primary key default true check(singleton),
 started_at timestamptz not null default statement_timestamp()
);
alter table loopa_private.analytics_collection_start enable row level security;
revoke all on loopa_private.analytics_collection_start from public,anon,authenticated;
insert into loopa_private.analytics_collection_start(singleton) values(true) on conflict do nothing;
create or replace function loopa_private.record_analytics_activity() returns trigger
language plpgsql security definer set search_path='' as $$
declare d date := (statement_timestamp() at time zone 'Europe/Moscow')::date;
begin
 if auth.uid() is distinct from new.user_id then return new; end if;
 if tg_op='UPDATE' then
   if old.last_ping_at is not distinct from new.last_ping_at then return new; end if;
   if (old.last_ping_at at time zone 'Europe/Moscow')::date=d and exists(select 1 from loopa_private.analytics_daily_activity a where a.user_id=new.user_id and a.activity_day=d) then return new; end if;
 end if;
 if not exists(select 1 from auth.users u where u.id=new.user_id and u.confirmed_at is not null and u.deleted_at is null and not u.is_anonymous and not coalesce(u.raw_app_meta_data->'loopa_test_account'='true'::jsonb,false)) then return new; end if;
 insert into loopa_private.analytics_daily_activity values(new.user_id,d) on conflict do nothing;
 return new;
exception when others then
 raise warning 'LOOPA daily analytics recording failed: %', SQLSTATE;
 return new;
end; $$;
revoke all on function loopa_private.record_analytics_activity() from public,anon,authenticated;
drop trigger if exists loopa_analytics_daily on public.loopa_usage_v87;
create trigger loopa_analytics_daily after insert or update of last_ping_at on public.loopa_usage_v87 for each row execute function loopa_private.record_analytics_activity();
create or replace function loopa_private.owner_retention_stats() returns jsonb
language sql stable security definer set search_path='' as $$
with bounds as (select (statement_timestamp() at time zone 'Europe/Moscow')::date today, started_at from loopa_private.analytics_collection_start where singleton),
days as (select d.user_id,d.activity_day from loopa_private.analytics_daily_activity d join auth.users u on u.id=d.user_id where u.confirmed_at is not null and u.deleted_at is null and not u.is_anonymous and not coalesce(u.raw_app_meta_data->'loopa_test_account'='true'::jsonb,false)),
firsts as (select user_id,min(activity_day) first_day,count(*) n from days group by user_id),
cohorts as (select f.*,b.today,exists(select 1 from days d where d.user_id=f.user_id and d.activity_day=f.first_day+1) d1,exists(select 1 from days d where d.user_id=f.user_id and d.activity_day=f.first_day+7) d7 from firsts f cross join bounds b)
select jsonb_build_object('started_at',(select started_at from bounds),'observed',count(*),'returned',count(*) filter(where n>=2),'d1_eligible',count(*) filter(where first_day+1<today),'d1_returned',count(*) filter(where first_day+1<today and d1),'d7_eligible',count(*) filter(where first_day+7<today),'d7_returned',count(*) filter(where first_day+7<today and d7)) from cohorts;
$$;
revoke all on function loopa_private.owner_retention_stats() from public,anon,authenticated;
grant execute on function loopa_private.owner_retention_stats() to service_role;
create or replace function public.loopa_owner_bot_stats() returns jsonb language sql stable set search_path='' as $$
select loopa_private.owner_bot_stats() || jsonb_build_object('retention',loopa_private.owner_retention_stats());
$$;
revoke all on function public.loopa_owner_bot_stats() from public,anon,authenticated;
grant execute on function public.loopa_owner_bot_stats() to service_role;
