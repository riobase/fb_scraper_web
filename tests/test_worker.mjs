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
  assert.equal(b.search_provider, "Brave Search API (optional), Purili, Bing, Jina, SearXNG, Reddit");
});

test("Facebook group search uses Purili and filters unrelated URLs", async () => {
  const capturedQueries = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/context") return new Response(JSON.stringify({ content: "" }), { status: 200 });
    if (parsed.hostname !== "puri.li") return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    capturedQueries.push(parsed);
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
    assert.ok(capturedQueries.some((item) => (item.searchParams.get("q") || "").includes("site:facebook.com/groups")));
    assert.ok(capturedQueries.some((item) => /education public Facebook groups/i.test(item.searchParams.get("q") || "")));
    assert.ok(capturedQueries.every((item) => item.hostname === "puri.li" && item.pathname === "/api/search"));
    assert.equal(capturedQueries[0].searchParams.get("page"), "1");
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
    // Exact-topic, related-topic, and natural-language passes each paginate.
    assert.deepEqual(pages, [1, 2, 1, 2, 1, 2]);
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
    assert.equal(r.status, 503);
    assert.match(b.error, /No public search provider is currently reachable/);
    assert.match(b.detail, /not a confirmed no-match result/);
    assert.equal(b.search_sources.available_count, 0);
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts Facebook group links from a topical directory returned by Bing", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com" || parsed.hostname === "r.jina.ai") return new Response("blocked", { status: 429 });
    if (parsed.hostname === "www.bing.com") {
      return new Response('<ol><li class="b_algo"><h2><a href="https://teachwithict.com/facebook-groups.html">Education Facebook groups</a></h2><p>Useful education communities and groups for teachers</p></li></ol>', { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "teachwithict.com") {
      return new Response('<html><a href="https://www.facebook.com/groups/ict.computing/">ICT Computing Teachers</a></html>', { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "search.jeremyh.xyz" || parsed.hostname === "shrt.win" || parsed.hostname === "searx.ononoki.org") return new Response("blocked", { status: 503 });
    if (parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com" || parsed.hostname === "www.facebook.com") return new Response("blocked", { status: 503 });
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/ict.computing/");
  } finally { globalThis.fetch = originalFetch; }
});

test("extracts Telegram group links from a topical directory returned by Bing", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com" || parsed.hostname === "r.jina.ai") return new Response("blocked", { status: 429 });
    if (parsed.hostname === "www.bing.com") {
      return new Response('<ol><li class="b_algo"><h2><a href="https://www.telegram-groups.com/education-telegram-groups/">Education Telegram groups</a></h2><p>Public education Telegram groups</p></li></ol>', { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "www.telegram-groups.com") {
      return new Response('<html><a href="https://t.me/educationstudygroup">Education Study Group</a></html>', { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "search.jeremyh.xyz" || parsed.hostname === "shrt.win" || parsed.hostname === "searx.ononoki.org") return new Response("blocked", { status: 503 });
    if (parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com") return new Response("blocked", { status: 503 });
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=telegram&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://t.me/educationstudygroup");
  } finally { globalThis.fetch = originalFetch; }
});

test("keeps platform-scoped results when the topic is absent from the snippet", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([{
        title: "Public learning community",
        url: "https://www.facebook.com/groups/learning-community/",
        description: "A welcoming place to share resources."
      }], { hasNext: false });
    }
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/context") {
      return new Response(JSON.stringify({ content: "" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/learning-community/");
  } finally { globalThis.fetch = originalFetch; }
});

test("tries an alternate public SearXNG instance after the first is blocked", async () => {
  const hosts = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    hosts.push(parsed.hostname);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "search.jeremyh.xyz") return new Response("blocked", { status: 530 });
    if (parsed.hostname === "shrt.win") return new Response(JSON.stringify({
      results: [{ title: "Education Hub", url: "https://www.facebook.com/groups/education-hub", content: "Public group" }]
    }), { status: 200, headers: { "content-type": "application/json" } });
    if (parsed.hostname === "www.google.com" || parsed.hostname === "www.bing.com" || parsed.hostname === "r.jina.ai") return new Response("blocked", { status: 503 });
    if (parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com" || parsed.hostname === "www.facebook.com") return new Response("blocked", { status: 503 });
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(hosts.includes("shrt.win"));
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});

test("falls back to Google when Purili is unavailable", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return new Response("upstream unavailable", { status: 503 });
    if (parsed.hostname === "www.google.com") {
      return new Response('<html><a href="https://www.google.com/url?q=https%3A%2F%2Fwww.facebook.com%2Fgroups%2Feducation-hub&sa=U"><h3>Education Hub</h3></a></html>', { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "www.bing.com" || parsed.hostname === "r.jina.ai" || parsed.hostname === "search.jeremyh.xyz" || parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com" || parsed.hostname === "www.facebook.com") return new Response("blocked", { status: 503 });
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
    assert.ok(b.search_sources.providers.some((p) => p.provider === "Purili" && p.failed_calls > 0));
    assert.ok(b.search_sources.providers.some((p) => p.provider === "google" && p.successful_calls > 0));
  } finally { globalThis.fetch = originalFetch; }
});

test("parses SearXNG JSON search results", async () => {
  let requested;
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "search.jeremyh.xyz") {
      requested = parsed;
      return new Response(JSON.stringify({ results: [{ title: "Education Hub", url: "https://www.facebook.com/groups/education-hub", content: "Public education group" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "www.google.com" || parsed.hostname === "www.bing.com" || parsed.hostname === "r.jina.ai" || parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com" || parsed.hostname === "www.facebook.com") return new Response("blocked", { status: 503 });
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(requested.searchParams.get("format"), "json");
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
    assert.ok(b.search_sources.providers.some((p) => p.provider === "searxng" && p.successful_calls > 0));
  } finally { globalThis.fetch = originalFetch; }
});

test("uses the scoped Bing fallback when the independent index has no matches", async () => {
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
    assert.ok(calls.includes("www.bing.com"));
    assert.equal(b.returned, 2);
    assert.deepEqual(b.results.map((item) => item.url).sort(), [
      "https://www.facebook.com/groups/education-hub/",
      "https://www.facebook.com/groups/teacher-network/"
    ]);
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


test("accepts site-scoped destination results across every supported platform", async () => {
  const cases = [
    ["facebook", "group", "https://www.facebook.com/groups/open-community", "site:facebook.com/groups"],
    ["facebook", "page", "https://www.facebook.com/openpage", "site:facebook.com"],
    ["instagram", "profile", "https://www.instagram.com/openprofile/", "site:instagram.com"],
    ["tiktok", "profile", "https://www.tiktok.com/@openprofile", "site:tiktok.com"],
    ["telegram", "group", "https://t.me/opencommunity", "site:t.me"],
    ["telegram", "channel", "https://t.me/openchannel", "site:t.me"],
    ["x", "profile", "https://x.com/openprofile", "site:x.com"],
    ["x", "community", "https://x.com/i/communities/12345", "site:x.com/i/communities"],
    ["linkedin", "page", "https://www.linkedin.com/company/openpage", "site:linkedin.com/company"],
    ["linkedin", "group", "https://www.linkedin.com/groups/12345", "site:linkedin.com/groups"],
    ["linkedin", "profile", "https://www.linkedin.com/in/openprofile", "site:linkedin.com/in"],
    ["youtube", "channel", "https://www.youtube.com/@openchannel", "site:youtube.com/@"],
    ["pinterest", "profile", "https://www.pinterest.com/openprofile", "site:pinterest.com"],
    ["pinterest", "board", "https://www.pinterest.com/openprofile/resources", "site:pinterest.com"]
  ];
  for (const [platform, type, destination, scope] of cases) {
    const requestedQueries = [];
    globalThis.fetch = async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
        requestedQueries.push(parsed.searchParams.get("q") || "");
        return json([{
          title: "Public destination",
          url: destination,
          description: "Members share resources and discuss local interests."
        }]);
      }
      throw new Error("Unexpected URL " + url);
    };
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?" +
        new URLSearchParams({ q: "education", platform, type, limit: "1" }),
      origin
    ));
    const payload = await response.json();
    assert.equal(response.status, 200, platform + ":" + type);
    assert.ok(requestedQueries.some((query) => query.includes(scope)), platform + ":" + type + " must send its own site scope");
    assert.equal(payload.returned, 1, platform + ":" + type + " should accept a URL returned by its site-scoped query");
  }
  globalThis.fetch = originalFetch;
});

test("extracts social links from a page returned by a platform-scoped index query", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([{
        title: "Public alumni directory",
        url: "https://directory.example/communities",
        description: "A page listing public online communities for members."
      }]);
    }
    if (parsed.hostname === "directory.example") {
      return new Response(
        '<html><a href="https://www.facebook.com/groups/open-education-community/">Education Community</a></html>',
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }
      );
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10",
      origin
    ));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 1);
    assert.equal(payload.results[0].url, "https://www.facebook.com/groups/open-education-community/");
  } finally { globalThis.fetch = originalFetch; }
});


test("uses the official Brave Search API when a Worker secret is configured", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, options });
    if (parsed.hostname === "api.search.brave.com") {
      assert.equal(options.headers["X-Subscription-Token"], "test-brave-key");
      assert.ok((parsed.searchParams.get("q") || "").includes("site:facebook.com/groups") && (parsed.searchParams.get("q") || "").includes("education"));
      return new Response(JSON.stringify({
        web: { results: [
          { title: "Education community", url: "https://www.facebook.com/groups/education-community", description: "A public group for education." }
        ]}
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "puri.li") return json([]);
    return new Response("", { status: 400 });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=1",
      origin
    ), { BRAVE_API_KEY: "test-brave-key" });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 1);
    assert.equal(payload.results[0].url, "https://www.facebook.com/groups/education-community/");
    assert.ok(calls.some(call => call.url.hostname === "api.search.brave.com"));
    assert.equal(payload.search_sources.providers[0].provider, "Brave Search API");
  } finally { globalThis.fetch = originalFetch; }
});

