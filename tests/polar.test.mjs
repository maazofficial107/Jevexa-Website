import vm from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { matchProducts } from "../polar.mjs";
import { PLANS_TRUTH } from "../studio-truth.mjs";

const user = {id:randomUUID(), email:"buyer@example.test"};
const secret = randomBytes(32);
const env = {
  SUPABASE_URL:"https://byopcuspgnhwsrmsxqvm.supabase.co", SUPABASE_ANON_KEY:"sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY:"sb_secret_"+randomUUID(), JEVEXA_ENVIRONMENT:"production",
  POLAR_ENABLED:"true", POLAR_ACCESS_TOKEN:randomUUID(),
  POLAR_WEBHOOK_SECRET:"whsec_" + secret.toString("base64")
};
const offers = [
  ["lite",500,4800,1000], ["pro",1500,14400,3500],
  ["max",2900,27800,7500], ["ultra",4900,47000,15000]
].flatMap(([plan,m,y,credits])=>["monthly","annual"].map((cycle,i)=>({
  plan, cycle, credits, cents:i?y:m, product:{id:randomUUID(), name:"Jevexa " + plan + " " + cycle,
    recurring_interval:i?"year":"month", recurring_interval_count:1, is_archived:false, is_recurring:true,
    prices:[{amount_type:"fixed", price_currency:"usd", price_amount:i?y:m}]}
})));
const products = offers.map(o=>o.product);
env.POLAR_PRODUCTS = Object.fromEntries(offers.map(o=>[o.plan+"_"+o.cycle,o.product.id]));
const post = (path, body, headers={}, config=env) => worker.fetch(new Request("https://jevexaai.com/api/" + path, {
  method:"POST", body: typeof body==="string"?body:JSON.stringify(body),
  headers:{"Content-Type":"application/json",...headers}
}),config);

test("All eight offers match pricing HTML, shared checkout catalog and authenticated Polar payload", async t=>{
  const pricing = readFileSync("pricing.html","utf8");
  const checkout = readFileSync("checkout.js","utf8"); // externalised r53
  assert.match(checkout,/JEVEXA_TRUTH\?\.plans/);
  let order;
  t.mock.method(globalThis, "fetch", async (url, options)=>{
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if(url.endsWith("/auth/v1/user")) return Response.json(user);
    if(url.includes("/rpc/jevexa_polar")) return Response.json({ok:true});
    assert.equal(options.headers["Polar-Version"],"2026-10");
    assert.ok(options.headers.Authorization === "Bearer " + env.POLAR_ACCESS_TOKEN);
    if(url.includes("/products/")) return Response.json({items:products});
    assert.equal(url,"https://api.polar.sh/v1/checkouts/");
    order=JSON.parse(options.body);
    const id=order.products[0];
    return Response.json({id:randomUUID(),url:"https://polar.sh/checkout/fixture",currency:"usd",
      amount:products.find(p=>p.id===id).prices[0].price_amount,product_id:id});
  });
  for(const {plan, cycle, credits, cents, product} of offers) {
    const info = PLANS_TRUTH[plan];
    const amount=credits*(cycle==="annual"?12:1);
    assert.equal(Math.round(info[cycle+"Price"]*100),cents);
    assert.equal(info[cycle+"Credits"],amount);
    const card = pricing.split('data-plan-card="'+plan+'"')[1].split('data-plan-card=')[0];
    assert.ok(card.includes(info.monthlyCredits.toLocaleString("en-US")+" credits/mo")); // credits granted/reset monthly, incl. annual
    assert.ok(card.includes("$"+(cents/100)));
    const response=await post("billing/checkout",{plan,cycle,credits:1,user_id:randomUUID(),email:"fake@example.test"},
      {Authorization:"Bearer fixture"});
    assert.equal(response.status,200);
    assert.equal((await response.json()).provider,"polar");
    assert.deepEqual(order.products,[product.id]);
    assert.equal(order.external_customer_id,user.id);
    assert.equal(order.customer_email,user.email);
    assert.deepEqual(order.metadata,{user_id:user.id,plan_id:plan,billing_interval:cycle,
      monthly_credits:credits,credits:amount,jevexa_attempt:order.metadata.jevexa_attempt});
    for(const [link,state] of [[order.success_url,"success"],[order.return_url,"cancelled"]]){
      assert.equal(new URL(link).origin,"https://jevexaai.com");
      assert.equal(new URL(link).searchParams.get("payment"),state);
    }
  }
});

