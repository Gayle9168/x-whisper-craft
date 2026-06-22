## Goal

Zero-dollar version. This app handles UI, AI rewriting, drafts, and scheduling. **n8n** (self-hosted, free) handles every X call using your OAuth'd account — so no paid X API key is needed. Source content comes from free RSS/trend feeds, not X search.

## Architecture

```text
[ This App ]                 [ Your n8n ]               [ X ]
  fetch trends ── RSS ──►  (not involved)
  AI rewrite (Lovable AI)
  schedule (pg_cron)
       │
       └── webhook POST ───► "Post Tweet" workflow ──► X (OAuth2 node)
       ◄── { tweet_id, url } ◄──── response ──────────
```

The app never calls X directly. n8n's built-in X/Twitter OAuth2 node uses your logged-in account — no developer API key, no money.

## Source content: free RSS/trends (no X scraping)

X scraping is unreliable and against ToS, and Nitter mirrors are mostly dead. Use free AI-news feeds instead — each item already has title, link, and (usually) an image, which is exactly what your "source link → preview image" trick needs.

Default feeds (configurable in Settings):
- Hacker News front page RSS (`https://hnrss.org/frontpage`)
- TechCrunch AI (`https://techcrunch.com/category/artificial-intelligence/feed/`)
- The Verge AI (`https://www.theverge.com/ai-artificial-intelligence/rss/index.xml`)
- MIT Technology Review AI
- Google News RSS for `(LLM OR GPT OR Claude OR Gemini)` — free, no key
- Optional: Reddit `/r/LocalLLaMA/.rss`, `/r/MachineLearning/.rss`

Fetched server-side (no key needed), parsed, deduped, keyword-filtered, scored by recency + (HN points / Reddit upvotes when present), top N kept.

## What gets built in this app

### Backend (Lovable Cloud)

Tables (single-user, RLS gated by `app_admin` role):
- `runs` — query/feeds used, created_at, status.
- `posts` — `id, run_id, position, source_title, source_url, source_image, source_summary, source_score, refined_text, char_count, status (draft|scheduled|posted|failed), scheduled_at, posted_tweet_id, posted_url, error, timestamps`.
- `settings` — feeds list, keyword filter, rewrite system prompt, default stagger/jitter minutes, `n8n_post_webhook_url`.
- `secrets` (env): `N8N_WEBHOOK_SECRET` (HMAC shared with n8n), `SCHEDULER_SECRET`.

### Server functions (`createServerFn`, auth-gated)

- `fetchTrends({ runId? })` — pulls all enabled RSS feeds in parallel, dedupes by URL + title similarity, keyword-filters, scores, keeps top N, inserts `runs` + `posts` rows as drafts.
- `rewriteDraft({ postId })` / `rewriteAll({ runId })` — Lovable AI Gateway (`google/gemini-3-flash-preview`) rewrites `source_title + source_summary` into your voice, appends `🔗 <source_url>`, enforces ≤280 chars.
- `updateDraft({ postId, text })` — manual edits.
- `scheduleRun({ runId, firstAt, staggerMin, jitterMin })` — sets `scheduled_at` per row, status → `scheduled`.
- `publishNow({ postId })` — calls the n8n webhook (see below); writes back tweet id/url or error.

### Public scheduler route

`src/routes/api/public/run-scheduler.ts` (POST) — HMAC-verified, called every minute by pg_cron. Selects due `scheduled` posts (limit ~10), calls n8n webhook for each, updates row to `posted` or `failed`.

Migration installs `pg_cron` + `pg_net` and registers the 1-minute job pointing at `https://project--{id}.lovable.app/api/public/run-scheduler` with the secret header.

### Frontend (single-user)

Auth: email + password, first signup gets `app_admin` role, others blocked.

Routes under `_authenticated`:
- `/dashboard` — "Fetch Trends" button, runs sidebar, posts table (editable refined text, char count, status, scheduled time, posted URL, row actions: Rewrite / Edit / Post Now / Schedule). Realtime updates as cron publishes.
- `/settings` — manage feeds, keyword filter, rewrite prompt, stagger/jitter defaults, n8n webhook URL, "Test webhook" button.

shadcn/ui + Tailwind + semantic tokens in `src/styles.css`.

## n8n side (you build once, takes ~5 min)

Run n8n free locally or on a free tier (Railway free, Render free, Fly.io free, or your own machine). Create one workflow:

1. **Webhook node** (POST, path `/post-tweet`) — receives `{ text, post_id, signature }`.
2. **Function/Code node** — verifies HMAC-SHA256 of `text + post_id` against `N8N_WEBHOOK_SECRET` (shared with this app). Reject if mismatch.
3. **X/Twitter node** — operation "Create Tweet", text from the payload, credentials = your OAuth2 connection (you click "Connect my account" once in n8n; no API key).
4. **Respond to Webhook** — return `{ ok: true, tweet_id, url }` or `{ ok: false, error }`.

The app's Settings page will show you the exact JSON shape and HMAC algorithm to paste into the Code node.

## What's intentionally cut to stay $0

- **No X search** — replaced by free RSS/trends. (X search has no free tier.)
- **No Google Sheets sync** — in-app table is the control panel. We can add Sheets mirroring later via the free Google Sheets connector if you still want it.
- **No media uploads** — same as before, X preview image comes from the source link.

## Cost summary

| Item | Cost |
| --- | --- |
| Lovable Cloud DB + pg_cron + Edge | Free monthly Cloud allowance |
| Lovable AI rewrites (Gemini Flash) | Free monthly AI allowance |
| RSS fetches | Free, no key |
| n8n | Self-hosted free tier |
| X posting via n8n OAuth | Free (your account) |

## Build order

1. Enable Lovable Cloud, generate `N8N_WEBHOOK_SECRET` + `SCHEDULER_SECRET`.
2. Migrations: tables, RLS, `has_role`, pg_cron job.
3. Server functions (RSS fetcher, rewrite, schedule, publish-via-n8n) + public scheduler route.
4. Auth gate + Dashboard + Settings UI.
5. You set up the n8n workflow using the on-screen instructions on the Settings page, paste the webhook URL, click "Test", then start fetching trends.

Confirm and I'll switch to build mode and start with step 1.