test("reports when Brave Search API secret is not configured", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.facebook.com") return new Response("", { status: 400 });
    return new Response("", { status: 200, headers: { "content-type": "text/html" } });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=1",
      origin
    ));
    const payload = await response.json();
    const brave = payload.search_sources.providers.find(item => item.provider === "Brave Search API");
    assert.equal(brave.successful_calls, 0);
    assert.match(brave.last_error, /not configured/i);
  } finally { globalThis.fetch = originalFetch; }
});


test("uses Bing's structured RSS feed for a platform-scoped destination search", async () => {
  const requested = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    requested.push(parsed);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") return json([]);
    if (parsed.hostname === "www.bing.com" && parsed.pathname === "/search" && parsed.searchParams.get("format") === "rss") {
      assert.ok((parsed.searchParams.get("q") || "").includes("site:facebook.com/groups") && (parsed.searchParams.get("q") || "").includes("education"));
      return new Response(
        '<rss version="2.0"><channel><item><title>Education Community</title><link>https://www.facebook.com/groups/education-community</link><description>Public education group</description></item></channel></rss>',
        { status: 200, headers: { "content-type": "application/rss+xml" } }
      );
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10",
      origin
    ));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 1);
    assert.equal(payload.results[0].url, "https://www.facebook.com/groups/education-community/");
    assert.ok(requested.some((url) => url.hostname === "www.bing.com" && url.searchParams.get("format") === "rss"));
  } finally { globalThis.fetch = originalFetch; }
});



