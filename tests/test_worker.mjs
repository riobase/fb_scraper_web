import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.mjs";

const originalFetch = globalThis.fetch;
const origin = { headers: { Origin: "https://riobase.github.io" } };
const json = (results, extra = {}) => new Response(JSON.stringify({
  results, hasNext: false, total: results.length, ...extra
}), { status: 200, headers: { "content-type": "application/json" } });

test("status reports Purili as the public search provider and preserves CORS", async () => {
  const r = await worker.fetch(new Request("https://worker.example/api/status", origin));
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://riobase.github.io");
  assert.equal(b.search_configured, true);
  assert.equal(b.search_provider, "Public search indexes (Purili, Google, Bing, Jina, Reddit)");
});

test("Facebook group search uses Purili and filters unrelated URLs", async () => {
  let captured;
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/context") return new Response(JSON.stringify({ content: "" }), { status: 200 });
    if (parsed.hostname !== "puri.li") return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    captured = parsed;
    return json([
      { title: "Education Hub", url: "https://www.facebook.com/groups/education-hub", description: "Public education group." },
      { title: "Education page", url: "https://www.facebook.com/education-page" },
      { title: "Unrelated", url: "https://example.com/education" }
    ]);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(captured.hostname, "puri.li");
    assert.equal(captured.pathname, "/api/search");
    assert.match(captured.searchParams.get("q"), /site:facebook.com\/groups education/);
    assert.equal(captured.searchParams.get("page"), "1");
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].title, "Education Hub");
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
    assert.equal(b.results[0].snippet, "Public education group.");
  } finally { globalThis.fetch = originalFetch; }
});

test("search paginates through Purili when hasNext is true", async () => {
  const pages = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/context") return new Response(JSON.stringify({ content: "" }), { status: 200 });
    if (parsed.hostname !== "puri.li") return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    const page = Number(parsed.searchParams.get("page"));
    pages.push(page);
    if (page === 1) return json([{ title: "Unrelated", url: "https://example.com/education" }], { hasNext: true });
    return json([{ title: "Education TikTok educator", url: "https://www.tiktok.com/@educator", description: "Learning content." }], { hasNext: false });
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.deepEqual(pages, [1, 2]);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@educator");
  } finally { globalThis.fetch = originalFetch; }
});

test("location is included and retried without location when no results match", async () => {
  const queries = [];
  globalThis.fetch = async (url) => {
    const query = new URL(url).searchParams.get("q");
    queries.push(query);
    return query.includes("Beirut")
      ? json([])
      : json([{ title: "Education Instagram educator", url: "https://www.instagram.com/educator/" }]);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&location=Beirut&platform=instagram&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.match(queries[0], /Beirut/);
    assert.equal(b.location_relaxed, true);
    assert.equal(b.returned, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("live probe exposes raw Purili results and accepted platform URLs", async () => {
  globalThis.fetch = async () => json([
    { title: "Education group", url: "https://www.facebook.com/groups/education-hub" },
    { title: "Education article", url: "https://example.com/education" }
  ]);
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/status?probe=1&q=education&platform=facebook&type=group", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.provider_probe.raw_result_count, 2);
    assert.equal(b.provider_probe.accepted_result_count, 1);
    assert.equal(b.provider_probe.accepted_samples[0].accepted_url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts real platform links from indexed directory page context", async () => {
  const searchQueries = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/context") {
      return new Response(JSON.stringify({
        title: "Education communities",
        content: "Join the public education group at https://www.facebook.com/groups/education-hub and follow https://www.instagram.com/educationdaily/."
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "directory.example") {
      return new Response("<html><body>No direct links in this HTML.</body></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    const query = parsed.searchParams.get("q");
    searchQueries.push(query);
    if (query.startsWith("site:")) return json([]);
    return json([{ title: "Education communities", url: "https://directory.example/education", description: "A list of education communities." }]);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(searchQueries.length >= 2);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts platform destinations from live directory HTML links", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/context") {
      return new Response(JSON.stringify({ content: "" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "directory.example") {
      return new Response('<html><a href="https://www.tiktok.com/@mathteacher">Math Teacher</a></html>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    if (parsed.pathname === "/api/search") {
      const query = parsed.searchParams.get("q");
      if (query.startsWith("site:")) return json([]);
      return json([{ title: "Education TikTok creators", url: "https://directory.example/education" }]);
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@mathteacher");
  } finally { globalThis.fetch = originalFetch; }
});

test("provider HTTP errors are surfaced instead of reported as empty matches", async () => {
  globalThis.fetch = async () => new Response("blocked", { status: 503 });
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 502);
    assert.match(b.detail, /Purili search returned HTTP 503/);
  } finally { globalThis.fetch = originalFetch; }
});


test("uses a query-based Google fallback when the independent index has no matches", async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    calls.push(parsed.hostname);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com") {
      return new Response('<html><a href="https://www.google.com/url?q=https%3A%2F%2Fwww.facebook.com%2Fgroups%2Feducation-hub&sa=U"><h3>Education Hub</h3></a></html>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<html><li class="b_algo"><h2><a href="https://www.facebook.com/groups/teacher-network">Education Teacher Network</a></h2><p>Education community.</p></li></html>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(calls.includes("www.google.com"));
    assert.equal(b.returned, 2);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});


test("uses Jina Reader as a final public search fallback", async () => {
  const hosts = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    hosts.push(parsed.hostname);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com" || parsed.hostname === "www.bing.com") {
      return new Response("blocked", { status: 503 });
    }
    if (parsed.hostname === "r.jina.ai") {
      return new Response("[Education group](https://www.facebook.com/groups/education-hub)", {
        status: 200, headers: { "content-type": "text/plain" }
      });
    }
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(hosts.includes("r.jina.ai"));
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});


test("uses public Reddit posts to discover Facebook group links", async () => {
  const hosts = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    hosts.push(parsed.hostname);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com" || parsed.hostname === "www.bing.com" || parsed.hostname === "r.jina.ai") {
      return new Response("blocked", { status: 503 });
    }
    if (parsed.hostname === "www.reddit.com") {
      return new Response(JSON.stringify({
        data: { children: [{ data: {
          title: "Education Facebook groups for teachers",
          selftext: "Join the community: https://www.facebook.com/groups/education-hub"
        } }] }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(hosts.includes("www.reddit.com"));
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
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
