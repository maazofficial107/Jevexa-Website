-- Run only inside a transaction ending in ROLLBACK. No test ledger writes survive.
do $verify$
declare
  uid uuid; rid uuid:=gen_random_uuid(); original numeric; result jsonb;
  test_ip text:=repeat('0',64);
begin
  select user_id,balance into strict uid,original from public.user_credits where balance>=5 limit 1 for update;
  result:=public.jevexa_credit_reserve(uid,rid,'ai_chat',2);
  if (result->>'balance')::numeric is distinct from original-0.1 then raise exception 'Hold failed'; end if;
  result:=public.jevexa_credit_settle(uid,rid,2,0,'{"charged_credits":0.10}');
  if (result->>'balance')::numeric is distinct from original-0.1 then raise exception 'Minimum failed'; end if;
  result:=public.jevexa_credit_settle(uid,rid,2,0,'{"charged_credits":0.10}');
  if (result->>'duplicate')::boolean is not true then raise exception 'Duplicate failed'; end if;
  rid:=gen_random_uuid();
  perform public.jevexa_credit_reserve(uid,rid,'ai_chat_pro',100);
  result:=public.jevexa_credit_settle(uid,rid,100,0,'{"charged_credits":2.25}');
  if (result->>'balance')::numeric is distinct from original-2.35 then raise exception 'Settlement failed'; end if;
  if (select amount from public.credit_transactions where user_id=uid and request_id=rid) is distinct from -2.25 then raise exception 'Ledger failed'; end if;
  rid:=gen_random_uuid();
  perform public.jevexa_credit_reserve(uid,rid,'ai_chat',2);
  result:=public.jevexa_credit_release(uid,rid);
  if (result->>'balance')::numeric is distinct from original-2.35 then raise exception 'Release failed'; end if;
  rid:=gen_random_uuid();
  perform public.jevexa_credit_reserve(uid,rid,'ai_chat',2);
  result:=public.jevexa_credit_settle(uid,rid,100000,0,jsonb_build_object('charged_credits',original));
  if (result->>'error') is distinct from 'insufficient_credits' or
      (select balance from public.user_credits where user_id=uid) is distinct from original-2.35
      then raise exception 'Overspend blocked or release failed'; end if;
  if (select count(*) from public.jevexa_service_pricing where fixed_credits is null
      and enabled and (service_key,credits_per_1000_tokens) in
      (('ai_chat',1),('ai_chat_pro',2.5),('ai_chat_max',8),('ai_chat_ultra',8))) <> 4
      then raise exception 'Rate catalog mismatch'; end if;
  for i in 1..3 loop perform public.jevexa_guest_limit(test_ip,'chat'); end loop;
  if (public.jevexa_guest_limit(test_ip,'chat')->>'denied')::boolean is not true then raise exception 'Guest guard failed'; end if;
  if has_function_privilege('authenticated','public.jevexa_guest_limit(text,text)','execute') or
     has_function_privilege('anon','public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)','execute') then
    raise exception 'RPC access too broad';
  end if;
end;
$verify$;