test("requires topic evidence on a direct platform result, even for a site-scoped query", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.bing.com") {
      return new Response("<rss version=\"2.0\"><channel></channel></rss>", {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "www.google.com") {
      return new Response(
        '<html><a href="https://www.tiktok.com/@creatorone"><h3>Education Creator One</h3></a></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (parsed.hostname === "r.jina.ai" || parsed.hostname === "search.jeremyh.xyz" ||
        parsed.hostname === "shrt.win" || parsed.hostname === "searx.ononoki.org" ||
        parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com") {
      return new Response("blocked", { status: 503 });
    }
    throw new Error("Unexpected provider " + parsed.hostname);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=25",
      origin
    ));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 1);
    assert.equal(payload.results[0].url, "https://www.tiktok.com/@creatorone");
    assert.equal(payload.ranking.follower_counts_used, false);
    assert.match(payload.ranking.method, /topic relevance/);
  } finally { globalThis.fetch = originalFetch; }
});


test("rejects unrelated TikTok social icons on an education article", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([{ title: "Education article", url: "https://fluxnote.example/education", description: "An article about education." }]);
    if (parsed.hostname === "fluxnote.example") return new Response(
      '<html><body><h1>Education creator marketing tips</h1><a href="https://www.tiktok.com/@fluxnote" aria-label="TikTok">Follow us</a></body></html>',
      { status: 200, headers: { "content-type": "text/html" } }
    );
    return new Response("blocked", { status: 503 });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=10", origin));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("rejects generic Instagram icons on an education directory page", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([{ title: "Education directory", url: "https://education.example/directory", description: "Education resources and schools." }]);
    if (parsed.hostname === "education.example") return new Response(
      '<html><body><h1>Education directory</h1><a href="https://www.instagram.com/education_com/" aria-label="Instagram">Instagram</a></body></html>',
      { status: 200, headers: { "content-type": "text/html" } }
    );
    return new Response("blocked", { status: 503 });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=instagram&type=profile&limit=10", origin));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("education search expands to related learning and technology terms when exact results are short", async () => {
  const puriliQueries = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      const q = parsed.searchParams.get("q") || "";
      puriliQueries.push(q);
      if (q.includes("(education OR learn OR learning OR school OR schools OR teacher OR teaching OR tech OR technology)")) {
        return json([
          { title: "Learning Hub", url: "https://www.tiktok.com/@learninghub", description: "Learning and study resources." },
          { title: "Technology for Students", url: "https://www.tiktok.com/@studenttech", description: "Technology education content." }
        ]);
      }
      return json([
        { title: "Education Creator", url: "https://www.tiktok.com/@educationcreator", description: "Education content." }
      ]);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    return new Response("", { status: 200, headers: { "content-type": "text/html" } });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=3",
      origin
    ));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.returned, 3);
    assert.deepEqual(
      payload.results.map((item) => item.url).sort(),
      [
        "https://www.tiktok.com/@educationcreator",
        "https://www.tiktok.com/@learninghub",
        "https://www.tiktok.com/@studenttech"
      ].sort()
    );
    assert.ok(puriliQueries.some((q) => q.includes("(education OR learn OR learning OR school OR schools OR teacher OR teaching OR tech OR technology)")));
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts social icon links using their own directory card context", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/context") return new Response(JSON.stringify({ content: "" }), { status: 200 });
    if (parsed.hostname === "directory.example") {
      return new Response('<html><article class="result-card"><h2>Education for Everyone</h2><p>Community resources for teachers and students</p><a href="https://www.instagram.com/educommunity/">Instagram</a></article><a href="https://www.instagram.com/generic_brand/">Instagram</a></html>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    if (parsed.pathname === "/api/search") {
      const q = parsed.searchParams.get("q") || "";
      if (q.startsWith("site:")) return json([]);
      return json([{ title: "Education communities directory", url: "https://directory.example/education", description: "Education communities" }]);
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=instagram&type=profile&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.instagram.com/educommunity/");
  } finally { globalThis.fetch = originalFetch; }
});


