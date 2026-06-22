// All app-internal server functions, gated by the admin role.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  fetchFeed,
  dedupe,
  filterByKeywords,
  scoreItems,
  type FeedSource,
} from "./feeds.server";
import { signPayload } from "./n8n.server";

const TWEET_MAX = 280;

async function getAdminContext(ctx: { supabase: any; userId: string }) {
  const { data: isAdmin, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "app_admin",
  });
  if (error) throw new Error(error.message);
  if (!isAdmin) throw new Error("Forbidden: admin only");
  return ctx;
}

async function ensureSettings(supabase: any, userId: string) {
  const { data, error } = await supabase
    .from("settings")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data;
  const { data: created, error: insErr } = await supabase
    .from("settings")
    .insert({ user_id: userId })
    .select("*")
    .single();
  if (insErr) throw new Error(insErr.message);
  return created;
}

export const getSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await getAdminContext(context);
    return ensureSettings(context.supabase, context.userId);
  });

export const updateSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (data: {
      feeds?: FeedSource[];
      keyword_filter?: string;
      rewrite_prompt?: string;
      stagger_min?: number;
      jitter_min?: number;
      n8n_post_webhook_url?: string | null;
      max_results?: number;
    }) => data,
  )
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    await ensureSettings(context.supabase, context.userId);
    const { data: updated, error } = await context.supabase
      .from("settings")
      .update(data)
      .eq("user_id", context.userId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return updated;
  });

export const listRuns = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await getAdminContext(context);
    const { data, error } = await context.supabase
      .from("runs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const listPosts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { runId: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const { data: posts, error } = await context.supabase
      .from("posts")
      .select("*")
      .eq("run_id", data.runId)
      .order("position", { ascending: true });
    if (error) throw new Error(error.message);
    return posts ?? [];
  });

export const fetchTrends = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await getAdminContext(context);
    const settings = await ensureSettings(context.supabase, context.userId);
    const feeds = (settings.feeds as FeedSource[]) ?? [];
    const max = settings.max_results ?? 10;
    const keywordCsv = settings.keyword_filter ?? "";

    const all = (await Promise.all(feeds.map(fetchFeed))).flat();
    const filtered = filterByKeywords(dedupe(all), keywordCsv);
    const scored = scoreItems(filtered).slice(0, max);

    if (scored.length === 0) {
      throw new Error(
        "No items matched. Check your feeds or relax the keyword filter in Settings.",
      );
    }

    const { data: run, error: runErr } = await context.supabase
      .from("runs")
      .insert({
        user_id: context.userId,
        label: `Trends ${new Date().toLocaleString()}`,
        feeds_used: feeds as any,
        status: "completed",
      })
      .select("*")
      .single();
    if (runErr) throw new Error(runErr.message);

    const rows = scored.map((it, i) => ({
      user_id: context.userId,
      run_id: run.id,
      position: i + 1,
      source_title: it.title,
      source_url: it.link,
      source_image: it.image,
      source_summary: it.summary,
      source_score: it.score,
      status: "draft",
    }));
    const { error: insErr } = await context.supabase.from("posts").insert(rows);
    if (insErr) throw new Error(insErr.message);
    return run;
  });

