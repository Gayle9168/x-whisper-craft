import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchTrends,
  listRuns,
  listPosts,
  rewriteDraft,
  rewriteAll,
  updateDraft,
  deletePost,
  publishNow,
  scheduleRun,
  unschedulePost,
  getSettings,
} from "@/lib/x-pipeline.functions";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  RefreshCw,
  Sparkles,
  Send,
  Trash2,
  Calendar,
  ExternalLink,
  Image as ImageIcon,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/dashboard")({
  component: Dashboard,
  head: () => ({ meta: [{ title: "Dashboard · X Trend Poster" }] }),
});

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  scheduled: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
  posted: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300",
  failed: "bg-destructive/15 text-destructive",
};

function Dashboard() {
  const qc = useQueryClient();
  const router = useRouter();
  const fetchTrendsFn = useServerFn(fetchTrends);
  const listRunsFn = useServerFn(listRuns);
  const listPostsFn = useServerFn(listPosts);
  const getSettingsFn = useServerFn(getSettings);

  const settingsQ = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const runsQ = useQuery({ queryKey: ["runs"], queryFn: () => listRunsFn() });

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  useEffect(() => {
    if (!selectedRunId && runsQ.data && runsQ.data.length > 0) {
      setSelectedRunId(runsQ.data[0].id);
    }
  }, [runsQ.data, selectedRunId]);

  const postsQ = useQuery({
    queryKey: ["posts", selectedRunId],
    queryFn: () => listPostsFn({ data: { runId: selectedRunId! } }),
    enabled: Boolean(selectedRunId),
  });

  // Realtime: refetch posts on any change to my row set.
  useEffect(() => {
    if (!selectedRunId) return;
    const channel = supabase
      .channel(`posts-${selectedRunId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "posts", filter: `run_id=eq.${selectedRunId}` },
        () => {
          qc.invalidateQueries({ queryKey: ["posts", selectedRunId] });
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [selectedRunId, qc]);

  const fetchMut = useMutation({
    mutationFn: () => fetchTrendsFn(),
    onSuccess: (run: any) => {
      toast.success("Fetched trends");
      qc.invalidateQueries({ queryKey: ["runs"] });
      setSelectedRunId(run.id);
    },
    onError: (e: any) => toast.error(e?.message ?? "Fetch failed"),
  });

  const rewriteAllFn = useServerFn(rewriteAll);
  const rewriteAllMut = useMutation({
    mutationFn: () => rewriteAllFn({ data: { runId: selectedRunId! } }),
    onSuccess: (r: any) => {
      toast.success(`Rewrote ${r.rewritten} drafts`);
      qc.invalidateQueries({ queryKey: ["posts", selectedRunId] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Rewrite failed"),
  });

  const noWebhook = !settingsQ.data?.n8n_post_webhook_url;

  return (
    <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-6">
      <aside className="space-y-4">
        <Button
          className="w-full"
          onClick={() => fetchMut.mutate()}
          disabled={fetchMut.isPending}
        >
          <RefreshCw className="mr-2 h-4 w-4" />
          {fetchMut.isPending ? "Fetching…" : "Fetch trends"}
        </Button>
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-sm">Recent runs</CardTitle>
          </CardHeader>
          <CardContent className="p-2 space-y-1 max-h-[60vh] overflow-auto">
            {(runsQ.data ?? []).map((r: any) => (
              <button
                key={r.id}
                onClick={() => setSelectedRunId(r.id)}
                className={`w-full text-left px-2 py-2 rounded-md text-sm hover:bg-accent transition-colors ${
                  selectedRunId === r.id ? "bg-accent" : ""
                }`}
              >
                <div className="font-medium truncate">{r.label ?? "Run"}</div>
                <div className="text-xs text-muted-foreground">
                  {new Date(r.created_at).toLocaleString()}
                </div>
              </button>
            ))}
            {(runsQ.data ?? []).length === 0 && (
              <p className="text-xs text-muted-foreground px-2 py-3">
                No runs yet. Click "Fetch trends".
              </p>
            )}
          </CardContent>
        </Card>
      </aside>

      <section className="space-y-4">
        {noWebhook && (
          <Card className="border-amber-500/40 bg-amber-500/5">
            <CardContent className="py-4 text-sm">
              ⚠️ No n8n webhook configured. Posts will fail until you add one in{" "}
              <button
                className="underline"
                onClick={() => router.navigate({ to: "/settings" })}
              >
                Settings
              </button>
              .
            </CardContent>
          </Card>
        )}

        {selectedRunId && (
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => rewriteAllMut.mutate()}
              disabled={rewriteAllMut.isPending}
            >
              <Sparkles className="mr-2 h-4 w-4" />
              {rewriteAllMut.isPending ? "Rewriting…" : "Rewrite all drafts"}
            </Button>
            <ScheduleDialog runId={selectedRunId} defaultStagger={settingsQ.data?.stagger_min ?? 30} defaultJitter={settingsQ.data?.jitter_min ?? 10} />
          </div>
        )}

        <div className="space-y-3">
          {(postsQ.data ?? []).map((p: any) => (
            <PostRow key={p.id} post={p} />
          ))}
          {selectedRunId && postsQ.isSuccess && (postsQ.data ?? []).length === 0 && (
            <p className="text-sm text-muted-foreground">No posts in this run.</p>
          )}
        </div>
      </section>
    </div>
  );
}

function PostRow({ post }: { post: any }) {
  const qc = useQueryClient();
  const rewriteFn = useServerFn(rewriteDraft);
  const updateFn = useServerFn(updateDraft);
  const deleteFn = useServerFn(deletePost);
  const publishFn = useServerFn(publishNow);
  const unscheduleFn = useServerFn(unschedulePost);

  const [text, setText] = useState<string>(post.refined_text ?? "");
  useEffect(() => setText(post.refined_text ?? ""), [post.refined_text]);

  const charCount = text.length;
  const over = charCount > 280;

  function invalidate() {
    qc.invalidateQueries({ queryKey: ["posts", post.run_id] });
  }

  const rewriteMut = useMutation({
    mutationFn: () => rewriteFn({ data: { postId: post.id } }),
    onSuccess: () => invalidate(),
    onError: (e: any) => toast.error(e?.message ?? "Rewrite failed"),
  });
  const saveMut = useMutation({
    mutationFn: () => updateFn({ data: { postId: post.id, text } }),
    onSuccess: () => toast.success("Saved"),
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });
  const publishMut = useMutation({
    mutationFn: () => publishFn({ data: { postId: post.id } }),
    onSuccess: () => toast.success("Posted to X"),
    onError: (e: any) => toast.error(e?.message ?? "Publish failed"),
  });
  const deleteMut = useMutation({
    mutationFn: () => deleteFn({ data: { postId: post.id } }),
    onSuccess: invalidate,
  });
  const unscheduleMut = useMutation({
    mutationFn: () => unscheduleFn({ data: { postId: post.id } }),
    onSuccess: invalidate,
  });

  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <div className="text-sm font-semibold text-muted-foreground w-6 shrink-0">
            #{post.position}
          </div>
          <div className="flex-1 space-y-3 min-w-0">
            <div className="flex items-start gap-3">
              {post.source_image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={post.source_image}
                  alt=""
                  className="h-16 w-16 rounded object-cover shrink-0 bg-muted"
                  loading="lazy"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = "none";
                  }}
                />
              ) : (
                <div className="h-16 w-16 rounded bg-muted flex items-center justify-center shrink-0">
                  <ImageIcon className="h-5 w-5 text-muted-foreground" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <a
                  href={post.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm font-medium hover:underline line-clamp-2"
                >
                  {post.source_title}
                </a>
                <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                  {post.source_summary}
                </p>
              </div>
              <Badge className={statusColors[post.status] ?? ""} variant="secondary">
                {post.status}
              </Badge>
            </div>

            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              placeholder="Click 'Rewrite' to draft with AI…"
              className="resize-y"
            />

            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-xs ${over ? "text-destructive" : "text-muted-foreground"}`}>
                {charCount}/280
              </span>
              {post.scheduled_at && (
                <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                  <Calendar className="h-3 w-3" />
                  {new Date(post.scheduled_at).toLocaleString()}
                </span>
              )}
              {post.posted_url && (
                <a
                  href={post.posted_url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-emerald-600 dark:text-emerald-300 inline-flex items-center gap-1 hover:underline"
                >
                  <ExternalLink className="h-3 w-3" /> View tweet
                </a>
              )}
              {post.error && (
                <span className="text-xs text-destructive truncate max-w-md" title={post.error}>
                  {post.error}
                </span>
              )}

              <div className="ml-auto flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => rewriteMut.mutate()}
                  disabled={rewriteMut.isPending}
                >
                  <Sparkles className="h-3.5 w-3.5 mr-1" />
                  {post.refined_text ? "Re-rewrite" : "Rewrite"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => saveMut.mutate()}
                  disabled={saveMut.isPending || text === (post.refined_text ?? "")}
                >
                  Save
                </Button>
                {post.status === "scheduled" ? (
                  <Button size="sm" variant="ghost" onClick={() => unscheduleMut.mutate()}>
                    Unschedule
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  onClick={() => publishMut.mutate()}
                  disabled={publishMut.isPending || !text || over}
                >
                  <Send className="h-3.5 w-3.5 mr-1" />
                  Post now
                </Button>
                <Button size="sm" variant="ghost" onClick={() => deleteMut.mutate()}>
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ScheduleDialog({
  runId,
  defaultStagger,
  defaultJitter,
}: {
  runId: string;
  defaultStagger: number;
  defaultJitter: number;
}) {
  const scheduleFn = useServerFn(scheduleRun);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const defaultFirst = useMemo(() => {
    const d = new Date(Date.now() + 60_000);
    d.setSeconds(0, 0);
    return d.toISOString().slice(0, 16);
  }, [open]);
  const [firstAt, setFirstAt] = useState(defaultFirst);
  const [stagger, setStagger] = useState(defaultStagger);
  const [jitter, setJitter] = useState(defaultJitter);

  const mut = useMutation({
    mutationFn: () =>
      scheduleFn({
        data: {
          runId,
          firstAt: new Date(firstAt).toISOString(),
          staggerMin: stagger,
          jitterMin: jitter,
        },
      }),
    onSuccess: (r: any) => {
      toast.success(`Scheduled ${r.scheduled} posts`);
      qc.invalidateQueries({ queryKey: ["posts", runId] });
      setOpen(false);
    },
    onError: (e: any) => toast.error(e?.message ?? "Schedule failed"),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary">
          <Calendar className="mr-2 h-4 w-4" />
          Schedule all
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Schedule this run</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="first">First post at</Label>
            <Input
              id="first"
              type="datetime-local"
              value={firstAt}
              onChange={(e) => setFirstAt(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="stagger">Stagger (min)</Label>
              <Input
                id="stagger"
                type="number"
                min={1}
                value={stagger}
                onChange={(e) => setStagger(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="jitter">Jitter (± min)</Label>
              <Input
                id="jitter"
                type="number"
                min={0}
                value={jitter}
                onChange={(e) => setJitter(Number(e.target.value))}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Only rewritten drafts will be scheduled. The background scheduler runs every minute.
          </p>
        </div>
        <DialogFooter>
          <Button onClick={() => mut.mutate()} disabled={mut.isPending}>
            {mut.isPending ? "Scheduling…" : "Schedule"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
