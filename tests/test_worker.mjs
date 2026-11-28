import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.mjs";

const originalFetch = globalThis.fetch;
const origin = { headers: { Origin: "https://riobase.github.io" } };
const google = (items) => '<html><body>' + items.map(x =>
  '<a href="' + x.url + '"><h3>' + x.title + '</h3></a>'
).join("") + '</body></html>';
const bing = (items) => '<html><body>' + items.map(x =>
  '<li class="b_algo"><h2><a href="' + x.url + '">' + x.title + '</a></h2><p>' + (x.snippet || '') + '</p></li>'
).join("") + '</body></html>';

test("status identifies HTML search providers and CORS", async () => {
  const r = await worker.fetch(new Request("https://worker.example/api/status", origin));
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://riobase.github.io");
  assert.equal(b.search_configured, true);
  assert.equal(b.search_provider, "Google and Bing public web search");
});

test("Google results return canonical Facebook group destinations", async () => {
  globalThis.fetch = async () => new Response(google([
    { title: "Education Hub", url: "https://www.facebook.com/groups/education-hub" },
    { title: "Education page", url: "https://www.facebook.com/education-page" },
    { title: "Unrelated", url: "https://example.com/education" }
  ]), { status: 200 });
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].title, "Education Hub");
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});

test("Bing HTML is used when Google is challenged", async () => {
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    if (new URL(url).hostname === "www.google.com") return new Response("unusual traffic captcha", { status: 200 });
    return new Response(bing([{ title: "Creator", url: "https://www.tiktok.com/@creator", snippet: "Learning videos." }]), { status: 200 });
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(calls, 2);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@creator");
  } finally { globalThis.fetch = originalFetch; }
});

test("search sends the topic and optional location to the provider", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = new URL(url);
    return new Response(google([{ title: "Creator", url: "https://www.instagram.com/learn/" }]), { status: 200 });
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&location=Beirut%2C%20Lebanon&platform=instagram&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.match(captured.searchParams.get("q"), /education.*Beirut, Lebanon/);
    assert.equal(b.returned, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("provider errors are surfaced instead of false zero results", async () => {
  globalThis.fetch = async () => new Response("blocked", { status: 503 });
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 502);
    assert.match(b.detail, /HTTP 503/);
  } finally { globalThis.fetch = originalFetch; }
});

test("rejects other website origins", async () => {
  const r = await worker.fetch(new Request("https://worker.example/api/status", { headers: { Origin: "https://evil.example" } }));
  assert.equal(r.status, 403);
});

test("validates query and result limit", async () => {
  const empty = await worker.fetch(new Request("https://worker.example/api/discover?q=%20"));
  assert.equal(empty.status, 400);
  const many = await worker.fetch(new Request("https://worker.example/api/discover?q=education&limit=301"));
  assert.equal(many.status, 400);
});
