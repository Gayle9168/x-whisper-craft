-- Roles
CREATE TYPE public.app_role AS ENUM ('app_admin');

CREATE TABLE public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users read own roles" ON public.user_roles FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.has_role(_user_id UUID, _role public.app_role)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
$$;

-- First signup becomes app_admin; subsequent users get no role (locked out by RLS)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE role = 'app_admin') THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'app_admin');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Updated-at helper
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

-- Settings (single row per admin)
CREATE TABLE public.settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  feeds JSONB NOT NULL DEFAULT '[
    {"url":"https://hnrss.org/frontpage","name":"Hacker News"},
    {"url":"https://techcrunch.com/category/artificial-intelligence/feed/","name":"TechCrunch AI"},
    {"url":"https://www.theverge.com/ai-artificial-intelligence/rss/index.xml","name":"The Verge AI"},
    {"url":"https://news.google.com/rss/search?q=LLM+OR+GPT+OR+Claude+OR+Gemini&hl=en-US&gl=US&ceid=US:en","name":"Google News AI"}
  ]'::jsonb,
  keyword_filter TEXT NOT NULL DEFAULT 'AI,LLM,GPT,Claude,Gemini,OpenAI,Anthropic,model,agent',
  rewrite_prompt TEXT NOT NULL DEFAULT 'You are a punchy tech writer on X. Rewrite the given headline + summary as one original tweet in a confident, curious voice. Max 240 chars (leaving room for a link). No hashtags, no emojis at the start, at most one tasteful emoji. Do not include the link — it will be appended automatically. Output ONLY the tweet text.',
  stagger_min INT NOT NULL DEFAULT 30,
  jitter_min INT NOT NULL DEFAULT 10,
  n8n_post_webhook_url TEXT,
  max_results INT NOT NULL DEFAULT 10,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.settings TO authenticated;
GRANT ALL ON public.settings TO service_role;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin manage settings" ON public.settings FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'app_admin') AND user_id = auth.uid())
  WITH CHECK (public.has_role(auth.uid(), 'app_admin') AND user_id = auth.uid());
CREATE TRIGGER settings_updated_at BEFORE UPDATE ON public.settings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Runs
CREATE TABLE public.runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label TEXT,
  feeds_used JSONB,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.runs TO authenticated;
GRANT ALL ON public.runs TO service_role;
ALTER TABLE public.runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin manage runs" ON public.runs FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'app_admin') AND user_id = auth.uid())
  WITH CHECK (public.has_role(auth.uid(), 'app_admin') AND user_id = auth.uid());
CREATE INDEX runs_user_created_idx ON public.runs (user_id, created_at DESC);

-- Posts
CREATE TABLE public.posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  run_id UUID REFERENCES public.runs(id) ON DELETE CASCADE,
  position INT NOT NULL DEFAULT 0,
  source_title TEXT,
  source_url TEXT,
  source_image TEXT,
  source_summary TEXT,
  source_score NUMERIC,
  refined_text TEXT,
  char_count INT,
  status TEXT NOT NULL DEFAULT 'draft', -- draft|scheduled|posted|failed
  scheduled_at TIMESTAMPTZ,
  posted_tweet_id TEXT,
  posted_url TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.posts TO authenticated;
GRANT ALL ON public.posts TO service_role;
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin manage posts" ON public.posts FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'app_admin') AND user_id = auth.uid())
  WITH CHECK (public.has_role(auth.uid(), 'app_admin') AND user_id = auth.uid());
CREATE INDEX posts_run_idx ON public.posts (run_id, position);
CREATE INDEX posts_scheduled_idx ON public.posts (status, scheduled_at) WHERE status = 'scheduled';
CREATE TRIGGER posts_updated_at BEFORE UPDATE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER PUBLICATION supabase_realtime ADD TABLE public.posts;
ALTER PUBLICATION supabase_realtime ADD TABLE public.runs;