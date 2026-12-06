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
