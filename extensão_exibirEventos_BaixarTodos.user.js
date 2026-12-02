// ==UserScript==
// @name         E-TCESP - Evento + Baixar Todos
// @namespace    http://tampermonkey.net/
// @version      1.8.1
// @description  Mostra (ev. X.Y) antes de cada arquivo e baixa os arquivos do processo inteiro ou de um evento numa pasta com o número do processo, dentro de Downloads. Despachos (.html) e publicações do DOE (.lnk) são salvos com o conteúdo, para abrir sem internet.
// @author       Gabriel Zaneta Pinheiro
// @match        https://e-processo.tce.sp.gov.br/*
// @noframes     true
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @connect      e-processo.tce.sp.gov.br
// @connect      do.tce.sp.gov.br
// @connect      tce.sp.gov.br
// @connect      self
// @connect      *
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/gabrielzanetapinheiro/Listar-Eventos-e-Baixar-Todos-eTCESP/main/extens%C3%A3o_exibirEventos_BaixarTodos.user.js
// @updateURL    https://raw.githubusercontent.com/gabrielzanetapinheiro/Listar-Eventos-e-Baixar-Todos-eTCESP/main/extens%C3%A3o_exibirEventos_BaixarTodos.user.js
// ==/UserScript==

/*
 * COMO FUNCIONA
 *
 * O e-TCESP é feito de quadros (frames) aninhados. Este código roda só no
 * quadro do topo (@noframes) e faz duas coisas:
 *
 *  1. Injeta a parte visual (a função `interfaceDaPagina`) em cada quadro do
 *     e-TCESP: número do evento ao lado de cada arquivo, botão "Baixar todos os
 *     arquivos" e, em cada evento aberto, botão "Baixar N arquivos" embaixo do
 *     nome de quem movimentou.
 *  2. Serve de "host" dos downloads, porque só aqui existem GM_download e
 *     GM_xmlhttpRequest. Os quadros pedem por postMessage. Como o host fica no
 *     topo, um download continua mesmo se o quadro do processo for trocado.
 *
 * A PASTA COM O NÚMERO DO PROCESSO
 *
 * Página e userscript não conseguem criar pastas no computador. Quem cria a
 * subpasta dentro de Downloads é a API de downloads do navegador, e o
 * Tampermonkey só a usa com a permissão "downloads" do Chrome:
 *  - Modo de Download "Padrão" (o de fábrica): pede a permissão no primeiro
 *    download de cada sessão do navegador. Se a pessoa fechar ou recusar o
 *    pedido, ele salva solto em Downloads até o Chrome ser reaberto.
 *  - "API do Navegador": pede a permissão ao ser escolhido e ao abrir o Chrome.
 *  - "Nativo": nunca usa a API, logo nunca cria pasta.
 * Concedida uma vez, a permissão fica valendo. O GM_info.downloadMode diz
 * "native" tanto no "Padrão" quanto no "Nativo", então o script não adivinha:
 * em todo download com pasta ele pede a API do navegador (mode: 'browser'),
 * e o resultado é pasta criada ou erro na hora, nunca arquivo solto sem aviso.
 * (Essa opção e o "mode" que o onload informa não estão na documentação: foram
 * lidos no código do Tampermonkey 5.5. Se um dia a opção sumir, o onload ainda
 * acusa "native" e o script para depois do 1º arquivo.)
 * Até a pasta funcionar uma vez, o primeiro arquivo vai sozinho, para o
 * Tampermonkey abrir um pedido de permissão só. O resultado fica guardado no
 * navegador ('tce-pasta'). Pela API do navegador, o Chrome também não pede a
 * permissão de "baixar vários arquivos": ela só vale para downloads
 * disparados pela página.
 */
