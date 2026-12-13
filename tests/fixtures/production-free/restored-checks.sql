-- Only inside the isolated restore runner's rollback transaction.
do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  r uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  initial integer;
begin
  if current_setting('jevexa.local_rehearsal', true) is distinct from 'on'
     or inet_server_addr() is distinct from '127.0.0.1'::inet then
    raise exception 'isolated runner required';
  end if;
  insert into auth.users(id,email) values (a,a||'@example.invalid'),(b,b||'@example.invalid');
  select balance into strict initial from public.user_credits where user_id=a;
  if initial<>100 then raise exception 'welcome balance'; end if;
  insert into public.chat_sessions(user_id,id,title) values(a,r::text,'first'),(b,r::text,'other');
  insert into public.crm_leads(id,user_id,name) values(a,a,'A'),(b,b,'B');
  insert into public.outreach_sequences(id,user_id,lead_id) values(a,a,a);
  begin
    insert into public.crm_activities(user_id,lead_id,description) values(a,b,'cross-owner');
    raise exception 'activity accepted';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.outreach_sequences(user_id,lead_id) values(a,b);
    raise exception 'sequence accepted';
  exception when foreign_key_violation then null; end;
  set local role service_role;
  perform public.jevexa_credit_reserve(a,r,'ai_chat',1000);
  perform public.jevexa_credit_settle(a,r,1000);
  perform public.jevexa_credit_reserve(a,s,'ai_chat',1000);
  perform public.jevexa_credit_settle(a,s,1000,2,'{}');
  perform public.jevexa_credit_settle(a,s,1000,2,'{}');
  if public.jevexa_mark_outreach_sent(b,a,b) then raise exception 'wrong owner'; end if;
  if not public.jevexa_mark_outreach_sent(a,a,a) then raise exception 'outreach'; end if;
  if not public.jevexa_mark_outreach_sent(a,a,a) then raise exception 'outreach replay'; end if;
  if (select count(*) from public.crm_activities where user_id=a)<>1 then raise exception 'duplicate activity'; end if;
  insert into public.team_members(workspace_user_id,name,email) values
    (a,'1','one@example.invalid'),(a,'2','two@example.invalid');
  begin
    insert into public.team_members(workspace_user_id,name,email) values(a,'3','three@example.invalid');
    raise exception 'seat cap not enforced';
  exception when raise_exception then if sqlerrm<>'workspace_seat_limit' then raise; end if; end;
  insert into public.user_memories(user_id,content) values(a,'A'),(b,'B');
  reset role;
  perform set_config('request.jwt.claim.sub',a::text,true);
  set local role authenticated;
  if (select count(*) from public.user_memories)<>1 or (select count(*) from public.chat_sessions)<>1
     or (select count(*) from public.team_members)<>2 then raise exception 'owner isolation'; end if;
  insert into public.chat_sessions(user_id,id,title) values(a,r::text,'updated')
    on conflict(user_id,id) do update set title=excluded.title;
  reset role;
  if (select title from public.chat_sessions where user_id=b and id=r::text) is distinct from 'other'
     then raise exception 'chat overwrite'; end if;
  if (select balance from public.user_credits where user_id=a) is distinct from initial-4
     or (select count(*) from public.credit_transactions where user_id=a and request_id in (r,s))<>2
     or (select count(*) from public.credit_reservations where user_id=a and status='settled')<>2
     then raise exception 'settlement mismatch'; end if;
end $test$;
