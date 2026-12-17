begin;

-- Extend a legacy kind-only allowlist while retaining its other accepted values.
do $migration$
declare
  item record;
begin
  for item in
    select c.conname, pg_get_expr(c.conbin, c.conrelid) as predicate
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'kind'
    where c.conrelid = 'public.telegram_outbox'::regclass
      and c.contype = 'c' and c.conkey = array[a.attnum]
  loop
    execute format('alter table public.telegram_outbox drop constraint %I, add constraint %I check ((%s) or kind = ''entry'')',
      item.conname, item.conname, item.predicate);
  end loop;
end;
$migration$;

create unique index if not exists telegram_outbox_one_entry_per_signal
  on public.telegram_outbox (signal_id) where kind = 'entry';

create or replace function public.enqueue_signal_notification(
  p_row jsonb, p_message text, p_photo text default null
) returns bigint language plpgsql security invoker set search_path = '' as $function$
declare
  signal_key bigint;
  updated_count integer;
begin
  signal_key := public.enqueue_signal_alert(p_row, p_message, p_photo);
  update public.telegram_outbox
     set message = replace(message, '__GOLDBOT_SIGNAL_ID__', signal_key::text)
   where signal_id = signal_key::text and message = p_message;
  get diagnostics updated_count = row_count;
  if updated_count <> 1 then
    raise exception 'Expected exactly one initial notification row';
  end if;
  return signal_key;
end;
$function$;

create or replace function public.enqueue_entry_notification(
  p_id bigint, p_filled_at bigint, p_message text,
  p_close_patch jsonb default null, p_close_message text default null
) returns boolean language plpgsql security invoker set search_path = '' as $function$
declare
  signal_status text;
  existing_fill bigint;
begin
  if p_filled_at is null or p_filled_at <= 0 or p_message is null
      or (p_close_patch is null) <> (p_close_message is null) then
    raise exception 'Invalid entry notification';
  end if;
  if p_close_patch is not null and (
      coalesce(p_close_patch->>'status', '') not in ('win', 'loss', 'expired')
      or (p_close_patch->>'filled_at')::bigint is distinct from p_filled_at
  ) then
    raise exception 'Invalid closure paired with entry';
  end if;

  select status, filled_at into signal_status, existing_fill
  from public.signals
  where id = p_id and (src = 'scan' or src is null)
  for update;
  if not found then return false; end if;

  if signal_status = 'open' and existing_fill = p_filled_at and p_close_patch is not null then
    return public.enqueue_closure_alert(p_id, p_close_patch, p_close_message);
  end if;
  if signal_status <> 'pending' or coalesce(existing_fill, 0) <> 0 then
    return false;
  end if;

  insert into public.telegram_outbox (signal_id, kind, message)
  values (p_id::text, 'entry', p_message)
  on conflict (signal_id) where kind = 'entry' do nothing;

  if p_close_patch is null then
    update public.signals set status = 'open', filled_at = p_filled_at where id = p_id;
  elsif public.enqueue_closure_alert(p_id, p_close_patch, p_close_message) is distinct from true then
    raise exception 'Paired closure enqueue did not succeed';
  end if;
  return true;
end;
$function$;

revoke all on function public.enqueue_signal_notification(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.enqueue_entry_notification(bigint, bigint, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.enqueue_signal_notification(jsonb, text, text) to service_role;
grant execute on function public.enqueue_entry_notification(bigint, bigint, text, jsonb, text) to service_role;

commit;
