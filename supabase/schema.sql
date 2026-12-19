-- =========================================================
-- IIDC 投稿・写真スキーマ
-- Supabase の SQL Editor に貼り付けて 1 回だけ実行してください
-- 投稿(posts) 1件に 写真(photos) が複数ぶら下がる構成
-- =========================================================

-- ---------- 管理者 ----------
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
-- ポリシーなし = サイトからは一切読めない
grant all on public.admins to service_role;

-- ---------- 投稿 ----------
create table if not exists public.posts (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) between 1 and 100),
  event_date date not null,
  caption    text check (char_length(caption) <= 1000),
  sort_order bigint not null default 0,          -- 大きいほど上に表示
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists posts_sort_idx on public.posts (sort_order desc);
create index if not exists posts_event_date_idx on public.posts (event_date);

-- ---------- 写真 ----------
create table if not exists public.photos (
  id           uuid primary key default gen_random_uuid(),
  post_id      uuid not null references public.posts(id) on delete cascade,
  storage_path text not null unique,
  alt          text check (char_length(alt) <= 150),
  width        int,
  height       int,
  sort_order   int not null default 0,             -- 小さいほど先（先頭がカバー写真）
  created_at   timestamptz not null default now()
);
create index if not exists photos_post_idx on public.photos (post_id, sort_order);

-- ---------- RLS：閲覧だけ誰でも可。書き込みは Edge Function(service_role) のみ ----------
alter table public.posts  enable row level security;
alter table public.photos enable row level security;

drop policy if exists "posts are public" on public.posts;
create policy "posts are public" on public.posts
  for select to anon, authenticated using (true);

drop policy if exists "photos are public" on public.photos;
create policy "photos are public" on public.photos
  for select to anon, authenticated using (true);

-- 公開する列だけ許可（created_by などは見せない）
revoke all on public.posts, public.photos from anon, authenticated;
grant select (id, title, event_date, caption, sort_order, created_at)
  on public.posts to anon, authenticated;
grant select (id, post_id, storage_path, alt, width, height, sort_order)
  on public.photos to anon, authenticated;
grant all on public.posts, public.photos to service_role;

-- ---------- アーカイブ（年月ごとの投稿数） ----------
create or replace view public.post_archive
  with (security_invoker = true) as
select to_char(event_date, 'YYYY-MM') as ym,
       count(*)::int                  as count
from public.posts
group by 1
order by 1 desc;
grant select on public.post_archive to anon, authenticated, service_role;

-- ---------- 並べ替え（サーバーからだけ呼べる） ----------
-- 投稿：配列の先頭ほど上に表示
create or replace function public.reorder_posts(ids uuid[])
returns void language sql as $$
  update public.posts p
     set sort_order = cardinality(ids) - x.ord + 1,
         updated_at = now()
    from unnest(ids) with ordinality as x(id, ord)
   where p.id = x.id;
$$;

-- 写真：配列の先頭ほど前（先頭がカバー）
create or replace function public.reorder_photos(p_post uuid, ids uuid[])
returns void language sql as $$
  update public.photos ph
     set sort_order = x.ord
    from unnest(ids) with ordinality as x(id, ord)
   where ph.id = x.id and ph.post_id = p_post;
$$;

revoke execute on function public.reorder_posts(uuid[])        from public, anon, authenticated;
revoke execute on function public.reorder_photos(uuid, uuid[]) from public, anon, authenticated;
grant  execute on function public.reorder_posts(uuid[])        to service_role;
grant  execute on function public.reorder_photos(uuid, uuid[]) to service_role;

-- ---------- Storage バケット ----------
-- 画像URLで誰でも表示できる。保存・削除のポリシーは作らない = サーバーだけが操作できる
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------- 管理者の登録（ユーザー作成後に実行） ----------
-- insert into public.admins (user_id)
-- select id from auth.users where email = 'あなたのメールアドレス';
