-- Isolated PostgreSQL only, after complete_credit_and_saas_schema.sql, polar_billing.sql, fractional_credits.sql and boost_credits.sql.
begin;
do $$
declare
  uid uuid;
  sid uuid;
  attempt uuid;
  cid uuid;
  data jsonb;
  paid jsonb;
  origin timestamptz;
  expiry timestamptz;
  yearly boolean;
  n integer;
  plan record;
  grant_count integer;
begin
  assert not has_function_privilege('authenticated','public.jevexa_polar(jsonb)','execute');
  assert not has_function_privilege('anon','public.jevexa_polar(jsonb)','execute');
  assert has_function_privilege('service_role','public.jevexa_polar(jsonb)','execute');
  for plan in select * from (values ('lite','starter',1000,500),('pro','pro',3500,1500),
      ('max','business',7500,2900),('ultra','ultra',15000,4900)) as x(slug,tier,credits,cents) loop
    foreach yearly in array array[true,false] loop
      uid:=gen_random_uuid(); sid:=gen_random_uuid(); attempt:=gen_random_uuid(); cid:=gen_random_uuid();
      origin:=now()-interval '1 hour';
      expiry:=origin + case when yearly then interval '1 year' else interval '1 month' end;
      insert into auth.users(id) values(uid);
      insert into public.profiles(id) values(uid);
      data:=jsonb_build_object('user_id',uid,'attempt',attempt,'plan_id',plan.slug,
        'monthly_credits',plan.credits,'cents',plan.cents*(case when yearly then 9.6 else 1 end)::numeric,
        'product_id',gen_random_uuid(),'billing_interval',case when yearly then 'annual' else 'monthly' end);
      data:=data||jsonb_build_object('cents',(data->>'cents')::numeric::integer);
      assert public.jevexa_polar(data||'{"kind":"prepare"}')='{"ok":true}'::jsonb;
      data:=data||jsonb_build_object('checkout_id',cid);
      assert public.jevexa_polar(data||'{"kind":"link"}')='{"ok":true}'::jsonb;
      data:=data||jsonb_build_object('occurred',now(),'status','active','subscription_id',sid);
      perform public.jevexa_polar(data||'{"kind":"subscription.created"}'||jsonb_build_object('event_id',gen_random_uuid()));
      perform public.jevexa_polar(data||'{"kind":"checkout.updated"}'||jsonb_build_object('event_id',gen_random_uuid()));
      assert (select balance=100 from public.user_credits where user_id=uid);
      paid:=data||jsonb_build_object('kind','order.paid','event_id',gen_random_uuid(),'order_id',gen_random_uuid(),
        'start',origin,'end',expiry,'interval',case when yearly then 'year' else 'month' end);
      assert public.jevexa_polar(paid||'{"cents":1}')='{"ok":false}'::jsonb;
      assert public.jevexa_polar(paid)='{"ok":true}'::jsonb;
      assert public.jevexa_polar(paid)->>'duplicate'='true';
      assert public.jevexa_polar(paid||jsonb_build_object('event_id',gen_random_uuid()))->>'duplicate'='true';
      assert (select balance=100+plan.credits and monthly_allowance=plan.credits and w.plan=plan.tier
        from public.user_credits w where user_id=uid);
      assert public.jevexa_polar(data||'{"kind":"status"}')->>'active'='true';
      assert public.jevexa_polar(data||jsonb_build_object('kind','status','user_id',gen_random_uuid()))='{"ok":false}'::jsonb;
      perform public.jevexa_polar(data||jsonb_build_object('kind','subscription.canceled','event_id',gen_random_uuid()));
      perform public.jevexa_polar(data||jsonb_build_object('kind','subscription.updated','event_id',gen_random_uuid(),'occurred',now()-interval '1 day'));
      assert (select cancel_at_end from public.polar_subscriptions where subscription_id=sid);
      update public.user_credits set balance=balance-250.35 where user_id=uid;
      insert into public.credit_transactions(user_id,amount,type) values(uid,-250.35,'usage');
      perform public.jevexa_polar_cycle(sid,origin+interval '1 day');
      assert (select balance=100+plan.credits-250.35 from public.user_credits where user_id=uid);
      if yearly then
        for n in 1..11 loop
          perform public.jevexa_polar_cycle(sid, origin+make_interval(months=>n));
          perform public.jevexa_polar_cycle(sid, origin+make_interval(months=>n));
          assert (select balance=100+plan.credits from public.user_credits where user_id=uid);
        end loop;
      end if;
      select count(*) into grant_count from public.credit_transactions where user_id=uid and type='purchase';
      assert grant_count=(case when yearly then 12 else 1 end);
      perform public.jevexa_polar_cycle(sid,expiry);
      assert (select w.plan='free' and balance=100 from public.user_credits w where user_id=uid);
      assert (select p.plan='free' from public.profiles p where id=uid);
    end loop;
  end loop;
  -- Legacy Lite checkout snapshots must use the new allocation on renewal.
  -- Exercise the anchor across a short month, then a leap year and revocation.
  uid:=gen_random_uuid(); sid:=gen_random_uuid(); attempt:=gen_random_uuid();
  insert into auth.users(id) values(uid);
  data:=jsonb_build_object('user_id',uid,'attempt',attempt,'plan_id','lite',
    'monthly_credits',999,'cents',4800,'product_id',gen_random_uuid(),'billing_interval','annual');
  perform public.jevexa_polar(data||'{"kind":"prepare"}');
  origin:='2028-01-31 13:00:00+00';
  insert into public.polar_subscriptions(subscription_id,user_id,attempt,paid_start,paid_end)
    values(sid,uid,attempt,origin,origin+interval '1 year');
  perform public.jevexa_polar_cycle(sid,origin);
  assert (select balance=1100 from public.user_credits where user_id=uid);
  assert (select next_reset='2028-02-29 13:00:00+00' from public.polar_subscriptions where subscription_id=sid);
  perform public.jevexa_polar_cycle(sid,'2028-02-29 13:00:00+00');
  assert (select next_reset='2028-03-31 13:00:00+00' from public.polar_subscriptions where subscription_id=sid);
  perform public.jevexa_polar_cycle(sid,'2028-06-30 13:00:00+00');
  assert (select count(*)=3 from public.credit_transactions where user_id=uid and type='purchase');
  -- A monthly renewal, a replay with a new event ID, and a late active update.
  uid:=gen_random_uuid(); sid:=gen_random_uuid(); attempt:=gen_random_uuid();
  insert into auth.users(id) values(uid);
  data:=jsonb_build_object('user_id',uid,'attempt',attempt,'plan_id','lite',
    'monthly_credits',1000,'cents',500,'product_id',gen_random_uuid(),'billing_interval','monthly');
  perform public.jevexa_polar(data||'{"kind":"prepare"}');
  data:=data||jsonb_build_object('occurred',now(),'status','active','subscription_id',sid);
  insert into public.polar_subscriptions(subscription_id,user_id,attempt,paid_start,paid_end)
    values(sid,uid,attempt,now()-interval '1 month',now());
  perform public.jevexa_polar_cycle(sid,now()-interval '1 day');
  update public.user_credits set balance=balance-900 where user_id=uid;
  insert into public.credit_transactions(user_id,amount,type) values(uid,-900,'usage');
  paid:=data||jsonb_build_object('kind','order.paid','event_id',gen_random_uuid(),'order_id',gen_random_uuid(),
    'start',now(),'end',now()+interval '1 month','interval','month');
  assert public.jevexa_polar(paid)='{"ok":true}'::jsonb;
  assert (select balance=1100 from public.user_credits where user_id=uid);
  assert public.jevexa_polar(paid||jsonb_build_object('event_id',gen_random_uuid()))->>'duplicate'='true';
  perform public.jevexa_polar(data||jsonb_build_object('kind','subscription.revoked','event_id',gen_random_uuid()));
  perform public.jevexa_polar(data||jsonb_build_object('kind','subscription.updated','event_id',gen_random_uuid()));
  assert (select balance=100 and w.plan='free' from public.user_credits w where user_id=uid);
  assert (select count(*)=2 from public.credit_transactions where user_id=uid and type='purchase');
end $$;
rollback;
