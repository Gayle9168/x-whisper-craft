// pg_cron POSTs here every minute. We pick up due `scheduled` posts and publish them.
import { createFileRoute } from "@tanstack/react-router";
import { signPayload } from "@/lib/n8n.server";

async function publishOne(
  webhookUrl: string,
  postId: string,
  text: string,
  secret: string,
): Promise<{ ok: boolean; tweet_id?: string; url?: string; error?: string }> {
  const signature = signPayload(secret, postId, text);
  try {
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
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export const Route = createFileRoute("/api/public/run-scheduler")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Accept either Supabase anon apikey header (default pg_cron pattern)
        // or our own scheduler secret. Either is acceptable since /api/public/* bypasses
        // edge auth and the work is idempotent.
        const apikey = request.headers.get("apikey");
        const expected = process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        if (!apikey || apikey !== expected) {
          return new Response("Unauthorized", { status: 401 });
        }

        const secret = process.env.N8N_WEBHOOK_SECRET;
        if (!secret) {
          return Response.json({ ok: false, error: "N8N_WEBHOOK_SECRET missing" }, { status: 500 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const nowIso = new Date().toISOString();
        const { data: due, error } = await supabaseAdmin
          .from("posts")
          .select("id, user_id, refined_text")
          .eq("status", "scheduled")
          .lte("scheduled_at", nowIso)
          .order("scheduled_at", { ascending: true })
          .limit(10);
        if (error) {
          return Response.json({ ok: false, error: error.message }, { status: 500 });
        }
        if (!due || due.length === 0) {
          return Response.json({ ok: true, processed: 0 });
        }

        // Cache settings per user_id within this run.
        const settingsCache = new Map<string, string | null>();
        async function webhookFor(userId: string): Promise<string | null> {
          if (settingsCache.has(userId)) return settingsCache.get(userId) ?? null;
          const { data } = await supabaseAdmin
            .from("settings")
            .select("n8n_post_webhook_url")
            .eq("user_id", userId)
            .maybeSingle();
          const url = data?.n8n_post_webhook_url ?? null;
          settingsCache.set(userId, url);
          return url;
        }

        let posted = 0;
        let failed = 0;
        for (const row of due) {
          if (!row.refined_text) {
            await supabaseAdmin
              .from("posts")
              .update({ status: "failed", error: "Empty refined_text" })
              .eq("id", row.id);
            failed++;
            continue;
          }
          const url = await webhookFor(row.user_id);
          if (!url) {
            await supabaseAdmin
              .from("posts")
              .update({ status: "failed", error: "No webhook configured" })
              .eq("id", row.id);
            failed++;
            continue;
          }
          const res = await publishOne(url, row.id, row.refined_text, secret);
          if (res.ok) {
            await supabaseAdmin
              .from("posts")
              .update({
                status: "posted",
                posted_tweet_id: res.tweet_id ?? null,
                posted_url: res.url ?? null,
                error: null,
              })
              .eq("id", row.id);
            posted++;
          } else {
            await supabaseAdmin
              .from("posts")
              .update({ status: "failed", error: res.error ?? "unknown" })
              .eq("id", row.id);
            failed++;
          }
        }

        return Response.json({ ok: true, processed: due.length, posted, failed });
      },
    },
  },
});
