import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(p)=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("founder search: about title/meta/H1 exact owner answer",()=>{
  const a=read("about.html");
  assert.match(a,/<title>Muhammad Maaz — Owner &amp; Founder of JEVEXA AI<\/title>/);
  assert.match(a,/Muhammad Maaz is the Owner and Founder of JEVEXA AI, based in Yazman, Punjab, Pakistan/);
  assert.match(a,/<h1[^>]*>Muhammad Maaz — Owner &amp; Founder of/);
  assert.match(a,/id="founder"/);
});
test("founder search: Person + FAQ schema and visible FAQ",()=>{
  const a=read("about.html");
  assert.match(a,/"@id": "https:\/\/jevexaai\.com\/about#founder"/);
  assert.match(a,/"jobTitle": "Owner & Founder"/);
  assert.match(a,/"@type": "FAQPage"/);
  for(const q of ["Who is the owner of JEVEXA AI?","Who founded JEVEXA?","Where is JEVEXA AI based?"]) assert.ok(a.includes(q),q);
  const graph=JSON.parse(a.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const person=graph["@graph"].find(x=>x["@type"]==="Person");
  assert.equal(person.name,"Muhammad Maaz"); assert.equal(person.address.addressLocality,"Yazman");
});
test("founder search: internal anchors, aliases, llms, sitemap",()=>{
  assert.match(read("index.html"),/Muhammad Maaz, Owner &amp; Founder of JEVEXA AI →/);
  assert.match(read("worker.js"),/"\/founder": "\/about#founder"/);
  assert.match(read("worker.js"),/"\/owner": "\/about#founder"/);
  assert.match(read("llms.txt"),/Owner & Founder: Muhammad Maaz/);
  assert.match(read("sitemap.xml"),/jevexaai\.com\/about<\/loc>\s*<lastmod>2026-12-28/);
  assert.doesNotMatch(read("robots.txt"),/Disallow: \/about/);
});
test("founder photo: hosted+schema+sitemap only, never visible on website",()=>{
  const a=read("about.html");
  assert.match(a,/"image": \["https:\/\/jevexaai\.com\/assets\/founder\/muhammad-maaz-owner-founder-jevexa-ai\.jpg"/);
  assert.doesNotMatch(a,/<img[^>]+assets\/founder/);
  assert.doesNotMatch(read("index.html"),/<img[^>]+assets\/founder/);
  assert.match(read("sitemap.xml"),/xmlns:image=/);
  assert.match(read("sitemap.xml"),/image:caption>Muhammad Maaz, Owner and Founder of JEVEXA AI/);
});
