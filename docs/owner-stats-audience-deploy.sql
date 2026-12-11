-- Reviewed deployment SQL; apply before deploying updated formatter.
CREATE OR REPLACE FUNCTION loopa_private.owner_bot_stats()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with bounds as (
    select statement_timestamp() as as_of,
      date_trunc('day', statement_timestamp(), 'Europe/Moscow') as today
  ), registrations as (
    select count(*) as total, count(*) filter (where a.is_test) as test_total,
      count(*) filter (where not a.is_test and a.registered_at >= b.today) as today,
      count(*) filter (where not a.is_test and a.registered_at >= b.as_of - interval '168 hours') as days_7,
      count(*) filter (where not a.is_test and a.registered_at >= b.as_of - interval '720 hours') as days_30
    from bounds b cross join lateral (
      select coalesce(l.linked_at, u.confirmed_at) as registered_at,
        coalesce(u.raw_app_meta_data->'loopa_test_account' = 'true'::jsonb, false) as is_test
      from auth.users u
      left join loopa_private.telegram_finished_registrations f on f.user_id = u.id
      left join public.telegram_miniapp_links l on l.user_id = f.user_id
      where u.confirmed_at <= b.as_of and u.deleted_at is null and not u.is_anonymous
        and (u.raw_app_meta_data->>'loopa_telegram_registration' is null or f.user_id is not null)
    ) a
  ), audience_activity as (
    select count(*) filter (where p.last_active_at > b.as_of - interval '24 hours') as day,
      count(*) as month
    from bounds b join public.user_presence p
      on p.last_active_at > b.as_of - interval '720 hours' and p.last_active_at <= b.as_of
    join auth.users u on u.id = p.user_id
    left join loopa_private.telegram_finished_registrations f on f.user_id = u.id
    where u.confirmed_at <= b.as_of and u.deleted_at is null and not u.is_anonymous
      and (u.raw_app_meta_data->>'loopa_telegram_registration' is null or f.user_id is not null)
      and not coalesce(u.raw_app_meta_data->'loopa_test_account' = 'true'::jsonb,false)
  ), activity as (
    select count(*) filter (where p.last_active_at > b.as_of - interval '90 seconds') as online,
      count(*) filter (where p.last_active_at > b.as_of - interval '24 hours') as day,
      count(*) as month
    from bounds b join public.user_presence p
      on p.last_active_at > b.as_of - interval '720 hours' and p.last_active_at <= b.as_of
    join auth.users u on u.id = p.user_id
    where u.confirmed_at <= b.as_of and u.deleted_at is null and not u.is_anonymous
  ), fresh_members as materialized (
    select m.code, m.member
    from bounds b join public.loopa_members16 m
      on m.seen > b.as_of - interval '20 seconds' and m.seen <= b.as_of
    join auth.users u on u.id = m.member
    where u.confirmed_at <= b.as_of and u.deleted_at is null and not u.is_anonymous
  ), active_rooms as (
    select code, count(*) as members from fresh_members group by code
  ), shared_playback as (
    select r.code
    from active_rooms a
    join public.loopa_rooms16 r on r.code = a.code
    join public.loopa_playback57 p on p.code = r.code and p.video = r.video and p.owner = r.host
    cross join bounds b
    where a.members >= 2 and p.playing and r.video <> ''
      and p.stamp > b.as_of - interval '20 seconds' and p.stamp <= b.as_of
  ), room_events as (
    select count(*) filter (where e.kind = 'created' and e.occurred_at > b.as_of - interval '24 hours') as rooms_day,
      count(*) filter (where e.kind = 'youtube') as youtube,
      count(*) filter (where e.kind = 'vk') as vk,
      count(*) filter (where e.kind = 'rutube') as rutube
    from bounds b join loopa_private.bot_stats_room_events e
      on e.occurred_at > b.as_of - interval '720 hours' and e.occurred_at <= b.as_of
    where e.kind <> 'tracking_started'
  )
  select jsonb_build_object(
    'as_of', b.as_of,
    'room_tracking_started_at', (select min(occurred_at) from loopa_private.bot_stats_room_events
      where kind = 'tracking_started'),
    'registered', r.total, 'test_registered', r.test_total, 'audience_registered', r.total-r.test_total,
    'audience_active_24h', aa.day, 'audience_active_30d', aa.month, 'new_today', r.today, 'new_7d', r.days_7, 'new_30d', r.days_30,
    'online', a.online, 'active_24h', a.day, 'active_30d', a.month,
    'active_rooms', (select count(*) from active_rooms),
    'watching_together', (select count(distinct m.member) from fresh_members m join shared_playback s using (code)),
    'rooms_created_24h', e.rooms_day,
    'providers', jsonb_build_object('youtube', e.youtube, 'vk', e.vk, 'rutube', e.rutube)
  )
  from bounds b cross join registrations r cross join activity a cross join audience_activity aa cross join room_events e;
$function$
;