test("Polar refuses missing auth, kill switch, staging, absent keys, unsupported plans and price drift",async t=>{
  t.mock.method(globalThis,"fetch",async url=>{
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if(url.endsWith("/auth/v1/user"))return Response.json(user);
    return Response.json({items:products.slice(1)});
  });
  const headers={Authorization:"Bearer fixture"};
  const body={plan:"lite",cycle:"monthly"};
  assert.equal((await post("billing/checkout",body)).status,401);
  for(const changes of [{POLAR_PRODUCTS:{}},{POLAR_ACCESS_TOKEN:""},{POLAR_WEBHOOK_SECRET:""},{JEVEXA_PAYMENTS_ACTIVE:"false"},{JEVEXA_ENVIRONMENT:"staging"}])
    assert.equal((await post("billing/checkout",body,headers,{...env,...changes})).status,503);
  for(const changes of [{plan:"__proto__"},{cycle:"weekly"}])
    assert.equal((await post("billing/checkout",{...body,...changes},headers)).status,400);
  // r136: catalog is cached 60s keyed by env identity; a fresh env
  // object forces a refetch so the sliced catalog (lite missing) is
  // what checkout validates against, not the previous test's cache.
  assert.equal((await post("billing/checkout",body,headers,{...env})).status,503);
  const drift=structuredClone(products);
  drift[0].prices[0].price_amount++;
  drift[1].prices[0].price_currency="eur";
  drift[2].recurring_interval_count=2;
  drift[3].is_archived=true;
  drift.push({...products[4],id:randomUUID()});
  assert.equal(Object.keys(matchProducts(drift, env.POLAR_PRODUCTS)).length,4);
  const cfg=await (await worker.fetch(new Request("https://jevexaai.com/config.js"),env)).text();
  assert.match(cfg,/"polar":true/);
  for(const key of ["POLAR_ACCESS_TOKEN","POLAR_WEBHOOK_SECRET","SUPABASE_SERVICE_ROLE_KEY"])assert.ok(!cfg.includes(env[key]));
});

const sub={id:randomUUID(),product_id:products[0].id,checkout_id:randomUUID(),customer:{external_id:user.id},
  status:"active",amount:500,currency:"usd",recurring_interval:"month",recurring_interval_count:1,
  current_period_start:"2026-01-31T00:00:00Z", current_period_end:"2026-02-28T00:00:00Z",
  metadata:{user_id:user.id,jevexa_attempt:randomUUID()}};
const order={id:randomUUID(),subscription:sub,subscription_id:sub.id,product_id:sub.product_id,paid:true,
  billing_reason:"subscription_create",subtotal_amount:500,currency:"usd"};
function sign(raw,id=randomUUID(),offset=0,key=secret) {
  const ts=String(Math.floor(Date.now()/1000)+offset);
  const mac=createHmac("sha256",key).update(id+"."+ts+"."+raw).digest("base64");
  return {"webhook-id":id,"webhook-timestamp":ts,"webhook-signature":"v1,"+mac};
}
const rawEvent=(type,data)=>JSON.stringify({api_version:"2026-10",timestamp:new Date().toISOString(),type,data},null,2);

test("Raw-byte verification, replay window, lifecycle normalization and retry-safe delivery identifiers",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    assert.ok(url.endsWith("/rpc/jevexa_polar"));
    const {p}=JSON.parse(init.body);
    calls.push(p);
    return Response.json({ok:true});
  });
  const raw=rawEvent("order.paid",order);
  const headers=sign(raw);
  for(const bad of [{},sign(raw,randomUUID(),-310),sign(raw,randomUUID(),310),sign(raw.trim()+" "),sign(raw,randomUUID(),0,randomBytes(32))])
    assert.equal((await post("webhooks/polar",raw,bad)).status,403);
  assert.equal(calls.length,0);
  for(const h of [headers,headers,sign(raw)])
    assert.equal((await post("webhooks/polar",raw,h,{...env,JEVEXA_PAYMENTS_ACTIVE:"false"})).status,200);
  assert.equal(new Set(calls.map(c=>c.event_id)).size,2);
  assert.equal(new Set(calls.map(c=>c.order_id)).size,1);
  assert.equal(calls[0].start,sub.current_period_start);
  for(const type of ["subscription.created","subscription.updated","subscription.canceled","subscription.revoked","checkout.updated"]) {
    const event=rawEvent(type,sub);
    assert.equal((await post("webhooks/polar",event,sign(event))).status,200);
    assert.equal(calls.at(-1).kind,type);
    assert.equal(calls.at(-1).order_id,undefined);
  }
  const bad=rawEvent("order.paid",{...order,currency:"eur"});
  assert.equal((await post("webhooks/polar",bad,sign(bad))).status,422);
  await worker.scheduled({},env);
  assert.equal(calls.at(-1).kind,"tick");
});

