import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  getSettings,
  updateSettings,
  testWebhook,
  getHmacInfo,
} from "@/lib/x-pipeline.functions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Copy, TestTube } from "lucide-react";

export const Route = createFileRoute("/_authenticated/settings")({
  component: SettingsPage,
  head: () => ({ meta: [{ title: "Settings · X Trend Poster" }] }),
});

function SettingsPage() {
  const getFn = useServerFn(getSettings);
  const updateFn = useServerFn(updateSettings);
  const testFn = useServerFn(testWebhook);
  const hmacFn = useServerFn(getHmacInfo);

  const q = useQuery({ queryKey: ["settings"], queryFn: () => getFn() });
  const hmacQ = useQuery({ queryKey: ["hmac"], queryFn: () => hmacFn() });

  const [form, setForm] = useState<any>(null);
  useEffect(() => {
    if (q.data && !form) setForm(q.data);
  }, [q.data, form]);

  const saveMut = useMutation({
    mutationFn: () =>
      updateFn({
        data: {
          feeds: form.feeds,
          keyword_filter: form.keyword_filter,
          rewrite_prompt: form.rewrite_prompt,
          stagger_min: Number(form.stagger_min),
          jitter_min: Number(form.jitter_min),
          n8n_post_webhook_url: form.n8n_post_webhook_url || null,
          max_results: Number(form.max_results),
        },
      }),
    onSuccess: () => toast.success("Saved"),
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  const testMut = useMutation({
    mutationFn: () => testFn(),
    onSuccess: (r: any) =>
      r.ok ? toast.success("Webhook reachable") : toast.error(r.error ?? "Webhook failed"),
    onError: (e: any) => toast.error(e?.message ?? "Test failed"),
  });

  if (!form) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const feedsText = (form.feeds ?? []).map((f: any) => `${f.name} | ${f.url}`).join("\n");

  return (
    <div className="space-y-6 max-w-3xl">
      <Card>
        <CardHeader>
          <CardTitle>RSS feeds</CardTitle>
          <CardDescription>
            One per line, format: <code>Name | URL</code>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea
            rows={6}
            value={feedsText}
            onChange={(e) => {
              const feeds = e.target.value
                .split("\n")
                .map((line) => {
                  const [name, url] = line.split("|").map((s) => s.trim());
                  return name && url ? { name, url } : null;
                })
                .filter(Boolean);
              setForm({ ...form, feeds });
            }}
          />
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="kw">Keyword filter (comma-separated)</Label>
              <Input
                id="kw"
                value={form.keyword_filter}
                onChange={(e) => setForm({ ...form, keyword_filter: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="max">Max results per fetch</Label>
              <Input
                id="max"
                type="number"
                min={1}
                max={50}
                value={form.max_results}
                onChange={(e) => setForm({ ...form, max_results: e.target.value })}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>AI rewrite</CardTitle>
          <CardDescription>System prompt used to turn each headline into a tweet.</CardDescription>
        </CardHeader>
        <CardContent>
          <Textarea
            rows={6}
            value={form.rewrite_prompt}
            onChange={(e) => setForm({ ...form, rewrite_prompt: e.target.value })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Scheduling defaults</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="st">Stagger between posts (min)</Label>
            <Input
              id="st"
              type="number"
              min={1}
              value={form.stagger_min}
              onChange={(e) => setForm({ ...form, stagger_min: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ji">Random jitter (± min)</Label>
            <Input
              id="ji"
              type="number"
              min={0}
              value={form.jitter_min}
              onChange={(e) => setForm({ ...form, jitter_min: e.target.value })}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>n8n webhook</CardTitle>
          <CardDescription>
            Your n8n "Post Tweet" workflow URL. The app POSTs <code>{`{post_id, text, signature}`}</code> to it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="hook">Webhook URL</Label>
            <Input
              id="hook"
              placeholder="https://your-n8n.example.com/webhook/post-tweet"
              value={form.n8n_post_webhook_url ?? ""}
              onChange={(e) => setForm({ ...form, n8n_post_webhook_url: e.target.value })}
            />
          </div>
          <Button
            variant="secondary"
            onClick={() => testMut.mutate()}
            disabled={testMut.isPending || !form.n8n_post_webhook_url}
          >
            <TestTube className="mr-2 h-4 w-4" />
            {testMut.isPending ? "Testing…" : "Test webhook"}
          </Button>

          <div className="border-t border-border pt-4 space-y-2">
            <Label>HMAC secret (paste into your n8n Code node)</Label>
            <div className="flex gap-2">
              <Input readOnly value={hmacQ.data?.secret ?? ""} className="font-mono text-xs" />
              <Button
                variant="outline"
                size="icon"
                onClick={() => {
                  navigator.clipboard.writeText(hmacQ.data?.secret ?? "");
                  toast.success("Copied");
                }}
              >
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">n8n setup instructions</summary>
              <div className="mt-2 space-y-2">
                <p>Build one workflow in n8n with these nodes:</p>
                <ol className="list-decimal pl-5 space-y-1">
                  <li>
                    <strong>Webhook</strong> (POST, response: "Using Respond to Webhook node").
                    Copy its production URL into the field above.
                  </li>
                  <li>
                    <strong>Code</strong> node — verify HMAC before posting:
                    <pre className="bg-muted p-2 rounded mt-1 overflow-auto text-[10px]">{`const crypto = require('crypto');
const body = $input.first().json.body;
const secret = '${hmacQ.data?.secret ?? "PASTE_SECRET"}';
const expected = crypto.createHmac('sha256', secret)
  .update(body.post_id + '.' + body.text).digest('hex');
if (expected !== body.signature) {
  throw new Error('Bad signature');
}
return [{ json: { text: body.text, post_id: body.post_id } }];`}</pre>
                  </li>
                  <li>
                    <strong>X (Twitter)</strong> node — operation "Create Tweet", Text =
                    <code> {`{{ $json.text }} `}</code>, Credentials = your OAuth2 X account.
                  </li>
                  <li>
                    <strong>Respond to Webhook</strong> — body:
                    <code> {`{"ok":true,"tweet_id":"{{$json.id}}","url":"https://x.com/i/web/status/{{$json.id}}"}`}</code>
                  </li>
                </ol>
              </div>
            </details>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={() => saveMut.mutate()} disabled={saveMut.isPending}>
          {saveMut.isPending ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </div>
  );
}