test("continues discovery when an exact platform search returns fewer than requested", async () => {
  const queries = [];
  const responses = [
    [{ title: "Fitness Training Community", url: "https://www.instagram.com/fitcommunity/", description: "Fitness training and workout advice." }],
    [{ title: "Fitness Coach Network", url: "https://www.instagram.com/fitcoachnetwork/", description: "Fitness coaches sharing training content." }]
  ];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      const query = parsed.searchParams.get("q") || "";
      queries.push(query);
      return json(responses.shift() || []);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "www.google.com" || parsed.hostname === "duckduckgo.com" ||
        parsed.hostname === "r.jina.ai" || parsed.hostname === "search.jeremyh.xyz" ||
        parsed.hostname === "shrt.win" || parsed.hostname === "searx.ononoki.org") {
      return new Response("blocked", { status: 503 });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=fitness&platform=instagram&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(queries.length >= 2, true);
    assert.ok(queries[0].includes("site:instagram.com") && queries[0].includes("fitness"));
    assert.match(queries[1], /fitness instagram/i);
    assert.deepEqual(
      b.results.map((item) => item.url).sort(),
      ["https://www.instagram.com/fitcommunity/", "https://www.instagram.com/fitcoachnetwork/"].sort()
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("ranks relevant public profiles by verified follower counts when supplied", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([
        { title: "Fitness creator 250K followers", url: "https://www.instagram.com/fitnesssmall/", description: "Fitness workouts and healthy routines." },
        { title: "Fitness creator 1.2M followers", url: "https://www.instagram.com/fitnesslarge/", description: "Fitness workouts and healthy routines." }
      ]);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=fitness&platform=instagram&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(b.ranking.follower_counts_used, true);
    assert.equal(b.results[0].url, "https://www.instagram.com/fitnesslarge/");
    assert.equal(b.results[0].audience_count, 1200000);
    assert.equal(b.results[0].audience_label, "followers");
    assert.equal(b.results[1].audience_count, 250000);
  } finally { globalThis.fetch = originalFetch; }
});

test("preserves distinct profile URLs even when account display names are identical", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([
        { title: "Education Hub", url: "https://www.instagram.com/educationhubone/", description: "Education resources and teachers." },
        { title: "Education Hub", url: "https://www.instagram.com/educationhubtwo/", description: "Education resources for students." }
      ]);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=instagram&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(new Set(b.results.map(item => item.url)).size, 2);
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts public follower counts from topical directory cards and ranks highest first", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([{
        title: "Fitness Instagram creators directory",
        url: "https://directory.example/fitness-creators",
        description: "Fitness creator profiles ranked by audience."
      }]);
    }
    if (parsed.hostname === "directory.example") {
      return new Response(
        '<html><article class="result-card"><h2>Fitness Coach Small</h2><p>Fitness training coach · 250K followers</p><a href="https://www.instagram.com/fitnesssmall/">Profile</a></article><article class="result-card"><h2>Fitness Coach Large</h2><p>Fitness training coach · 1.2M followers</p><a href="https://www.instagram.com/fitnesslarge/">Profile</a></article></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "www.google.com" || parsed.hostname === "r.jina.ai" ||
        parsed.hostname === "search.jeremyh.xyz" || parsed.hostname === "shrt.win" ||
        parsed.hostname === "searx.ononoki.org") {
      return new Response("blocked", { status: 503 });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=fitness&platform=instagram&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(b.ranking.follower_counts_used, true);
    assert.equal(b.results[0].url, "https://www.instagram.com/fitnesslarge/");
    assert.equal(b.results[0].audience_count, 1200000);
    assert.equal(b.results[1].audience_count, 250000);
  } finally { globalThis.fetch = originalFetch; }
});