async function callLovableAi(prompt: string, system: string): Promise<string> {
  const key = process.env.LOVABLE_API_KEY;
  if (!key) throw new Error("LOVABLE_API_KEY not configured");
  const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Lovable-API-Key": key,
    },
    body: JSON.stringify({
      model: "google/gemini-3-flash-preview",
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (res.status === 429) throw new Error("AI rate limit hit — wait a moment and retry.");
  if (res.status === 402) throw new Error("AI credits exhausted on this workspace.");
  if (!res.ok) throw new Error(`AI gateway error ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return (json.choices?.[0]?.message?.content ?? "").trim();
}

function clampTweet(text: string, link: string): { text: string; charCount: number } {
  const suffix = ` 🔗 ${link}`;
  const budget = TWEET_MAX - suffix.length;
  const cleaned = text.replace(/\s+/g, " ").trim().replace(/^["']|["']$/g, "");
  const trimmed =
    cleaned.length <= budget ? cleaned : cleaned.slice(0, Math.max(0, budget - 1)).trimEnd() + "…";
  const out = trimmed + suffix;
  return { text: out, charCount: out.length };
}

export const rewriteDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { postId: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const settings = await ensureSettings(context.supabase, context.userId);
    const { data: post, error } = await context.supabase
      .from("posts")
      .select("*")
      .eq("id", data.postId)
      .single();
    if (error) throw new Error(error.message);
    const userPrompt = `Headline: ${post.source_title}\n\nSummary: ${post.source_summary ?? ""}`;
    const raw = await callLovableAi(userPrompt, settings.rewrite_prompt);
    const { text, charCount } = clampTweet(raw, post.source_url ?? "");
    const { data: updated, error: updErr } = await context.supabase
      .from("posts")
      .update({ refined_text: text, char_count: charCount, error: null })
      .eq("id", data.postId)
      .select("*")
      .single();
    if (updErr) throw new Error(updErr.message);
    return updated;
  });

export const rewriteAll = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { runId: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const { data: posts, error } = await context.supabase
      .from("posts")
      .select("id")
      .eq("run_id", data.runId)
      .is("refined_text", null);
    if (error) throw new Error(error.message);
    let done = 0;
    for (const p of posts ?? []) {
      try {
        await (rewriteDraft as any)({ data: { postId: p.id } });
        done++;
      } catch (e) {
        console.error("rewrite failed", p.id, e);
      }
    }
    return { rewritten: done };
  });

export const updateDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { postId: string; text: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const { data: updated, error } = await context.supabase
      .from("posts")
      .update({ refined_text: data.text, char_count: data.text.length })
      .eq("id", data.postId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return updated;
  });

export const deletePost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { postId: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const { error } = await context.supabase.from("posts").delete().eq("id", data.postId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const scheduleRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (data: { runId: string; firstAt: string; staggerMin: number; jitterMin: number }) => data,
  )
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const { data: posts, error } = await context.supabase
      .from("posts")
      .select("id, position, refined_text")
      .eq("run_id", data.runId)
      .order("position", { ascending: true });
    if (error) throw new Error(error.message);
    const ready = (posts ?? []).filter((p: any) => p.refined_text && p.refined_text.trim());
    if (ready.length === 0) throw new Error("No rewritten drafts to schedule yet.");
    const first = new Date(data.firstAt).getTime();
    if (!Number.isFinite(first)) throw new Error("Invalid start time.");
    let count = 0;
    for (let i = 0; i < ready.length; i++) {
      const jitter = (Math.random() * 2 - 1) * data.jitterMin * 60_000;
      const at = new Date(first + i * data.staggerMin * 60_000 + jitter);
      const { error: uErr } = await context.supabase
        .from("posts")
        .update({ status: "scheduled", scheduled_at: at.toISOString(), error: null })
        .eq("id", ready[i].id);
      if (!uErr) count++;
    }
    return { scheduled: count };
  });

export const unschedulePost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { postId: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const { error } = await context.supabase
      .from("posts")
      .update({ status: "draft", scheduled_at: null })
      .eq("id", data.postId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Calls the user's n8n webhook to actually publish a tweet.
async function callN8nWebhook(
  webhookUrl: string,
  postId: string,
  text: string,
): Promise<{ ok: boolean; tweet_id?: string; url?: string; error?: string }> {
  const secret = process.env.N8N_WEBHOOK_SECRET;
  if (!secret) throw new Error("N8N_WEBHOOK_SECRET not configured");
  const signature = signPayload(secret, postId, text);
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ post_id: postId, text, signature }),
  });
  const body = await res.text();
  if (!res.ok) return { ok: false, error: `n8n ${res.status}: ${body.slice(0, 300)}` };
  try {
    const parsed = JSON.parse(body) as {
      ok?: boolean;
      tweet_id?: string;
      url?: string;
      error?: string;
    };
    return { ok: parsed.ok !== false, ...parsed };
  } catch {
    return { ok: true };
  }
}

export const publishNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { postId: string }) => data)
  .handler(async ({ context, data }) => {
    await getAdminContext(context);
    const settings = await ensureSettings(context.supabase, context.userId);
    if (!settings.n8n_post_webhook_url)
      throw new Error("Set your n8n webhook URL in Settings first.");
    const { data: post, error } = await context.supabase
      .from("posts")
      .select("*")
      .eq("id", data.postId)
      .single();
    if (error) throw new Error(error.message);
    if (!post.refined_text) throw new Error("Rewrite the draft first.");
    const result = await callN8nWebhook(
      settings.n8n_post_webhook_url,
      post.id,
      post.refined_text,
    );
    if (!result.ok) {
      await context.supabase
        .from("posts")
        .update({ status: "failed", error: result.error ?? "unknown" })
        .eq("id", post.id);
      throw new Error(result.error ?? "Publish failed");
    }
    const { data: updated, error: uErr } = await context.supabase
      .from("posts")
      .update({
        status: "posted",
        posted_tweet_id: result.tweet_id ?? null,
        posted_url: result.url ?? null,
        error: null,
      })
      .eq("id", post.id)
      .select("*")
      .single();
    if (uErr) throw new Error(uErr.message);
    return updated;
  });

export const testWebhook = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await getAdminContext(context);
    const settings = await ensureSettings(context.supabase, context.userId);
    if (!settings.n8n_post_webhook_url) throw new Error("Set your n8n webhook URL first.");
    const res = await callN8nWebhook(
      settings.n8n_post_webhook_url,
      "test-post-id",
      "__lovable_test__ ignore this, signature check only",
    );
    return res;
  });

export const getHmacInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await getAdminContext(context);
    const secret = process.env.N8N_WEBHOOK_SECRET ?? "";
    return { secret_present: Boolean(secret), secret };
  });
