create table loopa_private.platform_playback_daily (
 day date not null, room_code text not null, host_id uuid not null references auth.users(id) on delete cascade,
 provider text not null check(provider in ('youtube','vk','rutube')),
 seconds double precision not null default 0,
 shared_seconds double precision not null default 0,
 primary key(day,room_code,host_id,provider)
);
alter table loopa_private.platform_playback_daily enable row level security;
revoke all on loopa_private.platform_playback_daily from public,anon,authenticated;
create table loopa_private.platform_analytics_start (started_at timestamptz not null);
alter table loopa_private.platform_analytics_start enable row level security;
revoke all on loopa_private.platform_analytics_start from public,anon,authenticated;
insert into loopa_private.platform_analytics_start values(statement_timestamp());
create function loopa_private.record_platform_progress() returns trigger language plpgsql security definer set search_path='' as $$
declare dt double precision; dp double precision; provider_name text; shared boolean;
begin
 if auth.uid() is distinct from new.owner or new.owner is distinct from old.owner or new.video is distinct from old.video or not coalesce(old.playing,false) or not coalesce(new.playing,false) then return new; end if;
 dt:=extract(epoch from new.stamp-old.stamp); dp:=new.pos-old.pos;
 if not coalesce(dt between 0.1 and 20 and dp>0 and dp<=dt*2+0.5,false) then return new; end if;
 if not exists(select 1 from public.loopa_rooms16 r where r.code=new.code and r.host=new.owner and r.video=new.video) then return new; end if;
 if not public.loopa_allowed_video_url(new.video) then return new; end if;
 provider_name:=case split_part(new.video,'/',3) when 'www.youtube.com' then 'youtube' when 'vkvideo.ru' then 'vk' when 'rutube.ru' then 'rutube' end;
 if provider_name is null then return new; end if;
 shared:=exists(select 1 from public.loopa_members16 m join auth.users u on u.id=m.member where m.code=new.code and m.member<>new.owner and m.seen between new.stamp-interval '20 seconds' and new.stamp and not coalesce(u.raw_app_meta_data->'loopa_test_account'='true'::jsonb,false));
 insert into loopa_private.platform_playback_daily(day,room_code,host_id,provider,seconds,shared_seconds)
 values((statement_timestamp() at time zone 'Europe/Moscow')::date,new.code,new.owner,provider_name,least(dt,dp),case when shared then least(dt,dp) else 0 end)
 on conflict(day,room_code,host_id,provider) do update set seconds=platform_playback_daily.seconds+excluded.seconds,shared_seconds=platform_playback_daily.shared_seconds+excluded.shared_seconds;
 return new;
exception when others then raise warning 'LOOPA platform analytics failed: %',SQLSTATE; return new;
end; $$;
revoke all on function loopa_private.record_platform_progress() from public,anon,authenticated;
create trigger loopa_platform_progress after update on public.loopa_playback57 for each row execute function loopa_private.record_platform_progress();
create function loopa_private.owner_platform_analytics() returns jsonb language sql stable security definer set search_path='' as $$
with p as (select unnest(array['youtube','vk','rutube']) provider),
d as (select a.*,coalesce(u.raw_app_meta_data->'loopa_test_account'='true'::jsonb,false) test from loopa_private.platform_playback_daily a join auth.users u on u.id=a.host_id where day >= (statement_timestamp() at time zone 'Europe/Moscow')::date-29 and u.deleted_at is null),
s as (select p.provider,count(distinct d.host_id) filter(where not test) hosts,count(*) filter(where not test) room_days,count(*) filter(where not test and shared_seconds>0) shared_room_days,coalesce(round(sum(seconds) filter(where not test)),0)::bigint seconds,count(*) filter(where test) test_room_days,coalesce(round(sum(seconds) filter(where test)),0)::bigint test_seconds from p left join d using(provider) group by p.provider)
select jsonb_build_object('started_at',(select min(started_at) from loopa_private.platform_analytics_start),'providers',jsonb_object_agg(provider,to_jsonb(s)-'provider')) from s;
$$;
revoke all on function loopa_private.owner_platform_analytics() from public,anon,authenticated;
grant execute on function loopa_private.owner_platform_analytics() to service_role;
create or replace function public.loopa_owner_bot_stats() returns jsonb language sql stable set search_path='' as $$
select loopa_private.owner_bot_stats() || jsonb_build_object('retention',loopa_private.owner_retention_stats(),'platform_playback',loopa_private.owner_platform_analytics());
$$;
revoke all on function public.loopa_owner_bot_stats() from public,anon,authenticated;
grant execute on function public.loopa_owner_bot_stats() to service_role;
