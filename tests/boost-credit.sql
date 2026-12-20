-- Isolated PostgreSQL only, after boost_credits.sql. All fixtures roll back.
begin;
do $$
declare
  uid uuid := gen_random_uuid();
  sid uuid := gen_random_uuid();
  aid uuid := gen_random_uuid();
  first_hold uuid := gen_random_uuid();
  second_hold uuid := gen_random_uuid();
  origin timestamptz := now()-interval '1 day';
  payload jsonb := jsonb_build_object('user_id',uid,'attempt',gen_random_uuid(),
    'pack','mini','product_id',gen_random_uuid(),'cents',500,'credits',750);
begin
  assert not has_function_privilege('authenticated','public.jevexa_boost(jsonb)','execute');
  assert not has_function_privilege('anon','public.jevexa_boost(jsonb)','execute');
  assert has_function_privilege('service_role','public.jevexa_boost(jsonb)','execute');
  insert into auth.users(id) values(uid);
  assert public.jevexa_boost(payload||'{"kind":"prepare"}')='{"ok":true}'::jsonb;
  payload:=payload||jsonb_build_object('checkout_id',gen_random_uuid());
  assert public.jevexa_boost(payload||'{"kind":"link"}')='{"ok":true}'::jsonb;
  payload:=payload||jsonb_build_object('kind','order.paid','order_id',gen_random_uuid(),'event_id',gen_random_uuid());
  assert public.jevexa_boost(payload||'{"cents":1}')='{"ok":false}'::jsonb;
  assert public.jevexa_boost(payload||jsonb_build_object('product_id',gen_random_uuid()))='{"ok":false}'::jsonb;
  assert (select balance=100 and monthly_allowance=0 and monthly_credits=100 and topup_credits=0 from user_credits where user_id=uid);
  assert public.jevexa_boost(payload||'{"credits":999999}')='{"ok":true}'::jsonb;
  assert public.jevexa_boost(payload)->>'duplicate'='true';
  assert public.jevexa_boost(payload||jsonb_build_object('event_id',gen_random_uuid()))->>'duplicate'='true';
  assert public.jevexa_boost(payload||jsonb_build_object('order_id',gen_random_uuid()))='{"ok":false}'::jsonb;
  assert (select count(*)=1 from credit_transactions where user_id=uid and type='purchase');
  assert (select balance=850 and plan='free' and monthly_credits=100 and topup_credits=750 from user_credits where user_id=uid);
  perform jevexa_credit_reserve(uid,first_hold,'ai_chat',10);
  perform jevexa_credit_settle(uid,first_hold,10,0,'{"charged_credits":99.95}');
  assert (select monthly_credits=0.05 and topup_credits=750 from user_credits where user_id=uid);
  first_hold:=gen_random_uuid();
  perform jevexa_credit_reserve(uid,first_hold,'ai_chat',10);
  perform jevexa_credit_reserve(uid,second_hold,'ai_chat',10);
  perform jevexa_credit_settle(uid,second_hold,10,0,'{"charged_credits":1.25}');
  perform jevexa_credit_release(uid,first_hold);
  assert (select charged_credits=0 from credit_reservations where request_id=first_hold);
  assert (select balance=748.80 and monthly_credits=0 and topup_credits=748.80 from user_credits where user_id=uid);
  first_hold:=gen_random_uuid();
  perform jevexa_credit_reserve(uid,first_hold,'ai_chat',10);
  assert jevexa_credit_settle(uid,first_hold,10,0,'{"charged_credits":748.81}')->>'error'='insufficient_credits';
  assert (select balance=748.80 and topup_credits=748.80 from user_credits where user_id=uid);

  perform jevexa_polar(jsonb_build_object('kind','prepare','user_id',uid,'attempt',aid,'plan_id','lite',
    'monthly_credits',1000,'cents',4800,'product_id',gen_random_uuid(),'billing_interval','annual'));
  insert into polar_subscriptions(subscription_id,user_id,attempt,paid_start,paid_end)
    values(sid,uid,aid,origin,origin+interval '1 year');
  perform jevexa_polar_cycle(sid,origin);
  -- A second pack while subscribed must not create a new plan or reset the cycle.
  payload:=payload||jsonb_build_object('attempt',gen_random_uuid(),'checkout_id',gen_random_uuid(),
    'order_id',gen_random_uuid(),'event_id',gen_random_uuid(),'pack','power','cents',2500,
    'credits',5500,'product_id',gen_random_uuid());
  assert jevexa_boost(payload||'{"kind":"prepare"}')='{"ok":true}'::jsonb;
  assert jevexa_boost(payload||'{"kind":"link"}')='{"ok":true}'::jsonb;
  assert jevexa_boost(payload)='{"ok":true}'::jsonb;
  assert (select plan='starter' and monthly_allowance=1000 and monthly_credits=1000
    and topup_credits=6248.80 from user_credits where user_id=uid);
  first_hold:=gen_random_uuid();
  perform jevexa_credit_reserve(uid,first_hold,'ai_chat',10);
  perform jevexa_credit_settle(uid,first_hold,10,0,'{"charged_credits":10.50}');
  assert (select monthly_credits=989.50 and topup_credits=6248.80 from user_credits where user_id=uid);
  perform jevexa_polar_cycle(sid,origin+interval '1 month');
  assert (select monthly_credits=1000 and topup_credits=6248.80 and balance=7248.80 from user_credits where user_id=uid);
  perform jevexa_polar_cycle(sid,origin+interval '1 year');
  assert (select plan='free' and monthly_credits=0 and topup_credits=6248.80 from user_credits where user_id=uid);
end $$;
rollback;
