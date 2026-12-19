// 管理用API（サーバー側）
// すべての書き込みをここで処理する。管理者ログインを確認してから実行。
//
//  multipart/form-data           → 写真を投稿に追加（add_photo）
//  JSON { action: "create_post" | "update_post" | "delete_post"
//                | "delete_photo" | "reorder_posts" | "reorder_photos", ... }
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "photos";
const MAX_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_SIDE = 6000;             // px
const MAX_PHOTOS_PER_POST = 50;

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

// 例: https://iidc.pages.dev,http://127.0.0.1:5500
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);

// ---------- 共通 ----------
class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json; charset=utf-8" },
  });
}

async function requireAdmin(req: Request): Promise<string> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "ログインしてください");
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "ログインし直してください");
  const { data: row } = await supabase
    .from("admins").select("user_id").eq("user_id", data.user.id).maybeSingle();
  if (!row) throw new HttpError(403, "管理者権限がありません");
  return data.user.id;
}

// ---------- 入力チェック ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(v: unknown, name = "ID"): string {
  const s = typeof v === "string" ? v : "";
  if (!UUID.test(s)) throw new HttpError(400, `${name}が不正です`);
  return s;
}
function uuidList(v: unknown, max: number): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) throw new HttpError(400, "並び順のデータが不正です");
  const ids = v.map((x) => uuid(x));
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "並び順のデータが重複しています");
  return ids;
}
function cleanLine(v: unknown): string {
  return typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, "").trim() : "";
}
function cleanText(v: unknown): string {
  return typeof v === "string"
    ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "").trim()
    : "";
}
function todayJst(): string {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}
function postFields(body: Record<string, unknown>) {
  const title = cleanLine(body.title);
  const event_date = cleanLine(body.event_date);
  const caption = cleanText(body.caption);
  if (title.length < 1 || title.length > 100) throw new HttpError(400, "タイトルは1〜100文字で入力してください");
  const d = new Date(event_date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(event_date) || isNaN(d.getTime()) ||
      d.toISOString().slice(0, 10) !== event_date ||
      event_date < "1990-01-01" || event_date > todayJst()) {
    throw new HttpError(400, "日付が正しくありません（未来の日付は不可）");
  }
  if (caption.length > 1000) throw new HttpError(400, "説明は1000文字以内にしてください");
  return { title, event_date, caption: caption || null };
}

// ---------- 画像チェック（中身で判定・メタデータ削除） ----------
const ascii = (b: Uint8Array, s: number, e: number) => String.fromCharCode(...b.subarray(s, e));

