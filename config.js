// Supabase の接続設定（公開して問題ない値だけを書く）
// Project Settings → API Keys の「Publishable key」（旧 anon key）を使う
// ※ secret key / service_role key は絶対にここに書かない
window.IIDC_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseKey: 'YOUR-PUBLISHABLE-KEY',
  bucket: 'photos'
};