(function () {
    'use strict';
    var W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    var INFO = (typeof GM_info !== 'undefined' && GM_info) ? GM_info : {};
    var TAG_PEDIDO = 'tce-pedido';
    var TAG_RESPOSTA = 'tce-resposta';

    // 'sim': a pasta será criada; 'nao': o gerenciador não cria pastas;
    // 'talvez': só dá para saber no primeiro download. O Tampermonkey informa
    // "native" tanto no modo "Nativo" quanto no "Padrão" (o de fábrica), e no
    // "Padrão" ele cria a pasta se a pessoa der a permissão que ele pede. Quem
    // decide de verdade é o primeiro arquivo: o onload informa mode "browser"
    // (pasta criada) ou "native" (arquivo solto em Downloads).
    function suportePasta(info) {
        var gerenciador = String(info.scriptHandler || '');
        var modo = String(info.downloadMode || '');
        if (/tampermonkey/i.test(gerenciador)) {
            if (modo === 'browser') return 'sim';
            if (modo === 'disabled') return 'nao';
            return 'talvez';
        }
        if (/violentmonkey|greasemonkey|userscripts/i.test(gerenciador)) return 'nao';
        return 'talvez';
    }

    var ENV = {
        versao: (INFO.script && INFO.script.version) || '1.8.1',
        gerenciador: String(INFO.scriptHandler || ''),
        modo: String(INFO.downloadMode || ''),
        pasta: suportePasta(INFO),
        tagPedido: TAG_PEDIDO,
        tagResposta: TAG_RESPOSTA
    };

    // ════════════════════════════════════════════════════════════════════
    // PARTE VISUAL — injetada em cada quadro. Precisa ser autossuficiente:
    // vira texto e roda no contexto da página.
    // ════════════════════════════════════════════════════════════════════
    function interfaceDaPagina(ENV) {
        'use strict';
        if (window.__tceUI) return;
        window.__tceUI = ENV.versao;

        var EVENT_RE = /^\d+\.\d+$/;
        var EXTRAIR_RE = /\.(html?|lnk|url)$/i;
        var LINK_ARQUIVO = 'a[href*="DownloadArquivo"]';
        var CHAVE_DICA_PERMISSAO = 'tce-dica-permissao-v1';
        var CHAVE_AVISO_SEM_PASTA = 'tce-aviso-sem-pasta-v1';
        var CHAVE_PASTA = 'tce-pasta';     // resultado do último download: pasta criada ou não
        var AJUDA = 'Se preferir, chame Gabriel Zaneta Pinheiro (UR-02) no Teams que ele ajuda a configurar.';
        // Passos com os rótulos exatos do Tampermonkey em português. Cada passo é
        // uma lista de partes: texto, { b: negrito } ou { copia: texto com botão Copiar }.
        var LINHA_HTML = '/\\.html?$/';
        var COPIA_HTML = { copia: LINHA_HTML };
        function negrito(t) { return { b: t }; }
        var PASSOS = {
            pasta: [
                ['Clique no ícone do Tampermonkey › ', negrito('Painel de opções'), '.'],
                ['Abra a aba ', negrito('Configurações'), '.'],
                ['Em ', negrito('Modo de configuração'), ', escolha ', negrito('Avançado'),
                 ' (sem isso a seção de downloads não aparece).'],
                ['Na seção ', negrito('Downloads BETA'), ', em ', negrito('Modo de Download'), ', escolha ',
                 negrito('API do Navegador'), '.'],
                ['Na mesma seção, em ', negrito('Extensões de Arquivo na Lista Branca'),
                 ', acrescente esta linha (para os despachos também irem para a pasta): ', COPIA_HTML],
                ['Clique em ', negrito('Salvar'), '. Quando o Tampermonkey pedir permissão, clique em ', negrito('OK'),
                 ' e depois em ', negrito('Permitir'), '.'],
                ['Recarregue esta página.']
            ],
            lista: [
                ['Clique no ícone do Tampermonkey › ', negrito('Painel de opções'), ' › aba ', negrito('Configurações'), '.'],
                ['Em ', negrito('Modo de configuração'), ', escolha ', negrito('Avançado'), '.'],
                ['Na seção ', negrito('Downloads BETA'), ', em ', negrito('Extensões de Arquivo na Lista Branca'),
                 ', acrescente esta linha: ', COPIA_HTML],
                ['Clique em ', negrito('Salvar'), '.']
            ]
        };
        var NOTA_REABRIR = 'Se o pedido de permissão não aparecer, feche o Chrome (todas as janelas), abra de novo e ' +
                           'baixe outra vez: o Tampermonkey volta a pedir.';
        function textoPlano(partes) {
            return partes.map(function (p) { return typeof p === 'string' ? p : (p.b || p.copia || ''); }).join('');
        }
        function textoDosPassos(qual) {
            return PASSOS[qual].map(function (p, i) { return (i + 1) + '. ' + textoPlano(p); }).join('\n') +
                   (qual === 'pasta' ? '\n' + NOTA_REABRIR : '');
        }
        var PASSOS_PASTA = textoDosPassos('pasta');   // versão em texto, para as dicas dos botões
        var ROTULO_TODOS = 'Baixar todos os arquivos';
        var HEARTBEAT_MS = 5000;

        var observer = null;
        var heartbeat = null;
        var loteTodos = null;     // lote do botão "Baixar todos" em andamento
        var lotesEvento = 0;      // quantos lotes de evento estão em andamento

        function log(msg) { try { console.log('[E-TCESP v' + ENV.versao + '] ' + msg); } catch (e) {} }
        // Só como reserva, se a janela do script não puder ser montada.
        function perguntarNativo(msg) { try { return window.confirm(msg); } catch (e) { return false; } }   // design-ok: só reserva
        function avisarNativo(msg) { try { window.alert(msg); } catch (e) {} }   // design-ok: só reserva
        function lerMarca(onde, chave) { try { return window[onde].getItem(chave) === '1'; } catch (e) { return false; } }
        function gravarMarca(onde, chave) { try { window[onde].setItem(chave, '1'); } catch (e) {} }
        function plural(n, um, varios) { return n === 1 ? um : varios.replace('#', n); }

        // ── ESTILOS (tokens num lugar só) ──
        var CSS = [
            'a.tce-main,button.tce-ev-btn,.tce-dlg-veu{',
            '--tce-texto:#1f2933;--tce-texto-suave:#4b5563;--tce-divisor:#e5e7eb;',
            '--tce-codigo-fundo:#f3f4f6;--tce-codigo-borda:#cbd5e1;',
            '--tce-acento:#1a5276;--tce-acento-forte:#154360;--tce-acento-pressao:#10344b;',
            '--tce-acento-suave:#eef4f8;--tce-acento-suave-pressao:#dde9f1;--tce-acento-borda:#6e8fa8;',
            '--tce-andamento:#78350f;--tce-andamento-texto:#7c4a03;--tce-andamento-fundo:#fff8eb;--tce-andamento-borda:#b06f12;',
            '--tce-ok:#065f46;--tce-ok-fundo:#ecfdf5;--tce-ok-borda:#3f9c7f;',
            '--tce-atencao:#92400e;--tce-atencao-texto:#8a3b00;--tce-atencao-fundo:#fff3e8;--tce-atencao-borda:#c0612a}',

            // Botão principal: mesmas medidas do "Navegar pelo Processo" (classe btAtividade do site)
            'a.tce-main{margin-left:10px;padding:5px 14px!important;border:1px solid var(--tce-acento)!important;',
            'border-radius:4px;background:var(--tce-acento)!important;color:#fff!important;text-decoration:none!important;',
            'font-weight:bold;cursor:pointer;white-space:nowrap;transition:background-color .12s ease,border-color .12s ease}',
            'a.tce-main:hover{background:var(--tce-acento-forte)!important;border-color:var(--tce-acento-forte)!important;color:#fff!important}',
            'a.tce-main:active{background:var(--tce-acento-pressao)!important}',
            'a.tce-main:focus-visible{outline:2px solid var(--tce-acento);outline-offset:2px}',
            'a.tce-main[data-estado="baixando"]{background:var(--tce-andamento)!important;border-color:var(--tce-andamento)!important}',
            'a.tce-main[data-estado="ok"]{background:var(--tce-ok)!important;border-color:var(--tce-ok)!important}',
            'a.tce-main[data-estado="atencao"]{background:var(--tce-atencao)!important;border-color:var(--tce-atencao)!important}',
            'a.tce-main .tce-ico{width:13px;height:13px;margin-right:6px;vertical-align:-2px}',

            // Botão do evento: secundário (contorno), embaixo do nome de quem movimentou
            'button.tce-ev-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:4px 0 2px;',
            'padding:3px 10px;min-height:24px;max-width:100%;box-sizing:border-box;font:bold 11px/1.2 Helvetica,Arial,sans-serif;',
            'color:var(--tce-acento);background:#fff;border:1px solid var(--tce-acento-borda);border-radius:4px;cursor:pointer;',
            'vertical-align:middle;text-align:center;text-transform:none;letter-spacing:normal;box-shadow:none;',
            'transition:background-color .12s ease,border-color .12s ease,color .12s ease}',
            'button.tce-ev-btn[hidden]{display:none!important}',
            'button.tce-ev-btn:hover{background:var(--tce-acento-suave);border-color:var(--tce-acento)}',
            'button.tce-ev-btn:active{background:var(--tce-acento-suave-pressao)}',
            'button.tce-ev-btn:focus-visible{outline:2px solid var(--tce-acento);outline-offset:2px}',
            'button.tce-ev-btn[data-estado="baixando"]{color:var(--tce-andamento-texto);background:var(--tce-andamento-fundo);',
            'border-color:var(--tce-andamento-borda);cursor:progress}',
            'button.tce-ev-btn[data-estado="ok"]{color:var(--tce-ok);background:var(--tce-ok-fundo);border-color:var(--tce-ok-borda)}',
            'button.tce-ev-btn[data-estado="atencao"]{color:var(--tce-atencao-texto);background:var(--tce-atencao-fundo);',
            'border-color:var(--tce-atencao-borda)}',
            'button.tce-ev-btn[aria-disabled="true"]{opacity:.5;cursor:not-allowed}',
            'button.tce-ev-btn .tce-ico{width:13px;height:13px;flex:none}',

            // Janela de aviso do script (no lugar do alert/confirm do navegador)
            '.tce-dlg-veu{position:fixed;top:0;right:0;bottom:0;left:0;z-index:10000;display:flex;',   // design-ok: véu precisa ficar acima de qualquer camada da página do e-TCESP
            'align-items:flex-start;justify-content:center;padding:56px 16px 24px;box-sizing:border-box;overflow:auto;',
            'background:rgba(17,24,39,.45)}',
            '.tce-dlg{box-sizing:border-box;width:100%;max-width:540px;padding:18px 20px 16px;background:#fff;',
            'color:var(--tce-texto);border:1px solid var(--tce-acento-borda);border-radius:6px;',
            'box-shadow:0 12px 32px rgba(17,24,39,.28);font:13px/1.45 Helvetica,Arial,sans-serif;text-align:left}',
            '.tce-dlg h2{margin:0 0 8px;padding:0;border:0;background:none;font:bold 15px/1.3 Helvetica,Arial,sans-serif;',
            'color:var(--tce-texto);text-transform:none;letter-spacing:normal}',
            '.tce-dlg p,.tce-dlg li{font-size:13px;line-height:1.45;color:inherit;text-align:left}',
            '.tce-dlg p{margin:0 0 8px;padding:0}',
            '.tce-dlg ul,.tce-dlg ol{margin:0 0 10px;padding:0 0 0 22px}',
            '.tce-dlg ol{list-style:decimal outside}',
            '.tce-dlg ul{list-style:disc outside}',
            '.tce-dlg li{display:list-item;margin:3px 0;padding:0}',
            '.tce-dlg b{font-weight:bold}',
            '.tce-dlg .tce-dlg-intro{margin:12px 0 4px;font-weight:bold}',
            '.tce-dlg .tce-dlg-nota{color:var(--tce-texto-suave);font-size:12px}',
            '.tce-dlg .tce-dlg-arquivos{max-height:120px;overflow:auto;font-size:12px;color:var(--tce-texto-suave)}',
            '.tce-dlg .tce-dlg-ajuda{margin:12px 0 0;padding-top:10px;border-top:1px solid var(--tce-divisor)}',
            '.tce-dlg .tce-dlg-rodape{margin:12px 0 0;color:var(--tce-texto-suave);font-size:12px}',
            '.tce-copia{display:flex;align-items:center;gap:6px;width:max-content;max-width:100%;margin:5px 0 3px;white-space:nowrap}',
            '.tce-copia code{padding:2px 6px;font:12px/1.4 Consolas,"Courier New",monospace;color:var(--tce-texto);',
            'background:var(--tce-codigo-fundo);border:1px solid var(--tce-codigo-borda);border-radius:4px;user-select:all}',
            '.tce-dlg button{font-family:Helvetica,Arial,sans-serif;text-transform:none;letter-spacing:normal;box-shadow:none;',
            'transition:background-color .12s ease,border-color .12s ease,color .12s ease}',
            '.tce-bt-copiar{display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:2px 8px;font-size:12px;',
            'font-weight:bold;color:var(--tce-acento);background:#fff;border:1px solid var(--tce-acento-borda);',
            'border-radius:4px;cursor:pointer}',
            '.tce-bt-copiar:hover{background:var(--tce-acento-suave);border-color:var(--tce-acento)}',
            '.tce-bt-copiar[data-estado="ok"]{color:var(--tce-ok);background:var(--tce-ok-fundo);border-color:var(--tce-ok-borda)}',
            '.tce-bt-copiar .tce-ico{width:12px;height:12px;flex:none}',
            '.tce-dlg-acoes{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}',
            '.tce-bt{min-height:30px;padding:5px 14px;font-size:12px;font-weight:bold;color:var(--tce-acento);',
            'background:#fff;border:1px solid var(--tce-acento-borda);border-radius:4px;cursor:pointer}',
            '.tce-bt:hover{background:var(--tce-acento-suave);border-color:var(--tce-acento)}',
            '.tce-bt-pri{color:#fff;background:var(--tce-acento);border-color:var(--tce-acento)}',
            '.tce-bt-pri:hover{background:var(--tce-acento-forte);border-color:var(--tce-acento-forte)}',
            '.tce-bt:focus-visible,.tce-bt-copiar:focus-visible{outline:2px solid var(--tce-acento);outline-offset:2px}',

            '.tce-ico{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;overflow:visible}',
            '.tce-ico.tce-gira{animation:tce-gira .8s linear infinite}',
            '@keyframes tce-gira{to{transform:rotate(360deg)}}',
            '@media (prefers-reduced-motion:reduce){.tce-ico.tce-gira{animation:none}}'
        ].join('');

        function garantirEstilo() {
            if (document.getElementById('tce-estilo')) return;
            var st = document.createElement('style');
            st.id = 'tce-estilo';
            st.textContent = CSS;
            (document.head || document.documentElement).appendChild(st);
        }

        var ICONES = {
            baixar: '<path d="M8 2.5v7.5M4.75 6.75L8 10l3.25-3.25M3 13.25h10"/>',
            gira: '<path d="M8 2.25a5.75 5.75 0 1 1-5.75 5.75"/>',
            ok: '<path d="M3.25 8.5l3 3 6.5-7"/>',
            atencao: '<path d="M8 3.25v5.75M8 12.5v.01"/>',
            copiar: '<rect x="5.75" y="5.75" width="7.5" height="7.5" rx="1.25"/>' +
                    '<path d="M10.25 3.5v-.25a1 1 0 0 0-1-1h-5.5a1 1 0 0 0-1 1v5.5a1 1 0 0 0 1 1h.25"/>'
        };
        var ICONE_DO_ESTADO = { repouso: 'baixar', baixando: 'gira', ok: 'ok', atencao: 'atencao' };

        function icone(nome) {
            var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 16 16');
            svg.setAttribute('aria-hidden', 'true');
            svg.setAttribute('focusable', 'false');
            svg.setAttribute('class', 'tce-ico' + (nome === 'gira' ? ' tce-gira' : ''));
            svg.innerHTML = ICONES[nome] || ICONES.baixar;
            return svg;
        }

        // Troca ícone só quando o estado muda (não reinicia o giro a cada progresso).
        function pintar(btn, estado, texto, titulo) {
            if (btn.getAttribute('data-estado') !== estado || !btn.__tceTexto) {
                btn.setAttribute('data-estado', estado);
                while (btn.firstChild) btn.removeChild(btn.firstChild);
                btn.appendChild(icone(ICONE_DO_ESTADO[estado] || 'baixar'));
                btn.__tceTexto = document.createTextNode('');
                btn.appendChild(btn.__tceTexto);
            }
            btn.__tceTexto.nodeValue = texto;
            if (typeof titulo === 'string') btn.title = titulo;
            if (estado === 'baixando') btn.setAttribute('aria-busy', 'true');
            else btn.removeAttribute('aria-busy');
            if (btn.__tceEscopo) sincronizarVisibilidade(btn);
        }

        // Botão do evento: aparece com o evento aberto. Se o evento for fechado
        // durante o download, continua à vista até terminar, para mostrar o resultado.
        function eventoAberto(escopo) {
            if (!escopo || !escopo.isConnected || escopo.style.display === 'none') return false;
            try { return window.getComputedStyle(escopo).display !== 'none'; } catch (e) { return true; }
        }
        function sincronizarVisibilidade(btn) {
            var mostrar = eventoAberto(btn.__tceEscopo) || (btn.getAttribute('data-estado') || 'repouso') !== 'repouso';
            if (btn.hidden === mostrar) btn.hidden = !mostrar;
        }

        function voltarAoRepousoDepois(btn, ms) {
            clearTimeout(btn.__tceTimer);
            btn.__tceTimer = setTimeout(function () {
                if (btn.__tceLote || btn.__tceRepetir) return;
                repouso(btn);
            }, ms);
        }

        // Mostra um recado curto no botão e depois devolve o que estava lá.
        function recado(btn, texto, ms) {
            clearTimeout(btn.__tceTimer);
            var antes = {
                estado: btn.getAttribute('data-estado') || 'repouso',
                texto: btn.__tceTexto ? btn.__tceTexto.nodeValue : '',
                titulo: btn.title
            };
            pintar(btn, 'atencao', texto);
            btn.__tceTimer = setTimeout(function () {
                if (btn.__tceLote) return;
                pintar(btn, antes.estado, antes.texto, antes.titulo);
            }, ms);
        }

        function repouso(btn) {
            if (btn.id === 'tce-dl-btn') pintar(btn, 'repouso', ROTULO_TODOS, 'Baixa todos os arquivos do processo para ' + textoDestino());
            else if (btn.__tceEscopo) pintarRepousoEvento(btn);
        }

        // ── JANELA DE AVISO ──
        // Janela do próprio script, no lugar do alert/confirm do navegador: mostra
        // os passos formatados, tem o botão Copiar e não trava a página.
        // op: { titulo, texto: [parágrafos], itens: [marcadores], arquivos: [nomes],
        //       nota, intro + passos ('pasta' | 'lista'), ajuda: bool, rodape,
        //       ok: rótulo do botão principal, cancelar: rótulo do secundário (opcional) }
        // aoFechar(true) no botão principal; aoFechar(false) no secundário ou Esc.
        var janelaAberta = false;
        var filaDeJanelas = [];

        function janela(op, aoFechar) {
            if (janelaAberta) { filaDeJanelas.push([op, aoFechar]); return; }
            try {
                abrirJanela(op, aoFechar);
            } catch (e) {
                log('janela do script falhou (' + e + '); usando a do navegador');
                janelaAberta = false;
                var texto = textoDaJanela(op);
                var resposta = true;
                if (op.cancelar) resposta = perguntarNativo(texto);
                else avisarNativo(texto);
                if (aoFechar) aoFechar(resposta);
            }
        }

        function el(tag, classe, texto) {
            var e = document.createElement(tag);
            if (classe) e.className = classe;
            if (texto !== undefined && texto !== null) e.textContent = texto;
            return e;
        }

        function preencher(alvo, partes) {
            partes.forEach(function (p) {
                if (typeof p === 'string') alvo.appendChild(document.createTextNode(p));
                else if (p.b) alvo.appendChild(el('b', null, p.b));
                else if (p.copia) alvo.appendChild(campoDeCopia(p.copia));
            });
        }

        function copiarTexto(texto, cb) {
            function reserva() {
                var ok = false;
                var antes = document.activeElement;
                try {
                    var ta = document.createElement('textarea');
                    ta.value = texto;
                    ta.setAttribute('readonly', '');
                    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
                    (document.body || document.documentElement).appendChild(ta);
                    ta.select();
                    ok = document.execCommand('copy');
                    ta.remove();
                } catch (e) {}
                try { if (antes && antes.focus) antes.focus(); } catch (e) {}
                cb(ok);
            }
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(texto).then(function () { cb(true); }, reserva);
                    return;
                }
            } catch (e) {}
            reserva();
        }

        function selecionarConteudo(no) {
            try {
                var r = document.createRange();
                r.selectNodeContents(no);
                var sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(r);
            } catch (e) {}
        }

        function campoDeCopia(texto) {
            var caixa = el('span', 'tce-copia');
            var codigo = el('code', null, texto);
            var bt = el('button', 'tce-bt-copiar');
            bt.type = 'button';
            bt.title = 'Copiar ' + texto;
            var timer = null;
            function rotulo(nomeIcone, t) {
                while (bt.firstChild) bt.removeChild(bt.firstChild);
                bt.appendChild(icone(nomeIcone));
                bt.appendChild(document.createTextNode(t));
            }
            rotulo('copiar', 'Copiar');
            bt.addEventListener('click', function () {
                copiarTexto(texto, function (ok) {
                    clearTimeout(timer);
                    if (ok) {
                        bt.setAttribute('data-estado', 'ok');
                        rotulo('ok', 'Copiado');
                    } else {
                        selecionarConteudo(codigo);   // pelo menos deixa pronto para Ctrl+C
                        rotulo('copiar', 'Use Ctrl+C');
                    }
                    timer = setTimeout(function () { bt.removeAttribute('data-estado'); rotulo('copiar', 'Copiar'); }, 2500);
                });
            });
            caixa.appendChild(codigo);
            caixa.appendChild(bt);
            return caixa;
        }

        function abrirJanela(op, aoFechar) {
            garantirEstilo();
            var anterior = document.activeElement;
            var veu = el('div', 'tce-dlg-veu');
            var caixa = el('div', 'tce-dlg');
            caixa.setAttribute('role', 'dialog');
            caixa.setAttribute('aria-modal', 'true');
            var titulo = el('h2', null, op.titulo);
            titulo.id = 'tce-dlg-titulo-' + Date.now();
            caixa.setAttribute('aria-labelledby', titulo.id);
            caixa.appendChild(titulo);

            (op.texto || []).forEach(function (t) { caixa.appendChild(el('p', null, t)); });
            if (op.itens && op.itens.length) {
                var ul = el('ul');
                op.itens.forEach(function (t) { ul.appendChild(el('li', null, t)); });
                caixa.appendChild(ul);
            }
            if (op.arquivos && op.arquivos.length) {
                var ua = el('ul', 'tce-dlg-arquivos');
                op.arquivos.slice(0, 8).forEach(function (t) { ua.appendChild(el('li', null, t)); });
                if (op.arquivos.length > 8) ua.appendChild(el('li', null, '… e mais ' + (op.arquivos.length - 8)));
                caixa.appendChild(ua);
            }
            if (op.nota) caixa.appendChild(el('p', 'tce-dlg-nota', op.nota));
            if (op.passos) {
                if (op.intro) caixa.appendChild(el('p', 'tce-dlg-intro', op.intro));
                var ol = el('ol');
                PASSOS[op.passos].forEach(function (partes) {
                    var li = el('li');
                    preencher(li, partes);
                    ol.appendChild(li);
                });
                caixa.appendChild(ol);
                if (op.passos === 'pasta') caixa.appendChild(el('p', 'tce-dlg-nota', NOTA_REABRIR));
            }
            if (op.ajuda) caixa.appendChild(el('p', 'tce-dlg-ajuda', AJUDA));
            if (op.rodape) caixa.appendChild(el('p', 'tce-dlg-rodape', op.rodape));

            var acoes = el('div', 'tce-dlg-acoes');
            var btCancelar = null;
            if (op.cancelar) {
                btCancelar = el('button', 'tce-bt', op.cancelar);
                btCancelar.type = 'button';
                acoes.appendChild(btCancelar);
            }
            var btOk = el('button', 'tce-bt tce-bt-pri', op.ok || 'Entendi');
            btOk.type = 'button';
            acoes.appendChild(btOk);
            caixa.appendChild(acoes);
            veu.appendChild(caixa);

            var fechada = false;
            function fechar(resposta) {
                if (fechada) return;
                fechada = true;
                document.removeEventListener('keydown', teclas, true);
                veu.remove();
                janelaAberta = false;
                try { if (anterior && anterior.isConnected && anterior.focus) anterior.focus(); } catch (e) {}
                if (aoFechar) {
                    try { aoFechar(resposta); } catch (e) { log('erro depois da janela: ' + e); }
                }
                var proxima = filaDeJanelas.shift();
                if (proxima) janela(proxima[0], proxima[1]);
            }
            function teclas(e) {
                if (e.key === 'Escape' || e.key === 'Esc') {
                    e.preventDefault();
                    e.stopPropagation();
                    fechar(!op.cancelar);
                    return;
                }
                if (e.key !== 'Tab') return;
                var focaveis = Array.prototype.slice.call(caixa.querySelectorAll('button'));
                var i = focaveis.indexOf(document.activeElement);
                if (e.shiftKey && i <= 0) { e.preventDefault(); focaveis[focaveis.length - 1].focus(); }
                else if (!e.shiftKey && (i < 0 || i === focaveis.length - 1)) { e.preventDefault(); focaveis[0].focus(); }
            }
            btOk.addEventListener('click', function () { fechar(true); });
            if (btCancelar) btCancelar.addEventListener('click', function () { fechar(false); });
            document.addEventListener('keydown', teclas, true);
            janelaAberta = true;
            (document.body || document.documentElement).appendChild(veu);
            try { btOk.focus(); } catch (e) {}
        }

        // Mesmo conteúdo em texto, para a reserva com a janela do navegador.
        function textoDaJanela(op) {
            var partes = [op.titulo];
            (op.texto || []).forEach(function (t) { partes.push(t); });
            if (op.itens && op.itens.length) partes.push(op.itens.map(function (t) { return '• ' + t; }).join('\n'));
            if (op.arquivos && op.arquivos.length) partes.push(op.arquivos.slice(0, 8).join('\n'));
            if (op.nota) partes.push(op.nota);
            if (op.passos) partes.push((op.intro ? op.intro + '\n' : '') + textoDosPassos(op.passos));
            if (op.ajuda) partes.push(AJUDA);
            if (op.rodape) partes.push(op.rodape);
            if (op.cancelar) partes.push('OK: ' + (op.ok || 'continuar') + '.   Cancelar: ' + op.cancelar + '.');
            return partes.join('\n\n');
        }

        // ── NÚMERO DO EVENTO AO LADO DO ARQUIVO ──
        function showEventNumbers() {
            if (!document.body) return 0;
            var added = 0;
            var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT, null, false);
            var node;
            while ((node = walker.nextNode())) {
                var text = node.textContent.trim();
                if (!EVENT_RE.test(text)) continue;
                var host = node.parentElement;
                if (!host) continue;
                var tr = host.closest('tr');
                if (!tr) continue;
                var fileLink = tr.querySelector(LINK_ARQUIVO);
                if (!fileLink) continue;
                if (fileLink.parentElement.querySelector('.evt-num')) continue;
                var span = document.createElement('span');
                span.className = 'evt-num';
                span.textContent = '(ev. ' + text + ') | ';
                span.style.cssText = 'font-weight:bold;color:#1a5276;font-size:12px;';
                span.style.setProperty('display', 'inline', 'important');
                fileLink.insertAdjacentElement('beforebegin', span);
                added++;
            }
            return added;
        }

        function enforceMaskVisibility() {
            var masks = document.querySelectorAll('.evt-num');
            for (var i = 0; i < masks.length; i++) {
                if (masks[i].style.display !== 'inline') masks[i].style.setProperty('display', 'inline', 'important');
            }
        }

        function getEvNum(linkEl) {
            var tr = linkEl.closest('tr');
            if (!tr) return '';
            var w = document.createTreeWalker(tr, NodeFilter.SHOW_COMMENT, null, false);
            var n;
            while ((n = w.nextNode())) {
                var t = n.textContent.trim();
                if (EVENT_RE.test(t)) return t;
            }
            return '';
        }

        function sanitizeFileName(name) {
            var clean = (name || 'arquivo')
                .replace(/[\\/:*?"<>|\r\n\t]+/g, '-')
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/[. ]+$/, '');
            if (!clean) return 'arquivo';
            if (clean.length <= 180) return clean;
            var dot = clean.lastIndexOf('.');
            var ext = (dot > 0 && clean.length - dot <= 12) ? clean.slice(dot) : '';
            return (clean.slice(0, 180 - ext.length).trim() + ext) || 'arquivo';
        }

        // ── NÚMERO DO PROCESSO (nome da pasta) ──
        function collectFrames(win, out) {
            try { out.push(win); } catch (e) { return; }
            var n = 0;
            try { n = win.frames.length; } catch (e) { return; }
            for (var i = 0; i < n; i++) {
                try { collectFrames(win.frames[i], out); } catch (e) {}
            }
        }

        // Em outros quadros só vale o cabeçalho do processo (td.numProcesso): uma
        // listagem tem vários links "DadosProcesso" e daria a pasta errada.
        function readProcAnchor(doc, estrito) {
            try {
                var a = doc.querySelector('td.numProcesso a') ||
                        (estrito ? null : doc.querySelector('a[href*="DadosProcesso?numeroProcesso="]'));
                if (!a) return null;
                var canon = '';
                var m = (a.getAttribute('href') || '').match(/numeroProcesso=(\d+)/);
                if (m) canon = m[1];
                var text = (a.textContent || '').trim();
                if (!canon && !/\d+\.\d{3}\.\d{2}/.test(text)) return null;
                return { canon: canon, text: text };
            } catch (e) { return null; }
        }

        function findProcInfo() {
            var got = readProcAnchor(document, false);
            if (got) return got;
            var wins = [];
            try { if (window.top) collectFrames(window.top, wins); } catch (e) {}
            for (var i = 0; i < wins.length; i++) {
                try {
                    var doc = wins[i].document;
                    if (!doc || doc === document) continue;
                    var r = readProcAnchor(doc, true);
                    if (r) return r;
                } catch (e) {}
            }
            return null;
        }

        function first6(seg) {
            var v = String(parseInt(seg, 10));
            if (v === 'NaN') v = '0';
            return v.length >= 6 ? v : ('000000' + v).slice(-6);
        }

        function formatFromCanon(c) {
            if (!/^\d{7,}$/.test(c)) return null;
            var first = c.slice(0, -6);
            var tail = c.slice(-6);
            return first6(first) + '.' + tail.slice(0, 3) + '.' + tail.slice(3, 5) + '-' + tail.slice(5);
        }

        function formatFromText(t) {
            var m = (t || '').match(/(\d+)\.(\d{3})\.(\d{2})(?:-(\d+))?/);
            if (!m) return null;
            return first6(m[1]) + '.' + m[2] + '.' + m[3] + (m[4] ? '-' + m[4] : '');
        }

        function getProcessFolder() {
            var info = findProcInfo();
            if (!info) return null;
            var f = (info.canon && formatFromCanon(info.canon)) || formatFromText(info.text);
            return (f && /^\d[\d.\-]*$/.test(f)) ? f : null;
        }

        // 'ok' ou 'nao' conforme o último download; 'nao' vale por 12 h, porque no
        // modo "Padrão" o Tampermonkey volta a pedir a permissão em outra sessão.
        function estadoPasta() {
            try {
                var x = JSON.parse(window.localStorage.getItem(CHAVE_PASTA) || 'null');
                if (!x || (x.v === 'nao' && Date.now() - x.t > 12 * 3600 * 1000)) return '';
                return x.v;
            } catch (e) { return ''; }
        }
        // Sem pasta já sabido: gerenciador que não cria pastas, ou o último download
        // mostrou que o Tampermonkey não está usando a API do navegador e a pessoa já
        // aceitou, nesta aba, baixar assim. Fora isso o script tenta com pasta: no
        // modo "Padrão" o Tampermonkey volta a pedir a permissão a cada sessão do
        // navegador, e no "API do Navegador" a tentativa falha na hora, sem custo.
        function semPastaConhecida() {
            if (ENV.pasta === 'nao') return true;
            if (ENV.modo === 'browser') return false;
            return estadoPasta() === 'nao' && lerMarca('sessionStorage', CHAVE_AVISO_SEM_PASTA);
        }

        function textoDestino() {
            var pasta = getProcessFolder();
            if (!pasta) return 'Downloads';
            if (semPastaConhecida()) return 'Downloads (sem pasta; o nome começa com ' + pasta + ')';
            return 'Downloads › ' + pasta;
        }

        // ── ITENS A BAIXAR ──
        // Coluna "tipo" da linha do item (ex.: "Ofício", "Conclusão"). Serve para
        // dar nome útil aos despachos, que o sistema chama todos de "online.html".
        function tipoDoItem(a) {
            var tr = a.closest('tr');
            if (!tr || !tr.cells || tr.cells.length < 3) return '';
            var t = (tr.cells[1].textContent || '').replace(/\s+/g, ' ').trim();
            if (!t || t.length > 80 || /:/.test(t)) return '';
            return t;
        }

        function nomeDoArquivo(a) {
            var nome = (a.textContent || '').replace(/\s+/g, ' ').trim();
            if (!nome || /^online\.html?$/i.test(nome)) {
                var tipo = tipoDoItem(a);
                if (tipo) nome = tipo + '.html';
                else if (!nome) nome = 'arquivo';
            }
            return nome;
        }

        // 'direct': o Tampermonkey baixa o arquivo como está (PDF, DOC...).
        // 'extract': o host busca o conteúdo (despacho .html, publicação .lnk) e
        // salva um .html completo, que abre sem internet e sem login.
        function tipoDeDownload(nome) {
            if (EXTRAIR_RE.test(nome)) return 'extract';
            return /\.[a-z0-9]{2,5}$/i.test(nome) ? 'direct' : 'extract';
        }

        function coletarItens(raiz) {
            var out = [];
            var vistos = {};
            var links = raiz.querySelectorAll(LINK_ARQUIVO);
            for (var i = 0; i < links.length; i++) {
                var a = links[i];
                var ev = getEvNum(a);
                var nome = nomeDoArquivo(a);
                var finalName = sanitizeFileName(ev ? '(ev. ' + ev + ') ' + nome : nome);
                var key = finalName.toLowerCase();
                if (vistos[key]) {
                    vistos[key]++;
                    var dot = finalName.lastIndexOf('.');
                    finalName = dot > 0
                        ? finalName.slice(0, dot) + ' (' + vistos[key] + ')' + finalName.slice(dot)
                        : finalName + ' (' + vistos[key] + ')';
                } else {
                    vistos[key] = 1;
                }
                out.push({ url: a.href, name: finalName, kind: tipoDeDownload(nome), ev: ev });
            }
            return out;
        }

        // ── DESTINO E AVISOS ──
        function textoSemPasta(pasta, soltos) {
            if (/violentmonkey|greasemonkey|userscripts/i.test(ENV.gerenciador)) {
                return 'A pasta ' + pasta + ' não será criada: o ' + ENV.gerenciador + ' não cria pastas em ' +
                       'Downloads (só o Tampermonkey cria). Os arquivos vão para Downloads com o número do ' +
                       'processo no início do nome.\n\n' + AJUDA;
            }
            return (soltos
                        ? plural(soltos, 'O primeiro arquivo foi salvo', '# arquivos foram salvos') +
                          ' direto em Downloads, sem a pasta ' + pasta + ': '
                        : 'A pasta ' + pasta + ' não está sendo criada: ') +
                   'o Tampermonkey não está autorizado a usar a API de downloads do navegador, que é quem cria a pasta.\n\n' +
                   'Para criar a pasta (uma vez só):\n' + PASSOS_PASTA + '\n\n' + AJUDA;
        }

        var DICA_PERMISSAO = 'Se o Tampermonkey abrir uma página pedindo permissão ("Downloads de API do Navegador"), ' +
                             'clique em OK e depois em Permitir: é isso que cria a pasta.';

        // Janela "sem pasta": o mesmo conteúdo de textoSemPasta, com os passos e o Copiar.
        function janelaSemPasta(pasta, soltos) {
            if (/violentmonkey|greasemonkey|userscripts/i.test(ENV.gerenciador)) {
                return {
                    titulo: 'A pasta ' + pasta + ' não será criada',
                    texto: ['O ' + ENV.gerenciador + ' não cria pastas em Downloads (só o Tampermonkey cria). Os arquivos ' +
                            'vão para Downloads com o número do processo no início do nome.'],
                    ajuda: true
                };
            }
            return {
                titulo: soltos ? plural(soltos, 'O primeiro arquivo foi para Downloads sem a pasta ' + pasta,
                                                '# arquivos foram para Downloads sem a pasta ' + pasta)
                               : 'A pasta ' + pasta + ' não está sendo criada',
                texto: ['O Tampermonkey não está autorizado a usar a API de downloads do navegador, que é quem cria a pasta.'],
                intro: 'Para criar a pasta (uma vez só):',
                passos: 'pasta',
                ajuda: true
            };
        }

        function janelaErroConfig(erro) {
            if (erro === 'sessao') {
                return { titulo: 'A sessão do e-TCESP expirou',
                         texto: ['O e-TCESP devolveu a tela de login no lugar do arquivo.',
                                 'Entre de novo no sistema, abra o processo e clique no botão outra vez.'] };
            }
            if (erro === 'not_permitted') {
                return { titulo: 'Falta a permissão de downloads',
                         texto: ['O Tampermonkey não tem a permissão de downloads, que é o que cria a pasta do processo.'],
                         intro: 'Para liberar (uma vez só):', passos: 'pasta', ajuda: true };
            }
            if (erro === 'not_enabled') {
                return { titulo: 'Os downloads estão desativados no Tampermonkey',
                         intro: 'Para ativar (uma vez só):', passos: 'pasta', ajuda: true };
            }
            if (erro === 'not_supported') {
                return { titulo: 'O Tampermonkey não conseguiu salvar',
                         texto: ['Ele não conseguiu usar a API de downloads do navegador: falta a permissão de downloads, ' +
                                 'ou o Tampermonkey está desatualizado.'],
                         intro: 'Para liberar (uma vez só):', passos: 'pasta', ajuda: true };
            }
            return { titulo: 'Downloads indisponíveis',
                     texto: ['O gerenciador de scripts não oferece downloads (GM_download). Use o Tampermonkey.'],
                     ajuda: true };
        }

        // Decide pasta/layout e mostra só os avisos necessários.
        // Chama cb({ pasta, layout }), ou cb(null) se a pessoa cancelar.
        function decidirDestino(itens, ehTodos, repetindo, cb) {
            var pasta = getProcessFolder();
            var n = itens.length;

            if (ENV.modo === 'disabled') {
                janela(janelaErroConfig('not_enabled'), function () { cb(null); });
                return;
            }
            if (repetindo) return cb({ pasta: pasta || '', layout: semPastaConhecida() ? 'prefixo' : 'pasta' });

            if (!pasta) {
                if (!ehTodos) return cb({ pasta: '', layout: 'pasta' });
                janela({
                    titulo: 'Baixar ' + plural(n, '1 arquivo', 'os # arquivos') + '?',
                    texto: ['O número do processo não foi encontrado nesta página: os arquivos vão soltos para Downloads.'],
                    ok: 'Baixar', cancelar: 'Cancelar'
                }, function (sim) { cb(sim ? { pasta: '', layout: 'pasta' } : null); });
                return;
            }

            if (semPastaConhecida()) {
                var jaAvisado = lerMarca('sessionStorage', CHAVE_AVISO_SEM_PASTA);
                if (!ehTodos && jaAvisado) return cb({ pasta: pasta, layout: 'prefixo' });
                var op = janelaSemPasta(pasta, 0);
                if (ehTodos) op.titulo = 'Baixar ' + plural(n, '1 arquivo', 'os # arquivos') + ' do processo ' + pasta + ' sem a pasta?';
                op.rodape = 'Sem a pasta, o nome de cada arquivo começa com o número do processo.';
                op.ok = 'Baixar sem a pasta';
                op.cancelar = op.passos ? 'Ajustar antes' : 'Cancelar';
                janela(op, function (sim) {
                    if (!sim) return cb(null);
                    gravarMarca('sessionStorage', CHAVE_AVISO_SEM_PASTA);
                    cb({ pasta: pasta, layout: 'prefixo' });
                });
                return;
            }

            var primeiraVez = estadoPasta() !== 'ok' && !lerMarca('localStorage', CHAVE_DICA_PERMISSAO);
            function seguir(sim) {
                if (!sim) return cb(null);
                gravarMarca('localStorage', CHAVE_DICA_PERMISSAO);
                cb({ pasta: pasta, layout: 'pasta' });
            }
            if (ehTodos) {
                var nExtrair = itens.filter(function (i) { return i.kind === 'extract'; }).length;
                var nDireto = n - nExtrair;
                var tipos = [];
                if (nDireto) tipos.push(plural(nDireto, '1 arquivo', '# arquivos') + ' (PDF e outros)');
                if (nExtrair) {
                    tipos.push(plural(nExtrair, '1 despacho ou publicação', '# despachos e publicações') +
                               ', salvos em .html com o conteúdo');
                }
                janela({
                    titulo: 'Baixar ' + plural(n, '1 arquivo', 'os # arquivos') + ' do processo ' + pasta + '?',
                    texto: ['Destino: Downloads › ' + pasta],
                    itens: tipos,
                    nota: primeiraVez ? DICA_PERMISSAO : null,
                    ok: 'Baixar', cancelar: 'Cancelar'
                }, seguir);
                return;
            }
            if (primeiraVez) {
                janela({
                    titulo: 'Os arquivos vão para Downloads › ' + pasta,
                    texto: [DICA_PERMISSAO],
                    ok: 'Baixar', cancelar: 'Cancelar'
                }, seguir);
                return;
            }
            seguir(true);
        }

        function textoErroConfig(erro) {
            if (erro === 'not_permitted') {
                return 'O Tampermonkey não tem a permissão de downloads, que é o que cria a pasta do processo.\n\n' +
                       'Para liberar (uma vez só):\n' + PASSOS_PASTA + '\n\n' + AJUDA;
            }
            if (erro === 'sessao') {
                return 'O e-TCESP devolveu a tela de login no lugar do arquivo: a sua sessão expirou.\n\n' +
                       'Entre de novo no sistema, abra o processo e clique no botão outra vez.';
            }
            if (erro === 'not_enabled') return 'Os downloads estão desativados no Tampermonkey.\n\nPara ativar:\n' + PASSOS_PASTA + '\n\n' + AJUDA;
            if (erro === 'not_supported') {
                return 'O Tampermonkey não conseguiu usar a API de downloads do navegador (falta a permissão de ' +
                       'downloads, ou o Tampermonkey está desatualizado).\n\nPara liberar (uma vez só):\n' + PASSOS_PASTA +
                       '\n\n' + AJUDA;
            }
            return 'O gerenciador de scripts não oferece downloads (GM_download). Use o Tampermonkey.\n\n' + AJUDA;
        }

        // ── COMUNICAÇÃO COM O HOST (quadro do topo) ──
        function enviarAoHost(msg) {
            msg.tag = ENV.tagPedido;
            (window.top || window).postMessage(msg, location.origin);
        }

        function novoLote(itens, destino, ui) {
            var id = 'b' + Date.now() + '_' + Math.floor(Math.random() * 1e9);
            var timer = null;
            var ativo = true;
            function encerrar() {
                ativo = false;
                clearTimeout(timer);
                window.removeEventListener('message', onMsg);
            }
            function vigiar() {
                clearTimeout(timer);
                timer = setTimeout(function () { encerrar(); ui.semResposta(); }, 45000);
            }
            function onMsg(ev) {
                var d = ev.data;
                if (!d || d.tag !== ENV.tagResposta || d.lote !== id) return;
                vigiar();
                if (d.tipo === 'progresso') ui.progresso(d);
                else if (d.tipo === 'fim') { encerrar(); ui.fim(d); }
                else if (d.tipo === 'config') { encerrar(); ui.config(d); }
                else if (d.tipo === 'cancelado') { encerrar(); ui.cancelado(d); }
            }
            window.addEventListener('message', onMsg);
            vigiar();
            var idade = 0;
            try { idade = Math.round(window.performance.now()); } catch (e) {}
            enviarAoHost({
                tipo: 'iniciar', lote: id, pasta: destino.pasta, layout: destino.layout, idade: idade,
                itens: itens.map(function (i) { return { url: i.url, name: i.name, kind: i.kind }; })
            });
            return {
                cancelar: function () { if (ativo) enviarAoHost({ tipo: 'cancelar', lote: id }); }
            };
        }

        // Liga um botão a um lote e cuida de todos os estados dele.
        function executar(btn, itens, destino, ehTodos) {
            var total = itens.length;
            clearTimeout(btn.__tceTimer);
            btn.__tceRepetir = null;
            pintar(btn, 'baixando', 'Baixando 0 de ' + total + '…', ehTodos ? 'Clique para interromper' : '');

            function liberar() {
                btn.__tceLote = null;
                if (ehTodos) { loteTodos = null; atualizarBloqueio(); }
                else lotesEvento = Math.max(0, lotesEvento - 1);
            }

            btn.__tceLote = novoLote(itens, destino, {
                progresso: function (d) {
                    var conta = d.feitos + ' de ' + d.total;
                    if (d.pausado) {
                        pintar(btn, 'baixando', 'Sem conexão · ' + conta,
                               'A internet caiu. O download continua sozinho quando ela voltar.');
                        return;
                    }
                    if (d.aguardandoTM) {
                        pintar(btn, 'baixando', 'Aguardando permissão…', DICA_PERMISSAO);
                        return;
                    }
                    pintar(btn, 'baixando', 'Baixando ' + conta + '…' +
                           (d.falhas ? ' (' + plural(d.falhas, '1 falha', '# falhas') + ')' : '') +
                           (d.limitado ? ' · rede instável' : ''),
                           d.limitado ? 'A rede está instável: menos downloads ao mesmo tempo até ela melhorar.'
                                      : (ehTodos ? 'Clique para interromper' : ''));
                },
                fim: function (d) {
                    liberar();
                    var falhas = d.falhas || [];
                    var fora = d.foraDaPasta || [];
                    if (falhas.length) {
                        btn.__tceRepetir = falhas;
                        log('falharam: ' + falhas.map(function (f) { return f.name; }).join(' | '));
                        pintar(btn, 'atencao', plural(falhas.length, '1 falhou', '# falharam') + ' · repetir',
                               'Clique para baixar de novo só estes:\n' + falhas.map(function (f) { return f.name; }).join('\n'));
                    } else {
                        var ok = d.total || total;
                        pintar(btn, 'ok', plural(ok, '1 arquivo baixado', '# arquivos baixados'),
                               destino.pasta && destino.layout === 'pasta' ? 'Salvos em Downloads › ' + destino.pasta : 'Salvos em Downloads');
                        voltarAoRepousoDepois(btn, 5000);
                    }
                    if (fora.length) {
                        log('salvos fora da pasta: ' + fora.join(' | '));
                        janela({
                            titulo: plural(fora.length, '1 arquivo ficou fora da pasta', '# arquivos ficaram fora da pasta'),
                            texto: ['O Tampermonkey recusou o tipo de arquivo, então ' +
                                    plural(fora.length, 'ele foi salvo', 'eles foram salvos') +
                                    ' direto em Downloads, com o número do processo no início do nome:'],
                            arquivos: fora,
                            nota: 'Se o Chrome perguntar se o site pode baixar vários arquivos, clique em Permitir.',
                            intro: 'Para que fiquem na pasta (uma vez só):',
                            passos: 'lista',
                            ajuda: true
                        });
                    }
                },
                config: function (d) {
                    liberar();
                    if (d.erro === 'sem_pasta') {
                        // O Tampermonkey não criou a pasta (nada foi salvo solto, salvo
                        // Tampermonkey antigo): pergunta antes de mandar para Downloads.
                        var resto = d.pendentes || [];
                        var soltos = d.soltos || 0;
                        var aviso = textoSemPasta(destino.pasta, soltos);
                        var op = janelaSemPasta(destino.pasta, soltos);
                        if (!resto.length) {
                            pintar(btn, 'atencao', 'Salvo sem pasta', aviso);
                            voltarAoRepousoDepois(btn, 5000);
                            janela(op);
                            return;
                        }
                        var baixarSemPasta = function () {
                            gravarMarca('sessionStorage', CHAVE_AVISO_SEM_PASTA);
                            executar(btn, resto, { pasta: destino.pasta, layout: 'prefixo' }, ehTodos);
                        };
                        if (lerMarca('sessionStorage', CHAVE_AVISO_SEM_PASTA) && !ehTodos) return baixarSemPasta();
                        // Enquanto a janela está aberta, o botão já mostra o que acontece se ela for fechada.
                        btn.__tceRepetir = resto;
                        pintar(btn, 'atencao', 'Sem pasta · repetir', aviso);
                        op.rodape = 'Sem a pasta, o nome de cada arquivo começa com o número do processo.';
                        op.ok = soltos ? 'Baixar ' + plural(resto.length, 'o outro', 'os outros #') + ' sem a pasta'
                                       : 'Baixar sem a pasta';
                        op.cancelar = 'Parar para ajustar';
                        janela(op, function (sim) { if (sim && btn.__tceRepetir === resto) baixarSemPasta(); });
                        return;
                    }
                    btn.__tceRepetir = d.pendentes && d.pendentes.length ? d.pendentes : itens;
                    pintar(btn, 'atencao', d.erro === 'sessao' ? 'Sessão expirou · repetir' : 'Falta permissão · repetir',
                           textoErroConfig(d.erro));
                    janela(janelaErroConfig(d.erro));
                },
                cancelado: function (d) {
                    liberar();
                    pintar(btn, 'atencao', 'Interrompido (' + (d.feitos || 0) + ' de ' + (d.total || total) + ')');
                    voltarAoRepousoDepois(btn, 5000);
                },
                semResposta: function () {
                    liberar();
                    btn.__tceRepetir = itens;
                    pintar(btn, 'atencao', 'Sem resposta · repetir', 'Se continuar, recarregue a página.');
                }
            });

            if (ehTodos) { loteTodos = btn.__tceLote; atualizarBloqueio(); }
            else lotesEvento++;
        }

        // ── BOTÃO "BAIXAR TODOS OS ARQUIVOS" ──
        function findNavLink() {
            var list = document.querySelectorAll('a.btAtividade');
            for (var i = 0; i < list.length; i++) {
                if (list[i].textContent.indexOf('Navegar') > -1) return list[i];
            }
            return null;
        }

        function addMainButton() {
            var navLink = findNavLink();
            if (!navLink) return false;
            var existing = document.getElementById('tce-dl-btn');
            if (existing) {
                if (existing.isConnected) return false;
                existing.remove();
            }
            var btn = document.createElement('a');
            btn.id = 'tce-dl-btn';
            btn.href = '#';
            btn.className = 'btAtividade linkBt tce-main';
            btn.setAttribute('role', 'button');
            btn.setAttribute('aria-live', 'polite');
            repouso(btn);
            navLink.parentElement.appendChild(document.createTextNode(' '));
            navLink.parentElement.appendChild(btn);
            btn.addEventListener('click', function (e) { e.preventDefault(); onClickTodos(btn); });
            btn.addEventListener('keydown', function (e) {
                if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); onClickTodos(btn); }
            });
            return true;
        }

        function onClickTodos(btn) {
            if (janelaAberta) return;
            if (btn.__tceLote) {
                janela({
                    titulo: 'Interromper o download?',
                    texto: ['Os arquivos já baixados continuam salvos.'],
                    ok: 'Interromper', cancelar: 'Continuar baixando'
                }, function (sim) { if (sim && btn.__tceLote) btn.__tceLote.cancelar(); });
                return;
            }
            if (lotesEvento > 0) {
                recado(btn, 'Aguarde o download do evento', 3000);
                return;
            }
            var repetindo = !!(btn.__tceRepetir && btn.__tceRepetir.length);
            var itens = repetindo ? btn.__tceRepetir : coletarItens(document);
            if (!itens.length) { recado(btn, 'Nenhum arquivo nesta página', 3000); return; }
            decidirDestino(itens, true, repetindo, function (destino) {
                if (!destino || btn.__tceLote || lotesEvento > 0) return;
                executar(btn, itens, destino, true);
            });
        }

        // ── BOTÃO DE CADA EVENTO ──
        // Fica na linha do evento, embaixo do nome de quem movimentou (coluna
        // "Movimentado por"), e só aparece com o evento aberto: o bloco dos
        // arquivos (span#subMostra…) visível. Sem essa coluna, vai para a linha
        // do rótulo "Arquivos:", dentro do bloco.
        function celulaDoResponsavel(escopo) {
            var td = escopo.parentElement;
            if (!td) return null;
            var tabela = null;
            for (var i = 0; i < td.children.length; i++) {
                if (td.children[i].tagName === 'TABLE') { tabela = td.children[i]; break; }
            }
            if (!tabela) return null;
            var nome = tabela.querySelector('div.movimRespons');
            if (nome && nome.parentElement) return nome.parentElement;
            return tabela.querySelector('td[width="200"]');
        }

        function rotuloArquivos(escopo) {
            var bs = escopo.querySelectorAll('b');
            for (var i = 0; i < bs.length; i++) {
                if (/^Arquivos:?$/i.test(bs[i].textContent.trim())) return bs[i];
            }
            return null;
        }

        function faixaDeItens(itens) {
            var evs = itens.map(function (i) { return i.ev; }).filter(Boolean);
            if (!evs.length) return plural(itens.length, 'o arquivo', 'os # arquivos');
            if (evs.length === 1) return 'o item ' + evs[0];
            return 'os itens ' + evs[0] + ' a ' + evs[evs.length - 1];
        }

        function pintarRepousoEvento(btn) {
            var itens = coletarItens(btn.__tceEscopo);
            var n = itens.length;
            pintar(btn, 'repouso', plural(n, 'Baixar arquivo', 'Baixar # arquivos'),
                   loteTodos ? 'Aguarde: o download de todos os arquivos está em andamento'
                             : 'Baixa ' + faixaDeItens(itens) + ' para ' + textoDestino());
        }

        function criarBotaoEvento(escopo) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tce-ev-btn';
            btn.setAttribute('aria-live', 'polite');
            btn.__tceEscopo = escopo;
            escopo.__tceBotao = btn;
            if (loteTodos) btn.setAttribute('aria-disabled', 'true');

            var celula = celulaDoResponsavel(escopo);
            var rotulo = celula ? null : rotuloArquivos(escopo);
            if (celula) {
                celula.appendChild(btn);
            } else if (rotulo) {
                btn.style.marginLeft = '10px';
                rotulo.insertAdjacentElement('afterend', btn);
            } else {
                var alvo = escopo.querySelector('div div') || escopo.querySelector('div') || escopo;
                alvo.insertBefore(btn, alvo.firstChild);
            }
            pintarRepousoEvento(btn);   // também acerta a visibilidade
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                onClickEvento(btn);
            });
        }

        function onClickEvento(btn) {
            if (btn.__tceLote) return;
            if (loteTodos) {
                recado(btn, 'Aguarde: baixando todos', 3000);
                return;
            }
            if (janelaAberta) return;
            var repetindo = !!(btn.__tceRepetir && btn.__tceRepetir.length);
            var itens = repetindo ? btn.__tceRepetir : coletarItens(btn.__tceEscopo);
            if (!itens.length) return;
            decidirDestino(itens, false, repetindo, function (destino) {
                if (!destino || btn.__tceLote || loteTodos) return;
                executar(btn, itens, destino, false);
            });
        }

        function addEventButtons() {
            var blocos = document.querySelectorAll('span[id^="subMostra"]');
            for (var i = 0; i < blocos.length; i++) {
                var b = blocos[i];
                if (b.__tceBotao && b.__tceBotao.isConnected) { sincronizarVisibilidade(b.__tceBotao); continue; }
                if (!b.querySelector(LINK_ARQUIVO)) continue;
                criarBotaoEvento(b);
            }
        }

        function atualizarBloqueio() {
            var botoes = document.querySelectorAll('button.tce-ev-btn');
            for (var i = 0; i < botoes.length; i++) {
                var b = botoes[i];
                if (loteTodos) b.setAttribute('aria-disabled', 'true');
                else b.removeAttribute('aria-disabled');
                if (!b.__tceLote && !b.__tceRepetir && b.getAttribute('data-estado') === 'repouso') pintarRepousoEvento(b);
            }
        }

        // ── EXECUÇÃO IDEMPOTENTE ──
        function run() {
            try {
                garantirEstilo();
                showEventNumbers();
                enforceMaskVisibility();
                addMainButton();
                addEventButtons();
            } catch (e) { log('erro: ' + (e && e.message)); }
        }

        var scheduled = false;
        function schedule() {
            if (scheduled) return;
            scheduled = true;
            setTimeout(function () { scheduled = false; run(); }, 150);
        }

        // Abrir/fechar um evento muda o style do bloco: o botão acompanha na hora.
        // Mudanças só dentro dos nossos botões (texto do progresso) são ignoradas.
        function aoMudar(muts) {
            var rodar = false;
            for (var i = 0; i < muts.length; i++) {
                var m = muts[i];
                if (m.type === 'attributes') {
                    if (m.target.__tceBotao) sincronizarVisibilidade(m.target.__tceBotao);
                    continue;
                }
                if (rodar) continue;
                var t = m.target;
                var el = t && (t.nodeType === 1 ? t : t.parentElement);
                if (!el || !el.closest || !el.closest('button.tce-ev-btn, #tce-dl-btn')) rodar = true;
            }
            if (rodar) schedule();
        }

        log('iniciado (' + (window.self === window.top ? 'topo' : 'quadro') + ') ' + location.pathname +
            ' | gerenciador: ' + (ENV.gerenciador || '?') + ', modo de download: ' + (ENV.modo || '?') +
            ', pasta: ' + ENV.pasta);
        run();

        observer = new MutationObserver(aoMudar);
        try {
            observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
        } catch (e) {}

        [300, 900, 2000].forEach(function (t) { setTimeout(run, t); });
        heartbeat = setInterval(run, HEARTBEAT_MS);

        window.addEventListener('pagehide', function () {
            try { observer.disconnect(); } catch (e) {}
            try { clearInterval(heartbeat); } catch (e) {}
        }, { once: true });
    }

    var scriptCode = '(' + interfaceDaPagina.toString() + ')(' + JSON.stringify(ENV) + ');';

    function injectIntoFrame(win) {
        try {
            if (!win || win.__tceCombo) return;
            var doc = win.document;
            if (!doc || (!doc.body && !doc.documentElement)) return;
            win.__tceCombo = true;
            var s = doc.createElement('script');
            s.textContent = scriptCode;
            (doc.body || doc.documentElement).appendChild(s);
            if (s.parentNode) s.parentNode.removeChild(s);
        } catch (e) {}
    }

    var scanAgendado = false;
    function scanSoon() {
        if (scanAgendado) return;
        scanAgendado = true;
        setTimeout(function () { scanAgendado = false; scan(); }, 50);
    }

    // Além da varredura periódica, escuta o "load" de cada quadro: quando o
    // quadro do processo abre, a interface aparece na hora.
    function scanWin(win, depth) {
        if (!win || depth > 6) return;
        injectIntoFrame(win);
        var n = 0;
        try { n = win.frames.length; } catch (e) { return; }
        for (var i = 0; i < n; i++) {
            var child = win.frames[i];
            try {
                var fe = child.frameElement;
                if (fe && !fe.__tceOuvindo) {
                    fe.__tceOuvindo = true;
                    fe.addEventListener('load', scanSoon);
                }
            } catch (e) {}
            try { scanWin(child, depth + 1); } catch (e) {}
        }
    }
    function scan() { scanWin(W, 0); }

    // ════════════════════════════════════════════════════════════════════
    // EXTRAÇÃO DE CONTEÚDO
    // Os despachos "online.html" vêm em ISO-8859-1 com o logotipo em caminho
    // relativo, e os ".lnk" ("Disponibilização DOE") redirecionam para o Diário
    // Oficial (do.tce.sp.gov.br). O GM_xmlhttpRequest segue o redirecionamento
    // e passa por CORS; o conteúdo é decodificado no charset certo, CSS e
    // imagens vão para dentro do arquivo e os scripts saem. Resultado: um .html
    // em UTF-8 que abre sem internet e sem login.
    // ════════════════════════════════════════════════════════════════════
    // GET pelo Tampermonkey. Sem prazo total (timeout 0) quando quem chama vigia a
    // inatividade: em rede lenta, arquivo grande não vira falha. A promessa traz
    // .abort() para o vigia poder cancelar.
    function gmGet(url, timeout, aoProgredir) {
        var handle = null;
        var p = new Promise(function (resolve, reject) {
            try {
                handle = GM_xmlhttpRequest({
                    method: 'GET',
                    url: url,
                    responseType: 'arraybuffer',
                    timeout: timeout || 0,
                    onprogress: function () { if (aoProgredir) aoProgredir(); },
                    onload: function (r) {
                        if (r.status === 0) return reject('network');
                        if (r.status >= 400) return reject('http_' + r.status);
                        resolve(r);
                    },
                    onerror: function () { reject('network'); },
                    ontimeout: function () { reject('timeout'); },
                    onabort: function () { reject('abortado'); }
                });
            } catch (e) { reject('fatal'); }
        });
        p.abort = function () { try { if (handle && handle.abort) handle.abort(); } catch (e) {} };
        return p;
    }

    function headerValue(r, name) {
        var re = new RegExp('^' + name + ':\\s*(.*)$', 'im');
        var m = re.exec(r.responseHeaders || '');
        return m ? m[1].trim() : '';
    }

    function normCharset(c) {
        c = (c || '').toLowerCase().replace(/["']/g, '').trim();
        if (!c || c === 'iso-8859-1' || c === 'latin1' || c === 'latin-1' || c === 'us-ascii' || c === 'ascii') return 'windows-1252';
        return c;
    }

    function latinHead(buf, n) {
        return new TextDecoder('windows-1252').decode(new Uint8Array(buf).subarray(0, n));
    }

    function decodeText(buf, ct) {
        var cs;
        var m = /charset=([^;\s]+)/i.exec(ct || '');
        if (m) cs = normCharset(m[1]);
        else {
            m = /<meta[^>]+charset=["']?([\w-]+)/i.exec(latinHead(buf, 4096));
            cs = m ? normCharset(m[1]) : 'windows-1252';
        }
        try { return new TextDecoder(cs).decode(buf); }
        catch (e) { return new TextDecoder('windows-1252').decode(buf); }
    }

    function looksHtml(ct, buf) {
        if (/html/i.test(ct)) return true;
        if (ct && !/text\/plain|octet-stream|x-download|force-download/i.test(ct)) return false;
        return /<!doctype html|<html|<body|<table|<div|<p[\s>]/i.test(latinHead(buf, 2048));
    }

    function toBase64(buf) {
        var b = new Uint8Array(buf), s = '', CH = 0x8000;
        for (var i = 0; i < b.length; i += CH) s += String.fromCharCode.apply(null, b.subarray(i, i + CH));
        return btoa(s);
    }

    function absUrl(u, base) {
        try { return new URL(u, base).href; } catch (e) { return u; }
    }

    function absolutizeCss(css, base) {
        return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, function (all, q, u) {
            if (/^(data:|#)/i.test(u)) return all;
            return 'url("' + absUrl(u, base) + '")';
        });
    }

    // Alguns documentos completam a página com um script curto. A página do DOE
    // (SEI) faz: insere <link rel="stylesheet" href="css/ckeditor.css"> e põe a
    // classe "ck-content" no <body>. Como os scripts são removidos, esses
    // efeitos são aplicados aqui, para o arquivo salvo manter a formatação.
    function aplicarEfeitosDeScripts(doc) {
        var scripts = Array.prototype.slice.call(doc.querySelectorAll('script:not([src])'));
        scripts.forEach(function (s) {
            var code = s.textContent || '';
            (code.match(/<link\b[^>]*>/gi) || []).forEach(function (tag) {
                if (!/stylesheet/i.test(tag)) return;
                var m = /href\s*=\s*\\?["']([^"'\\]+)\\?["']/i.exec(tag);
                if (!m) return;
                var link = doc.createElement('link');
                link.setAttribute('rel', 'stylesheet');
                link.setAttribute('href', m[1]);
                (doc.head || doc.documentElement).appendChild(link);
            });
            var re = /document\.(body|documentElement)\.classList\.add\(([^)]*)\)/g, mm;
            while ((mm = re.exec(code))) {
                var alvo = mm[1] === 'body' ? doc.body : doc.documentElement;
                (mm[2].match(/["'][^"']+["']/g) || []).forEach(function (q) {
                    var c = q.slice(1, -1).trim();
                    if (alvo && /^[\w-]+$/.test(c)) alvo.classList.add(c);
                });
            }
        });
    }

    function makeExtractor() {
        var imgCache = {};
        function imgToData(url) {
            if (!imgCache[url]) {
                imgCache[url] = gmGet(url, 30000).then(function (r) {
                    var ct = (headerValue(r, 'content-type').split(';')[0] || 'image/png').trim();
                    return 'data:' + ct + ';base64,' + toBase64(r.response);
                }, function () { return url; });
            }
            return imgCache[url];
        }

        async function buildHtml(html, baseUrl) {
            var doc = new DOMParser().parseFromString(html, 'text/html');
            var rm = function (sel) {
                Array.prototype.slice.call(doc.querySelectorAll(sel)).forEach(function (n) { n.remove(); });
            };
            aplicarEfeitosDeScripts(doc);
            rm('script, noscript, base, meta[http-equiv], meta[charset], iframe[src*="DownloadArquivo"]');

            var head = doc.head;
            if (!head) { head = doc.createElement('head'); doc.documentElement.insertBefore(head, doc.body); }
            var meta = doc.createElement('meta');
            meta.setAttribute('charset', 'utf-8');
            head.insertBefore(meta, head.firstChild);

            // CSS externo → <style> embutido
            var links = Array.prototype.slice.call(doc.querySelectorAll('link[rel~="stylesheet"][href]'));
            for (var i = 0; i < links.length; i++) {
                var href = absUrl(links[i].getAttribute('href'), baseUrl);
                try {
                    var r = await gmGet(href, 30000);
                    var st = doc.createElement('style');
                    st.textContent = absolutizeCss(decodeText(r.response, headerValue(r, 'content-type')), href);
                    links[i].replaceWith(st);
                } catch (e) { links[i].setAttribute('href', href); }
            }

            // imagens → data URI (abre sem internet)
            var imgs = Array.prototype.slice.call(doc.querySelectorAll('img[src]'));
            for (var j = 0; j < imgs.length; j++) {
                var src = imgs[j].getAttribute('src') || '';
                if (/^data:/i.test(src)) continue;
                imgs[j].setAttribute('src', await imgToData(absUrl(src, baseUrl)));
            }

            // links → absolutos; remove handlers inline
            Array.prototype.slice.call(doc.querySelectorAll('*')).forEach(function (el) {
                for (var k = el.attributes.length - 1; k >= 0; k--) {
                    if (/^on/i.test(el.attributes[k].name)) el.removeAttribute(el.attributes[k].name);
                }
                if (el.tagName === 'A' && el.hasAttribute('href')) {
                    var h = el.getAttribute('href');
                    if (!/^(#|javascript:|mailto:)/i.test(h)) el.setAttribute('href', absUrl(h, baseUrl));
                }
            });

            return '<!DOCTYPE html>\n<!-- Conteúdo extraído do e-TCESP em ' + new Date().toLocaleString('pt-BR') +
                   ' | origem: ' + String(baseUrl).replace(/--/g, '- -') + ' -->\n' +
                   doc.documentElement.outerHTML;
        }

        function htmlName(n) {
            if (/\.html?$/i.test(n)) return n;
            return n.replace(/\.(lnk|url|php|aspx?|jsp|do)$/i, '') + '.html';
        }

        return async function extract(item, ctl) {
            ctl = ctl || {};
            var pedido = gmGet(item.url, 0, ctl.vivo);
            if (ctl.abortar) ctl.abortar(pedido.abort);
            var r = await pedido;
            var buf = r.response;
            if (!buf || !buf.byteLength) throw 'vazio';
            var ct = headerValue(r, 'content-type');
            var finalUrl = r.finalUrl || item.url;
            if (looksHtml(ct, buf)) {
                var html = await buildHtml(decodeText(buf, ct), finalUrl);
                return { blob: new Blob([html], { type: 'text/html;charset=utf-8' }), name: htmlName(item.name) };
            }
            // não é HTML (ex.: .doc, .xls, .zip): salva os bytes reais
            return { blob: new Blob([buf], { type: (ct.split(';')[0] || 'application/octet-stream') }), name: item.name };
        };
    }

    // ════════════════════════════════════════════════════════════════════
    // HOST DE DOWNLOAD — rápido primeiro; cauteloso só quando a rede reclama
    //
    // Medição no e-TCESP (dez/2026; 23 PDFs, 11 MB, ~230 requisições, nenhum
    // erro): o servidor usa HTTP/1.1 e não limitou downloads simultâneos.
    // 6 por vez foi o mais rápido (13,6 s e 8,8 s), contra 2 (19,1 s), 3
    // (15,7 s e 12,9 s) e 4 (15,1 s). Acima de 6 não ganha nada: em HTTP/1.1 o
    // Chrome abre no máximo 6 conexões por servidor e o resto só entra em fila.
    //
    //  - Começa no máximo útil: 6 (ou 12, se o servidor passar a usar HTTP/2).
    //  - Erro isolado só é repetido. O ritmo cai pela metade apenas com 2 ou
    //    mais erros de rede em 20 s, para um arquivo lento não virar alarme.
    //  - A cada 4 acertos seguidos, acelera de novo (+1), até o máximo.
    //  - Internet caiu (navegador offline, ou 3 erros de rede seguidos sem
    //    nenhum acerto): pausa sem gastar tentativas, testa a rede a cada 5 s
    //    e retoma sozinho.
    //  - Lentidão sem erro não reduz nada: o vigia é por inatividade, não por
    //    tempo total, então arquivo grande em rede lenta não vira "falha".
    // ════════════════════════════════════════════════════════════════════
    var MAX_PARALELO = (function () {
        try {
            var nav = W.performance.getEntriesByType('navigation')[0];
            if (nav && /^h[23]/.test(nav.nextHopProtocol || '')) return 12;
        } catch (e) {}
        return 6;
    })();
    var JANELA_ERROS_MS = 20000;
    var INTERVALO_ENTRE_REDUCOES_MS = 8000;     // erros do mesmo tropeço contam uma vez só
    var CARENCIA_PARA_ACELERAR_MS = 5000;
    var ACERTOS_PARA_ACELERAR = 4;
    var ESPERAS_REPETICAO_MS = [1000, 3000, 10000];
    var INATIVIDADE_DOWNLOAD_MS = 20 * 60 * 1000;   // GM_download sem nenhum sinal por 20 min
    var INATIVIDADE_EXTRACAO_MS = 90 * 1000;         // busca do despacho sem receber nada por 90 s
    var SONDA_REDE_MS = 5000;
    var ESPERA_MAXIMA_REDE_MS = 15 * 60 * 1000;
    var PAGINA_ANTIGA_MS = 10 * 60 * 1000;
    var AVISO_TAMPERMONKEY_MS = 4000;   // 1º arquivo sem sinal: talvez o pedido de permissão esteja aberto
    var ERROS_CONFIG = { not_enabled: 1, not_permitted: 1, not_supported: 1 };
    var CHAVE_PASTA = 'tce-pasta';
    var lotes = {};

    // Resultado do último download, guardado no navegador (mesma origem dos
    // quadros, que leem para escolher os avisos): 'ok' = a pasta foi criada;
    // 'nao' = o Tampermonkey não usou a API do navegador.
    function lerEstadoPasta() {
        try {
            var x = JSON.parse(W.localStorage.getItem(CHAVE_PASTA) || 'null');
            return (x && (x.v === 'ok' || x.v === 'nao')) ? x.v : '';
        } catch (e) { return ''; }
    }
    function gravarEstadoPasta(v) {
        try { W.localStorage.setItem(CHAVE_PASTA, JSON.stringify({ v: v, t: Date.now() })); } catch (e) {}
    }

    function ehDefinitivo(k) { return /^http_4\d\d$/.test(k) && k !== 'http_408' && k !== 'http_429'; }
    function ehDeRede(k) {
        return k === 'network' || k === 'timeout' || k === 'not_succeeded' ||
               k === 'http_408' || k === 'http_429' || /^http_5/.test(k);
    }
    function semRede() { try { return W.navigator.onLine === false; } catch (e) { return false; } }
    function extensaoDe(nome) { var m = /\.([a-z0-9]{1,8})$/i.exec(nome || ''); return m ? m[1].toLowerCase() : ''; }

    function buscarComPrazo(url, ms) {
        if (typeof fetch !== 'function') return Promise.reject('sem_fetch');
        var ac = (typeof AbortController === 'function') ? new AbortController() : null;
        var t = ac ? setTimeout(function () { try { ac.abort(); } catch (e) {} }, ms) : null;
        return fetch(url, { credentials: 'include', cache: 'no-store', signal: ac ? ac.signal : undefined })
            .then(function (r) { clearTimeout(t); return { r: r, ac: ac }; }, function (e) { clearTimeout(t); throw e; });
    }

    function runDownloadBatch(items, source, batchId, folder, layout, idadePagina) {
        var extract = makeExtractor();
        var fila = items.map(function (it) { return { url: it.url, name: it.name, kind: it.kind, tries: 0 }; });
        var total = fila.length;
        var teto = Math.min(MAX_PARALELO, total);
        var paralelo = teto;
        var feitos = 0, emCurso = 0, seq = 0;
        var emVoo = {};          // k → { item, abort }
        var emEspera = [];       // { item, timer } aguardando nova tentativa
        var falhas = [], foraDaPasta = [];
        var recusados = {};      // extensões que o Tampermonkey recusou neste lote
        var errosRede = [], ultimaReducao = 0, acertosSeguidos = 0, ultimoAcerto = 0;
        var esperandoRede = false, inicioEspera = 0, sonda = null;
        var encerrado = false;

        // Com pasta, cada download pede ao Tampermonkey a API do navegador
        // (mode: 'browser'): ou a pasta é criada, ou vem erro na hora. Nunca sai
        // arquivo solto em Downloads sem a pessoa saber.
        var forcar = !!folder && layout === 'pasta';
        var pastaOk = lerEstadoPasta() === 'ok';
        // Enquanto não se sabe se a pasta funciona, vai um arquivo por vez até o
        // primeiro sinal do Tampermonkey: se ele precisar pedir a permissão, abre
        // um pedido só (cada download simultâneo abriria outra página de pedido).
        var testando = forcar && !pastaOk;
        var aguardandoTM = false, avisoTM = null, soltos = 0;
        if (testando) {
            // O teste vai num PDF, se houver: é um tipo que o Tampermonkey aceita de
            // fábrica (despacho .html pode esbarrar na lista de extensões permitidas).
            var ip = -1;
            for (var i = 0; i < fila.length && ip < 0; i++) {
                if (fila[i].kind === 'direct' && /\.pdf$/i.test(fila[i].name)) ip = i;
            }
            for (i = 0; i < fila.length && ip < 0; i++) {
                if (fila[i].kind === 'direct') ip = i;
            }
            if (ip > 0) fila.unshift(fila.splice(ip, 1)[0]);
        }

        function abortador(h) {
            return (h && typeof h.abort === 'function') ? function () { h.abort(); } : null;
        }
        function caminho(nome) {
            if (!folder) return nome;
            return layout === 'pasta' ? folder + '/' + nome : folder + ' - ' + nome;
        }
        function nomeSolto(nome) { return folder ? folder + ' - ' + nome : nome; }

        function reply(msg) {
            msg.tag = TAG_RESPOSTA;
            msg.lote = batchId;
            try { source.postMessage(msg, location.origin); } catch (e) {}
        }
        function progresso() {
            reply({ tipo: 'progresso', feitos: feitos, total: total, falhas: falhas.length,
                    limitado: paralelo < teto, pausado: esperandoRede, aguardandoTM: aguardandoTM });
        }

        // ── teste da pasta no 1º arquivo ──
        // Chamado a cada GM_download disparado: se o Tampermonkey não der sinal em
        // 4 s, o botão avisa que ele pode estar esperando a permissão.
        function vigiarTampermonkey() {
            if (!testando) return;
            clearTimeout(avisoTM);
            avisoTM = setTimeout(function () {
                if (testando && !encerrado && !aguardandoTM) { aguardandoTM = true; progresso(); }
            }, AVISO_TAMPERMONKEY_MS);
        }
        // Primeiro sinal do GM_download (progresso, fim ou erro) ou fim do 1º
        // arquivo: a permissão já foi resolvida; volta ao ritmo normal.
        function encerrarTeste() {
            if (!testando) return;
            testando = false;
            clearTimeout(avisoTM);
            if (aguardandoTM) { aguardandoTM = false; if (!encerrado) progresso(); }
        }
        function fimDoTeste() {
            if (!testando) return;
            encerrarTeste();
            pump();
        }
        function semPasta(extra) {
            gravarEstadoPasta('nao');
            pastaOk = false;
            finalizar({ tipo: 'config', erro: 'sem_pasta', soltos: soltos, feitos: feitos, total: total,
                        pendentes: pendentes(extra) });
        }
        function pendentes(extra) {
            var lista = (extra || []).slice();
            Object.keys(emVoo).forEach(function (k) { lista.push(emVoo[k].item); });
            lista = lista.concat(fila, emEspera.map(function (e) { return e.item; }));
            return lista.map(function (p) { return { url: p.url, name: p.name, kind: p.kind }; });
        }
        function finalizar(msg) {
            if (encerrado) return;
            encerrado = true;
            clearInterval(ping);
            clearTimeout(sonda);
            clearTimeout(avisoTM);
            emEspera.forEach(function (e) { clearTimeout(e.timer); });
            delete lotes[batchId];
            Object.keys(emVoo).forEach(function (k) {
                try { if (emVoo[k].abort) emVoo[k].abort(); } catch (e) {}
            });
            reply(msg);
        }
        function log(m) { try { console.log('[E-TCESP] ' + m); } catch (e) {} }

        // ── ritmo: reduz só com erro repetido, acelera com acertos ──
        function registrarErroDeRede() {
            var agora = Date.now();
            acertosSeguidos = 0;
            errosRede = errosRede.filter(function (t) { return agora - t < JANELA_ERROS_MS; });
            errosRede.push(agora);
            if (errosRede.length >= 2 && paralelo > 1 && agora - ultimaReducao >= INTERVALO_ENTRE_REDUCOES_MS) {
                paralelo = Math.max(1, Math.floor(paralelo / 2));
                ultimaReducao = agora;
                log('rede instável: agora ' + paralelo + ' por vez');
            }
        }
        function registrarAcerto() {
            ultimoAcerto = Date.now();
            acertosSeguidos++;
            if (paralelo < teto && acertosSeguidos >= ACERTOS_PARA_ACELERAR &&
                Date.now() - ultimaReducao >= CARENCIA_PARA_ACELERAR_MS) {
                paralelo++;
                acertosSeguidos = 0;
                log('rede melhorou: agora ' + paralelo + ' por vez');
            }
        }
        // 3 erros de rede em 10 s sem nenhum acerto no período = internet caiu
        function internetCaiu() {
            var agora = Date.now();
            var recentes = errosRede.filter(function (t) { return agora - t < 10000; }).length;
            return recentes >= 3 && ultimoAcerto < agora - 10000;
        }

        // ── internet caiu: espera, testando a rede, sem gastar tentativas ──
        function esperarRede() {
            if (esperandoRede) return;
            esperandoRede = true;
            inicioEspera = Date.now();
            log('sem conexão: download pausado');
            progresso();
            agendarSonda(SONDA_REDE_MS);
        }
        function agendarSonda(ms) {
            clearTimeout(sonda);
            sonda = setTimeout(sondarAgora, ms);
        }
        function sondarAgora() {
            if (encerrado || !esperandoRede) return;
            if (Date.now() - inicioEspera > ESPERA_MAXIMA_REDE_MS) return desistir();
            if (semRede()) return agendarSonda(SONDA_REDE_MS);
            buscarComPrazo(location.origin + '/e-tcesp/Cabecalho.html', 8000).then(function (x) {
                try { if (x.ac) x.ac.abort(); } catch (e) {}
                if (x.r.ok) redeVoltou(); else agendarSonda(SONDA_REDE_MS);
            }, function () { agendarSonda(SONDA_REDE_MS); });
        }
        // A culpa foi da queda, não do servidor: recomeça no ritmo máximo.
        function redeVoltou() {
            if (encerrado || !esperandoRede) return;
            esperandoRede = false;
            clearTimeout(sonda);
            errosRede = [];
            paralelo = teto;
            log('conexão voltou: retomando');
            progresso();
            pump();
        }
        function desistir() {
            pendentes().forEach(function (p) { falhas.push(p); });
            fila = [];
            finalizar({ tipo: 'fim', total: total, falhas: falhas, foraDaPasta: foraDaPasta });
        }
        if (typeof W.addEventListener === 'function') {
            W.addEventListener('online', function aoVoltar() {
                if (encerrado) { W.removeEventListener('online', aoVoltar); return; }
                if (esperandoRede) agendarSonda(300);
            });
        }

        // ── sessão expirada: o servidor devolve a tela de login no lugar do PDF ──
        function verificarSessao() {
            var alvo = null;
            for (var i = 0; i < items.length; i++) {
                if (items[i].kind === 'direct' && /\.pdf$/i.test(items[i].name)) { alvo = items[i]; break; }
            }
            if (!alvo) return Promise.resolve(true);
            return buscarComPrazo(alvo.url, 20000).then(function (x) {
                var ct = (x.r.headers.get('content-type') || '').toLowerCase();
                try { if (x.ac) x.ac.abort(); } catch (e) {}
                return !(x.r.ok && /text\/html/.test(ct));
            }, function () { return true; });   // erro de rede aqui não decide nada
        }
        function sessaoExpirou() {
            finalizar({ tipo: 'config', erro: 'sessao', feitos: 0, total: total,
                        pendentes: items.map(function (p) { return { url: p.url, name: p.name, kind: p.kind }; }) });
        }

        // ── cada item ──
        function concluir(k, item, ok, kind, info) {
            delete emVoo[k];
            emCurso--;
            if (encerrado) return;
            encerrarTeste();
            if (ok) {
                feitos++;
                // O Tampermonkey 5 informa por onde salvou: 'browser' = API do
                // navegador (pasta criada); 'native' = solto em Downloads.
                var modo = info && info.mode;
                if (modo === 'browser' && !pastaOk) { pastaOk = true; gravarEstadoPasta('ok'); }
                if (forcar && modo === 'native') {   // Tampermonkey que ignora o mode: 'browser'
                    soltos++;
                    return semPasta();
                }
                registrarAcerto();
                if (esperandoRede) redeVoltou();   // um acerto prova que a rede voltou
                progresso();
                return pump();
            }
            // Pedida a API do navegador sem a permissão, o Tampermonkey recusa na hora.
            if (forcar && (kind === 'not_supported' || kind === 'not_permitted')) return semPasta([item]);
            if (ERROS_CONFIG[kind]) {
                return finalizar({ tipo: 'config', erro: kind, feitos: feitos, total: total, pendentes: pendentes([item]) });
            }
            if (ehDeRede(kind)) {
                registrarErroDeRede();
                if (semRede() || esperandoRede) {
                    fila.unshift(item);           // queda já confirmada: volta para a fila sem gastar tentativa
                    esperarRede();
                    return;
                }
                if (internetCaiu()) esperarRede();   // provável queda: pausa; este item segue a regra normal
            }
            if (!ehDefinitivo(kind) && item.tries < ESPERAS_REPETICAO_MS.length) {
                var espera = ESPERAS_REPETICAO_MS[item.tries] + Math.floor(Math.random() * 400);
                item.tries++;
                var reg = { item: item, timer: null };
                reg.timer = setTimeout(function () {
                    var i = emEspera.indexOf(reg);
                    if (i > -1) emEspera.splice(i, 1);
                    if (encerrado) return;
                    fila.unshift(item);
                    pump();
                }, espera);
                emEspera.push(reg);
                log('repetindo em ' + espera + ' ms (' + kind + '): ' + item.name);
                progresso();
                return pump();
            }
            feitos++;
            log('falhou (' + kind + '): ' + item.name);
            falhas.push({ url: item.url, name: item.name, kind: item.kind });
            progresso();
            pump();
        }

        // Encerra cada item uma vez só, com vigia de inatividade (não de tempo total).
        function finalizador(k, item, inatividade) {
            var settled = false;
            var watchdog = null;
            function vivo(novoPrazo) {
                if (typeof novoPrazo === 'number') inatividade = novoPrazo;
                clearTimeout(watchdog);
                watchdog = setTimeout(function () {
                    try { if (emVoo[k] && emVoo[k].abort) emVoo[k].abort(); } catch (e) {}
                    fin(false, 'timeout');
                }, inatividade);
            }
            function fin(ok, kind, info) {
                if (settled) return;
                settled = true;
                clearTimeout(watchdog);
                concluir(k, item, ok, kind, info);
            }
            fin.vivo = vivo;
            vivo();
            return fin;
        }

        // Quando o Tampermonkey recusa o tipo de arquivo (lista de extensões
        // permitidas), o navegador salva direto em Downloads, com o número do
        // processo no início do nome.
        function salvarSolto(blob, nome, cb) {
            try {
                var burl = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = burl;
                a.download = nomeSolto(nome);
                a.style.display = 'none';
                (document.body || document.documentElement).appendChild(a);
                a.click();
                a.remove();
                setTimeout(function () { try { URL.revokeObjectURL(burl); } catch (e) {} }, 120000);
                foraDaPasta.push(nome);
                cb(true);
            } catch (e) { cb(false, 'fatal'); }
        }

        // Salva um Blob na pasta. Passa o próprio Blob ao GM_download (Tampermonkey
        // 5.4+): um endereço blob: criado aqui não é lido pela extensão e o arquivo
        // caía fora da pasta. Em versões antigas, tenta o endereço blob: e, por
        // último, salva solto em Downloads.
        function salvarBlob(k, blob, nome, cb) {
            var ext = extensaoDe(nome);
            if (recusados[ext]) return salvarSolto(blob, nome, cb);
            var burl = null;
            function tentar(url, ultimo) {
                var h;
                var detalhes = {
                    url: url,
                    name: caminho(nome),
                    saveAs: false,
                    onprogress: fimDoTeste,
                    onload: function (info) { liberar(); cb(true, null, info); fimDoTeste(); },
                    onerror: function (err) {
                        var code = (err && err.error) || 'not_succeeded';
                        if (code === 'not_whitelisted') { recusados[ext] = true; liberar(); return salvarSolto(blob, nome, cb); }
                        if (code === 'not_enabled') { liberar(); return cb(false, code); }
                        // Tampermonkey antigo não aceita Blob: tenta o endereço blob:
                        if (!ultimo) return tentar(urlDoBlob(), true);
                        liberar();
                        if (code === 'not_permitted' || code === 'not_supported') return cb(false, code);
                        salvarSolto(blob, nome, cb);
                        fimDoTeste();
                    },
                    ontimeout: function () {
                        if (!ultimo) return tentar(urlDoBlob(), true);
                        liberar();
                        salvarSolto(blob, nome, cb);
                        fimDoTeste();
                    }
                };
                if (forcar) detalhes.mode = 'browser';
                vigiarTampermonkey();
                try {
                    h = GM_download(detalhes);
                } catch (e) {
                    if (!ultimo) return tentar(urlDoBlob(), true);
                    liberar();
                    return salvarSolto(blob, nome, cb);
                }
                if (emVoo[k]) emVoo[k].abort = abortador(h);
            }
            function urlDoBlob() { burl = burl || URL.createObjectURL(blob); return burl; }
            function liberar() {
                if (!burl) return;
                var u = burl;
                setTimeout(function () { try { URL.revokeObjectURL(u); } catch (e) {} }, 120000);
            }
            tentar(blob, false);
        }

        // Despachos, .lnk e demais não-PDF: busca o conteúdo e salva o documento.
        function launchExtract(k, item) {
            var fin = finalizador(k, item, INATIVIDADE_EXTRACAO_MS);
            extract(item, {
                vivo: fin.vivo,
                abortar: function (fn) { if (emVoo[k]) emVoo[k].abort = fn; }
            }).then(function (res) {
                if (encerrado) return;
                // Salvar pode esperar a pessoa responder ao pedido de permissão do
                // Tampermonkey: daqui em diante vale o prazo do download.
                fin.vivo(INATIVIDADE_DOWNLOAD_MS);
                salvarBlob(k, res.blob, res.name, function (ok, kind, info) { fin(ok, kind, info); });
            }, function (err) {
                fin(false, typeof err === 'string' ? err : 'fatal');
            });
        }

        function launchDirect(k, item) {
            var fin = finalizador(k, item, INATIVIDADE_DOWNLOAD_MS);
            if (recusados[extensaoDe(item.name)]) return baixarSolto(item, fin);
            var handle;
            var detalhes = {
                url: item.url,
                name: caminho(item.name),
                saveAs: false,
                onprogress: function () { fimDoTeste(); fin.vivo(); },
                onload: function (info) { fin(true, null, info); fimDoTeste(); },
                ontimeout: function () { fin(false, 'timeout'); fimDoTeste(); },
                onerror: function (err) {
                    var code = (err && err.error) || 'network';
                    if (code !== 'not_whitelisted') { fin(false, code); return fimDoTeste(); }
                    recusados[extensaoDe(item.name)] = true;
                    baixarSolto(item, fin);
                }
            };
            if (forcar) detalhes.mode = 'browser';
            vigiarTampermonkey();
            try {
                handle = GM_download(detalhes);
            } catch (e) {
                return fin(false, 'fatal');
            }
            if (emVoo[k]) emVoo[k].abort = abortador(handle);
        }

        // tipo recusado pelo Tampermonkey: busca e salva solto em Downloads
        function baixarSolto(item, fin) {
            gmGet(item.url, 0, fin.vivo).then(function (r) {
                var ct = headerValue(r, 'content-type').split(';')[0] || 'application/octet-stream';
                salvarSolto(new Blob([r.response], { type: ct }), item.name, function (ok, kind) { fin(ok, kind); });
            }, function (e) { fin(false, typeof e === 'string' ? e : 'fatal'); });
        }

        function pump() {
            if (encerrado) return;
            if (feitos >= total && emCurso === 0) {
                return finalizar({ tipo: 'fim', total: total, falhas: falhas, foraDaPasta: foraDaPasta });
            }
            if (esperandoRede) return;
            if (semRede() && fila.length) return esperarRede();
            var limite = testando ? 1 : paralelo;
            while (emCurso < limite && fila.length) {
                var item = fila.shift();
                var k = ++seq;
                emVoo[k] = { item: item, abort: null };
                emCurso++;
                if (item.kind === 'extract') launchExtract(k, item);
                else launchDirect(k, item);
            }
        }

        var ping = setInterval(function () { if (!encerrado) reply({ tipo: 'ping' }); }, 10000);
        lotes[batchId] = {
            cancelar: function () { finalizar({ tipo: 'cancelado', feitos: feitos, total: total }); }
        };
        progresso();

        // Página aberta há pouco: confere a sessão em paralelo, sem atrasar o
        // início. Página aberta há muito tempo: confere antes de começar.
        if (idadePagina >= PAGINA_ANTIGA_MS) {
            verificarSessao().then(function (ok) {
                if (encerrado) return;
                if (!ok) return sessaoExpirou();
                pump();
            });
        } else {
            pump();
            verificarSessao().then(function (ok) { if (!ok && !encerrado) sessaoExpirou(); });
        }
    }

    function onHostMessage(ev) {
        if (ev.origin !== location.origin) return;
        var d = ev.data;
        if (!d || d.tag !== TAG_PEDIDO || typeof d.lote !== 'string') return;

        if (d.tipo === 'cancelar') {
            if (lotes[d.lote]) lotes[d.lote].cancelar();
            return;
        }
        if (d.tipo !== 'iniciar' || !Array.isArray(d.itens) || !d.itens.length || lotes[d.lote]) return;

        function recusar(erro) {
            try { ev.source.postMessage({ tag: TAG_RESPOSTA, lote: d.lote, tipo: 'config', erro: erro, pendentes: d.itens }, location.origin); } catch (e) {}
        }
        if (typeof GM_download !== 'function' || typeof GM_xmlhttpRequest !== 'function') return recusar('sem_gm_download');

        // Pasta só no formato do número do processo (dígitos, ponto e hífen):
        // nada de barra, logo nada de sair de Downloads.
        var folder = (typeof d.pasta === 'string' && /^\d[\d.\-]{0,59}$/.test(d.pasta)) ? d.pasta : '';
        var layout = d.layout === 'prefixo' ? 'prefixo' : 'pasta';
        var items = [];
        for (var i = 0; i < d.itens.length; i++) {
            var it = d.itens[i];
            if (!it || typeof it.url !== 'string' || typeof it.name !== 'string') continue;
            if (it.url.indexOf(location.origin + '/') !== 0) continue;
            // o nome vem da página: barra e ponto inicial nunca entram no caminho
            var name = it.name.replace(/[\\/]+/g, '-').replace(/^\.+/, '') || 'arquivo';
            items.push({ url: it.url, name: name, kind: it.kind === 'direct' ? 'direct' : 'extract' });
        }
        var idade = (typeof d.idade === 'number' && d.idade >= 0) ? d.idade : 0;
        if (items.length) runDownloadBatch(items, ev.source, d.lote, folder, layout, idade);
    }

    W.addEventListener('message', onHostMessage);
    scan();
    setInterval(scan, 2000);
})();