test("education relevance includes university and campus directory evidence", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([{
        title: "University Instagram accounts",
        url: "https://directory.example/universities",
        description: "Official campus and faculty profiles."
      }]);
    }
    if (parsed.hostname === "directory.example") {
      return new Response(
        '<html><article class="result-card"><h2>North Campus</h2><p>University faculty and student academic resources</p><a href="https://www.instagram.com/northcampus/">Profile</a></article></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "www.google.com" || parsed.hostname === "r.jina.ai" ||
        parsed.hostname === "search.jeremyh.xyz" || parsed.hostname === "shrt.win" ||
        parsed.hostname === "searx.ononoki.org") {
      return new Response("blocked", { status: 503 });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=instagram&type=profile&limit=1",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.instagram.com/northcampus/");
  } finally { globalThis.fetch = originalFetch; }
});


test("parses DuckDuckGo result anchors and extracts platform profiles", async () => {
  const called = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    called.push(parsed.hostname);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.bing.com") {
      return new Response("blocked", { status: 503 });
    }
    if (parsed.hostname === "html.duckduckgo.com") {
      return new Response(
        '<html><a class="result__a" href="https://www.instagram.com/educatorprofile/">Education Educator Profile</a><div class="result__snippet">Education learning and teaching tips.</div></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (parsed.hostname === "www.google.com" || parsed.hostname === "r.jina.ai" ||
        parsed.hostname === "search.jeremyh.xyz" || parsed.hostname === "shrt.win" ||
        parsed.hostname === "searx.ononoki.org") {
      return new Response("blocked", { status: 503 });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=instagram&type=profile&limit=1",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.instagram.com/educatorprofile/");
    assert.ok(called.includes("html.duckduckgo.com"));
    assert.ok(b.search_sources.providers.some((item) => item.provider === "duckduckgo" && item.successful_calls > 0));
  } finally { globalThis.fetch = originalFetch; }
});


test("uses the TikTok niche leaderboard directly and keeps its follower counts", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "www.buzzlytics.com") {
      return new Response(
        '<html><table><tr><td><a href="https://www.tiktok.com/@teacherone">Teacher One @teacherone</a></td><td>Education teacher · 1.2M followers</td></tr><tr><td><a href="https://www.tiktok.com/@teachertwo">Teacher Two @teachertwo</a></td><td>Education tutor · 250K followers</td></tr></table></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@teacherone");
    assert.equal(b.results[0].title, "Teacher One");
    assert.equal(b.results[0].audience_count, 1200000);
    assert.equal(b.results[1].audience_count, 250000);
    assert.equal(b.ranking.follower_counts_used, true);
  } finally { globalThis.fetch = originalFetch; }
});

