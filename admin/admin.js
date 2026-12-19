// 管理画面：ログイン・投稿の作成/編集/削除/並べ替え・写真の追加/削除/並べ替え
// 書き込みはすべて Edge Function（admin-api）経由。ブラウザから直接DBやStorageには書かない
(function(){
  var cfg = window.IIDC_CONFIG;
  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  var FN = 'admin-api';
  var MAX_SIDE = 2048;

  var $ = function(id){ return document.getElementById(id); };
  var views = ['create-view', 'list-view'];
  var posts = [];       // 一覧（表示順）
  var editing = null;   // 編集中の投稿
  var busy = false;     // 二重操作防止

  function setMsg(el, text, isError){
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  }
  function todayJst(){ return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
  function fmtDate(d){ return d.replace(/-/g, '.'); }
  function imgUrl(path){ return sb.storage.from(cfg.bucket).getPublicUrl(path).data.publicUrl; }
  function el(tag, cls, text){
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(text, cls, onClick, disabled){
    var b = el('button', cls, text);
    b.type = 'button';
    b.disabled = !!disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------- 画面切り替え ----------
  function show(session){
    var on = !!session;
    $('login-view').hidden = on;
    views.forEach(function(v){ $(v).hidden = !on; });
    $('logout-btn').hidden = !on;
    if (!on) { closeEdit(); return; }
    document.querySelectorAll('input[type="date"]').forEach(function(i){ i.max = todayJst(); });
    var d = $('create-form').event_date;
    if (!d.value) d.value = todayJst();
    loadPosts();
  }
  sb.auth.getSession().then(function(r){ show(r.data.session); });
  sb.auth.onAuthStateChange(function(ev, session){
    if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') show(session);
  });

  // ---------- ログイン ----------
  $('login-form').addEventListener('submit', async function(e){
    e.preventDefault();
    var msg = $('login-msg');
    setMsg(msg, 'Signing in…');
    var res = await sb.auth.signInWithPassword({ email: this.email.value.trim(), password: this.password.value });
    this.password.value = '';
    setMsg(msg, res.error ? 'Incorrect email or password.' : '', !!res.error);
  });
  $('logout-btn').addEventListener('click', function(){ sb.auth.signOut(); });

  // ---------- API 呼び出し ----------
  async function call(body){
    var r = await sb.functions.invoke(FN, { body: body });
    if (r.error) {
      var text = r.error.message;
      try { var j = await r.error.context.json(); if (j && j.error) text = j.error; } catch (_) {}
      throw new Error(text);
    }
    return r.data;
  }
  function action(name, payload){ return call(Object.assign({ action: name }, payload)); }

  // 二重クリック防止つきで実行
  async function run(fn){
    if (busy) return;
    busy = true;
    document.body.classList.add('is-busy');
    try { await fn(); }
    catch (err) { alert(err.message); }
    finally { busy = false; document.body.classList.remove('is-busy'); }
  }

  // ---------- 画像を縮小して JPEG に ----------
  // ファイルの先頭を見て、本当の形式を調べる（拡張子は当てにならない）
  async function sniff(file){
    var b = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    if (!b.length) return 'empty';
    var s = String.fromCharCode.apply(null, b);
    if (b[0] === 0xFF && b[1] === 0xD8) return 'jpeg';
    if (b[0] === 0x89 && s.slice(1, 4) === 'PNG') return 'png';
    if (s.slice(0, 4) === 'RIFF' && s.slice(8, 12) === 'WEBP') return 'webp';
    if (s.slice(0, 3) === 'GIF') return 'gif';
    if (s.slice(4, 8) === 'ftyp') {
      var brand = s.slice(8, 12);
      if (/^avi[fs]/.test(brand)) return 'avif';
      if (/^(hei[cxms]|hev[cxms]|mif1|msf1)/.test(brand)) return 'heic';
      return 'ftyp-' + brand.trim();
    }
    return 'unknown';
  }
  function loadImage(file){
    return new Promise(function(resolve, reject){
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function(){ URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function(){ URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }
  // 1つ目の方法で開けなければ、別の方法でも試す
  async function decode(file){
    try { return await loadImage(file); } catch (_) {}
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) {}
      try { return await createImageBitmap(file); } catch (_) {}
    }
    return null;
  }
  function mb(n){ return (n / 1048576).toFixed(1) + 'MB'; }

  async function toJpeg(file){
    var kind = await sniff(file);
    if (kind === 'empty') {
      throw new Error('The file is empty. If it is only in the cloud (Google Photos etc.), download it to the phone first.');
    }
    if (kind === 'heic') {
      throw new Error('This photo is HEIC, not JPEG (even if the name ends in .jpg). Turn off "High efficiency pictures" in the camera settings, or share/save it as JPEG first.');
    }
    if (kind === 'avif') {
      throw new Error('This photo is AVIF, not JPEG. Save it as JPEG first.');
    }

    var img = await decode(file);
    if (!img) {
      // ブラウザで開けなくても、JPEG/PNG で 5MB 以下ならそのまま送る（サーバーで検査・位置情報削除）
      if ((kind === 'jpeg' || kind === 'png') && file.size <= 5 * 1024 * 1024) return file;
      throw new Error('Could not open this image (type: ' + kind + ', ' + mb(file.size) + '). It may be too large for this device.');
    }

    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    var sc = Math.min(1, MAX_SIDE / Math.max(w, h));
    w = Math.round(w * sc); h = Math.round(h * sc);
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    if (img.close) img.close();
    var blob = await new Promise(function(r){ c.toBlob(r, 'image/jpeg', 0.85); });
    if (!blob) throw new Error('Could not convert the image.');
    return blob;
  }

  // 写真を1枚ずつ送る（1リクエスト1枚）
  async function uploadPhotos(postId, files, alt, msg){
    var ok = 0, errors = [];
    for (var i = 0; i < files.length; i++) {
      setMsg(msg, 'Uploading ' + (i + 1) + ' / ' + files.length + '…');
      try {
        var fd = new FormData();
        fd.append('post_id', postId);
        fd.append('alt', alt);
        fd.append('file', await toJpeg(files[i]), 'photo.jpg');
        await call(fd);
        ok++;
      } catch (err) {
        errors.push(files[i].name + '：' + err.message);
      }
    }
    return { ok: ok, errors: errors };
  }
  function resultText(r){
    var t = r.ok + (r.ok === 1 ? ' photo' : ' photos') + ' uploaded.';
    if (r.errors.length) t += '\nFailed: ' + r.errors.length + '\n' + r.errors.join('\n');
    return t;
  }

  // ---------- 選択した写真のプレビュー ----------
  document.querySelectorAll('input[type="file"]').forEach(function(input){
    input.addEventListener('change', function(){
      var ul = input.form.querySelector('[data-preview]');
      ul.querySelectorAll('img').forEach(function(i){ URL.revokeObjectURL(i.src); });
      ul.innerHTML = '';
      Array.from(input.files).forEach(function(f){
        var li = el('li');
        var img = el('img');
        img.src = URL.createObjectURL(f);
        img.alt = f.name;
        li.appendChild(img);
        ul.appendChild(li);
      });
    });
  });
  function resetFiles(form){
    form.files.value = '';
    form.querySelector('[data-preview]').innerHTML = '';
  }

  // ---------- 新規投稿 ----------
  $('create-form').addEventListener('submit', function(e){
    e.preventDefault();
    var form = this, msg = $('create-msg');
    var files = Array.from(form.files.files);
    if (!files.length) return;
    run(async function(){
      setMsg(msg, 'Creating post…');
      var post = (await action('create_post', {
        title: form.title.value, event_date: form.event_date.value, caption: form.caption.value
      })).post;
      var r = await uploadPhotos(post.id, files, form.alt.value, msg);
      if (r.ok === 0) {
        // 写真が1枚も入らなかったら空の投稿は消しておく
        try { await action('delete_post', { id: post.id }); } catch (_) {}
        setMsg(msg, 'Could not create the post.\n' + r.errors.join('\n'), true);
        return;
      }
      setMsg(msg, resultText(r), r.errors.length > 0);
      // タイトル・日付・説明・代替テキストは残す（同じ出来事の続きを投稿しやすく）
      resetFiles(form);
      await loadPosts();
    });
  });

  // 入力欄を空にする（「入力をクリア」ボタン）
  $('create-clear').addEventListener('click', function(){
    var f = $('create-form');
    f.title.value = ''; f.caption.value = ''; f.alt.value = '';
    f.event_date.value = todayJst();
    resetFiles(f);
    setMsg($('create-msg'), '');
  });

  // ---------- 投稿一覧 ----------
  async function loadPosts(){
    var res = await sb.from('posts')
      .select('id,title,event_date,caption,sort_order,photos(id,storage_path,alt,sort_order)')
      .order('sort_order', { ascending: false })
      .order('sort_order', { ascending: true, referencedTable: 'photos' })
      .limit(1000);
    var ul = $('post-list');
    if (res.error) { ul.innerHTML = ''; ul.appendChild(el('li', 'admin-empty', 'Failed to load.')); return; }
    posts = res.data;
    renderPosts();
    if (editing) {
      var fresh = posts.find(function(p){ return p.id === editing.id; });
      if (fresh) { editing = fresh; renderEditPhotos(); } else closeEdit();
    }
  }

  function renderPosts(){
    var ul = $('post-list');
    ul.innerHTML = '';
    if (!posts.length) { ul.appendChild(el('li', 'admin-empty', 'No posts yet.')); return; }
    posts.forEach(function(p, i){
      var li = el('li');
      if (editing && editing.id === p.id) li.classList.add('is-editing');
      var cover = p.photos[0];
      var thumb = el('div', 'admin-thumb');
      if (cover) { var img = el('img'); img.src = imgUrl(cover.storage_path); img.alt = ''; img.loading = 'lazy'; thumb.appendChild(img); }
      var info = el('div', 'admin-info');
      info.append(
        el('time', null, fmtDate(p.event_date)),
        el('div', 't', p.title),
        el('small', null, p.photos.length + (p.photos.length === 1 ? ' photo' : ' photos'))
      );
      var btns = el('div', 'admin-btns');
      btns.append(
        button('↑', 'admin-btn', function(){ movePost(i, -1); }, i === 0),
        button('↓', 'admin-btn', function(){ movePost(i, 1); }, i === posts.length - 1),
        button('Edit', 'admin-btn', function(){ openEdit(p); }),
        button('Delete', 'admin-btn admin-danger', function(){ deletePost(p); })
      );
      li.append(thumb, info, btns);
      ul.appendChild(li);
    });
  }

  function movePost(i, dir){
    var j = i + dir;
    if (j < 0 || j >= posts.length) return;
    run(async function(){
      var before = posts.slice();
      var tmp = posts[i]; posts[i] = posts[j]; posts[j] = tmp;
      renderPosts(); // 先に見た目を変える
      try {
        await action('reorder_posts', { ids: posts.map(function(p){ return p.id; }) });
      } catch (err) {
        posts = before; renderPosts();
        throw err;
      }
    });
  }

  function deletePost(p){
    if (!confirm('Delete "' + p.title + '" (' + fmtDate(p.event_date) + ', ' + p.photos.length + ' photos)?\nAll photos in this post will be deleted. This cannot be undone.')) return;
    run(async function(){
      await action('delete_post', { id: p.id });
      if (editing && editing.id === p.id) closeEdit();
      await loadPosts();
    });
  }

  // ---------- 編集 ----------
  function openEdit(p){
    editing = p;
    var f = $('edit-form');
    f.title.value = p.title;
    f.event_date.value = p.event_date;
    f.caption.value = p.caption || '';
    setMsg($('edit-msg'), '');
    setMsg($('add-msg'), '');
    resetFiles($('add-form'));
    $('edit-view').hidden = false;
    renderEditPhotos();
    renderPosts();
    $('edit-view').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function closeEdit(){
    editing = null;
    $('edit-view').hidden = true;
    if (posts.length) renderPosts();
  }
  $('edit-close').addEventListener('click', closeEdit);

  $('edit-form').addEventListener('submit', function(e){
    e.preventDefault();
    if (!editing) return;
    var f = this, msg = $('edit-msg');
    run(async function(){
      setMsg(msg, 'Saving…');
      await action('update_post', {
        id: editing.id, title: f.title.value, event_date: f.event_date.value, caption: f.caption.value
      });
      setMsg(msg, 'Saved.');
      await loadPosts();
    });
  });

  function renderEditPhotos(){
    var ul = $('edit-photos');
    ul.innerHTML = '';
    var list = editing.photos;
    if (!list.length) { ul.appendChild(el('li', 'admin-empty', 'No photos. Add some below.')); return; }
    list.forEach(function(ph, i){
      var li = el('li');
      var img = el('img'); img.src = imgUrl(ph.storage_path); img.alt = ''; img.loading = 'lazy';
      var no = el('span', 'admin-no', i === 0 ? 'COVER' : String(i + 1));
      var btns = el('div', 'admin-btns');
      btns.append(
        button('←', 'admin-btn', function(){ movePhoto(i, -1); }, i === 0),
        button('→', 'admin-btn', function(){ movePhoto(i, 1); }, i === list.length - 1),
        button('Delete', 'admin-btn admin-danger', function(){ deletePhoto(ph); })
      );
      li.append(img, no, btns);
      ul.appendChild(li);
    });
  }

  function movePhoto(i, dir){
    var list = editing.photos, j = i + dir;
    if (j < 0 || j >= list.length) return;
    run(async function(){
      var before = list.slice();
      var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
      renderEditPhotos(); renderPosts();
      try {
        await action('reorder_photos', { post_id: editing.id, ids: list.map(function(p){ return p.id; }) });
      } catch (err) {
        editing.photos = before; renderEditPhotos(); renderPosts();
        throw err;
      }
    });
  }

  function deletePhoto(ph){
    if (!confirm('Delete this photo? This cannot be undone.')) return;
    run(async function(){
      await action('delete_photo', { id: ph.id });
      await loadPosts();
    });
  }

  $('add-form').addEventListener('submit', function(e){
    e.preventDefault();
    if (!editing) return;
    var form = this, msg = $('add-msg');
    var files = Array.from(form.files.files);
    if (!files.length) return;
    run(async function(){
      var r = await uploadPhotos(editing.id, files, form.alt.value, msg);
      setMsg(msg, resultText(r), r.errors.length > 0);
      if (r.ok) { resetFiles(form); form.alt.value = ''; await loadPosts(); }
    });
  });
})();
