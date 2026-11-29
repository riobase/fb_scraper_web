const ALLOWED_ORIGIN = "https://riobase.github.io";
const SEARCH_ENDPOINT = "https://www.bing.com/search";

const SEARCH_SCOPES = {
  "facebook:group": "site:facebook.com/groups",
  "facebook:page": "site:facebook.com -site:facebook.com/groups",
  "instagram:profile": "site:instagram.com",
  "tiktok:profile": "site:tiktok.com",
  "telegram:group": "site:t.me",
  "telegram:channel": "site:t.me",
  "x:profile": "(site:x.com OR site:twitter.com) -inurl:/status/ -inurl:/i/communities/",
  "x:community": "site:x.com/i/communities",
  "linkedin:page": "site:linkedin.com/company",
  "linkedin:group": "site:linkedin.com/groups",
  "linkedin:profile": "site:linkedin.com/in",
  "youtube:channel": "(site:youtube.com/@ OR site:youtube.com/channel OR site:youtube.com/c OR site:youtube.com/user)",
  "pinterest:profile": "site:pinterest.com -inurl:/pin/ -inurl:/board/",
  "pinterest:board": "site:pinterest.com -inurl:/pin/",
  "other:other": ""
};

function responseJson(payload, status, origin) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  if (!origin || origin === ALLOWED_ORIGIN) {
    headers.set("access-control-allow-origin", ALLOWED_ORIGIN);
    headers.set("vary", "Origin");
    headers.set("access-control-allow-methods", "GET, OPTIONS");
    headers.set("access-control-allow-headers", "Content-Type");
    headers.set("access-control-max-age", "86400");
  }
  return new Response(status === 204 ? null : JSON.stringify(payload), { status: status || 200, headers });
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, function (_, n) {
      const code = Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, function (_, n) {
      const code = parseInt(n, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    });
}