test("reads the selected Telegram group category and converts directory listings to t.me links", async () => {
  let requestedDirectory;
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "telegroups.org") {
      requestedDirectory = parsed;
      return new Response(
        '<html><div class="result-card"><a href="/groups/%40study_community">Study Community @study_community</a><p>Education study and learning discussion</p><span>317,145 Education</span></div><div class="result-card"><a href="/channels/%40edu_updates">Education Updates @edu_updates</a><p>Education news channel</p><span>90,000 Education</span></div></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=telegram&type=group&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(requestedDirectory.pathname, "/category/Education");
    assert.equal(requestedDirectory.searchParams.get("type"), "GROUP");
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://t.me/study_community");
    assert.equal(b.results[0].audience_count, 317145, JSON.stringify(b.results[0]));
    assert.equal(b.results[0].audience_label, "members");
  } finally { globalThis.fetch = originalFetch; }
});


test("filters Telegram channels and post-feed URLs out of public group results", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([
        { title: "Education News Channel", url: "https://t.me/education_news", description: "Education updates · 200K subscribers." },
        { title: "Education post", url: "https://t.me/s/education_news/123", description: "Education news post." },
        { title: "Education Study Group", url: "https://t.me/education_study_group", description: "Education discussion group · 317,145 members." }
      ]);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "telegroups.org") {
      return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "www.telegram-groups.com") {
      return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=telegram&type=group&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://t.me/education_study_group");
    assert.match(b.results[0].title, /group/i);
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts TikTok profiles and follower counts from creator leaderboard profile cards", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "iqfluence.io") {
      return new Response(
        '<html><article class="creator-card"><h3>Teacher One</h3><a href="/creator/profile?creator=teacherone">@teacherone</a><p>International teacher and educator sharing classroom lessons · 1.2M followers</p></article><article class="creator-card"><h3>Teacher Two</h3><a href="/creator/profile?creator=teachertwo">@teachertwo</a><p>Math teacher providing learning resources · 250K followers</p></article></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (parsed.hostname === "www.buzzlytics.com" || parsed.hostname === "www.tokportal.com") {
      return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@teacherone");
    assert.equal(b.results[0].audience_count, 1200000);
    assert.equal(b.results[1].audience_count, 250000);
    assert.equal(b.ranking.follower_counts_used, true);
  } finally { globalThis.fetch = originalFetch; }
});

test("accepts a topic match in a profile snippet when the display name has no topic word", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([{
        title: "Creator profile",
        url: "https://www.tiktok.com/@mathteacher",
        description: "A classroom teacher sharing mathematics lessons and learning resources."
      }]);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=1",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@mathteacher");
  } finally { globalThis.fetch = originalFetch; }
});


test("extracts unlabeled TikTok leaderboard follower totals from rows", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "iqfluence.io") {
      return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    if (parsed.hostname === "www.tokportal.com") {
      return new Response(
        '<html><table><tr><td><a href="/tool/tiktok-profile-analytics-checker/teachermary">View →</a></td><td>@teachermary Teacher Mary 1.4M 6.2% Education classroom learning</td></tr><tr><td><a href="/tool/tiktok-profile-analytics-checker/teacherjoe">View →</a></td><td>@teacherjoe Teacher Joe 850K 5.1% Education teaching lessons</td></tr></table></html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (parsed.hostname === "www.buzzlytics.com") {
      return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=tiktok&type=profile&limit=2",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 2);
    assert.equal(b.results[0].url, "https://www.tiktok.com/@teachermary");
    assert.equal(b.results[0].title, "Teacher Mary");
    assert.equal(b.results[0].audience_count, 1400000);
    assert.equal(b.results[1].audience_count, 850000);
  } finally { globalThis.fetch = originalFetch; }
});