function detectType(b: Uint8Array): "jpg" | "png" | null {
  if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return "jpg";
  if (b.length > 8 && ascii(b, 1, 4) === "PNG" && b[0] === 0x89) return "png";
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

type Clean = { data: Uint8Array; width: number; height: number };

// JPEG: EXIF/XMP(APP1)・IPTC(APP13)・コメントを削除し、サイズを読む
function stripJpeg(b: Uint8Array): Clean {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2, width = 0, height = 0;
  while (i < b.length) {
    if (b[i] !== 0xFF) throw new Error("JPEGが壊れています");
    while (b[i + 1] === 0xFF) i++;
    const m = b[i + 1];
    if (m === 0xDA) { out.push(b.subarray(i)); break; }
    if (m === 0xD9) { out.push(b.subarray(i, i + 2)); break; }
    if ((m >= 0xD0 && m <= 0xD7) || m === 0x01) { out.push(b.subarray(i, i + 2)); i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) throw new Error("JPEGが壊れています");
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      height = (b[i + 5] << 8) | b[i + 6];
      width = (b[i + 7] << 8) | b[i + 8];
    }
    if (!(m === 0xE1 || m === 0xED || m === 0xFE)) out.push(b.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return { data: concat(out), width, height };
}

// PNG: eXIf / テキスト系チャンクを削除し、サイズを読む
function stripPng(b: Uint8Array): Clean {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const drop = ["eXIf", "tEXt", "zTXt", "iTXt", "tIME"];
  const out: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8, width = 0, height = 0, ended = false;
  while (i + 12 <= b.length) {
    const len = dv.getUint32(i);
    const type = ascii(b, i + 4, i + 8);
    const end = i + 12 + len;
    if (end > b.length) throw new Error("PNGが壊れています");
    if (type === "IHDR") { width = dv.getUint32(i + 8); height = dv.getUint32(i + 12); }
    if (!drop.includes(type)) out.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") { ended = true; break; }
  }
  if (!ended) throw new Error("PNGが壊れています");
  return { data: concat(out), width, height };
}

// ---------- 各操作 ----------
const POST_COLS = "id, title, event_date, caption, sort_order, created_at";
const PHOTO_COLS = "id, post_id, storage_path, alt, width, height, sort_order";

async function createPost(body: Record<string, unknown>, userId: string) {
  const f = postFields(body);
  // 新しい投稿は一番上に
  const { data: top } = await supabase.from("posts")
    .select("sort_order").order("sort_order", { ascending: false }).limit(1).maybeSingle();
  const { data, error } = await supabase.from("posts")
    .insert({ ...f, sort_order: (top?.sort_order ?? 0) + 1, created_by: userId })
    .select(POST_COLS).single();
  if (error) throw error;
  return { post: data };
}

async function updatePost(body: Record<string, unknown>) {
  const id = uuid(body.id);
  const f = postFields(body);
  const { data, error } = await supabase.from("posts")
    .update({ ...f, updated_at: new Date().toISOString() })
    .eq("id", id).select(POST_COLS).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "投稿が見つかりません");
  return { post: data };
}

async function deletePost(body: Record<string, unknown>) {
  const id = uuid(body.id);
  const { data: post } = await supabase.from("posts").select("id").eq("id", id).maybeSingle();
  if (!post) throw new HttpError(404, "投稿が見つかりません");

  const { data: photos, error } = await supabase.from("photos").select("storage_path").eq("post_id", id);
  if (error) throw error;
  if (photos.length) {
    const rm = await supabase.storage.from(BUCKET).remove(photos.map((p) => p.storage_path));
    if (rm.error) throw rm.error;
  }
  const del = await supabase.from("posts").delete().eq("id", id); // photos は cascade で消える
  if (del.error) throw del.error;
  return { ok: true };
}

async function deletePhoto(body: Record<string, unknown>) {
  const id = uuid(body.id);
  const { data: photo } = await supabase.from("photos").select("id, storage_path").eq("id", id).maybeSingle();
  if (!photo) throw new HttpError(404, "写真が見つかりません");
  const rm = await supabase.storage.from(BUCKET).remove([photo.storage_path]);
  if (rm.error) throw rm.error;
  const del = await supabase.from("photos").delete().eq("id", id);
  if (del.error) throw del.error;
  return { ok: true };
}

async function reorderPosts(body: Record<string, unknown>) {
  const ids = uuidList(body.ids, 2000);
  const { error } = await supabase.rpc("reorder_posts", { ids });
  if (error) throw error;
  return { ok: true };
}

async function reorderPhotos(body: Record<string, unknown>) {
  const postId = uuid(body.post_id, "投稿ID");
  const ids = uuidList(body.ids, MAX_PHOTOS_PER_POST);
  const { error } = await supabase.rpc("reorder_photos", { p_post: postId, ids });
  if (error) throw error;
  return { ok: true };
}

async function addPhoto(req: Request) {
  if (Number(req.headers.get("Content-Length") ?? 0) > MAX_BYTES + 200_000) {
    throw new HttpError(413, "ファイルが大きすぎます（5MBまで）");
  }
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, "送信データが不正です"); }

  const postId = uuid(form.get("post_id"), "投稿ID");
  const alt = cleanLine(form.get("alt"));
  const file = form.get("file");
  if (alt.length > 150) throw new HttpError(400, "代替テキストは150文字以内にしてください");
  if (!(file instanceof File)) throw new HttpError(400, "写真を選んでください");
  if (file.size === 0 || file.size > MAX_BYTES) throw new HttpError(400, "写真は5MBまでです");

  const { data: post } = await supabase.from("posts").select("id").eq("id", postId).maybeSingle();
  if (!post) throw new HttpError(404, "投稿が見つかりません");

  const { count } = await supabase.from("photos")
    .select("id", { count: "exact", head: true }).eq("post_id", postId);
  if ((count ?? 0) >= MAX_PHOTOS_PER_POST) throw new HttpError(400, `1投稿の写真は${MAX_PHOTOS_PER_POST}枚までです`);

  const raw = new Uint8Array(await file.arrayBuffer());
  const type = detectType(raw);
  if (!type) throw new HttpError(400, "JPEG または PNG の画像だけアップロードできます");

  let clean: Clean;
  try { clean = type === "jpg" ? stripJpeg(raw) : stripPng(raw); } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (!clean.width || !clean.height || clean.width > MAX_SIDE || clean.height > MAX_SIDE) {
    throw new HttpError(400, `画像サイズが不正です（縦横${MAX_SIDE}pxまで）`);
  }

  const { data: last } = await supabase.from("photos")
    .select("sort_order").eq("post_id", postId)
    .order("sort_order", { ascending: false }).limit(1).maybeSingle();

  const path = `posts/${postId}/${crypto.randomUUID()}.${type}`;
  const up = await supabase.storage.from(BUCKET).upload(path, clean.data, {
    contentType: type === "jpg" ? "image/jpeg" : "image/png",
    cacheControl: "31536000",
    upsert: false,
  });
  if (up.error) throw up.error;

  const { data, error } = await supabase.from("photos").insert({
    post_id: postId, storage_path: path, alt: alt || null,
    width: clean.width, height: clean.height, sort_order: (last?.sort_order ?? 0) + 1,
  }).select(PHOTO_COLS).single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]); // 登録失敗時は画像も消す
    throw error;
  }
  return { photo: data };
}

// ---------- 入口 ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  try {
    if (req.method !== "POST") throw new HttpError(405, "POSTのみ");
    const origin = req.headers.get("Origin");
    if (origin && !ALLOWED_ORIGINS.includes(origin)) {
      throw new HttpError(403, "許可されていないサイトからのリクエストです");
    }
    const userId = await requireAdmin(req);

    if ((req.headers.get("Content-Type") ?? "").startsWith("multipart/form-data")) {
      return json(req, 200, await addPhoto(req));
    }

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.action !== "string") throw new HttpError(400, "操作が指定されていません");

    switch (body.action) {
      case "create_post":    return json(req, 200, await createPost(body, userId));
      case "update_post":    return json(req, 200, await updatePost(body));
      case "delete_post":    return json(req, 200, await deletePost(body));
      case "delete_photo":   return json(req, 200, await deletePhoto(body));
      case "reorder_posts":  return json(req, 200, await reorderPosts(body));
      case "reorder_photos": return json(req, 200, await reorderPhotos(body));
      default: throw new HttpError(400, "不明な操作です");
    }
  } catch (e) {
    if (e instanceof HttpError) return json(req, e.status, { error: e.message });
    console.error(e);
    return json(req, 500, { error: "サーバーエラーが発生しました。時間をおいて再度お試しください" });
  }
});
