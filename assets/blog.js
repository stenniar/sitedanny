/* Blog dannyaraujo.com.br: barra de leitura, compartilhar, teste rápido e filtro por assunto. */
(function () {
  var barra = document.querySelector('.progresso');
  var art = document.querySelector('article');
  if (barra && art) {
    var atualiza = function () {
      var r = art.getBoundingClientRect();
      var total = r.height - window.innerHeight;
      var p = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 0;
      barra.style.transform = 'scaleX(' + p + ')';
    };
    window.addEventListener('scroll', atualiza, { passive: true });
    atualiza();
  }

  // Compartilhar
  var url = location.href.split('#')[0];
  var titulo = document.title;
  document.querySelectorAll('[data-share]').forEach(function (el) {
    var tipo = el.getAttribute('data-share');
    if (tipo === 'whatsapp') el.href = 'https://wa.me/?text=' + encodeURIComponent(titulo + ' ' + url);
    if (tipo === 'linkedin') el.href = 'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(url);
    if (tipo === 'copiar') el.addEventListener('click', function () {
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () {
        el.textContent = 'Link copiado';
        setTimeout(function () { el.textContent = 'Copiar link'; }, 2000);
      }).catch(function () { prompt('Copie o link:', url); });
    });
  });

  // Teste rápido: conta as caixas marcadas e mostra a faixa correspondente
  document.querySelectorAll('.teste').forEach(function (t) {
    var out = t.querySelector('output');
    var faixas = JSON.parse(t.getAttribute('data-faixas') || '[]'); // [[minimo, texto], ...] em ordem crescente
    var calc = function () {
      var n = t.querySelectorAll('input:checked').length;
      var txt = '';
      faixas.forEach(function (f) { if (n >= f[0]) txt = f[1]; });
      out.textContent = n + ' de ' + t.querySelectorAll('input').length + ' marcados. ' + txt;
    };
    t.addEventListener('change', calc);
    calc();
  });

  // Filtro por assunto na página do blog
  var filtros = document.querySelector('.filtros');
  if (filtros) {
    filtros.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      filtros.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      var cat = b.getAttribute('data-cat');
      document.querySelectorAll('.lista-blog .card').forEach(function (c) {
        c.hidden = cat !== 'todos' && c.getAttribute('data-cat') !== cat;
      });
    });
  }
})();
