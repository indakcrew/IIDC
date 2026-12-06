(function(){
  var b=document.getElementById('menu-btn'),n=document.getElementById('gnav');
  b.addEventListener('click',function(){
    var o=n.classList.toggle('open');
    b.setAttribute('aria-expanded',o?'true':'false');
  });
  n.addEventListener('click',function(e){
    if(e.target.tagName==='A'){n.classList.remove('open');b.setAttribute('aria-expanded','false');}
  });
})();

(function(){
  var links = document.querySelectorAll('.gnav a');
  function mark(){
    var file = location.pathname.split('/').pop() || 'index.html';
    var best = null, fallback = null;
    links.forEach(function(a){
      a.removeAttribute('aria-current');
      var u = new URL(a.getAttribute('href'), location.href);
      var f = u.pathname.split('/').pop() || 'index.html';
      if (f !== file) return;
      if (u.hash && u.hash === location.hash) best = a;
      if (!fallback && (u.hash === '' || u.hash === '#home')) fallback = a;
    });
    (best || fallback || links[0]).setAttribute('aria-current', 'page');
  }
  mark();
  window.addEventListener('hashchange', mark);
})();

(function(){
  if (!('IntersectionObserver' in window)) return;
  var targets = document.querySelectorAll('h2, .greeting > *, .news-grid li, .more, .day, .schedule-note, .access > *');
  var io = new IntersectionObserver(function(entries){
    entries.forEach(function(en){
      if (en.isIntersecting){
        en.target.classList.add('show');
        io.unobserve(en.target);
      }
    });
  }, {threshold:0.15});
  targets.forEach(function(el){
    el.classList.add('fade');
    io.observe(el);
  });
})();