test("Retired domains always redirect to the same secure path and public HTML has no preview warnings", async ()=>{
  for(const prefix of ["","www."]) for(const method of ["GET","HEAD","POST"]){
    const response=await worker.fetch(new Request("https://"+prefix+["jevexa","net"].join(".")+"/pricing.html?x=a%20b",{method}),{});
    assert.equal(response.status,301);
    assert.equal(response.headers.get("Location"),"https://jevexaai.com/pricing.html?x=a%20b");
  }
  for(const file of ["index","checkout","pricing"]){
    const html=readFileSync("dist/"+file+".html","utf8");
    assert.doesNotMatch(html,/Static preview:|checkout paused|hello@jevexa\.net/i);
    for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]);
  }
});

test("guest annual Lite checks out as guest without sign-in; signed-in resume still works", async () => {
  const checkout = readFileSync("checkout.js", "utf8"); // externalised r53
  const script = readFileSync("script.js", "utf8");
  const resume = script.slice(script.indexOf("const checkoutPattern"), script.indexOf("function getCanonicalAuthRedirectUrl"));
  let url = new URL("https://jevexaai.com/checkout?plan=lite&cycle=annual");
  const navigate = next => { url = new URL(next, url); };
  const storage = new Map();
  const sessionStorage = {
    setItem: (k,v) => storage.set(k,v), getItem: k => storage.get(k), removeItem: k => storage.delete(k)
  };
  const calls = [];
  const context = (session) => {
    const nodes = {};
    const getElementById = id => nodes[id] ??= {
      style:{}, setAttribute(){}, addEventListener(name,fn){ this[name] = fn; }
    };
    return {
      window:{
        JEVEXA_TRUTH:{plans:PLANS_TRUTH}, addEventListener(){},
        JEVEXA_SUPABASE_CONFIG:{url:"test",anonKey:"test",paymentsPaused:false,paymentProviders:{polar:true}},
        supabase:{createClient:()=>({auth:{getSession:async()=>({data:{session}})}})}
      },
      initialAuthUrlState:{}, authViewMode:"login", sessionStorage, URLSearchParams, AbortSignal,
      document:{getElementById,querySelectorAll:()=>[],querySelector:()=>null},
      history:{replaceState:(_,__,next)=>navigate(next)},
      location:{search:url.search, assign:navigate, replace:navigate},
      fetch:async (path,options) => {
        calls.push([path,JSON.parse(options.body)]);
        return Response.json({provider:"polar",checkoutUrl:"https://checkout.example.test/"});
      }
    };
  };
  const guest = context(null);
  vm.runInNewContext(checkout,guest);
  // r133 guest checkout: no email yet -> stays on checkout, no call, no
  // forced signup redirect.
  await guest.document.getElementById("checkoutProceedBtn").click();
  assert.equal(url.pathname,"/checkout");
  assert.equal(calls.length,0);
  // With an email, guest checkout goes straight to Polar (no login).
  guest.document.getElementById("guestCheckoutEmail").value = "guest@example.test";
  await guest.document.getElementById("checkoutProceedBtn").click();
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],"/api/billing/guest-checkout");
  assert.equal(calls[0][1].email,"guest@example.test");
  assert.equal(calls[0][1].plan,"lite");
  assert.equal(calls[0][1].cycle,"annual");
  url = new URL("https://jevexaai.com/checkout?plan=lite&cycle=annual");
  calls.length = 0;
  // Signed-in resume path (legacy signup return) still honoured.
  storage.set("jevexa_resume_checkout", "lite:annual");
  const loggedIn = context({access_token:"test"});
  vm.runInNewContext(resume+";resumePolarCheckout();resumePolarCheckout();",loggedIn);
  assert.equal(url.pathname,"/checkout");
  assert.equal(storage.has("jevexa_resume_checkout"),false);
  vm.runInNewContext(checkout,context({access_token:"test"}));
  await new Promise(resolve => setImmediate(resolve));
  // r72: resume no longer auto-clicks to Polar; summary is shown for reconfirmation.
  assert.deepEqual(calls,[]);
  assert.equal(url.pathname,"/checkout");
});

