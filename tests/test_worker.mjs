import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.mjs";

const originalFetch = globalThis.fetch;
const origin = { headers: { Origin: "https://riobase.github.io" } };
const rss = (items) => '<?xml version="1.0"?><rss version="2.0"><channel>' +
  items.map((x) => '<item><title><![CDATA[' + x.title + ']]></title><link>' + x.url +
  '</link><description><![CDATA[' + (x.snippet || '') + ']]></description></item>').join("") +
  '</channel></rss>';

test("status reports Bing public RSS and CORS", async () => {
  const r = await worker.fetch(new Request("https://worker.example/api/status", origin));
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://riobase.github.io");
  assert.equal(b.search_configured, true);
  assert.equal(b.search_provider, "Bing public RSS search");
});

test("Facebook group discovery parses RSS and filters unrelated destinations", async () => {
  globalThis.fetch = async () => new Response(rss([
    {title:"Education Hub",url:"https://www.facebook.com/groups/education-hub",snippet:"A public education group."},
    {title:"Education page",url:"https://www.facebook.com/education-page"},
    {title:"Unrelated",url:"https://example.com/groups/education"}
  ]), {status:200});
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(b.returned,1);
    assert.equal(b.results[0].title,"Education Hub");
    assert.equal(b.results[0].url,"https://www.facebook.com/groups/education-hub/");
    assert.equal(b.results[0].snippet,"A public education group.");
  } finally { globalThis.fetch = originalFetch; }
});

test("TikTok profile discovery includes location and sends RSS parameters", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url);
    return new Response(rss([{title:"Learn with me",url:"https://www.tiktok.com/@learnwithme",snippet:"Learning videos."}]), {status:200});
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&location=Beirut%2C%20Lebanon&platform=tiktok&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.match(captured.searchParams.get("q"),/Beirut, Lebanon/);
    assert.equal(captured.searchParams.get("format"),"rss");
    assert.equal(captured.searchParams.get("mkt"),"en-US");
    assert.equal(captured.searchParams.get("setlang"),"en-US");
    assert.equal(b.returned,1);
    assert.equal(b.results[0].url,"https://www.tiktok.com/@learnwithme");
  } finally { globalThis.fetch = originalFetch; }
});

test("location-specific empty RSS retries without location", async () => {
  let calls=0;
  globalThis.fetch = async (url) => {
    calls++;
    const q=new URL(url).searchParams.get("q");
    return new Response(rss(q.includes("Beirut") ? [] : [{title:"Creator",url:"https://www.tiktok.com/@creator"}]),{status:200});
  };
  try {
    const r=await worker.fetch(new Request("https://worker.example/api/discover?q=education&location=Beirut&platform=tiktok&type=profile&limit=10",origin));
    const b=await r.json();
    assert.equal(r.status,200);
    assert.equal(calls,2);
    assert.equal(b.location_relaxed,true);
    assert.equal(b.returned,1);
  } finally { globalThis.fetch=originalFetch; }
});

test("live provider probe reports Bing RSS results and locale", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url);
    return new Response(rss([{title:"OpenAI",url:"https://openai.com/",snippet:"AI research."}]), {status:200});
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/status?probe=1", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(b.provider_probe.ok,true);
    assert.equal(b.provider_probe.raw_result_count,1);
    assert.equal(captured.searchParams.get("q"),"OpenAI");
    assert.equal(captured.searchParams.get("mkt"),"en-US");
    assert.equal(captured.searchParams.get("setlang"),"en-US");
  } finally { globalThis.fetch = originalFetch; }
});

test("provider diagnostics report raw results and platform-filtered matches", async () => {
  globalThis.fetch = async () => new Response(rss([
    {title:"Education group",url:"https://www.facebook.com/groups/education-hub",snippet:"Public group."},
    {title:"Education article",url:"https://example.com/education",snippet:"General article."}
  ]), {status:200});
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/status?probe=1&q=education&platform=facebook&type=group", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(b.provider_probe.raw_result_count,2);
    assert.equal(b.provider_probe.accepted_result_count,1);
    assert.equal(b.provider_probe.accepted_samples[0].accepted_url,"https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});

test("diagnostic probe uses the exact raw query supplied by the investigation", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url);
    return new Response(rss([
      {title:"Education group",url:"https://www.facebook.com/groups/education-hub",snippet:"Public group."}
    ]), {status:200});
  };
  try {
    const rawQuery = "site:facebook.com/groups education";
    const r = await worker.fetch(new Request(
      "https://worker.example/api/status?" + new URLSearchParams({
        probe:"1", q:"education", platform:"facebook", type:"group", raw_query:rawQuery
      }), origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(captured.searchParams.get("q"),rawQuery);
    assert.equal(b.provider_probe.raw_query,rawQuery);
    assert.equal(b.provider_probe.raw_result_count,1);
    assert.equal(b.provider_probe.accepted_result_count,1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Bing wrapped destination URLs are unwrapped before platform filtering", async () => {
  const target = "https://www.facebook.com/groups/education-community";
  const encoded = "a1" + Buffer.from(target).toString("base64url");
  const wrapped = "https://www.bing.com/ck/a?u=" + encodeURIComponent(encoded);
  globalThis.fetch = async () => new Response(rss([
    {title:"Education Community",url:wrapped,snippet:"A public group."}
  ]), {status:200});
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(b.returned,1);
    assert.equal(b.results[0].url,"https://www.facebook.com/groups/education-community/");
  } finally { globalThis.fetch = originalFetch; }
});

test("Bing repeated RSS pages stop without wasting all requested pages", async () => {
  let calls = 0;
  const repeated = rss(Array.from({length:10},(_,i)=>({
    title:"Unrelated result "+i,url:"https://example.com/page/"+i,snippet:"Not a social destination."
  })));
  globalThis.fetch = async () => { calls++; return new Response(repeated,{status:200}); };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(b.returned,0);
    assert.equal(calls,4);
  } finally { globalThis.fetch = originalFetch; }
});

test("Bing pagination continues when a later page contains a matching destination", async () => {
  let calls = 0;
  const firstPage = rss(Array.from({length:10},(_,i)=>({
    title:"Unrelated result "+i,url:"https://example.com/page/"+i,snippet:"Not a social destination."
  })));
  const secondPage = rss([{title:"Education group",url:"https://www.facebook.com/groups/education-community",snippet:"Public group."}]);
  globalThis.fetch = async (url) => {
    calls++;
    return new Response(new URL(url).searchParams.get("first")==="1" ? firstPage : secondPage,{status:200});
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status,200);
    assert.equal(b.returned,1);
    assert.equal(b.results[0].url,"https://www.facebook.com/groups/education-community/");
    assert.equal(calls,2);
  } finally { globalThis.fetch = originalFetch; }
});

test("provider errors are reported instead of false zero results", async () => {
  globalThis.fetch=async()=>new Response("blocked",{status:503});
  try {
    const r=await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10",origin));
    const b=await r.json();
    assert.equal(r.status,502);
    assert.match(b.detail,/HTTP 503/);
  } finally { globalThis.fetch=originalFetch; }
});

test("rejects other website origins", async () => {
  const r=await worker.fetch(new Request("https://worker.example/api/status",{headers:{Origin:"https://evil.example"}}));
  assert.equal(r.status,403);
});

test("validates query and result limit", async () => {
  const empty=await worker.fetch(new Request("https://worker.example/api/discover?q=%20"));
  assert.equal(empty.status,400);
  const many=await worker.fetch(new Request("https://worker.example/api/discover?q=education&limit=301"));
  assert.equal(many.status,400);
});
