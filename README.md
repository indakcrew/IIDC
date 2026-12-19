# IIDC サイト（写真アップロード対応）

## 構成

```
index.html / news.html / about.html / style.css / script.js   … 公開サイト
post.html        … 投稿ページ（1投稿の写真をすべて表示）※新規
config.js        … Supabase の URL と公開キー（Publishable key）
news.js          … 投稿をDBから読み込んで表示（閲覧のみ）
admin/           … 管理画面（ログイン → 投稿・編集・削除・並べ替え）
supabase/
  schema.sql                   … テーブル・RLS・並べ替え関数・Storage の設定
  functions/admin-api/index.ts … 書き込み処理すべて（サーバー側）
.github/workflows/deploy-functions.yml … push で Edge Function を自動デプロイ
```

### 表示のルール
| ページ | 表示内容 |
|---|---|
| HOME | 最新の投稿 4件 |
| NEWS & PHOTOS | すべての投稿 |
| NEWS の ARCHIVE をクリック | その年月（投稿の日付）の投稿だけ |
| 投稿をクリック | post.html でその投稿の写真をすべて表示 |

- 1投稿 = タイトル・日付・説明＋写真（複数）。カードには1枚目の写真（カバー）を表示
- 並び順は管理画面の ↑↓ で自由に変更（新しい投稿は一番上に入る）

### 管理画面でできること
- 投稿の作成（写真は複数まとめて）
- 投稿の並べ替え（↑↓）・編集（タイトル・日付・説明）・削除（写真もまとめて削除）
- 投稿内の写真の並べ替え（←→、先頭がカバー）・追加・1枚ずつ削除

### セキュリティの考え方
- ブラウザからは **読むだけ**。書き込み（Storage保存・DB登録・削除）は Edge Function だけが行う
- Edge Function でログイン確認 → `admins` テーブルに登録されているかを確認
- 画像は拡張子ではなく **ファイルの中身** で JPEG/PNG か判定、5MB・6000px まで
- 位置情報などのメタデータ（EXIF）はサーバー側で削除
- `ALLOWED_ORIGINS` に登録したサイトからしか呼べない（未設定なら全部拒否）
- service_role / secret key は Supabase の中だけ。GitHub にもブラウザにも出さない

---

## セットアップ手順

### 1. データベース
Supabase → **SQL Editor** に `supabase/schema.sql` を貼り付けて Run。

### 2. 管理者アカウント
1. **Authentication → Sign In / Providers** で「Allow new users to sign up」を **OFF**（勝手に登録されないように）
2. **Authentication → Users → Add user** でメール＋パスワードを作成（Auto Confirm にチェック）
3. SQL Editor で実行：
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'あなたのメールアドレス';
   ```

### 3. config.js
**Project Settings → API Keys** の Project URL と **Publishable key** を `config.js` に書く。
（公開される前提のキー。secret key は書かない）

### 4. GitHub（非公開リポジトリ）
1. GitHub で **Private** リポジトリを作成して push
2. **Settings → Secrets and variables → Actions** に登録
   - `SUPABASE_ACCESS_TOKEN` … https://supabase.com/dashboard/account/tokens で発行
   - `SUPABASE_PROJECT_REF` … `https://xxxx.supabase.co` の `xxxx`
3. **Actions** タブ → 「Deploy Supabase Functions」→ **Run workflow** で初回デプロイ（`admin-api` が作られる）
   （以降は `supabase/functions/` を変更して push すると自動デプロイ）

### 5. 許可するサイトを登録
Supabase → **Edge Functions → Secrets** に追加：
```
ALLOWED_ORIGINS = https://公開サイトのドメイン,http://127.0.0.1:5500
```
- オリジンは `https://ドメイン` まで（末尾の `/` やパスは付けない）
- `http://127.0.0.1:5500` は VS Code Live Server で管理画面を開く用

### 6. 使い方
- 管理画面：`admin/index.html` を開いてログイン
- 「NEW POST」でタイトル・日付・写真（複数可）を入れて投稿
- 日付の **年月** で NEWS ページの ARCHIVE に自動で分類される（`news.html?ym=2026-11`）
- 「POSTS」一覧の ↑↓ で順番変更、「編集」で内容・写真の変更、「削除」で投稿ごと削除
- 今ある `photos/photo_1.jpg` などは管理画面から登録し直してください（hero 画像はそのまま）

---

## 公開について（重要）
- GitHub Pages は **無料プランだと Public リポジトリのみ**。リポジトリを Private にするなら、公開は Cloudflare Pages / Netlify / Vercel など（Private リポジトリと連携可・無料枠あり）を使う
- 管理画面を公開サイトに置きたくない場合は、`admin/` を公開対象から外し、ローカル（Live Server）からだけ使う運用もできる。置いた場合もログイン＋管理者チェックで守られる

## トラブルシュート
- **401 Invalid JWT**（関数に届く前に弾かれる）: Edge Functions → admin-api → 「Enforce JWT verification」を OFF（関数内で自前で確認しているので安全）
- **403 許可されていないサイト**: `ALLOWED_ORIGINS` のスペル・http/https・ポート番号を確認
- **NEWS が表示されない**: `config.js` の URL とキー、`schema.sql` を実行したかを確認