test("Boost checkout validates its own one-time price and never submits a subscription", async t => {
  let product, checkout, claim;
  const headers = {Authorization:"Bearer fixture"};
  t.mock.method(globalThis, "fetch", async (url,init) => {
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (url.endsWith("/auth/v1/user")) return Response.json(user);
    if (url.endsWith("/products/" + product.id)) return Response.json(product);
    const body = JSON.parse(init.body);
    if (url.endsWith("/rpc/jevexa_boost")) {
      if (body.p.kind === "prepare") claim = body.p;
      return Response.json({ok:true});
    }
    assert.equal(url, "https://api.polar.sh/v1/checkouts/");
    checkout = body;
    return Response.json({id:randomUUID(),url:"https://polar.sh/checkout/test",
      currency:"usd",amount:product.prices[0].price_amount,product_id:product.id});
  });
  for (const [pack,cents,credits,name] of [["mini",500,750,"Mini Boost"],["standard",1000,2000,"Standard Boost"],["power",2500,5500,"Power Boost"]]) {
    product = {id:randomUUID(), name, is_recurring:false, is_archived:false, prices:[{amount_type:"fixed",price_currency:"usd",price_amount:cents}]};
    const config = {...env,["POLAR_PRODUCT_PACK_"+pack.toUpperCase()]:product.id};
    const buy = overrides => post("billing/checkout",{pack,credits:99999,...overrides},headers,config);
    assert.equal((await (await post("billing/checkout",{pack},headers)).json()).code,"pack_unavailable");
    assert.equal((await buy({plan:"ultra"})).status,400);
    assert.equal((await buy()).status,200);
    assert.equal(claim.credits,credits);
    assert.equal(claim.cents,cents);
    assert.equal(claim.user_id,user.id);
    assert.equal(checkout.metadata.plan_id,undefined);
    assert.equal(checkout.metadata.jevexa_pack,pack);
    assert.equal(new URL(checkout.success_url).searchParams.get("pack"),pack);
    product.is_recurring = true;
    assert.equal((await buy()).status,503);
    product.is_recurring = false;
    product.prices[0].price_amount++;
    assert.equal((await buy()).status,503);
  }
});

test("Verified pack orders keep stable event and order IDs across retries and reject mismatches", async t => {
  const id = randomUUID();
  const config = {...env,POLAR_PRODUCT_PACK_MINI:id};
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    assert.ok(url.endsWith("/rpc/jevexa_boost"));
    calls.push(JSON.parse(init.body).p);
    return Response.json({ok:true});
  });
  const data = {id:randomUUID(),checkout_id:randomUUID(),product_id:id,customer:{external_id:user.id},
    metadata:{user_id:user.id,jevexa_pack:"mini",credits:999999},currency:"usd",paid:true,subtotal_amount:500};
  const raw = rawEvent("order.paid",data);
  const headers = sign(raw);
  assert.equal((await post("webhooks/polar",raw,{},config)).status,403);
  for (const change of [{paid:false},{currency:"kwd"},{subtotal_amount:1},{subscription_id:randomUUID()},
    {customer:{external_id:randomUUID()}},{product_id:randomUUID()}]) {
    const bad = rawEvent("order.paid",{...data,...change});
    assert.ok((await post("webhooks/polar",bad,sign(bad),config)).status >= 400);
  }
  const updated = rawEvent("checkout.updated",data);
  assert.equal((await post("webhooks/polar",updated,sign(updated),config)).status,202);
  assert.equal(calls.length,0);
  for (const h of [headers,headers,sign(raw)]) assert.equal((await post("webhooks/polar",raw,h,config)).status,200);
  assert.equal(new Set(calls.map(p=>p.order_id)).size,1);
  assert.equal(new Set(calls.map(p=>p.event_id)).size,2);
  assert.equal(calls[0].credits,undefined);
  assert.equal(calls[0].pack,"mini");
});

test("Boost balances cannot elevate a Free or Lite wallet before reservation", async t => {
  let plan;
  const unexpected = [];
  t.mock.method(globalThis,"fetch",async url=>{
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (url.endsWith("/auth/v1/user")) return Response.json(user);
    if (url.includes("/user_credits?")) return Response.json([{plan,balance:5500,monthly_credits:0,topup_credits:5500}]);
    unexpected.push(url);
    return Response.json([{plan:"ultra"}]);
  });
  for (plan of ["free","starter","lite"]) {
    // Medium is Lite+ (r64): blocked on Free only; High/Extended blocked on all three.
    const features = [{tier:"max"},{tier:"ultra"},{thinkingLevel:"high"},{thinkingLevel:"maximum"},{webSearch:true},
      ...(plan === "free" ? [{thinkingLevel:"medium"}] : [])];
    for (const feature of features) {
      const res = await post("chat",{message:"Hello",tier:"lite",requestId:randomUUID(),...feature},
        {Authorization:"Bearer fixture"},{...env,GEMINI_API_KEY:"fixture"});
      assert.equal(res.status,403,await res.text());
    }
  }
  assert.deepEqual(unexpected,[]);
});
