# smpost

Single-page social publishing workspace:

**https://riobase.github.io/socialpost/**

The repository remains \`riobase/socialpost\`. Do not rename it.

## Public destination search backend

The frontend is hosted by GitHub Pages, which serves static files and cannot run the Python API. The search API is implemented as a Cloudflare Worker in \`worker.mjs\`. It combines publicly indexed web results with links surfaced from public community posts; no separate Brave API key is required.

### One-time deployment connection

A hosting account and deployment authorization are required for any live backend. This repository is configured for Cloudflare Workers:

1. Create or sign in to a Cloudflare account and enable its free \`workers.dev\` subdomain under **Workers & Pages**.
2. In Cloudflare, create an account API token scoped to the same account as the account ID. It must include **Workers Scripts:Edit** to deploy the Worker and create its SQLite-backed Durable Object namespace. Copy the account ID from the Cloudflare dashboard.
3. In GitHub, open **riobase/socialpost → Settings → Secrets and variables → Actions**. Add these repository secrets:
   - CLOUDFLARE_API_TOKEN — the token from step 2.
   - CLOUDFLARE_ACCOUNT_ID — the matching Cloudflare account ID.
4. Open **Actions → Deploy smpost search backend → Run workflow**. The workflow verifies the Cloudflare token, deploys the Worker and provisions its SQLite-backed Durable Object queue.
5. Open **https://riobase.github.io/socialpost/**, paste that Worker URL into **Search backend URL**, and choose **Connect backend**.

After this one-time setup, pushes that change \`worker.mjs\` or \`wrangler.toml\` automatically redeploy the backend. The deployment workflow skips cleanly until the Cloudflare token and account ID exist; the schedule queue uses private browser-scoped tokens; Telegram publishing also needs the `TELEGRAM_BOT_TOKEN` secret. The URL is stored in this browser only.

Cloudflare's official deployment instructions: https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/\n\nThe queue uses SQLite-backed Durable Objects and persistent alarms: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ and https://developers.cloudflare.com/durable-objects/api/alarms/.\n\nThe queue is implemented with SQLite-backed Durable Objects and alarms, which persist jobs and wake the object at each scheduled time. Cloudflare docs: https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/ and https://developers.cloudflare.com/durable-objects/api/alarms/.

### Search options in the app

The destination finder supports several platform rows in one search. Choose Facebook, Instagram, TikTok, Telegram, X, LinkedIn, YouTube, Pinterest, or Other, with the destination type appropriate to that platform. Add another platform row to search several networks together. Each result has one checkbox: checking it immediately saves the destination and selects it for the post; unchecking it removes it from the current post selection. There is no separate Add-result action or second manual destination-add step.

The Worker combines the Purili public index, Google and Bing result pages, Jina Reader fallbacks for Google and Brave, SearXNG metasearch, Reddit public posts, and (for Facebook Groups) Facebook's publicly accessible group search page. Platform-scoped Purili results retain the search engine's ranked matches even when the short result snippet omits the topic, while every returned URL must still pass the strict platform and destination-type checks. SearXNG fallback tries multiple monitored public instances. Independent web providers run concurrently to reduce serial timeouts. Relevant results can also be public directory/article pages: the Worker fetches a small, bounded number of those pages and extracts only canonical links that pass the selected platform and destination-type validator. Directory pages themselves are never saved as social destinations. Every discovery response includes per-provider health details, so provider outages can be distinguished from genuine searches with no matching public results.

The optional location is included in each platform search. The requested result count is a maximum per platform; the Worker fetches up to five times that number of raw candidates before filtering and deduplicating destination links. Public search engines may still return fewer valid matches than requested.

Saved results retain their platform and destination type. Facebook post-result links are normalized to the parent group URL to avoid saving multiple posts from the same group as separate destinations.

### Scheduling in the app

The planner supports one date, a daily recurrence, or user-selected dates, plus a 24-hour grid from 00:00 to 23:00. Each checked hour creates a posting time. The planner submits text-only Telegram jobs to the Durable Object schedule queue using a per-browser capability token; only its SHA-256 hash is stored with each schedule. Daily schedules without an end date create seven days of jobs; a selected end date creates up to 365 days. Media uploads and automatic publishing on other social platforms are not enabled. Jobs can be queued before the Telegram publisher secret is configured, but they will not be delivered until that secret and the bot's channel permissions are in place. If a job reaches its time while the secret is missing, it is held and requeued after the secret is added and smpost reconnects.

### Search limitations

Search results are publicly indexed web pages or links shared in public community posts, filtered to the requested platform and destination type. They are not private social-network search APIs, do not include every group or profile, and cannot confirm whether a group accepts posts. The requested result count is a maximum, not a guarantee. Public providers may rate-limit or change their pages; the Worker reports provider availability with each search response.

## Publishing and scheduling

The page keeps the editable post plan and media in this browser, and submits each supported Telegram text-post schedule to a persistent Cloudflare Durable Object queue. Its alarm wakes at the due time even when the browser is closed. The queue records delivery state and Telegram's returned message ID.

The Worker includes a Telegram text-post adapter: it publishes to a public `t.me/<username>` channel/group through the Telegram Bot API, and retries temporary network, 429 and 5xx failures. Add the repository Actions secret `TELEGRAM_BOT_TOKEN` to enable delivery; the deployment workflow installs it as a Worker secret. The bot must already be a member and have permission to post. Private invite links, media posts, and channels/groups without a public username are not supported. Schedules can be queued without the secret, but they will not be delivered until the secret is present. If a job becomes due first, it is requeued after the secret is added and the app reconnects. Facebook, Instagram, TikTok, X, LinkedIn, YouTube and Pinterest still need their own approved API integrations and credentials; they are not auto-published. Adding a destination URL does not grant publishing permission. In particular, arbitrary Facebook Group auto-posting is not supported by Meta's current public publishing APIs. Do not enter social passwords, session cookies or two-factor codes in smpost.

## Tests

Python API tests (legacy backend):
\`\`\`bash
pip install -r requirements.txt
python -m unittest discover -s tests -v
\`\`\`

Search Worker tests:
\`\`\`bash
node --test tests/test_worker.mjs
\`\`\`


### Optional reliable search provider (recommended)

The Worker supports the official Brave Search API as a first-party JSON provider. It avoids HTML scraping of Google/Bing and Jina Reader, which can return HTTP 429/403 from serverless IP ranges.

1. Create a Brave Search API key at https://brave.com/search/api/.
2. In the Cloudflare dashboard, open **Workers & Pages → smpost-search-api → Settings → Variables and Secrets**.
3. Add a **Secret** named \`BRAVE_API_KEY\` with the key as its value. Never commit the key to GitHub or put it in the frontend.
4. Check \`/api/status\`; it reports \`brave_api_configured: true\` when the Worker can read the secret.

Brave currently advertises $5 in monthly free credits and $5 per 1,000 Web Search requests. API results still depend on what Brave has indexed; it cannot expose private Facebook groups or guarantee that every public group is indexed.