test("rejects Telegram trading-signal rooms from a general education groups search", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([
        { title: "Telegram: Join Group Chat", url: "https://t.me/+tradinggroup12345678", description: "Trading Signals | Education | Community" },
        { title: "Telegram: Join Group Chat", url: "https://t.me/+teachercommunity123456", description: "Teacher and student community sharing lessons, study resources, and classroom learning." }
      ]);
    }
    if (parsed.hostname === "www.bing.com") {
      return new Response('<rss version="2.0"><channel></channel></rss>', {
        status: 200, headers: { "content-type": "application/rss+xml" }
      });
    }
    if (parsed.hostname === "directorytg.com" || parsed.hostname === "www.telegram-groups.com" || parsed.hostname === "telegroups.org") {
      return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?q=education&platform=telegram&type=group&limit=1",
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 1);
    assert.equal(b.results[0].url, "https://t.me/+teachercommunity123456");
  } finally { globalThis.fetch = originalFetch; }
});


test("schedule API requires an owner-scoped browser token", async () => {
  const r = await worker.fetch(new Request("https://worker.example/api/schedules", { method: "GET", headers: origin.headers }), { SCHEDULES_DB: {} });
  assert.equal(r.status, 401);
  assert.match((await r.json()).error, /valid schedule access token/i);
});

test("schedule API persists Telegram jobs under a private browser owner", async () => {
  const token = "a".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const ownerId = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  let inserted = null;
  let selectedOwner = null;
  const db = { prepare(sql) { return { bind(...args) {
    if (sql.includes("INSERT INTO schedule_jobs")) return { async run() { inserted = { sql, args }; return { success: true }; } };
    if (sql.includes("WHERE owner_id=?")) return { async all() { selectedOwner = args[0]; return { results: [] }; } };
    throw new Error("Unexpected SQL: " + sql);
  } }; } };
  const headers = { ...origin.headers, Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const r = await worker.fetch(new Request("https://worker.example/api/schedules", {
    method: "POST", headers,
    body: JSON.stringify({ title: "", body: "Hello from the server queue", network: "telegram", target_url: "https://t.me/example", scheduled_at: "2030-01-02T09:30:00+02:00" })
  }), { SCHEDULES_DB: db, TELEGRAM_BOT_TOKEN: "bot-token" });
  const payload = await r.json();
  assert.equal(r.status, 201);
  assert.equal(payload.status, "scheduled");
  assert.equal(payload.publisher_ready, true);
  assert.equal(inserted.args[5], "2030-01-02T07:30:00.000Z");
  assert.equal(inserted.args[6], "scheduled");
  assert.equal(inserted.args[8], ownerId);
  const list = await worker.fetch(new Request("https://worker.example/api/schedules", { method: "GET", headers }), { SCHEDULES_DB: db });
  assert.equal(list.status, 200);
  assert.equal(selectedOwner, ownerId);
});

test("schedule API rejects unconfigured Telegram publishing before storing a job", async () => {
  const db = { prepare() { throw new Error("must not write without a bot token"); } };
  const r = await worker.fetch(new Request("https://worker.example/api/schedules", {
    method: "POST", headers: { ...origin.headers, Authorization: "Bearer " + "b".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test", network: "telegram", target_url: "https://t.me/example", scheduled_at: "2030-01-02T09:30:00+02:00" })
  }), { SCHEDULES_DB: db });
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /TELEGRAM_BOT_TOKEN/i);
});

test("schedule API rejects unsupported automatic publishers", async () => {
  const db = { prepare() { throw new Error("must not write unsupported jobs"); } };
  const r = await worker.fetch(new Request("https://worker.example/api/schedules", {
    method: "POST", headers: { ...origin.headers, Authorization: "Bearer " + "c".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test", network: "facebook", target_url: "https://www.facebook.com/groups/example", scheduled_at: "2030-01-02T09:30:00+02:00" })
  }), { SCHEDULES_DB: db, TELEGRAM_BOT_TOKEN: "bot-token" });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /only for Telegram/i);
});

test("schedule API rejects Telegram private invite links", async () => {
  const db = { prepare() { throw new Error("must not write invalid input"); } };
  const r = await worker.fetch(new Request("https://worker.example/api/schedules", {
    method: "POST", headers: { ...origin.headers, Authorization: "Bearer " + "d".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test", network: "telegram", target_url: "https://t.me/+privateinvite12345", scheduled_at: "2030-01-02T09:30:00+02:00" })
  }), { SCHEDULES_DB: db, TELEGRAM_BOT_TOKEN: "bot-token" });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /public t.me username/i);
});

test("schedule API rejects timestamps without an explicit timezone", async () => {
  const db = { prepare() { throw new Error("must not write invalid input"); } };
  const r = await worker.fetch(new Request("https://worker.example/api/schedules", {
    method: "POST", headers: { ...origin.headers, Authorization: "Bearer " + "e".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test", network: "telegram", target_url: "https://t.me/example", scheduled_at: "2030-01-02T09:30:00" })
  }), { SCHEDULES_DB: db, TELEGRAM_BOT_TOKEN: "bot-token" });
  assert.equal(r.status, 400);
});
test("scheduled event marks unsupported destinations due_unpublished", async () => {
  let claimed = false;
  let statements = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            async run() { return { success: true }; },
            async all() {
              if (sql.includes("RETURNING id, title, body")) {
                claimed = true;
                return { results: [{
                  id: "job-1", title: "Test", body: "Hello", network: "facebook",
                  target_url: "https://www.facebook.com/groups/example",
                  scheduled_at: "2029-01-01T00:00:00.000Z", attempts: 1
                }] };
              }
              return { results: [] };
            }
          };
        }
      };
    },
    async batch(items) { statements.push(items); return []; }
  };
  let pending;
  worker.scheduled({ scheduledTime: "2029-01-01T00:00:00.000Z" }, { SCHEDULES_DB: db }, {
    waitUntil(promise) { pending = promise; }
  });
  await pending;
  assert.equal(claimed, true);
  assert.equal(statements.length, 1);
  assert.equal(statements[0][0].args[0], "due_unpublished");
  assert.equal(statements[0][1].args[2], "blocked");
});

