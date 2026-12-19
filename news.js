// NEWS & PHOTOS を Supabase から読み込んで表示する（閲覧専用）
//  ul[data-posts]        … 投稿カード一覧（data-limit / data-archive）
//  ul[data-post-archive] … 年月アーカイブ
//  [data-post-detail]    … 投稿ページ（post.html?id=...）
(function(){
  var cfg = window.IIDC_CONFIG;
  if (!cfg || !window.supabase) return;
  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function imgUrl(path){ return sb.storage.from(cfg.bucket).getPublicUrl(path).data.publicUrl; }
  function fmtDate(d){ return d.replace(/-/g, '.'); }
  function fmtYm(ym){ return ym.replace('-', '.'); }
  function param(name){ return new URLSearchParams(location.search).get(name); }

  function currentYm(){
    var ym = param('ym');
    return ym && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) ? ym : null;
  }
  function nextMonthStart(ym){
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
    if (m === 12) { y++; m = 1; } else { m++; }
    return y + '-' + String(m).padStart(2, '0') + '-01';
  }
  function message(ul, text){
    ul.innerHTML = '';
    ul.removeAttribute('aria-busy');
    var li = document.createElement('li');
    li.className = 'news-empty';
    li.textContent = text;
    ul.appendChild(li);
  }

  // 写真が読み込まれるまで、入れ物を光らせておく
  function watchLoad(img, box){
    box.classList.add('is-loading');
    function done(){ box.classList.remove('is-loading'); }
    img.addEventListener('load', done);
    img.addEventListener('error', done);
    if (img.complete && img.naturalWidth) done();
  }

  // textContent で組み立てる（HTMLとして解釈させない = XSS対策）
  function buildCard(p){
    var li = document.createElement('li');
    var a = document.createElement('a');
    a.href = 'post.html?id=' + p.id;
    var thumb = document.createElement('div');
    thumb.className = 'thumb';
    var cover = p.photos && p.photos[0];
    if (cover) {
      var img = document.createElement('img');
      img.src = imgUrl(cover.storage_path);
      img.alt = cover.alt || p.title;
      img.loading = 'lazy'; img.decoding = 'async';
      thumb.appendChild(img);
      watchLoad(img, thumb);
    }
    var time = document.createElement('time');
    time.dateTime = p.event_date;
    time.textContent = fmtDate(p.event_date);
    var t = document.createElement('span');
    t.className = 't';
    t.textContent = p.title;
    a.append(thumb, time, t);
    li.appendChild(a);
    return li;
  }

  // data-limit あり … その件数だけ（HOME は最新4件）
  // data-limit なし … 全件（1000件ずつ取得）
  // data-archive    … ?ym=YYYY-MM があればその月だけ
  async function renderList(ul){
    var limit = ul.dataset.limit ? Math.max(1, +ul.dataset.limit) : Infinity;
    var ym = ul.hasAttribute('data-archive') ? currentYm() : null;
    var PAGE = 1000, all = [];

    while (all.length < limit) {
      var from = all.length, to = Math.min(from + PAGE, limit) - 1;
      var q = sb.from('posts')
        .select('id,title,event_date,photos(storage_path,alt,sort_order)')
        .order('sort_order', { ascending: false })
        .order('sort_order', { ascending: true, referencedTable: 'photos' })
        .limit(1, { referencedTable: 'photos' })   // カバー写真だけ取得
        .range(from, to);
      if (ym) q = q.gte('event_date', ym + '-01').lt('event_date', nextMonthStart(ym));
      var res = await q;
      if (res.error) { console.error(res.error); message(ul, 'Failed to load. Please try again later.'); return; }
      all = all.concat(res.data);
      if (res.data.length < to - from + 1) break; // 最後まで取れた
    }

    if (!all.length) { message(ul, ym ? 'No posts in this period.' : 'No posts yet.'); return; }
    ul.innerHTML = '';
    ul.removeAttribute('aria-busy');
    all.forEach(function(p){ ul.appendChild(buildCard(p)); });
  }

  async function renderArchive(ul){
    var res = await sb.from('post_archive').select('ym,count');
    ul.removeAttribute('aria-busy');
    if (res.error) { console.error(res.error); ul.innerHTML = ''; return; }
    var ym = currentYm();
    ul.innerHTML = '';
    [{ ym: null, label: 'ALL' }].concat(res.data.map(function(r){
      return { ym: r.ym, label: fmtYm(r.ym) + ' (' + r.count + ')' };
    })).forEach(function(item){
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.href = item.ym ? 'news.html?ym=' + item.ym + '#news' : 'news.html#news';
      a.textContent = item.label;
      if (item.ym === ym) a.setAttribute('aria-current', 'page');
      li.appendChild(a);
      ul.appendChild(li);
    });
  }

  async function renderDetail(box){
    var titleEl = box.querySelector('[data-post-title]');
    var dateEl = box.querySelector('[data-post-date]');
    var capEl = box.querySelector('[data-post-caption]');
    var gallery = box.querySelector('[data-post-gallery]');
    var id = param('id');
    function notFound(){
      titleEl.textContent = 'NEWS';
      dateEl.textContent = '';
      message(gallery, 'Post not found.');
    }
    if (!id || !UUID.test(id)) { notFound(); return; }

    var res = await sb.from('posts')
      .select('id,title,event_date,caption,photos(id,storage_path,alt,sort_order)')
      .eq('id', id)
      .order('sort_order', { ascending: true, referencedTable: 'photos' })
      .maybeSingle();
    if (res.error || !res.data) { notFound(); return; }

    var p = res.data;
    document.title = p.title + ' | IIDC';
    titleEl.textContent = p.title;
    dateEl.dateTime = p.event_date;
    dateEl.textContent = fmtDate(p.event_date);
    capEl.textContent = p.caption || '';
    capEl.hidden = !p.caption;

    // 「← NEWS」は来たページに戻す（ALLから来たらALL、月から来たらその月。それ以外はALL）
    var back = box.querySelector('[data-post-back]');
    if (back) {
      var href = 'news.html#news';
      try {
        var ref = new URL(document.referrer);
        if (ref.origin === location.origin && /\/news\.html$/.test(ref.pathname)) {
          href = 'news.html' + ref.search + '#news';
        }
      } catch (_) {}
      back.href = href;
    }

    gallery.innerHTML = '';
    gallery.removeAttribute('aria-busy');
    if (!p.photos.length) { message(gallery, 'No photos yet.'); return; }
    p.photos.forEach(function(ph){
      var li = document.createElement('li');
      var a = document.createElement('a');
      var url = imgUrl(ph.storage_path);
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
      var img = document.createElement('img');
      img.src = url; img.alt = ph.alt || p.title; img.loading = 'lazy'; img.decoding = 'async';
      if (ph.width && ph.height) { img.width = ph.width; img.height = ph.height; }
      a.appendChild(img);
      watchLoad(img, a);
      li.appendChild(a);
      gallery.appendChild(li);
    });
  }

  var label = document.querySelector('[data-archive-label]');
  if (label) {
    var ym = currentYm();
    label.textContent = ym ? 'Posts from ' + fmtYm(ym) : '';
    label.hidden = !ym;
  }
  document.querySelectorAll('ul[data-posts]').forEach(renderList);
  document.querySelectorAll('ul[data-post-archive]').forEach(renderArchive);
  document.querySelectorAll('[data-post-detail]').forEach(renderDetail);
})();
