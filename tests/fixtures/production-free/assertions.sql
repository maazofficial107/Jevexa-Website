-- Isolated fixture only. Insert before the rehearsal's final ROLLBACK, never on a hosted target.
do $test$
 declare a uuid:='11111111-1111-4111-8111-111111111111'; b uuid:='22222222-2222-4222-8222-222222222222';
 begin
 if (select count(*) from public.chat_sessions where not pinned and created_at is null)<>2 or
    (select count(*) from public.support_tickets where message='legacy' and subject is null)<>1
 then raise exception 'legacy data';end if;
 insert into crm_leads(id,user_id,name) values(a,a,'A'),(b,b,'B');
 insert into outreach_sequences(id,user_id,lead_id) values(a,a,a);
 begin
 insert into crm_activities(user_id,lead_id,description) values (a,b,'bad');
 raise exception 'activity mismatch accepted'; exception when foreign_key_violation then null; end;
 begin
 insert into outreach_sequences(user_id,lead_id) values (a,b);
 raise exception 'outreach mismatch accepted'; exception when foreign_key_violation then null; end;
 set local role service_role;
 perform jevexa_credit_settle(a,a,1);
 perform jevexa_credit_settle(a,b,1,0,'{}');
 if jevexa_mark_outreach_sent(b,a,b) then raise exception 'invalid owner'; end if;
 if not jevexa_mark_outreach_sent(a,a,a) then raise exception 'ack first'; end if;
 if not jevexa_mark_outreach_sent(a,a,a) then raise exception 'ack replay'; end if;
 if (select count(*) from crm_activities)<>1 then raise exception 'ack';end if;
 insert into team_members(workspace_user_id,name,email) values (a,'1','1@example.invalid'),(a,'2','2@example.invalid');
 begin
 insert into team_members(workspace_user_id,name,email) values (a,'3','3@example.invalid');
 raise exception 'too many seats'; exception when raise_exception then if sqlerrm<>'workspace_seat_limit' then raise;end if;end;
 insert into user_memories(user_id,content) values (a,'A'),(b,'B');
 reset role;
 perform set_config('request.jwt.claim.sub',a::text,true);
 set local role authenticated;
 if (select count(*) from user_memories)<>1 or (select count(*) from chat_sessions)<>1
 or (select count(*) from team_members)<>2 then raise exception 'RLS';end if;
 insert into chat_sessions(user_id,id,title) values(a,'shared','updated') on conflict(user_id,id) do update set title=excluded.title;
 reset role;
 if (select title from chat_sessions where user_id=b)<>'b@example.invalid' then raise exception 'isolation';end if;
 end $test$;