test("due Telegram jobs publish and record the message ID", async () => {
  const original = globalThis.fetch;
  let requestBody = null;
  let statements = [];
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.telegram\.org\/botbot-token\/sendMessage$/);
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      ok: true, result: { message_id: 731, chat: { id: -10012345 } }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            async run() { return { success: true }; },
            async all() {
              if (sql.includes("RETURNING id, title, body")) {
                return { results: [{
                  id: "job-telegram", title: "Announcement", body: "Hello channel",
                  network: "telegram", target_url: "https://t.me/example_channel",
                  scheduled_at: "2029-01-01T00:00:00.000Z", attempts: 1
                }] };
              }
              return { results: [] };
            }
          };
        }
      };
    },
    async batch(items) { statements.push(items); return []; }
  };
  try {
    let pending;
    worker.scheduled({ scheduledTime: "2029-01-01T00:00:00.000Z" }, {
      SCHEDULES_DB: db, TELEGRAM_BOT_TOKEN: "bot-token"
    }, { waitUntil(promise) { pending = promise; } });
    await pending;
    assert.deepEqual(requestBody, {
      chat_id: "@example_channel",
      text: "Announcement\n\nHello channel",
      disable_web_page_preview: true
    });
    assert.equal(statements.length, 1);
    assert.equal(statements[0][0].args[0], "published");
    assert.equal(statements[0][0].args[4], "731");
    assert.equal(statements[0][1].args[2], "published");
  } finally {
    globalThis.fetch = original;
  }
});

test("Telegram rate limits requeue posts using retry_after", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: false, error_code: 429, description: "Too Many Requests",
    parameters: { retry_after: 90 }
  }), { status: 429, headers: { "content-type": "application/json" } });
  let outcome = null;
  const db = {
    prepare(sql) {
      return { bind(...args) {
        return {
          sql, args,
          async run() { return { success: true }; },
          async all() {
            return { results: sql.includes("RETURNING id, title, body") ? [{
              id: "job-retry", title: "Retry", body: "Please retry", network: "telegram",
              target_url: "https://t.me/example_channel",
              scheduled_at: "2029-01-01T00:00:00.000Z", attempts: 1
            }] : [] };
          }
        };
      } };
    },
    async batch(items) { outcome = items[0]; return []; }
  };
  try {
    let pending;
    worker.scheduled({ scheduledTime: "2029-01-01T00:00:00.000Z" }, {
      SCHEDULES_DB: db, TELEGRAM_BOT_TOKEN: "bot-token"
    }, { waitUntil(promise) { pending = promise; } });
    await pending;
    assert.equal(outcome.args[0], "scheduled");
    assert.equal(outcome.args[1], "2029-01-01T00:01:30.000Z");
    assert.match(outcome.args[5], /Too Many Requests/);
  } finally {
    globalThis.fetch = original;
  }
});