function stripMarkup(value) {
  return decodeEntities(String(value || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function getAttribute(tag, name) {
  const match = String(tag || "").match(new RegExp("\\b" + name + "\\s*=\\s*(['\"])(.*?)\\1", "i"));
  return match ? decodeEntities(match[2]) : "";
}

function unwrapSearchUrl(value) {
  try {
    let parsed = new URL(String(value || "").trim(), "https://duckduckgo.com");
    const host = parsed.hostname.toLowerCase();
    if (host === "duckduckgo.com" || host.endsWith(".duckduckgo.com")) {
      const target = parsed.searchParams.get("uddg");
      if (target) parsed = new URL(target);
    }
    if (host === "google.com" || host.endsWith(".google.com")) {
      const target = parsed.searchParams.get("q") || parsed.searchParams.get("url");
      if (target && /^https?:\/\//i.test(target)) parsed = new URL(target);
    }
    // Bing may wrap web-result links in /ck/a with a base64url "u=a1..." value.
    const bingHost = parsed.hostname.toLowerCase();
    if (bingHost === "bing.com" || bingHost.endsWith(".bing.com")) {
      const direct = parsed.searchParams.get("url");
      if (direct) {
        parsed = new URL(direct);
      } else {
        const encoded = parsed.searchParams.get("u") || "";
        if (encoded.startsWith("a1")) {
          let base64 = encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/");
          base64 += "=".repeat((4 - base64.length % 4) % 4);
          const binary = atob(base64);
          const bytes = Uint8Array.from(binary, function (ch) { return ch.charCodeAt(0); });
          parsed = new URL(new TextDecoder().decode(bytes));
        }
      }
    }
    return parsed.href;
  } catch (_) {
    return "";
  }
}

function topicTerms(query) {
  const generic = new Set([
    "facebook","instagram","tiktok","telegram","twitter","linkedin","youtube","pinterest","x",
    "public","group","groups","page","pages","profile","profiles","account","accounts",
    "creator","creators","channel","channels","community","communities","influencer","influencers",
    "directory","directories","list","lists","join","links","follow","best","top","find",
    "search","near","for","the","and","with","from","to","of","in","on","at","a","an"
  ]);
  return String(query || "")
    .replace(/site:\S+/gi, " ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(function (word) { return word.length > 2 && !generic.has(word); });
}

function isPlatformScopedQuery(query) {
  return /(?:^|\s)site:(?:www\.)?(?:facebook\.com|instagram\.com|tiktok\.com|t\.me|x\.com|twitter\.com|linkedin\.com|youtube\.com|pinterest\.com)/i.test(String(query || ""));
}

const TOPIC_RELATED_TERMS = {
  education: ["educational", "educator", "educators", "teacher", "teachers", "teaching", "school", "schools", "learning", "academic", "academics", "tutor", "tutors", "student", "students", "university", "universities", "college", "colleges"],
  fitness: ["exercise", "exercises", "workout", "workouts", "gym", "gyms", "training", "wellness", "bodybuilding"],
  technology: ["tech", "software", "developer", "developers", "programming", "computer", "computers", "artificial intelligence", "digital"],
  music: ["musician", "musicians", "song", "songs", "singer", "singers", "band", "bands", "audio", "instrument", "instruments"],
  travel: ["tourism", "tourist", "tourists", "vacation", "vacations", "trip", "trips", "traveler", "travelers", "destination", "destinations"],
  food: ["cooking", "cook", "recipe", "recipes", "cuisine", "culinary", "restaurant", "restaurants", "chef", "chefs"],
  business: ["entrepreneur", "entrepreneurs", "entrepreneurship", "startup", "startups", "company", "companies", "commerce"],
  marketing: ["advertising", "advertisement", "branding", "promotion", "social media", "content marketing"],
  photography: ["photo", "photos", "photographer", "photographers", "camera", "cameras", "videography"],
  gaming: ["game", "games", "gamer", "gamers", "videogame", "videogames", "esports"],
  beauty: ["makeup", "cosmetics", "skincare", "skin care", "salon", "salons"],
  fashion: ["style", "clothing", "outfit", "outfits", "apparel", "designer"],
  parenting: ["parent", "parents", "family", "families", "childcare", "mother", "father"],
  health: ["wellness", "healthcare", "medical", "medicine", "nutrition", "fitness"],
  "real estate": ["realty", "property", "properties", "realtor", "realtors", "housing"]
};

function topicWordVariants(word) {
  const normalized = String(word || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!normalized) return [];
  const variants = new Set([normalized, ...(TOPIC_RELATED_TERMS[normalized] || [])]);
  // Add conservative spelling/inflection forms for topics not in the curated list.
  if (normalized.length > 4) {
    if (normalized.endsWith("ies")) variants.add(normalized.slice(0, -3) + "y");
    if (normalized.endsWith("s") && !normalized.endsWith("ss")) variants.add(normalized.slice(0, -1));
    if (normalized.endsWith("ing") && normalized.length > 6) {
      const stem = normalized.slice(0, -3);
      variants.add(stem);
      variants.add(stem + "e");
    }
    if (normalized.endsWith("ed") && normalized.length > 5) variants.add(normalized.slice(0, -2));
    if (normalized.endsWith("y")) variants.add(normalized.slice(0, -1) + "ies");
    else variants.add(normalized + "s");
  }
  return Array.from(variants).slice(0, 24);
}

function hasTopicVariant(text, variant) {
  const normalizedText = String(text || "").toLowerCase();
  const normalizedVariant = String(variant || "").toLowerCase();
  if (!normalizedVariant) return false;
  if (normalizedVariant.includes(" ")) return normalizedText.includes(normalizedVariant);
  return normalizedText.split(/[^a-z0-9]+/).includes(normalizedVariant);
}

function topicMatches(query, title, description) {
  const terms = topicTerms(query);
  if (!terms.length) return true;
  const groups = terms.map(topicWordVariants);
  const titleText = String(title || "").toLowerCase();
  const descriptionText = String(description || "").toLowerCase();
  const matchesGroup = function (text, variants) {
    return variants.some(function (variant) { return hasTopicVariant(text, variant); });
  };
  const titleMatches = groups.filter(function (variants) { return matchesGroup(titleText, variants); }).length;
  const descriptionMatches = groups.filter(function (variants) { return matchesGroup(descriptionText, variants); }).length;
  const required = terms.length === 1 ? 1 : Math.min(2, Math.ceil(terms.length / 2));
  return titleMatches >= required || (titleMatches > 0 && titleMatches + descriptionMatches >= required);
}

function buildRelatedTopicQuery(query) {
  const original = String(query || "").trim();
  if (!original) return "";
  const words = original.split(/\s+/);
  const variants = new Set([original]);
  for (let index = 0; index < words.length; index++) {
    const token = words[index];
    const normalized = token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
    const related = topicWordVariants(normalized).filter(function (candidate) { return candidate !== normalized; });
    for (const candidate of related) {
      const changed = words.slice();
      changed[index] = token.replace(normalized, candidate);
      variants.add(changed.join(" "));
      if (variants.size >= 12) break;
    }
    if (variants.size >= 12) break;
  }
  if (variants.size <= 1) return "";
  return "(" + Array.from(variants).map(function (variant) {
    return '"' + variant.replace(/"/g, "") + '"';
  }).join(" OR ") + ")";
}
function allowedDestinationUrl(value, platform, targetType) {
  let parsed;
  try {
    parsed = new URL(unwrapSearchUrl(value));
  } catch (_) {
    return "";
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (parsed.protocol !== "https:" || !host || parsed.username || parsed.password) return "";

  const domains = {
    facebook: ["facebook.com"],
    instagram: ["instagram.com"],
    tiktok: ["tiktok.com"],
    telegram: ["t.me"],
    x: ["x.com", "twitter.com"],
    linkedin: ["linkedin.com"],
    youtube: ["youtube.com", "youtu.be"],
    pinterest: ["pinterest.com"]
  };

  if (platform !== "other") {
    const allowed = domains[platform] || [];
    if (!allowed.some(function (domain) {
      return host === domain || host.endsWith("." + domain);
    })) return "";
  }

  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  if (platform === "telegram" && /^\/(?:share|i|proxy|login)(?:\/|$)/i.test(path)) return "";
  if (platform === "telegram" && /(?:^|&)start=/i.test(parsed.search.slice(1))) return "";
  if (platform === "instagram" && targetType === "profile") {
    if (!/^\/(?!p$|reel$|tv$|explore$|stories$|direct$|accounts$|about$|developer$)[^/]+$/i.test(path)) return "";
  }
  if (platform === "tiktok" && targetType === "profile") {
    if (!/^\/@[^/]+$/i.test(path)) return "";
  }
  if (platform === "x" && targetType === "profile") {
    if (!/^\/(?!i$|home$|explore$|search$|settings$|messages$|notifications$|compose$|intent$|share$|hashtag$)[^/]+$/i.test(path)) return "";
  }
  if (platform === "x" && targetType === "community") {
    if (!/^\/i\/communities\/[^/]+$/i.test(path)) return "";
  }
  if (platform === "linkedin" && targetType === "page") {
    if (!/^\/(company|school)\/[^/]+/i.test(path)) return "";
  }
  if (platform === "linkedin" && targetType === "group") {
    if (!/^\/groups\/[^/]+/i.test(path)) return "";
  }
  if (platform === "linkedin" && targetType === "profile") {
    if (!/^\/in\/[^/]+/i.test(path)) return "";
  }
  if (platform === "youtube" && targetType === "channel") {
    if (!/^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)$/i.test(path)) return "";
  }
  if (platform === "pinterest" && targetType === "profile") {
    if (!/^\/(?!pin$|ideas$|_created$|_saved$)[^/]+$/i.test(path)) return "";
  }
  if (platform === "pinterest" && targetType === "board") {
    if (!/^\/(?!pin\/)[^/]+\/[^/]+$/i.test(path)) return "";
  }

  if (platform === "facebook" && targetType === "group") {
    const group = parsed.pathname.match(/^\/groups\/([^/]+)/i);
    if (!group) return "";
    // Search engines often return individual posts as group results.
    // Normalize each to the canonical group home URL.
    parsed.pathname = "/groups/" + group[1] + "/";
    parsed.search = "";
  }
  if (platform === "facebook" && targetType === "page" && /\/groups(?:\/|$)/i.test(parsed.pathname)) return "";
  // Tracking parameters and trailing slashes must not create duplicate destinations.
  if (platform !== "telegram") parsed.search = "";
  if (platform === "tiktok" || platform === "x" || platform === "linkedin" || platform === "pinterest") {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  }
  parsed.hash = "";
  return parsed.href;
}

function xmlTagValue(source, tag) {
  const match = String(source || "").match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + "\\s*>", "i"));
  if (!match) return "";
  return stripMarkup(match[1].replace(/^<!\[CDATA\[/i, "").replace(/\]\]>$/i, ""));
}

function extractRssResults(xml) {
  const source = String(xml || "");
  if (!/<rss\b/i.test(source) && !/<channel\b/i.test(source)) {
    throw new Error("Bing RSS returned an invalid feed instead of search results");
  }
  return Array.from(source.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi))
    .map(function (match) {
      const item = match[1];
      return {
        title: xmlTagValue(item, "title"),
        url: xmlTagValue(item, "link"),
        snippet: xmlTagValue(item, "description")
      };
    })
    .filter(function (item) { return item.title && item.url; });
}

async function fetchPuriliPage(query, page) {
  const url = new URL("https://puri.li/api/search");
  url.searchParams.set("q", query);
  url.searchParams.set("page", String(page));
  // Preserve search operators such as site: instead of allowing query correction to rewrite them.
  url.searchParams.set("exact", "1");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url.toString(), {
      headers: {
        "accept": "application/json",
        "user-agent": "smpost-search-api/1.0"
      },
      signal: controller.signal,
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!response.ok) {
      throw new Error("Purili search returned HTTP " + response.status);
    }
    let payload;
    try {
      payload = await response.json();
    } catch (_) {
      throw new Error("Purili returned invalid JSON");
    }
    if (!payload || !Array.isArray(payload.results)) {
      throw new Error("Purili response did not contain a results array");
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchPuriliContext(sourceUrl) {
  const url = new URL("https://puri.li/api/context");
  url.searchParams.set("url", sourceUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url.toString(), {
      headers: { "accept": "application/json", "user-agent": "smpost-search-api/1.0" },
      signal: controller.signal,
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!response.ok) return null;
    const payload = await response.json();
    if (!payload || typeof payload !== "object") return null;
    return payload;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function safePublicDirectoryUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || "")); } catch (_) { return ""; }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (parsed.protocol !== "https:" || !host || parsed.username || parsed.password) return "";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) return "";
  return parsed.href;
}

async function fetchPublicDirectoryHtml(sourceUrl) {
  sourceUrl = safePublicDirectoryUrl(sourceUrl);
  if (!sourceUrl) return "";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(sourceUrl, {
      headers: {
        "accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "accept-language": "en-US,en;q=0.8",
        "user-agent": "Mozilla/5.0 (compatible; smpost-search-api/1.0)"
      },
      redirect: "follow",
      signal: controller.signal,
      cf: { cacheTtl: 300, cacheEverything: false }
    });
    if (!response.ok) return "";
    const contentType = response.headers.get("content-type") || "";
    if (!/html|xhtml/i.test(contentType)) return "";
    return (await response.text()).slice(0, 1500000);
  } catch (_) {
    return "";
  } finally {
    clearTimeout(timeout);
  }
}

function extractDestinationLinks(value) {
  const text = decodeEntities(String(value || ""));
  const pattern = /(?:https?:\/\/)?(?:www\.)?(?:facebook\.com|instagram\.com|tiktok\.com|t\.me|x\.com|twitter\.com|linkedin\.com|youtube\.com|youtu\.be|pinterest\.com)\/[^\s"'<>]+/gi;
  return Array.from(text.matchAll(pattern)).map(function (match) {
    const raw = match[0].replace(/[.,;:!?]+$/g, "").replace(/[)\]}]+$/g, "");
    return /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
  });
}

