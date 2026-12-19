-- Run only after lightning-deals.yml is merged to main.
-- Reuses the existing scheduler's Vault token and master enable flag.
-- Independent from the overnight dispatcher and daylight-saving safe.
create table if not exists deal_scheduler.lightning_dispatch_log (
  local_day date primary key,
  request_id bigint not null,
  dispatched_at timestamptz not null default now(),
  status_code integer,
  checked_at timestamptz
);
revoke all on deal_scheduler.lightning_dispatch_log from public, anon, authenticated;

create or replace function deal_scheduler.lightning_tick()
returns void
language plpgsql
set search_path to ''
as $function$
declare
  local_now timestamp := now() at time zone 'America/New_York';
  token text;
  req bigint;
begin
  update deal_scheduler.lightning_dispatch_log d
    set status_code = r.status_code, checked_at = now()
    from net._http_response r
    where r.id = d.request_id and d.checked_at is null;

  if not coalesce((select enabled from deal_scheduler.settings where id), false)
     or local_now::time < time '14:30'
     or local_now::time >= time '15:00'
  then return; end if;

  if not pg_try_advisory_xact_lock(726042) then return; end if;
  if exists (select 1 from deal_scheduler.lightning_dispatch_log
             where local_day = local_now::date) then return; end if;

  select decrypted_secret into token from vault.decrypted_secrets where name = 'github_scheduler_token';
  if token is null then raise exception 'Scheduler credential missing'; end if;

  req := net.http_post(
    url := 'https://api.github.com/repos/woodenrobot-amz/deal-dashboard/actions/workflows/lightning-deals.yml/dispatches',
    headers := jsonb_build_object('Authorization', 'Bearer ' || token,
      'Accept', 'application/vnd.github+json', 'User-Agent', 'wooden-robot-scheduler',
      'Content-Type', 'application/json'),
    body := jsonb_build_object('ref', 'main'),
    timeout_milliseconds := 10000
  );
  insert into deal_scheduler.lightning_dispatch_log(local_day, request_id)
    values (local_now::date, req);
end
$function$;
revoke execute on function deal_scheduler.lightning_tick() from public, anon, authenticated;

select cron.schedule('deal-dashboard-lightning', '*/5 * * * *',
  'select deal_scheduler.lightning_tick()');
