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
  assert.equal(b.search_provider, "Public search indexes (Purili, Google, Bing, Jina, SearXNG, Reddit)");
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
    assert.match(captured.searchParams.get("q"), /site:facebook.com\/groups.*education/);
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

test("rejects platform-scoped results when both title and snippet omit the topic", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      return json([{
        title: "Public community",
        url: "https://www.facebook.com/groups/learning-community/",
        description: "A welcoming place to meet people and share resources."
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
    assert.equal(b.returned, 0);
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

test("uses a query-based Google fallback when the independent index has no matches", async () => {
  const calls = [];
  const googleQueries = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    calls.push(parsed.hostname);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com") {
      googleQueries.push(parsed.searchParams.get("q") || "");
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
    assert.ok(googleQueries.some((q) => /site:facebook\.com\/groups/.test(q)), "fallback Google query must retain the Facebook group scope");
    assert.equal(b.returned, 2);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/education-hub/");
  } finally { globalThis.fetch = originalFetch; }
});


test("routes the Jina Brave fallback to Brave Search, not Google", async () => {
  const readerPaths = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") return json([]);
    if (parsed.hostname === "www.google.com" || parsed.hostname === "www.bing.com") {
      return new Response("blocked", { status: 503 });
    }
    if (parsed.hostname === "r.jina.ai") {
      readerPaths.push(parsed.pathname);
      if (parsed.pathname.includes("search.brave.com/search")) {
        return new Response("[Education group](https://www.facebook.com/groups/education-hub)", {
          status: 200, headers: { "content-type": "text/plain" }
        });
      }
      return new Response("", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (parsed.hostname === "search.jeremyh.xyz") {
      return json([]);
    }
    if (parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com") {
      return new Response(JSON.stringify({ data: { children: [] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "www.facebook.com") return new Response("blocked", { status: 400 });
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(readerPaths.some((path) => path.includes("search.brave.com/search")), "Jina must read the Brave Search endpoint");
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


test("rejects direct results from a platform-scoped index when title and snippet omit the topic", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") {
      return json([{
        title: "Public community",
        url: "https://www.facebook.com/groups/community123",
        description: "A place for community discussions and shared resources."
      }]);
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 0);
  } finally { globalThis.fetch = originalFetch; }
});


test("expands education to controlled related terms when exact-topic search is insufficient", async () => {
  const puriliQueries = [];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
      const q = parsed.searchParams.get("q") || "";
      puriliQueries.push(q);
      if (q.includes('"teacher"') || q.includes('"teaching"') || q.includes('"school"')) {
        return json([{
          title: "Teacher Learning Community",
          url: "https://www.facebook.com/groups/teacher-learning-community",
          description: "A public group for educators and teachers."
        }]);
      }
      return json([]);
    }
    if (parsed.hostname === "www.google.com" || parsed.hostname === "www.bing.com" ||
        parsed.hostname === "r.jina.ai" || parsed.hostname === "search.jeremyh.xyz" ||
        parsed.hostname === "shrt.win" || parsed.hostname === "searx.ononoki.org" ||
        parsed.hostname === "www.reddit.com" || parsed.hostname === "old.reddit.com" ||
        parsed.hostname === "www.facebook.com") {
      return new Response("unavailable", { status: 503 });
    }
    throw new Error("Unexpected URL " + url);
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.ok(puriliQueries.some((q) => q.includes('"education"') && q.includes('"teacher"')), "related search should include exact and related terms");
    assert.equal(b.returned, 1);
    assert.equal(b.topic_expanded, true);
    assert.equal(b.results[0].url, "https://www.facebook.com/groups/teacher-learning-community/");
  } finally { globalThis.fetch = originalFetch; }
});

test("does not accept a destination whose title and description are unrelated to the topic", async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "puri.li") {
      return json([{
        title: "Fitness Workout Club",
        url: "https://www.facebook.com/groups/fitness-workouts",
        description: "A gym and bodybuilding community."
      }]);
    }
    return new Response("unavailable", { status: 503 });
  };
  try {
    const r = await worker.fetch(new Request("https://worker.example/api/discover?q=education&platform=facebook&type=group&limit=10", origin));
    const b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.returned, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("validates direct search destinations and query scopes for every supported platform type", async () => {
  const cases = [
    ["facebook", "group", "https://www.facebook.com/groups/education-community", "site:facebook.com/groups"],
    ["facebook", "page", "https://www.facebook.com/educationpage", "site:facebook.com"],
    ["instagram", "profile", "https://www.instagram.com/educationhub/", "site:instagram.com"],
    ["tiktok", "profile", "https://www.tiktok.com/@educationhub", "site:tiktok.com"],
    ["telegram", "group", "https://t.me/educationhub", "site:t.me"],
    ["telegram", "channel", "https://t.me/educationhubchannel", "site:t.me"],
    ["x", "profile", "https://x.com/educationhub", "site:x.com"],
    ["x", "community", "https://x.com/i/communities/12345", "site:x.com/i/communities"],
    ["linkedin", "page", "https://www.linkedin.com/company/educationhub", "site:linkedin.com/company"],
    ["linkedin", "group", "https://www.linkedin.com/groups/12345", "site:linkedin.com/groups"],
    ["linkedin", "profile", "https://www.linkedin.com/in/educationhub", "site:linkedin.com/in"],
    ["youtube", "channel", "https://www.youtube.com/@educationhub", "site:youtube.com/@"],
    ["pinterest", "profile", "https://www.pinterest.com/educationhub", "site:pinterest.com"],
    ["pinterest", "board", "https://www.pinterest.com/educationhub/resources", "site:pinterest.com"]
  ];
  for (const [platform, type, destination, expectedScope] of cases) {
    let capturedQuery = "";
    globalThis.fetch = async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === "puri.li" && parsed.pathname === "/api/search") {
        capturedQuery = parsed.searchParams.get("q") || "";
        return json([{ title: "Education community", url: destination, description: "Education resources and community." }]);
      }
      throw new Error("Unexpected URL " + url);
    };
    const r = await worker.fetch(new Request(
      "https://worker.example/api/discover?" + new URLSearchParams({ q: "education", platform, type, limit: "1" }),
      origin
    ));
    const b = await r.json();
    assert.equal(r.status, 200, platform + ":" + type);
    assert.ok(capturedQuery.includes(expectedScope), platform + ":" + type + " must use its own search scope");
    assert.equal(b.returned, 1, platform + ":" + type + " must return a validated destination");
    const actualUrl = new URL(b.results[0].url);
    const expectedUrl = new URL(destination);
    assert.equal(actualUrl.origin, expectedUrl.origin);
    assert.equal(actualUrl.pathname.replace(/\\/+$/, ""), expectedUrl.pathname.replace(/\\/+$/, ""));
  }
  globalThis.fetch = originalFetch;
});