function extractGoogleResults(html) {
  const source = String(html || "");
  if (/\/sorry\/|unusual traffic|captcha/i.test(source)) throw new Error("Google search challenged this request");
  const results = [];
  for (const match of source.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    if (!/<h3\b/i.test(body)) continue;
    const hrefMatch = attrs.match(/\bhref\s*=\s*(["'])(.*?)\1/i);
    if (!hrefMatch) continue;
    const titleMatch = body.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripMarkup(titleMatch ? titleMatch[1] : body);
    const url = unwrapSearchUrl(decodeEntities(hrefMatch[2]));
    if (title && url) results.push({ title, url, snippet: stripMarkup(body).slice(0, 600) });
  }
  return results;
}

function extractBingResults(html) {
  const source = String(html || "");
  if (/captcha|verify you are human|temporarily blocked/i.test(source)) throw new Error("Bing search challenged this request");
  const results = [];
  for (const block of source.matchAll(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li\s*>/gi)) {
    const item = block[1] || "";
    const anchor = item.match(/<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const hrefMatch = anchor[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i);
    if (!hrefMatch) continue;
    const title = stripMarkup(anchor[2]);
    const paragraph = item.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const url = unwrapSearchUrl(decodeEntities(hrefMatch[2]));
    if (title && url) results.push({ title, url, snippet: stripMarkup(paragraph ? paragraph[1] : "").slice(0, 600) });
  }
  return results;
}

function extractJinaResults(text) {
  const source = String(text || "");
  const results = [];
  const seen = new Set();
  for (const match of source.matchAll(/\[([^\]]{1,240})\]\((https?:\/\/[^)\s]+)\)/g)) {
    const title = stripMarkup(match[1]);
    const url = unwrapSearchUrl(decodeEntities(match[2]));
    if (title && url && !seen.has(url)) {
      seen.add(url);
      results.push({ title, url, snippet: "" });
    }
  }
  // Reader output can also include plain destination URLs in its extracted text.
  for (const match of source.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const url = unwrapSearchUrl(decodeEntities(match[0].replace(/[.,;:!?]+$/g, "")));
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const before = source.slice(Math.max(0, match.index - 220), match.index);
    const title = before.split("\n").map(function (line) { return line.replace(/^[#>*\-\s]+/, "").trim(); }).filter(Boolean).slice(-2).join(" ").slice(-240);
    results.push({ title: title || url, url, snippet: before.slice(-500) });
  }
  return results;
}

async function fetchSearxSearchPage(query) {
  // Public instances differ in uptime and whether JSON output is enabled.
  // Try two independently monitored instances if one blocks the Worker.
  const instances = ["https://search.jeremyh.xyz", "https://shrt.win", "https://searx.ononoki.org"];
  const failures = [];
  for (const base of instances) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    try {
      const url = new URL(base + "/search");
      url.searchParams.set("q", query);
      url.searchParams.set("format", "json");
      url.searchParams.set("language", "en");
      const response = await fetch(url.toString(), {
        headers: { "accept": "application/json", "accept-language": "en-US,en;q=0.9", "user-agent": "Mozilla/5.0 (compatible; smpost-search-api/1.0)" },
        signal: controller.signal,
        cf: { cacheTtl: 0, cacheEverything: false }
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      let payload;
      try { payload = await response.json(); }
      catch (_) { throw new Error("JSON output is disabled or the response is not JSON"); }
      if (!payload || !Array.isArray(payload.results)) throw new Error("Response did not contain a results array");
      return payload.results.map(function (item) {
        return { title: String(item.title || item.url || "").slice(0, 240), url: String(item.url || ""), snippet: String(item.content || item.snippet || "").slice(0, 600) };
      }).filter(function (item) { return item.title && item.url; });
    } catch (error) {
      failures.push(base.replace(/^https:\/\//, "") + ": " + String(error && error.message ? error.message : "request failed"));
    } finally { clearTimeout(timeout); }
  }
  throw new Error("All public SearXNG instances failed: " + failures.join("; ").slice(0, 180));
}

async function fetchFallbackSearchPage(provider, query) {
  if (provider === "searxng") return fetchSearxSearchPage(query);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    if (provider.startsWith("jina")) {
      const engine = provider === "jina-bing" ? "https://www.bing.com/search" :
        provider === "jina-yahoo" ? "https://search.yahoo.com/search" :
        provider === "jina-brave" ? "https://search.brave.com/search" :
        "https://www.google.com/search";
      const url = new URL("https://r.jina.ai/" + engine);
      url.searchParams.set(provider === "jina-yahoo" ? "p" : "q", query);
      url.searchParams.set("num", "50");
      url.searchParams.set("hl", "en");
      const response = await fetch(url.toString(), {
        headers: { "accept": "text/plain", "x-no-cache": "true", "user-agent": "smpost-search-api/1.0" },
        signal: controller.signal,
        cf: { cacheTtl: 0, cacheEverything: false }
      });
      if (!response.ok) throw new Error("Jina Reader returned HTTP " + response.status);
      return extractJinaResults(await response.text());
    }

    const url = new URL(provider === "google" ? "https://www.google.com/search" : "https://www.bing.com/search");
    url.searchParams.set("q", query);
    if (provider === "google") {
      url.searchParams.set("num", "50");
      url.searchParams.set("hl", "en");
      url.searchParams.set("filter", "0");
    } else {
      url.searchParams.set("count", "50");
      url.searchParams.set("setlang", "en-US");
    }
    const response = await fetch(url.toString(), {
      headers: {
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      },
      signal: controller.signal,
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!response.ok) throw new Error(provider + " search returned HTTP " + response.status);
    const html = await response.text();
    return provider === "google" ? extractGoogleResults(html) : extractBingResults(html);
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchRedditDestinationResults(query, platform, targetType, limit, diagnostics) {
  const labels = {
    facebook: "Facebook groups", instagram: "Instagram accounts", tiktok: "TikTok creators",
    telegram: targetType === "channel" ? "Telegram channels" : "Telegram groups",
    x: targetType === "community" ? "X communities" : "X profiles",
    linkedin: targetType === "group" ? "LinkedIn groups" : targetType === "profile" ? "LinkedIn profiles" : "LinkedIn company pages",
    youtube: "YouTube channels", pinterest: targetType === "board" ? "Pinterest boards" : "Pinterest profiles"
  };
  const destinationLabel = labels[platform] || (platform + " " + targetType);
  const searches = [
    { host: "www.reddit.com", q: query + " " + destinationLabel },
    { host: "old.reddit.com", q: query + " " + destinationLabel + " public community account" }
  ];
  for (const search of searches) {
    const url = new URL("https://" + search.host + "/search.json");
    url.searchParams.set("q", search.q);
    url.searchParams.set("limit", "50");
    url.searchParams.set("sort", "relevance");
    url.searchParams.set("raw_json", "1");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);
    try {
      const response = await fetch(url.toString(), {
        headers: {
          "accept": "application/json",
          "user-agent": "Mozilla/5.0 (compatible; smpost-search-api/1.0; public destination discovery)"
        },
        signal: controller.signal,
        cf: { cacheTtl: 300, cacheEverything: true }
      });
      if (!response.ok) {
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Reddit", status: "error", result_count: 0, detail: search.host + " returned HTTP " + response.status });
        continue;
      }
      const payload = await response.json();
      const posts = payload && payload.data && Array.isArray(payload.data.children) ? payload.data.children : [];
      const results = [];
      const seen = new Set();
      for (const child of posts) {
        const post = child && child.data ? child.data : {};
        const title = String(post.title || "").slice(0, 240);
        const body = String(post.selftext || "");
        if (!topicMatches(query, title, body)) continue;
        const candidates = [String(post.url || ""), ...extractDestinationLinks(body)];
        for (const candidate of candidates) {
          const canonical = allowedDestinationUrl(candidate, platform, targetType);
          if (!canonical || seen.has(canonical)) continue;
          seen.add(canonical);
          results.push({
            title: title || canonical,
            url: canonical,
            snippet: body.slice(0, 600)
          });
          if (results.length >= limit) {
            if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Reddit", status: "ok", result_count: results.length });
            return results;
          }
        }
      }
      if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Reddit", status: "ok", result_count: results.length });
      if (results.length) return results;
    } catch (error) {
      if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Reddit", status: "error", result_count: 0, detail: String(error && error.message ? error.message : "Reddit search failed").slice(0, 160) });
      // Try the alternate public Reddit hostname/query below.
    } finally {
      clearTimeout(timeout);
    }
  }
  return [];
}

async function fetchFacebookPublicGroups(query, limit, diagnostics) {
  const url = new URL("https://www.facebook.com/search/groups/");
  url.searchParams.set("q", query);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetch(url.toString(), {
      headers: {
        "accept": "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.9",
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
      },
      signal: controller.signal,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!response.ok) {
      if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Facebook public search", status: "error", result_count: 0, detail: "Facebook returned HTTP " + response.status });
      return [];
    }
    const html = await response.text();
    const results = [];
    const seen = new Set();
    for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]{0,1800}?)<\/a\s*>/gi)) {
      const hrefMatch = (match[1] || "").match(/\bhref\s*=\s*(["'])(.*?)\1/i);
      if (!hrefMatch) continue;
      const canonical = allowedDestinationUrl(unwrapSearchUrl(decodeEntities(hrefMatch[2])), "facebook", "group");
      if (!canonical || seen.has(canonical)) continue;
      const title = stripMarkup(match[2]).slice(0, 240);
      const snippet = stripMarkup(html.slice(Math.max(0, match.index - 250), match.index + match[0].length + 250)).slice(0, 600);
      if (!topicMatches(query, title, snippet)) continue;
      seen.add(canonical);
      results.push({ title: title || "Facebook public group", url: canonical, snippet });
      if (results.length >= limit) return results;
    }
    for (const rawUrl of extractDestinationLinks(html)) {
      const canonical = allowedDestinationUrl(rawUrl, "facebook", "group");
      if (!canonical || seen.has(canonical)) continue;
      const index = html.indexOf(rawUrl);
      const snippet = stripMarkup(html.slice(Math.max(0, index - 250), index + rawUrl.length + 250)).slice(0, 600);
      if (!topicMatches(query, "", snippet)) continue;
      seen.add(canonical);
      results.push({ title: "Facebook public group", url: canonical, snippet });
      if (results.length >= limit) break;
    }
    if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Facebook public search", status: "ok", result_count: results.length });
    return results;
  } catch (error) {
    if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Facebook public search", status: "error", result_count: 0, detail: String(error && error.message ? error.message : "Facebook search failed").slice(0, 160) });
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function searchPublicWeb(query, limit, platform, targetType, topicQuery, diagnostics, allowFallback) {
  const relevanceQuery = topicQuery || query;
  const sourcePages = [];
  const sourceSeen = new Set();
  const directResults = [];
  const directSeen = new Set();
  // Bound upstream fetches to prevent large requests exhausting the
  // Workers per-invocation subrequest budget during broad-query retries.
  const maxPages = limit > 100
    ? Math.min(10, Math.max(1, Math.ceil(limit / 40) + 2))
    : Math.min(4, Math.max(1, Math.ceil(limit / 25) + 1));

  for (let page = 1; page <= maxPages && sourcePages.length < limit; page++) {
    let payload;
    try {
      payload = await fetchPuriliPage(query, page);
      if (Array.isArray(diagnostics)) diagnostics.push({
        provider: "Purili", status: "ok", result_count: payload.results.length,
        samples: payload.results.slice(0, 5).map(function (item) {
          return { title: String(item.title || "").slice(0, 180), url: String(item.url || "").slice(0, 300), description: String(item.description || "").slice(0, 240) };
        })
      });
    } catch (error) {
      if (Array.isArray(diagnostics)) diagnostics.push({ provider: "Purili", status: "error", result_count: 0, detail: String(error && error.message ? error.message : "Purili search failed").slice(0, 160) });
      // Purili is one provider, not a hard dependency. Continue to other
      // indexes when it is unavailable rather than aborting discovery.
      break;
    }
    for (const item of payload.results) {
      const sourceUrl = String(item && item.url || "").trim();
      if (!sourceUrl || sourceSeen.has(sourceUrl)) continue;
      sourceSeen.add(sourceUrl);
      const directUrl = allowedDestinationUrl(sourceUrl, platform, targetType);
      if (directUrl && (isPlatformScopedQuery(query) || topicMatches(relevanceQuery, item.title, item.description)) && !directSeen.has(directUrl)) {
        directSeen.add(directUrl);
        directResults.push({
          title: String(item.title || directUrl).slice(0, 240),
          url: directUrl,
          snippet: String(item.description || "").slice(0, 600)
        });
      } else if (!directUrl) {
        sourcePages.push({
          url: sourceUrl,
          title: String(item.title || sourceUrl).slice(0, 240),
          description: String(item.description || "").slice(0, 600)
        });
      }
      if (directResults.length >= limit || sourcePages.length >= limit) break;
    }
    if (payload.hasNext !== true || payload.results.length === 0) break;
  }

  if (directResults.length >= limit || platform === "other") {
    return directResults.slice(0, limit);
  }

  // Social profiles and groups are often linked from indexed directories and
  // creator roundups rather than indexed as standalone pages. Read those
  // already-indexed pages and extract only canonical links on the requested platform.
  const contextLimit = Math.min(4, Math.max(2, Math.ceil(limit / 75)));
  const sourceBatch = sourcePages.slice(0, contextLimit);
  const htmlPages = await Promise.all(sourceBatch.map(async function (source) {
    return { source, html: await fetchPublicDirectoryHtml(source.url) };
  }));

  if (Array.isArray(diagnostics) && sourceBatch.length) diagnostics.push({
    provider: "Purili directory pages", status: "ok",
    result_count: htmlPages.filter(function (entry) { return !!entry.html; }).length,
    samples: htmlPages.map(function (entry) {
      return { title: entry.source.title, url: entry.source.url, html_chars: entry.html.length, destination_links: extractDestinationLinks(entry.html).length };
    }).slice(0, 5)
  });
  for (const entry of htmlPages) {
    const candidates = [];
    if (entry.html) {
      for (const match of entry.html.matchAll(/\bhref\s*=\s*(["'])(.*?)\1/gi)) {
        const href = decodeEntities(match[2] || "").trim();
        if (!href || /^(?:javascript:|mailto:|tel:|#)/i.test(href)) continue;
        try { candidates.push(new URL(href, entry.source.url).href); } catch (_) {}
      }
      candidates.push(...extractDestinationLinks(entry.html));
    }

    // Some indexed directories expose links only in their extracted text.
    // Call Context only when the live HTML did not contain any destination URL.
    if (!candidates.length) {
      const context = await fetchPuriliContext(entry.source.url);
      if (context) {
        const contextText = [
          context.content || "",
          context.summary || "",
          ...(Array.isArray(context.passages) ? context.passages : [])
        ].join("\n");
        candidates.push(...extractDestinationLinks(contextText));
      }
    }

    for (const rawUrl of candidates) {
      const canonical = allowedDestinationUrl(rawUrl, platform, targetType);
      if (!canonical || !(isPlatformScopedQuery(query) || topicMatches(relevanceQuery, entry.source.title, entry.source.description)) || directSeen.has(canonical)) continue;
      directSeen.add(canonical);
      directResults.push({
        title: entry.source.title + " — " + new URL(canonical).pathname.replace(/\/+$/, ""),
        url: canonical,
        snippet: entry.source.description || ("Found on indexed page: " + entry.source.title)
      });
      if (directResults.length >= limit) return directResults.slice(0, limit);
    }
  }
  if (allowFallback !== false && directResults.length < limit) {
    // Public search engines often return directory/article pages rather than
    // the social destination URL itself. Inspect a small number of relevant
    // pages and extract only links matching the requested network and type.
    // Apply the selected platform/type restriction to fallback web indexes too.
    // Without this, the fallback engines return broad articles (for example,
    // gym directories) that cannot satisfy a request for actual social profiles.
    const platformScope = SEARCH_SCOPES[platform + ":" + targetType] || "";
    const fallbackQuery = platformScope && !isPlatformScopedQuery(query)
      ? (platformScope + " " + query).trim()
      : query;
    const providers = ["google", "bing", "jina-google", "jina-brave", "searxng"];
    const fallbackBatches = await Promise.all(providers.map(async function (provider) {
      try {
        const pageResults = await fetchFallbackSearchPage(provider, fallbackQuery);
        if (Array.isArray(diagnostics)) diagnostics.push({
          provider: provider, status: "ok", result_count: pageResults.length,
          samples: pageResults.slice(0, 5).map(function (item) {
            return { title: String(item.title || "").slice(0, 180), url: String(item.url || "").slice(0, 300), snippet: String(item.snippet || "").slice(0, 240) };
          })
        });
        return pageResults;
      } catch (error) {
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: provider, status: "error", result_count: 0, detail: String(error && error.message ? error.message : "Search request failed").slice(0, 160) });
        return [];
      }
    }));
    const fallbackDirectoryPages = [];
    const fallbackDirectorySeen = new Set();
    for (const pageResults of fallbackBatches) {
      for (const item of pageResults) {
        const canonical = allowedDestinationUrl(item.url, platform, targetType);
        if (canonical && (isPlatformScopedQuery(fallbackQuery) || topicMatches(relevanceQuery, item.title, item.snippet)) && !directSeen.has(canonical)) {
          directSeen.add(canonical);
          directResults.push({ title: String(item.title || canonical).slice(0, 240), url: canonical, snippet: String(item.snippet || "").slice(0, 600) });
        } else if (!canonical && topicMatches(relevanceQuery, item.title, item.snippet)) {
          const sourceUrl = safePublicDirectoryUrl(item.url);
          if (sourceUrl && !fallbackDirectorySeen.has(sourceUrl)) {
            fallbackDirectorySeen.add(sourceUrl);
            fallbackDirectoryPages.push({
              url: sourceUrl,
              title: String(item.title || sourceUrl).slice(0, 240),
              description: String(item.snippet || "").slice(0, 600)
            });
          }
        }
        if (directResults.length >= limit) break;
      }
      if (directResults.length >= limit) break;
    }

    // Fetch the strongest matching directory pages concurrently; never add
    // the directory itself as a destination, only its validated social links.
    const directoryLimit = Math.min(3, Math.max(1, Math.ceil(limit / 75)));
    const directoryHtml = await Promise.all(fallbackDirectoryPages.slice(0, directoryLimit).map(async function (source) {
      return { source, html: await fetchPublicDirectoryHtml(source.url) };
    }));
    if (Array.isArray(diagnostics) && fallbackDirectoryPages.length) diagnostics.push({
      provider: "Web directory pages", status: "ok",
      result_count: directoryHtml.filter(function (entry) { return !!entry.html; }).length,
      samples: directoryHtml.map(function (entry) {
        return { title: entry.source.title, url: entry.source.url, html_chars: entry.html.length, destination_links: extractDestinationLinks(entry.html).length };
      }).slice(0, 5)
    });
    for (const entry of directoryHtml) {
      if (!entry.html) continue;
      const candidates = [];
      for (const match of entry.html.matchAll(/\bhref\s*=\s*(["'])(.*?)\1/gi)) {
        const href = decodeEntities(match[2] || "").trim();
        if (!href || /^(?:javascript:|mailto:|tel:|#)/i.test(href)) continue;
        try { candidates.push(new URL(href, entry.source.url).href); } catch (_) {}
      }
      candidates.push(...extractDestinationLinks(entry.html));
      for (const rawUrl of candidates) {
        const canonical = allowedDestinationUrl(rawUrl, platform, targetType);
        if (!canonical || directSeen.has(canonical)) continue;
        directSeen.add(canonical);
        directResults.push({
          title: entry.source.title + " — " + new URL(canonical).pathname.replace(/\/+$/, ""),
          url: canonical,
          snippet: entry.source.description || ("Found on public directory: " + entry.source.title)
        });
        if (directResults.length >= limit) break;
      }
      if (directResults.length >= limit) break;
    }
  }
  if (allowFallback !== false && directResults.length < limit) {
    const redditResults = await fetchRedditDestinationResults(relevanceQuery, platform, targetType, limit - directResults.length, diagnostics);
    for (const item of redditResults) {
      if (directSeen.has(item.url)) continue;
      directSeen.add(item.url);
      directResults.push(item);
      if (directResults.length >= limit) break;
    }
  }
  if (allowFallback !== false && directResults.length < limit && platform === "facebook") {
    const facebookResults = await fetchFacebookPublicGroups(relevanceQuery, limit - directResults.length, diagnostics);
    for (const item of facebookResults) {
      if (directSeen.has(item.url)) continue;
      directSeen.add(item.url);
      directResults.push(item);
      if (directResults.length >= limit) break;
    }
  }
  return directResults.slice(0, limit);
}

function summarizeSearchSources(attempts) {
  const providers = new Map();
  for (const attempt of (Array.isArray(attempts) ? attempts : [])) {
    const current = providers.get(attempt.provider) || { provider: attempt.provider, successful_calls: 0, failed_calls: 0, raw_results: 0, last_error: "", samples: [] };
    if (attempt.status === "ok") {
      current.successful_calls += 1;
      current.raw_results += Number(attempt.result_count || 0);
      if (Array.isArray(attempt.samples)) current.samples = current.samples.concat(attempt.samples).slice(0, 8);
    } else {
      current.failed_calls += 1;
      current.last_error = String(attempt.detail || "Provider request failed").slice(0, 160);
    }
    providers.set(attempt.provider, current);
  }
  const summary = Array.from(providers.values());
  return {
    available_count: summary.filter(function (item) { return item.successful_calls > 0; }).length,
    failed_count: summary.filter(function (item) { return item.failed_calls > 0 && item.successful_calls === 0; }).length,
    providers: summary
  };
}

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);

    if (origin && origin !== ALLOWED_ORIGIN) {
      return responseJson({ error: "Origin not allowed." }, 403, origin);
    }

    if (request.method === "OPTIONS") {
      return responseJson({ ok: true }, 204, origin);
    }
    if (request.method !== "GET") {
      return responseJson({ error: "Method not allowed." }, 405, origin);
    }

    if (url.pathname === "/api/status") {
      const status = {
        ok: true,
        service: "smpost-search-api",
        search_configured: true,
        search_provider: "Public search indexes (Purili, Google, Bing, Jina, SearXNG, Reddit)"
      };
      // Optional live probe used by deployment validation; normal status checks stay cheap.
      if (url.searchParams.get("probe") === "1") {
        try {
          const probeQuery = String(url.searchParams.get("q") || "OpenAI").trim().slice(0, 100);
          const probePlatform = String(url.searchParams.get("platform") || "other").toLowerCase();
          const probeType = String(url.searchParams.get("type") || "other").toLowerCase();
          const probeHints = {
            "facebook:group": "Facebook public groups",
            "instagram:profile": "Instagram accounts",
            "tiktok:profile": "TikTok creators",
            "telegram:group": "Telegram groups",
            "x:profile": "X Twitter profiles",
            "linkedin:page": "LinkedIn company pages"
          };
          const hint = probeHints[probePlatform + ":" + probeType] || "";
          const rawQuery = String(url.searchParams.get("raw_query") || (probeQuery + " " + hint).trim()).trim().slice(0, 180);
          const rawProbeResults = await searchPublicWeb(rawQuery, 10, "other", "other");
          const acceptedProbeResults = rawProbeResults.map(function (item) {
            const acceptedUrl = allowedDestinationUrl(item.url, probePlatform, probeType);
            return {
              title: item.title,
              url: item.url,
              domain: new URL(item.url).hostname,
              accepted_url: acceptedUrl || null
            };
          }).filter(function (item) { return !!item.accepted_url; });
          status.provider_probe = {
            ok: rawProbeResults.length > 0,
            query: probeQuery,
            raw_query: rawQuery,
            platform: probePlatform,
            type: probeType,
            raw_result_count: rawProbeResults.length,
            accepted_result_count: acceptedProbeResults.length,
            raw_samples: rawProbeResults.slice(0, 8).map(function (item) {
              return { title: item.title, url: item.url, domain: new URL(item.url).hostname };
            }),
            accepted_samples: acceptedProbeResults.slice(0, 8)
          };
        } catch (error) {
          status.provider_probe = {
            ok: false,
            error: String(error && error.message ? error.message : "Purili search probe failed").slice(0, 240)
          };
        }
      }
      return responseJson(status, 200, origin);
    }

    if (url.pathname !== "/api/discover") {
      return responseJson({ error: "Not found." }, 404, origin);
    }

    const query = String(url.searchParams.get("q") || "").trim().slice(0, 180);
    const location = String(url.searchParams.get("location") || "").trim().slice(0, 120);
    const platform = String(url.searchParams.get("platform") || "facebook").toLowerCase();
    const targetType = String(url.searchParams.get("type") || "group").toLowerCase();
    const requestedLimit = Number(url.searchParams.get("limit") || "20");

    if (!query) return responseJson({ error: "Enter a search topic." }, 400, origin);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 300) {
      return responseJson({ error: "Result limit must be between 1 and 300." }, 400, origin);
    }

    const scope = SEARCH_SCOPES[platform + ":" + targetType];
    if (scope === undefined) {
      return responseJson({ error: "This channel type is not configured for public search yet." }, 400, origin);
    }

    let searchQuery = (scope + " " + query + (location ? " " + location : "")).trim();
    if (platform === "facebook" && targetType === "page") searchQuery += " -site:facebook.com/groups";

    try {
      const candidateLimit = Math.min(300, requestedLimit * 5);
      const collect = (rawResults) => {
        const results = [];
        const seen = new Set();
        for (const item of rawResults) {
          const safeUrl = allowedDestinationUrl(item.url, platform, targetType);
          if (!safeUrl || seen.has(safeUrl)) continue;
          // A platform/domain match alone is not enough: require the requested
          // topic (or a curated related term) in the result title/snippet.
          if (!topicMatches(query, item.title, item.snippet)) continue;
          seen.add(safeUrl);
          results.push({
            title: item.title.slice(0, 240),
            url: safeUrl,
            snippet: item.snippet.slice(0, 600),
            domain: new URL(safeUrl).hostname
          });
          if (results.length >= requestedLimit) break;
        }
        return results;
      };

      const providerAttempts = [];
      let rawResults = await searchPublicWeb(searchQuery, candidateLimit, platform, targetType, query, providerAttempts, false);
      let results = collect(rawResults);
      let locationRelaxed = false;
      if (!results.length && location) {
        const broaderQuery = (scope + " " + query).trim();
        rawResults = await searchPublicWeb(broaderQuery, candidateLimit, platform, targetType, query, providerAttempts, false);
        results = collect(rawResults);
        locationRelaxed = results.length > 0;
      }
      // Retry without strict site: scope when the index interprets it too narrowly.
      // Returned URLs still pass the same strict platform/type validation.
      if (!results.length) {
        const hints = {
          "facebook:group": "Facebook public groups", "facebook:page": "Facebook pages",
          "instagram:profile": "Instagram accounts", "tiktok:profile": "TikTok creators",
          "telegram:group": "Telegram groups", "telegram:channel": "Telegram channels",
          "x:profile": "X Twitter profiles", "x:community": "X Twitter communities",
          "linkedin:page": "LinkedIn company pages", "linkedin:group": "LinkedIn groups",
          "linkedin:profile": "LinkedIn profiles", "youtube:channel": "YouTube channels",
          "pinterest:profile": "Pinterest profiles", "pinterest:board": "Pinterest boards"
        };
        const hint = hints[platform + ":" + targetType] || "";
        const naturalQuery = (query + " " + hint + (location && !locationRelaxed ? " " + location : "")).trim();
        rawResults = await searchPublicWeb(naturalQuery, candidateLimit, platform, targetType, query, providerAttempts, requestedLimit > 20 && !location);
        results = collect(rawResults);
        if (results.length < requestedLimit && requestedLimit <= 20) {
          // Add destination language without forcing an unrelated education/
          // teacher topic into searches for fitness, travel, music, and more.
          const expandedHints = {
            "facebook:group": "Facebook groups communities to join",
            "facebook:page": "Facebook pages",
            "instagram:profile": "Instagram accounts profiles creators",
            "tiktok:profile": "TikTok creators profiles",
            "telegram:group": "Telegram public groups invite links",
            "telegram:channel": "Telegram public channels"
          };
          const expandedQuery = (query + " " + (expandedHints[platform + ":" + targetType] || hint) +
            (location && !locationRelaxed ? " " + location : "")).trim();
          if (expandedQuery !== naturalQuery) {
            const expandedResults = collect(await searchPublicWeb(expandedQuery, candidateLimit, platform, targetType, query, providerAttempts, !location && requestedLimit <= 20));
            const known = new Set(results.map(function (item) { return item.url; }));
            for (const item of expandedResults) {
              if (!known.has(item.url)) { results.push(item); known.add(item.url); }
              if (results.length >= requestedLimit) break;
            }
          }
        }
        if (!results.length && location) {
          rawResults = await searchPublicWeb((query + " " + hint).trim(), candidateLimit, platform, targetType, query, providerAttempts, true);
          results = collect(rawResults);
          locationRelaxed = results.length > 0;
        }
      }

      let topicExpanded = false;
      const relatedTopicQuery = buildRelatedTopicQuery(query);
      if (relatedTopicQuery && results.length === 0) {
        const relatedSearchQuery = [
          scope,
          relatedTopicQuery,
          location && !locationRelaxed ? location : ""
        ].filter(Boolean).join(" ") + (platform === "facebook" && targetType === "page" ? " -site:facebook.com/groups" : "");
        rawResults = await searchPublicWeb(
          relatedSearchQuery,
          candidateLimit,
          platform,
          targetType,
          query,
          providerAttempts,
          true
        );
        const relatedResults = collect(rawResults);
        const known = new Set(results.map(function (item) { return item.url; }));
        for (const item of relatedResults) {
          if (!known.has(item.url)) {
            results.push(item);
            known.add(item.url);
            topicExpanded = true;
          }
          if (results.length >= requestedLimit) break;
        }
        if (results.length < requestedLimit && location && !locationRelaxed) {
          rawResults = await searchPublicWeb(
            [scope, relatedTopicQuery].filter(Boolean).join(" ") +
              (platform === "facebook" && targetType === "page" ? " -site:facebook.com/groups" : ""),
            candidateLimit,
            platform,
            targetType,
            query,
            providerAttempts,
            true
          );
          const broaderRelated = collect(rawResults);
          for (const item of broaderRelated) {
            if (!known.has(item.url)) {
              results.push(item);
              known.add(item.url);
              topicExpanded = true;
            }
            if (results.length >= requestedLimit) break;
          }
          if (topicExpanded) locationRelaxed = true;
        }
      }

      const searchSources = summarizeSearchSources(providerAttempts);
      if (!results.length && searchSources.available_count === 0) {
        return responseJson({
          error: "No public search provider is currently reachable. Please retry shortly.",
          detail: "All attempted public indexes failed or timed out. This is a provider outage, not a confirmed no-match result.",
          query: query, platform: platform, type: targetType,
          search_sources: searchSources
        }, 503, origin);
      }
      return responseJson({
        results: results,
        requested: requestedLimit,
        returned: results.length,
        query: query,
        location: location,
        location_relaxed: locationRelaxed,
        topic_expanded: topicExpanded,
        platform: platform,
        type: targetType,
        source: searchSources.providers.filter(function (item) { return item.successful_calls > 0; }).map(function (item) { return item.provider; }).join(", "),
        search_sources: searchSources
      }, 200, origin);
    } catch (error) {
      return responseJson({
        error: "Public search provider could not return results. Please retry.",
        detail: String(error && error.message ? error.message : "Upstream search error").slice(0, 240)
      }, 502, origin);
    }
  }
};
