/* =====================================================================
   FARO · RAIO-X DE CRÉDITO
   Sinal de risco (verde/amarelo/vermelho) com bases públicas gratuitas.
   Não é score de crédito e não substitui Serasa/SPC.

   - Check 1 (situação cadastral) vem automático da Receita que o Faro já consulta.
   - Check 6 (sanções CEIS/CNEP) é automático quando o Faro consultou o Portal da Transparência.
   - Checks 2 a 5 são manuais: o usuário abre o site oficial (o CNPJ vai copiado) e marca o resultado.
   - Marcações ficam no aparelho (localStorage) e, se a empresa estiver em "Meus leads", também em dados.credito.
   - Certidões com validade (federal e CNDT 180 dias, FGTS 30 dias) voltam a "não consultado" quando vencem.

   Usa globais da página do Faro: esc, fmtCnpj, fmtData, toast, chamar, abrir, DET, LISTA, listaStore, leadDoItem.
   ===================================================================== */
(function () {
  'use strict';

  var CHECKS = [
    { k: 'fiscal', n: 2, nome: 'Débitos fiscais federais', fonte: 'Receita Federal / PGFN', validade: 180,
      prova: 'Certidão da Receita/PGFN: débitos tributários federais e Dívida Ativa da União.',
      links: [['Consultar certidão', 'https://solucoes.receita.fazenda.gov.br/']] },
    { k: 'trabalhista', n: 3, nome: 'Débitos trabalhistas (CNDT)', fonte: 'TST', validade: 180,
      prova: 'Condenações trabalhistas não pagas.',
      links: [['Consultar CNDT', 'https://cndt-certidao.tst.jus.br/']] },
    { k: 'fgts', n: 4, nome: 'FGTS (CRF)', fonte: 'Caixa', validade: 30,
      prova: 'Se a empresa está em dia com os depósitos do FGTS dos funcionários.',
      links: [['Consultar CRF', 'https://consulta-crf.caixa.gov.br/']] },
    { k: 'protestos', n: 5, nome: 'Protestos (CENPROT)', fonte: 'Central Nacional de Protestos', validade: 0,
      prova: 'Títulos protestados em cartório (dívidas levadas a protesto).',
      nota: 'Grátis, mas pede cadastro no site.',
      links: [['Consultar protestos', 'https://pesquisaprotesto.com.br/']] },
    { k: 'sancoes', n: 6, nome: 'Sanções (CEIS/CNEP)', fonte: 'Portal da Transparência (CGU)', validade: 0,
      prova: 'Empresas inidôneas, suspensas de licitar ou punidas pela Lei Anticorrupção.',
      links: [['CEIS', 'https://portaldatransparencia.gov.br/sancoes/consulta?cadastro=1'], ['CNEP', 'https://portaldatransparencia.gov.br/sancoes/consulta?cadastro=2']] }
  ];
  var ROTULO = { regular: 'Regular', pendencia: 'Com pendência', nao: 'Não consultado' };
  var CTX = {};          // cnpj -> { item, det } para redesenhar o cartão
  var ITEM_ABA = null;   // empresa consultada na aba Crédito
  var CARREGANDO = false, ERRO = '';

  function dig(c) { return String(c || '').replace(/\D/g, ''); }
  function chaveLocal(cnpj) { return 'faro_credito_' + cnpj; }

  /* ---------- marcações ---------- */
  function ler(cnpj, item) {
    var loc = null, lead = item && window.leadDoItem ? leadDoItem(item) : null, doLead = lead && lead.dados && lead.dados.credito;
    try { loc = JSON.parse(localStorage.getItem(chaveLocal(cnpj)) || 'null'); } catch (e) { loc = null; }
    if (doLead && doLead.cnpj === cnpj && (!loc || (doLead.atualizado || '') > (loc.atualizado || ''))) loc = doLead;
    return loc && loc.marcas ? loc : { cnpj: cnpj, marcas: {}, atualizado: '' };
  }
  function gravar(cnpj, item, reg) {
    reg.atualizado = new Date().toISOString();
    localStorage.setItem(chaveLocal(cnpj), JSON.stringify(reg));
    var lead = item && window.leadDoItem ? leadDoItem(item) : null;
    if (lead && window.listaStore) {
      listaStore.editar(lead, { dados: Object.assign({}, lead.dados, { credito: reg }) }).catch(function () { toast('Marcação salva só neste aparelho.'); });
    }
  }
  // marca efetiva: considera a validade da certidão
  function efetiva(ch, m) {
    if (!m || !m.v || m.v === 'nao') return { v: 'nao' };
    if (ch.validade && m.em) {
      var dias = Math.floor((Date.now() - new Date(m.em).getTime()) / 864e5);
      if (dias > ch.validade) return { v: 'nao', vencida: m.em };
    }
    return { v: m.v, em: m.em };
  }

  /* ---------- sinal ---------- */
  function sancoesAuto(det) {
    var g = det && det.governo;
    if (!g || !g.consultado) return null;
    return (g.sancoes || []).length ? 'pendencia' : 'regular';
  }
  function calcular(rf, det, reg) {
    var sit = String(rf && rf.situacao || '').toUpperCase().trim();
    var grave = /BAIXADA|INAPTA|NULA/.test(sit);
    var vals = {};
    CHECKS.forEach(function (ch) {
      vals[ch.k] = ch.k === 'sancoes' && sancoesAuto(det) ? { v: sancoesAuto(det), auto: true } : efetiva(ch, reg.marcas[ch.k]);
    });
    var ks = Object.keys(vals);
    var pend = ks.filter(function (k) { return vals[k].v === 'pendencia'; });
    var nao = ks.filter(function (k) { return vals[k].v === 'nao'; });
    var cor, titulo, motivo;
    if (grave || pend.length) {
      cor = 'verm'; titulo = 'Vermelho · risco alto';
      motivo = [grave ? 'situação cadastral ' + sit : '', pend.length ? pend.length + ' check(s) com pendência' : ''].filter(Boolean).join(' e ') + '. Revise antes de dar prazo ou crédito.';
    } else if (nao.length || sit !== 'ATIVA') {
      cor = 'amar'; titulo = 'Amarelo · atenção';
      motivo = [sit !== 'ATIVA' ? 'situação cadastral ' + (sit || 'desconhecida') : '', nao.length ? nao.length + ' de 5 consultas ainda não feitas (ou vencidas)' : ''].filter(Boolean).join('; ') + '.';
    } else {
      cor = 'verde'; titulo = 'Verde · sem pendências públicas';
      motivo = 'Situação ATIVA e as 5 consultas sem pendência. Vale só para registros públicos gratuitos.';
    }
    return { cor: cor, titulo: titulo, motivo: motivo, vals: vals, sit: sit, feitos: 5 - nao.length };
  }

  /* ---------- cartão (ficha da empresa e aba) ---------- */
  function cardHtml(item, det) {
    var rf = det && det.receita && !det.receita.erro ? det.receita : null;
    if (!rf || !rf.cnpj) return '';
    var cnpj = dig(rf.cnpj);
    CTX[cnpj] = { item: item, det: det };
    var reg = ler(cnpj, item), s = calcular(rf, det, reg);
    var corSit = /^ATIVA$/.test(s.sit) ? 'verde' : /BAIXADA|INAPTA|NULA/.test(s.sit) ? 'verm' : 'amar';
    var h = '<div class="card cred" data-cred-card="' + cnpj + '">' +
      '<div class="tit">Raio-X de crédito</div>' +
      '<div class="cred-sinal ' + s.cor + '"><i></i><div><b>' + esc(s.titulo) + '</b><p>' + esc(s.motivo) + '</p>' +
      '<small>Sinal de risco com registros públicos · não é score de crédito · ' + s.feitos + ' de 5 consultas feitas</small></div></div>' +
      '<div class="cred-check"><div class="cred-cab"><span><small>1 · automático</small><b>Situação cadastral</b></span>' +
      '<span class="pill ' + corSit + '">' + esc(s.sit || 'sem dado') + '</span></div>' +
      '<p>Receita Federal. ATIVA é o esperado; BAIXADA ou INAPTA é vermelho na hora.</p></div>';
    CHECKS.forEach(function (ch) {
      var v = s.vals[ch.k], m = reg.marcas[ch.k];
      h += '<div class="cred-check"><div class="cred-cab"><span><small>' + ch.n + ' · ' + (v.auto ? 'automático' : 'manual') + (ch.validade ? ' · vale ' + ch.validade + ' dias' : '') + '</small><b>' + esc(ch.nome) + '</b></span>' +
        '<span class="pill ' + (v.v === 'regular' ? 'verde' : v.v === 'pendencia' ? 'verm' : '') + '">' + ROTULO[v.v] + '</span></div>' +
        '<p>' + esc(ch.prova) + ' <small>Fonte: ' + esc(ch.fonte) + '.' + (ch.nota ? ' ' + esc(ch.nota) : '') + '</small></p>';
      if (v.auto) {
        var g = det.governo;
        h += '<p class="cred-obs">Consultado pelo Faro no Portal da Transparência' + ((g.sancoes || []).length ? ': ' + g.sancoes.length + ' registro(s). Detalhes no cartão "Governo federal".' : ': nenhum registro.') + '</p>';
      } else {
        if (v.vencida) h += '<p class="cred-obs verm">A consulta de ' + fmtData(v.vencida) + ' venceu. Consulte de novo.</p>';
        else if (m && m.em && v.v !== 'nao') h += '<p class="cred-obs">Marcado em ' + fmtData(m.em) + '.</p>';
        h += '<div class="cred-acs">' + ch.links.map(function (l) {
          return '<a class="bt sm" href="' + esc(l[1]) + '" target="_blank" rel="noopener noreferrer" data-cred-copiar="' + cnpj + '">' + esc(l[0]) + ' ↗</a>';
        }).join('') + '<span class="cred-marcas" role="group" aria-label="Resultado: ' + esc(ch.nome) + '">' +
          ['regular', 'pendencia', 'nao'].map(function (val) {
            return '<button type="button" class="cred-m ' + val + '" aria-pressed="' + (v.v === val ? 'true' : 'false') + '" data-cred-marca="' + cnpj + '|' + ch.k + '|' + val + '">' + ROTULO[val] + '</button>';
          }).join('') + '</span></div>';
      }
      h += '</div>';
    });
    h += '<p class="vazio" style="padding:8px 0 0;font-size:12.5px">Ao abrir um site oficial, o CNPJ é copiado para você colar. Só dados públicos da empresa (pessoa jurídica). Não substitui Serasa/SPC nem deve ser a única base de uma decisão de crédito.</p></div>';
    return h;
  }

  function redesenharCard(cnpj) {
    var c = CTX[cnpj];
    if (!c) return;
    document.querySelectorAll('[data-cred-card="' + cnpj + '"]').forEach(function (el) { el.outerHTML = cardHtml(c.item, c.det); });
  }

  /* ---------- aba Crédito ---------- */
  function desenharAba(area) {
    var det = ITEM_ABA && DET[ITEM_ABA.id], rf = det && det.receita && !det.receita.erro ? det.receita : null;
    var h = '<div class="card" style="margin-bottom:14px"><div class="tit">Raio-X de crédito por CNPJ</div>' +
      '<p class="vazio" style="padding:0 0 10px">Antes de dar prazo, fechar contrato ou aceitar boleto: um sinal de risco com bases públicas gratuitas. Cada consulta conta como 1 empresa aberta no uso justo.</p>' +
      '<form id="cred-form" style="display:flex;gap:8px;flex-wrap:wrap"><input id="cred-cnpj" inputmode="numeric" autocomplete="off" placeholder="00.000.000/0000-00" value="' + esc(rf ? fmtCnpj(rf.cnpj) : '') + '" style="flex:1;min-width:200px;border:1px solid var(--ln2);border-radius:12px;padding:10px 12px;font-size:15px">' +
      '<button class="bt esc" type="submit"' + (CARREGANDO ? ' disabled' : '') + '>' + (CARREGANDO ? 'Consultando...' : 'Fazer raio-x') + '</button></form>' +
      (ERRO ? '<p class="erro" style="margin-top:10px">' + esc(ERRO) + '</p>' : '') + '</div>';
    if (CARREGANDO) h += '<div class="card"><div class="carregando"><i></i>Consultando a Receita...</div></div>';
    else if (rf) {
      var lead = leadDoItem(ITEM_ABA);
      h += '<div class="card" style="margin-bottom:14px"><div class="tit">' + esc(rf.razao) + '</div>' +
        (rf.fantasia && rf.fantasia !== rf.razao ? '<p class="vazio" style="padding:0 0 8px">' + esc(rf.fantasia) + '</p>' : '') +
        '<div class="dados">' +
        '<div><span>CNPJ</span><span>' + esc(fmtCnpj(rf.cnpj)) + '</span></div>' +
        (rf.abertura ? '<div><span>Abertura</span><span>' + fmtData(rf.abertura) + ' (' + anosDesde(rf.abertura) + ' anos)</span></div>' : '') +
        (rf.porte ? '<div><span>Porte</span><span>' + esc(rf.porte) + '</span></div>' : '') +
        (rf.capital ? '<div><span>Capital social</span><span>R$ ' + Number(rf.capital).toLocaleString('pt-BR') + '</span></div>' : '') +
        (rf.cnae ? '<div><span>Atividade principal</span><span>' + esc(rf.cnae) + '</span></div>' : '') +
        '<div><span>Município</span><span>' + esc([rf.municipio, rf.uf].filter(Boolean).join(' / ')) + '</span></div>' +
        '<div><span>Sócios no QSA</span><span>' + (rf.socios || []).length + '</span></div>' +
        (rf.natureza ? '<div><span>Natureza jurídica</span><span>' + esc(rf.natureza) + '</span></div>' : '') +
        '</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
        '<button class="bt sm" data-abrir="' + esc(ITEM_ABA.id) + '">Abrir ficha completa</button>' +
        '<button class="bt pri sm" data-salvar="' + esc(ITEM_ABA.id) + '"' + (lead ? ' disabled' : '') + '>' + (lead ? 'Na sua lista ✓' : 'Salvar na lista') + '</button></div></div>' +
        cardHtml(ITEM_ABA, det);
    }
    area.innerHTML = h;
  }

  function consultar(cnpj) {
    ERRO = '';
    if (cnpj.length !== 14) { ERRO = 'O CNPJ precisa ter 14 dígitos (você digitou ' + cnpj.length + ').'; return redesenharAba(); }
    if (!cnpjValido(cnpj)) { ERRO = 'Este CNPJ não é válido: os dígitos verificadores não conferem.'; return redesenharAba(); }
    CARREGANDO = true; redesenharAba();
    chamar({ acao: 'cnpj', cnpj: cnpj }).then(function (d) {
      if (!d.receita || d.receita.erro) throw new Error((d.receita && d.receita.erro) || 'CNPJ não encontrado na Receita.');
      var rf = d.receita, id = 'cnpj:' + cnpj;
      ITEM_ABA = { id: id, nome: rf.fantasia || rf.razao, cnpj: cnpj, fonte: 'receita', categoria: rf.cnae || '',
        endereco: [rf.endereco, rf.bairro, rf.municipio, rf.uf].filter(Boolean).join(', '), telefone: rf.telefone || '' };
      DET[id] = { receita: rf, governo: d.governo || null, site: d.site || null, instagram: d.instagram || null, casamento: { candidatos: [], escolhido: { metodo: 'manual', cnpj: cnpj } } };
    }).catch(function (e) { ERRO = e.message || 'Não consegui consultar agora.'; })
      .then(function () { CARREGANDO = false; redesenharAba(); });
  }
  function redesenharAba() { if (window.ABA === 'credito') desenharAba(document.querySelector('#area')); }
  function cnpjValido(d) {
    if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
    function dv(b, w) { var s = 0; for (var i = 0; i < w.length; i++) s += +b.charAt(i) * w[i]; var r = s % 11; return r < 2 ? 0 : 11 - r; }
    return dv(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === +d.charAt(12) && dv(d.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === +d.charAt(13);
  }

  /* ---------- eventos ---------- */
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-cred-marca]');
    if (el) {
      var p = el.dataset.credMarca.split('|'), cnpj = p[0], c = CTX[cnpj];
      var reg = ler(cnpj, c && c.item);
      reg.marcas[p[1]] = p[2] === 'nao' ? null : { v: p[2], em: new Date().toISOString() };
      gravar(cnpj, c && c.item, reg);
      redesenharCard(cnpj);
      return;
    }
    el = ev.target.closest('[data-cred-copiar]');
    if (el && navigator.clipboard) {
      navigator.clipboard.writeText(el.dataset.credCopiar).then(function () { toast('CNPJ copiado: cole no site oficial'); }).catch(function () {});
    }
  });
  document.addEventListener('submit', function (ev) {
    if (ev.target.id !== 'cred-form') return;
    ev.preventDefault();
    consultar(dig(document.getElementById('cred-cnpj').value));
  });
  document.addEventListener('input', function (ev) {
    if (ev.target.id !== 'cred-cnpj') return;
    var d = dig(ev.target.value).slice(0, 14);
    ev.target.value = d.length === 14 ? fmtCnpj(d) : d;
  });

  /* ---------- estilo ---------- */
  var css = document.createElement('style');
  css.textContent =
    '.cred-sinal{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:12px;margin:0 0 12px;background:rgba(15,42,51,.06)}' +
    '.cred-sinal i{flex:0 0 auto;width:18px;height:18px;border-radius:50%;margin-top:3px;background:var(--suave)}' +
    '.cred-sinal.verde{background:rgba(46,125,91,.1)}.cred-sinal.verde i{background:var(--verde)}' +
    '.cred-sinal.amar{background:rgba(168,112,28,.12)}.cred-sinal.amar i{background:var(--amar)}' +
    '.cred-sinal.verm{background:rgba(179,65,46,.1)}.cred-sinal.verm i{background:var(--verm)}' +
    '.cred-sinal p{margin:2px 0 4px;font-size:14px}.cred-sinal small{color:var(--suave);font-size:12px}' +
    '.cred-check{border-top:1px dashed var(--ln);padding:10px 0}' +
    '.cred-cab{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}' +
    '.cred-cab small{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--acento)}' +
    '.cred-check p{margin:4px 0 6px;font-size:13.5px}.cred-check p small{color:var(--suave)}' +
    '.cred-obs{font-size:12.5px!important;color:var(--suave)}.cred-obs.verm{color:var(--verm)}' +
    '.cred-acs{display:flex;flex-wrap:wrap;gap:6px;align-items:center}' +
    '.cred-marcas{display:inline-flex;flex-wrap:wrap;gap:4px;margin-left:auto}' +
    '.cred-m{border:1px solid var(--ln2);background:#fff;border-radius:999px;padding:6px 10px;font-size:12.5px;font-weight:600;cursor:pointer;color:var(--texto)}' +
    '.cred-m[aria-pressed="true"].regular{background:var(--verde);border-color:var(--verde);color:#fff}' +
    '.cred-m[aria-pressed="true"].pendencia{background:var(--verm);border-color:var(--verm);color:#fff}' +
    '.cred-m[aria-pressed="true"].nao{background:var(--suave);border-color:transparent;color:#fff}' +
    '@media(max-width:600px){.cred-marcas{margin-left:0;width:100%}.cred-m{flex:1}}';
  document.head.appendChild(css);

  window.FaroCredito = { cardHtml: cardHtml, desenharAba: desenharAba, itemAba: function () { return ITEM_ABA; } };
})();
