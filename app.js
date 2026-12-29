/* Contador de Horas - app do telemóvel. Fala só com o script do gestor no Google (google/Codigo.gs). */
'use strict';

const ENDERECO = window.CONTADOR_URL || '';
const ATIVIDADES = ['Reunião', 'Visita ao local', 'Deslocação', 'Telefonema', 'Leitura / análise'];
const CORES = ['#4f9cf0', '#f07a5a', '#45b38a', '#e5b142', '#a583d9', '#3fb8c6', '#e0709f', '#9bb84a',
  '#c0966a', '#7a8be0', '#f0964a', '#8aa4b5'];
const CINZA = '#7b8796';
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const DIAS_PROPRIOS = 14, LONGA_H = 10;

// -- Dados guardados no telemóvel -------------------------------------------------

const cofre = {
  ler(k, d) { try { return JSON.parse(localStorage.getItem('horas.' + k)) ?? d; } catch { return d; } },
  por(k, v) {
    try {
      if (v === null) localStorage.removeItem('horas.' + k);
      else localStorage.setItem('horas.' + k, JSON.stringify(v));
      return true;
    } catch { return false; }
  }
};
let sessao = cofre.ler('sessao', null);     // {token, conta}
let resumo = cofre.ler('resumo', null);     // última resposta do Google
let fila = cofre.ler('fila', []);           // alterações por enviar: {a: alteração, velho: dados de antes}
let contagem = cofre.ler('contagem', null); // {projeto, atividade, inicio}
let gosto = cofre.ler('gosto', { projeto: '', atividade: ATIVIDADES[0] });
let aba = 'contar', erroSinc = '', aSincronizar = false, outraVez = false;
let certoEm = cofre.ler('certo', 0);
const vistos = new Map();                   // registos pedidos a mais: "conta|dia" -> lista
const ver = { dia: '', pessoa: '', periodo: 'Semana', quem: '', periodoEq: 'Semana' };

// -- Utilitários ------------------------------------------------------------------

const dois = (n) => String(n).padStart(2, '0');
const diaDe = (d) => `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`;
const isoDe = (d) => `${diaDe(d)}T${dois(d.getHours())}:${dois(d.getMinutes())}:${dois(d.getSeconds())}`;
const data = (t) => new Date(t);            // sem fuso no texto: hora local
const hoje = () => diaDe(new Date());
const maisDias = (dia, n) => { const d = data(dia + 'T12:00:00'); d.setDate(d.getDate() + n); return diaDe(d); };
const horas = (d) => Math.max(0, (Date.parse(d.fim + 'Z') - Date.parse(d.inicio + 'Z')) / 36e5);
const hora = (t) => t.slice(11, 16);
const eu = () => sessao.conta.id;
const gestor = () => sessao.conta.papel === 'gestor';
const novoId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
function duracao(h) {
  const m = Math.round(h * 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${dois(m % 60)}` : `${m} min`;
}
function relogio(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${dois(Math.floor(s / 3600))}:${dois(Math.floor(s / 60) % 60)}:${dois(s % 60)}`;
}
const euros = (v) => v.toLocaleString('pt-PT', { maximumFractionDigits: 2 }) + ' €';
function nomeDia(dia) {
  if (dia === hoje()) return 'Hoje';
  if (dia === maisDias(hoje(), -1)) return 'Ontem';
  const d = data(dia + 'T12:00:00');
  return `${SEMANA[d.getDay()]}, ${d.getDate()} ${MESES[d.getMonth()]}`;
}
function somar(linhas, chave) {
  const t = new Map();
  for (const l of linhas) t.set(chave(l), (t.get(chave(l)) || 0) + l.h);
  return [...t].filter((x) => x[1] > 1e-6).sort((a, b) => b[1] - a[1]);
}

/** Cria um elemento. O texto entra sempre como texto, nunca como HTML. */
function h(nome, attrs, ...filhos) {
  const [tag, ...classes] = nome.split('.');
  const e = document.createElement(tag);
  if (classes.length) e.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'cor') e.style.background = v;
    else if (k === 'larg') e.style.width = v;
    else if (k === 'style') e.style.cssText = v;    // por aqui, a política de segurança permite
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...filhos.flat().filter((f) => f !== null && f !== undefined && f !== false));
  return e;
}
function svg(nome, attrs, ...filhos) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', nome);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...filhos.flat());
  return e;
}

// -- Ligação ao Google ------------------------------------------------------------

class Falha extends Error {
  constructor(texto, codigo) { super(texto); this.codigo = codigo; }
}

async function pedir(rota, p) {
  let d;
  try {
    // sem cabeçalhos próprios: o Google não responde ao pedido prévio que eles provocam
    const r = await fetch(ENDERECO, {
      method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ rota, token: sessao ? sessao.token : '', p: p || {} })
    });
    d = await r.json();
  } catch { throw new Falha('Sem ligação', 0); }
  if (d.ok) return d;
  throw new Falha(d.erro || 'Erro no Google.', d.codigo >= 500 ? 0 : d.codigo);
}

/** A mesma conta que a app do PC faz: a palavra-passe não sai do telemóvel. (scrypt, N=16384 r=8 p=1) */
async function derivar(email, senha) {
  const utf = new TextEncoder(), sub = crypto.subtle;
  const sal = new Uint8Array(await sub.digest('SHA-256', utf.encode('ContadorHoras:' + email.trim().toLowerCase())));
  const base = await sub.importKey('raw', utf.encode(senha), 'PBKDF2', false, ['deriveBits']);
  const pbkdf = async (s, n) => new Uint8Array(await sub.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: s, iterations: 1 }, base, n * 8));
  const N = 16384, W = 256;     // 128*r bytes = 256 palavras
  const bytes = await pbkdf(sal, W * 4), vista = new DataView(bytes.buffer);
  let x = new Uint32Array(W), y = new Uint32Array(W);
  for (let i = 0; i < W; i++) x[i] = vista.getUint32(i * 4, true);
  const v = new Uint32Array(N * W), t = new Uint32Array(16), z = new Uint32Array(16);
  const roda = (a, b) => (a << b) | (a >>> (32 - b));
  // cada grupo é um quarto de volta do Salsa20: quatro colunas e depois quatro linhas
  const Q = [0, 4, 8, 12, 5, 9, 13, 1, 10, 14, 2, 6, 15, 3, 7, 11,
    0, 1, 2, 3, 5, 6, 7, 4, 10, 11, 8, 9, 15, 12, 13, 14];
  const mistura = () => {
    for (let i = 0; i < 16; i++) t[i] = x[W - 16 + i];
    for (let b = 0; b < W / 16; b++) {
      for (let i = 0; i < 16; i++) { t[i] ^= x[b * 16 + i]; z[i] = t[i]; }
      for (let k = 0; k < 4; k++) {
        for (let q = 0; q < 32; q += 4) {
          const a = Q[q], c = Q[q + 1], e = Q[q + 2], f = Q[q + 3];
          z[c] ^= roda(z[a] + z[f], 7);
          z[e] ^= roda(z[c] + z[a], 9);
          z[f] ^= roda(z[e] + z[c], 13);
          z[a] ^= roda(z[f] + z[e], 18);
        }
      }
      const o = (b >> 1) * 16 + (b & 1) * (W / 2);
      for (let i = 0; i < 16; i++) { t[i] += z[i]; y[o + i] = t[i]; }
    }
    [x, y] = [y, x];
  };
  for (let i = 0; i < N; i++) { v.set(x, i * W); mistura(); }
  for (let i = 0; i < N; i++) {
    const j = (x[W - 16] & (N - 1)) * W;
    for (let k = 0; k < W; k++) x[k] ^= v[j + k];
    mistura();
  }
  for (let i = 0; i < W; i++) vista.setUint32(i * 4, x[i], true);
  return [...await pbkdf(bytes, 32)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sincronizar() {
  if (!sessao) return;
  if (aSincronizar) { outraVez = true; return; }
  aSincronizar = true;
  cabecalho();
  try {
    let recusados = 0;
    while (fila.length) {
      const lote = fila.slice(0, 200);
      const r = await pedir('sincronizar', { desde: 0, so_enviar: true, alteracoes: lote.map((x) => x.a) });
      recusados += r.recusados;
      fila = fila.filter((x) => !lote.includes(x));     // o que mudou entretanto fica para a próxima
      for (const [novo, fica] of Object.entries(r.fundidos)) trocarProjeto(novo, fica);
      cofre.por('fila', fila);
    }
    const r = await pedir('resumo');
    if (!sessao) return;
    resumo = r;
    vistos.clear();
    sessao.conta = r.conta;
    certoEm = Date.now();
    erroSinc = '';
    cofre.por('sessao', sessao);
    cofre.por('resumo', resumo);
    cofre.por('certo', certoEm);
    if (recusados) avisar('Algumas alterações não foram aceites: o gestor já as tinha mudado.');
  } catch (e) {
    if (e.codigo === 401 || e.codigo === 403) { terminar(e.message); return; }
    erroSinc = e.codigo === 0 ? e.message : 'Não foi possível sincronizar';
    if (!(e instanceof Falha)) console.error(e);
  } finally {
    aSincronizar = false;
    if (sessao) desenhar();
    if (outraVez) { outraVez = false; sincronizar(); }
  }
}

function trocarProjeto(novo, fica) {
  if (contagem && contagem.projeto === novo) { contagem.projeto = fica; cofre.por('contagem', contagem); }
  if (gosto.projeto === novo) { gosto.projeto = fica; cofre.por('gosto', gosto); }
  for (const x of fila) if (x.a.dados && x.a.dados.projeto_id === novo) x.a.dados.projeto_id = fica;
}

/** Sai para o ecrã de entrada. O que está por enviar e a contagem em curso não se perdem. */
function terminar(mensagem) {
  cofre.por('ultimo', sessao.conta.id);
  sessao = null;
  resumo = null;
  vistos.clear();
  cofre.por('sessao', null);
  cofre.por('resumo', null);
  fecharFolha();
  entrada(mensagem);
}

// -- Alterações -------------------------------------------------------------------

/** velho: os dados que o Google tinha, ou null se for novo. */
function alterar(tipo, id, dados, dono, velho) {
  const antes = fila.find((x) => x.a.tipo === tipo && x.a.id === id);
  const a = { tipo, id, dono: dono || eu(), dados: dados || undefined, apagado: !dados };
  if (antes ? antes.velho : velho) a.antes = a.dono;
  fila = fila.filter((x) => x !== antes);
  fila.push({ a, velho: antes ? antes.velho : velho || null });
  if (!cofre.por('fila', fila)) avisar('O telemóvel não tem espaço para guardar. Não feches a app.');
  desenhar();
  sincronizar();
}

function projetos() {
  const l = new Map(((resumo && resumo.projetos) || []).map((p) => [p.id, p.dados]));
  for (const { a } of fila) if (a.tipo === 'projeto' && a.dados) l.set(a.id, a.dados);
  return l;
}
function projeto(id, nome) {
  return projetos().get(id) || { nome: nome || 'Apagado', cor: CINZA };
}
const porNome = (a, b) => a[1].nome.localeCompare(b[1].nome);

/** Registos de uma pessoa num dia; null se ainda não vieram do Google. */
function registosDoDia(conta, dia) {
  let l;
  if (conta === eu() && dia >= maisDias(hoje(), -DIAS_PROPRIOS)) l = (resumo && resumo.registos) || [];
  else l = vistos.get(conta + '|' + dia);
  if (!l) return null;
  const m = new Map(l.map((r) => [r.id, r]));
  for (const { a } of fila) {
    if (a.tipo !== 'registo' || a.dono !== conta) continue;
    if (a.dados) m.set(a.id, { id: a.id, dono: a.dono, dados: a.dados, porEnviar: true });
    else m.delete(a.id);
  }
  return [...m.values()].filter((r) => r.dados.inicio.slice(0, 10) === dia)
    .sort((x, y) => (x.dados.inicio < y.dados.inicio ? -1 : 1));
}

async function buscarDia(conta, dia) {
  try {
    vistos.set(conta + '|' + dia, (await pedir('registos', { conta, de: dia, ate: dia })).registos);
    return true;
  } catch (e) {
    if (e.codigo === 401 && sessao) terminar(e.message);
    return false;
  }
}

/** Horas somadas: {c: conta, p: projeto, n: nome, s: software, d: dia ou mês, h}. */
function linhas(tudo) {
  const corte = tudo ? 7 : 10;
  const l = ((resumo && resumo[tudo ? 'totais' : 'dias']) || [])
    .map(([c, p, n, s, d, x]) => ({ c, p, n, s, d, h: x }));
  for (const { a, velho } of fila) {        // conta já com o que está por enviar
    if (a.tipo !== 'registo') continue;
    for (const [d, sinal] of [[a.dados, 1], [velho, -1]]) {
      if (d) l.push({ c: a.dono, p: d.projeto_id, n: d.projeto, s: d.software, d: d.inicio.slice(0, corte), h: sinal * horas(d) });
    }
  }
  return l;
}
function desde(periodo) {
  const d = new Date();
  if (periodo === 'Hoje') return hoje();
  if (periodo === 'Semana') { d.setDate(d.getDate() - (d.getDay() + 6) % 7); return diaDe(d); }
  return hoje().slice(0, 8) + '01';
}
const doPeriodo = (p) => (p === 'Tudo' ? linhas(true) : linhas(false).filter((l) => l.d >= desde(p)));
const total = (l) => l.reduce((s, x) => s + x.h, 0);

// -- Contagem ---------------------------------------------------------------------

function iniciar() {
  if (!projetos().has(gosto.projeto)) { escolherProjeto(iniciar); return; }
  contagem = { projeto: gosto.projeto, atividade: gosto.atividade, inicio: Date.now() };
  cofre.por('contagem', contagem);
  desenhar();
}

function acabarContagem() {
  contagem = null;
  cofre.por('contagem', null);
}

function parar() {
  const c = contagem, a = new Date(c.inicio), z = new Date();
  if (z - a < 60000) {
    acabarContagem();
    avisar('Menos de 1 minuto: não foi guardado.');
    desenhar();
    return;
  }
  if ((z - a) / 36e5 > LONGA_H || diaDe(a) !== diaDe(z)) {      // provavelmente ficou esquecida
    const fim = diaDe(a) === diaDe(z) ? z : new Date(a.getFullYear(), a.getMonth(), a.getDate(), 23, 59);
    editar(null, { projeto_id: c.projeto, software: c.atividade, inicio: isoDe(a), fim: isoDe(fim) }, {
      titulo: 'Confirma as horas', acabar: acabarContagem,
      nota: `Esta contagem começou às ${hora(isoDe(a))} (${nomeDia(diaDe(a)).toLowerCase()}) e ainda estava ligada. Acerta a hora do fim.`
    });
    return;
  }
  acabarContagem();
  alterar('registo', idRegisto(isoDe(a)), {
    projeto_id: c.projeto, software: c.atividade, inicio: isoDe(a), fim: isoDe(z), origem: 'telemovel', nota: ''
  });
}

/** O mês no início do id diz em que ficheiro do Google Drive o registo fica. */
const idRegisto = (inicio) => inicio.slice(0, 7).replace('-', '') + '-' + novoId();

// -- Janelas de baixo -------------------------------------------------------------

function fecharFolha() { document.querySelectorAll('.fundo, .folha').forEach((e) => e.remove()); }

function folha(titulo, ...conteudo) {
  fecharFolha();
  document.body.append(h('div.fundo', { onclick: fecharFolha }),
    h('section.folha', { role: 'dialog', 'aria-modal': 'true', 'aria-label': titulo },
      h('header', null, h('h2', null, titulo), h('button.fechar', { onclick: fecharFolha }, 'Fechar')),
      ...conteudo));
}

let temporizadorAviso;
function avisar(texto) {
  document.querySelectorAll('.aviso').forEach((e) => e.remove());
  clearTimeout(temporizadorAviso);
  const e = h('div.aviso', { role: 'status' }, texto);
  document.body.append(e);
  temporizadorAviso = setTimeout(() => e.remove(), 4000);
}

function escolherProjeto(depois) {
  const lista = h('div.lista');
  const procura = h('input', { type: 'search', placeholder: 'Procurar ou criar', 'aria-label': 'Procurar projeto' });
  const escolher = (id) => {
    gosto.projeto = id;
    cofre.por('gosto', gosto);
    fecharFolha();
    if (contagem && contagem.projeto !== id) {      // o tempo já contado fica no projeto anterior
      const atividade = contagem.atividade;
      parar();
      if (!contagem) {
        contagem = { projeto: id, atividade, inicio: Date.now() };
        cofre.por('contagem', contagem);
      }
    }
    desenhar();
    if (depois) depois();
  };
  const criar = (nome) => {
    const id = novoId();
    alterar('projeto', id, { nome, cor: CORES[projetos().size % CORES.length], tipo: '', area_m2: null,
      horas_previstas: null, honorarios: null, concluido: false });
    escolher(id);
  };
  const encher = () => {
    const q = procura.value.trim().replace(/\s+/g, ' '), k = q.toLowerCase(), todos = [...projetos()];
    const l = todos.filter(([, p]) => !p.concluido && p.nome.toLowerCase().includes(k)).sort(porNome);
    lista.replaceChildren(...l.map(([id, p]) => h('button.linha', { onclick: () => escolher(id) },
      h('span.ponto', { cor: p.cor }), h('span.cresce', null, p.nome))));
    if (q && !todos.some(([, p]) => p.nome.toLowerCase() === k)) {
      lista.append(h('button.linha', { onclick: () => criar(q) }, h('span.cresce', null, `Criar “${q}”`)));
    }
    if (!lista.children.length) lista.append(h('div.vazio', null, 'Escreve o nome para criar um projeto.'));
  };
  procura.addEventListener('input', encher);
  folha('Projeto', h('label', null, procura), h('div', { style: 'height:12px' }), lista);
  encher();
}

/** Formulário de um registo: novo (r = null) ou existente. */
function editar(r, inicial, opcoes) {
  const o = opcoes || {}, d = r ? r.dados : inicial, dono = r ? r.dono : eu(), todos = projetos();
  const nomes = [...todos].filter(([id, p]) => !p.concluido || id === d.projeto_id).sort(porNome);
  const c = {
    projeto: h('select', null, todos.has(d.projeto_id) ? null : h('option', { value: '' }, d.projeto || 'Escolhe o projeto'),
      ...nomes.map(([id, p]) => h('option', { value: id }, p.nome))),
    atividade: h('input', { type: 'text', value: d.software || '', list: 'atividades' }),
    dia: h('input', { type: 'date', value: d.inicio.slice(0, 10), max: hoje() }),
    inicio: h('input', { type: 'time', value: hora(d.inicio) }),
    fim: h('input', { type: 'time', value: hora(d.fim) }),
    nota: h('input', { type: 'text', value: d.nota || '' })
  };
  c.projeto.value = todos.has(d.projeto_id) ? d.projeto_id : '';
  const erro = h('div.erro', { role: 'alert', hidden: true });
  const falha = (t) => { erro.textContent = t; erro.hidden = false; };
  let avisado = false;

  const guardar = (e) => {
    e.preventDefault();
    const software = c.atividade.value.trim().replace(/\s+/g, ' '), dia = c.dia.value;
    if (!c.projeto.value && !(r && !d.projeto_id)) return falha('Escolhe o projeto.');
    if (!software) return falha('Falta a atividade, por exemplo Reunião.');
    if (!dia || !c.inicio.value || !c.fim.value) return falha('Preenche o dia, o início e o fim.');
    // se a hora não mudou, mantêm-se os segundos
    const comSegundos = (campo, velha) => (dia === velha.slice(0, 10) && campo.value === hora(velha) ? velha
      : `${dia}T${campo.value}:00`);
    const inicio = comSegundos(c.inicio, d.inicio);
    let fim = comSegundos(c.fim, d.fim);
    if (c.fim.value === '00:00' && c.inicio.value !== '00:00') fim = maisDias(dia, 1) + 'T00:00:00';
    if (fim <= inicio) return falha('O fim tem de ser depois do início. Se passou da meia-noite, divide em dois registos.');
    if (inicio > isoDe(new Date())) return falha('O início ainda não chegou.');
    const outros = (registosDoDia(dono, dia) || [])
      .filter((x) => (!r || x.id !== r.id) && x.dados.inicio < fim && x.dados.fim > inicio);
    if (outros.length && !avisado) {
      avisado = true;
      const x = outros[0].dados;
      return falha(`Já há horas registadas neste período (${projeto(x.projeto_id, x.projeto).nome}, às ${hora(x.inicio)}). Contariam a dobrar. Carrega outra vez em Guardar para manter assim.`);
    }
    const n = { projeto_id: c.projeto.value || null, software, inicio, fim, origem: d.origem || 'telemovel', nota: c.nota.value.trim() };
    if (!n.projeto_id) n.projeto = d.projeto;
    if (d.original) n.original = d.original;
    const mudou = !r || ['projeto_id', 'software', 'inicio', 'fim'].some((k) => (n[k] || '') !== (d[k] || ''));
    if (r && mudou && d.origem === 'auto') {        // guarda o que a app do PC tinha contado
      const p = resumo.pessoas.find((x) => x.id === dono);
      n.original = { utilizador: p ? p.nome : '', projeto: projeto(d.projeto_id, d.projeto).nome,
        software: d.software, inicio: d.inicio, fim: d.fim };
      n.origem = 'corrigido';
    }
    if (o.acabar) o.acabar();
    fecharFolha();
    ver.dia = dia;
    if (mudou || n.nota !== (d.nota || '')) alterar('registo', r ? r.id : idRegisto(inicio), n, dono, r ? d : null);
    else desenhar();
    return undefined;
  };
  let certeza = false;
  const apagar = h('button.botao', { type: 'button', onclick: () => {
    if (!certeza) {
      certeza = true;
      apagar.textContent = 'Carrega outra vez para apagar';
      apagar.classList.add('vermelho');
      return;
    }
    if (o.acabar) o.acabar();
    fecharFolha();
    if (r) alterar('registo', r.id, null, dono, d);
    else desenhar();
  } }, r ? 'Apagar registo' : 'Não guardar esta contagem');

  folha(o.titulo || (r ? 'Corrigir registo' : 'Adicionar tempo'), h('form', { onsubmit: guardar, novalidate: true },
    o.nota ? h('p.nota', null, o.nota) : null,
    h('label', null, 'Projeto', c.projeto), h('label', null, 'Atividade', c.atividade),
    h('datalist', { id: 'atividades' }, ...ATIVIDADES.map((a) => h('option', { value: a }))),
    h('label', null, 'Dia', c.dia),
    h('div.dois', null, h('label', null, 'Início', c.inicio), h('label', null, 'Fim', c.fim)),
    h('label', null, 'Nota', c.nota), erro, h('div', { style: 'height:18px' }),
    h('button.botao.azul', { type: 'submit' }, 'Guardar'), r || o.acabar ? apagar : null));
}

function adicionar(dia) {
  const z = new Date(), a = new Date(z - 36e5), agora = dia === hoje() && diaDe(a) === dia;
  editar(null, { projeto_id: gosto.projeto, software: gosto.atividade,
    inicio: agora ? isoDe(a) : dia + 'T09:00:00', fim: agora ? isoDe(z) : dia + 'T10:00:00' });
}

function verConta() {
  const n = fila.length;
  let certeza = false;
  const sair = h('button.botao', { onclick: () => {
    if (n && !certeza) {
      certeza = true;
      sair.textContent = `Há ${n} por enviar. Sair mesmo assim`;
      sair.classList.add('vermelho');
      return;
    }
    pedir('sair').catch(() => {});
    terminar('');
  } }, 'Terminar sessão');
  const linha = (nome, valor) => h('div.linha', null, h('div.cresce', null, nome), valor);
  folha('Conta', h('div.lista', null,
    h('div.linha', null, h('div.cresce', null, sessao.conta.nome, h('div.menor', null, sessao.conta.email))),
    linha('Função', gestor() ? 'Gestor' : 'Membro'),
    linha('Última sincronização', certoEm ? new Date(certoEm).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' }) : 'Nunca'),
    linha('Por enviar', String(n))),
  h('p.nota', null, 'Os teus registos (projeto, horas e atividade) são guardados no Google Drive do gestor da equipa, que os pode ver.'),
  h('button.botao.azul', { onclick: () => { fecharFolha(); sincronizar(); } }, 'Sincronizar agora'), sair);
}

// -- Ecrãs ------------------------------------------------------------------------

const ICONES = {
  contar: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  registos: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  analise: 'M5 20v-7M12 20V5M19 20v-10',
  equipa: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M3 20c0-3.5 2.5-6 6-6s6 2.5 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c2 .8 3 2.8 3 5.5'
};
const TITULOS = { contar: 'Contar', registos: 'Registos', analise: 'Análise', equipa: 'Equipa' };

function desenhar() {
  if (!sessao) return;
  const app = document.getElementById('app'), velho = app.querySelector('main');
  if (aba === 'equipa' && !gestor()) aba = 'contar';
  const topo = velho && velho.dataset.aba === aba ? velho.scrollTop : 0;
  const ecra = { contar: ecraContar, registos: ecraRegistos, analise: ecraAnalise, equipa: ecraEquipa }[aba];
  const main = h('main', { 'data-aba': aba }, resumo ? ecra() : h('div.vazio', null, erroSinc
    ? 'Ainda não foi possível buscar os teus dados. Verifica a internet.' : 'A buscar os teus dados…'));
  const mudar = (a) => {
    aba = a;
    if (a === 'registos') { ver.dia = hoje(); ver.pessoa = ''; }
    desenhar();
  };
  app.replaceChildren(
    h('header', null, h('div', null, h('h1', null, TITULOS[aba]), h('div.estado', { id: 'estado', role: 'status' })),
      h('button.avatar', { onclick: verConta, 'aria-label': 'Conta' },
        sessao.conta.nome.split(' ').slice(0, 2).map((x) => x[0]).join('').toUpperCase())),
    main,
    h('nav', { 'aria-label': 'Páginas' }, ...Object.keys(TITULOS).filter((a) => a !== 'equipa' || gestor())
      .map((a) => h('button', { 'aria-current': a === aba ? 'page' : null, onclick: () => mudar(a) },
        svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: ICONES[a] })), TITULOS[a]))));
  main.scrollTop = topo;
  cabecalho();
  tique();
}

function cabecalho() {
  const e = document.getElementById('estado');
  if (!e) return;
  const n = fila.length;
  e.textContent = aSincronizar ? 'A sincronizar…' : erroSinc ? erroSinc + (n ? `, ${n} por enviar` : '')
    : certoEm ? 'Sincronizado às ' + hora(isoDe(new Date(certoEm))) : '';
  e.classList.toggle('mal', !!erroSinc && !aSincronizar);
}

function tique() {
  const t = document.getElementById('tempo');
  if (!t) return;
  const ms = contagem ? Date.now() - contagem.inicio : 0;
  t.textContent = relogio(ms);
  const arco = document.getElementById('arco');       // uma volta por hora
  arco.setAttribute('stroke-dashoffset', String(100 - (ms / 36e5 % 1) * 100));
  arco.style.visibility = ms > 0 ? 'visible' : 'hidden';
}

function ecraContar() {
  const id = contagem ? contagem.projeto : gosto.projeto, p = projetos().get(id);
  const atividade = contagem ? contagem.atividade : gosto.atividade;
  const meus = linhas(false).filter((l) => l.c === eu());
  const mudarAtividade = (a) => {
    gosto.atividade = a;
    cofre.por('gosto', gosto);
    if (contagem) { contagem.atividade = a; cofre.por('contagem', contagem); }
    desenhar();
  };
  return [
    h('button.escolher', { onclick: () => escolherProjeto() }, h('span.ponto', { cor: p ? p.cor : CINZA }),
      h('span.cresce.corta', null, p ? p.nome : 'Escolhe o projeto'), h('span.seta', { 'aria-hidden': 'true' }, '▾')),
    h('div.fichas', { role: 'group', 'aria-label': 'Atividade' }, ...ATIVIDADES.map((a) => h('button.ficha',
      { 'aria-pressed': String(a === atividade), onclick: () => mudarAtividade(a) }, a))),
    h('div.relogio', null, svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
      svg('circle', { cx: 50, cy: 50, r: 46, fill: 'none', stroke: '#20252e', 'stroke-width': 5 }),
      svg('circle', { id: 'arco', cx: 50, cy: 50, r: 46, fill: 'none', stroke: p ? p.cor : CINZA, 'stroke-width': 5,
        'stroke-linecap': contagem ? 'round' : 'butt', pathLength: 100, 'stroke-dasharray': 100, 'stroke-dashoffset': 100 })),
    h('div', null, h('span.tempo', { id: 'tempo', role: 'timer' }),
      h('span.menor', null, contagem ? `desde as ${hora(isoDe(new Date(contagem.inicio)))}` : 'Parado'))),
    h(contagem ? 'button.botao.vermelho' : 'button.botao.verde', { onclick: contagem ? parar : iniciar }, contagem ? 'Parar' : 'Iniciar'),
    h('div.cartoes', null,
      h('div.cartao', null, h('span.menor', null, 'Hoje'), h('strong', null, duracao(total(meus.filter((l) => l.d === hoje()))))),
      h('div.cartao', null, h('span.menor', null, 'Esta semana'), h('strong', null, duracao(total(meus.filter((l) => l.d >= desde('Semana'))))))),
    h('h2', null, 'Registos de hoje'), listaRegistos(registosDoDia(eu(), hoje()) || [])
  ];
}

/** Junta registos seguidos do mesmo projeto; tocar mostra-os um a um. */
function listaRegistos(rs) {
  if (!rs.length) return h('div.lista', null, h('div.vazio', null, 'Sem registos neste dia.'));
  const blocos = [];
  for (const r of rs) {
    const b = blocos[blocos.length - 1], k = r.dados.projeto_id || r.dados.projeto;
    if (b && b.k === k && data(r.dados.inicio) - data(b.fim) <= 3e5) {
      b.rs.push(r);
      if (r.dados.fim > b.fim) b.fim = r.dados.fim;
    } else blocos.push({ k, rs: [r], fim: r.dados.fim });
  }
  const linha = (cor, titulo, sub, x, onclick) => h('button.linha', { onclick }, h('span.ponto', { cor }),
    h('span.cresce', null, h('div.corta', null, titulo), h('div.menor.corta', null, sub)), h('span.num', null, duracao(x)));
  const um = (r) => linha(projeto(r.dados.projeto_id).cor, r.dados.software,
    [`${hora(r.dados.inicio)} – ${hora(r.dados.fim)}`, r.dados.nota, r.porEnviar && 'por enviar'].filter(Boolean).join(' · '),
    horas(r.dados), () => editar(r));
  return h('div.lista', null, ...blocos.map((b) => {
    const p = projeto(b.rs[0].dados.projeto_id, b.rs[0].dados.projeto);
    const sub = [`${hora(b.rs[0].dados.inicio)} – ${hora(b.fim)}`, [...new Set(b.rs.map((r) => r.dados.software))].join(', '),
      b.rs.some((r) => r.porEnviar) && 'por enviar'].filter(Boolean).join(' · ');
    return linha(p.cor, p.nome, sub, b.rs.reduce((s, r) => s + horas(r.dados), 0),
      () => (b.rs.length === 1 ? editar(b.rs[0]) : folha(p.nome, h('div.lista', null, ...b.rs.map(um)))));
  }));
}

function escolhaPessoa(valor, ao, todos) {
  if (!gestor() || resumo.pessoas.length < 2) return null;
  const s = h('select', { 'aria-label': 'Pessoa', onchange: () => ao(s.value) }, todos ? h('option', { value: '' }, 'Toda a equipa') : null,
    ...resumo.pessoas.map((p) => h('option', { value: p.id }, p.id === eu() ? `${p.nome} (eu)` : p.nome)));
  s.value = valor;
  return h('label', { style: 'margin:0 0 12px' }, s);
}

function ecraRegistos() {
  if (!ver.dia) ver.dia = hoje();
  const conta = ver.pessoa || eu(), dia = ver.dia, rs = registosDoDia(conta, dia);
  const ir = (d) => { if (d && d <= hoje()) { ver.dia = d; desenhar(); } };
  const calendario = h('input', { type: 'date', value: dia, max: hoje(), 'aria-label': 'Escolher o dia', onchange: () => ir(calendario.value) });
  let corpo;
  if (rs) {
    corpo = [h('p.nota', null, `Total: ${duracao(rs.reduce((s, r) => s + horas(r.dados), 0))}`), listaRegistos(rs)];
  } else {
    const espera = h('div.vazio', null, 'A buscar…');
    corpo = [espera];
    buscarDia(conta, dia).then((ok) => {
      if (!ok) espera.textContent = 'Sem ligação. Este dia ainda não está no telemóvel.';
      else if (sessao && aba === 'registos' && ver.dia === dia && (ver.pessoa || eu()) === conta) desenhar();
    });
  }
  return [escolhaPessoa(conta, (v) => { ver.pessoa = v; desenhar(); }),
    h('div.dias', null, h('button', { 'aria-label': 'Dia anterior', onclick: () => ir(maisDias(dia, -1)) }, '‹'),
      h('div.cresce', { style: 'position:relative;padding:10px 0' }, nomeDia(dia), calendario),
      h('button', { 'aria-label': 'Dia seguinte', disabled: dia >= hoje(), onclick: () => ir(maisDias(dia, 1)) }, '›')),
    ...corpo,
    conta === eu() ? h('button.botao', { style: 'margin-top:16px', onclick: () => adicionar(dia) }, 'Adicionar tempo') : null];
}

function segmentos(nomes, valor, ao) {
  return h('div.segmentos', { role: 'group' }, ...nomes.map((n) => h('button', { 'aria-pressed': String(n === valor), onclick: () => ao(n) }, n)));
}

function barra(titulo, valor, cor, parte, sub) {
  return [h('div', { style: 'display:flex;gap:10px' }, h('span.cresce.corta', null, titulo), h('span.num', null, valor)),
    sub ? h('div.menor', null, sub) : null,
    parte === null ? null : h('div.barra', null, h('i', { cor, larg: `${Math.min(100, Math.max(0, parte * 100))}%` }))];
}

/** Horas por projeto. l: linhas de horas. */
function barrasProjeto(l) {
  const itens = somar(l, (x) => x.p || x.n), nomes = new Map(l.map((x) => [x.p || x.n, projeto(x.p, x.n).nome]));
  return h('div.lista', null, ...itens.map(([k, v]) => h('div.linha', null,
    h('div.cresce', null, barra(nomes.get(k), duracao(v), projeto(k).cor, v / itens[0][1])))));
}

function pizza(itens) {
  if (itens.length > 7) itens = [...itens.slice(0, 6), ['Outros', itens.slice(6).reduce((s, x) => s + x[1], 0)]];
  const t = itens.reduce((s, x) => s + x[1], 0), cor = (n, i) => (n === 'Outros' ? CINZA : CORES[i % CORES.length]);
  let a = 0;
  return h('div.painel.legenda', null, svg('svg', { viewBox: '0 0 42 42', role: 'img', 'aria-label': 'Tempo por software ou atividade' },
    ...itens.map(([n, v], i) => {
      const c = svg('circle', { cx: 21, cy: 21, r: 15.9, fill: 'none', stroke: cor(n, i), 'stroke-width': 8, pathLength: 100,
        'stroke-dasharray': `${v / t * 100} ${100 - v / t * 100}`, 'stroke-dashoffset': 25 - a });
      a += v / t * 100;
      return c;
    })),
  h('ul', null, ...itens.map(([n, v], i) => h('li', null, h('span.ponto', { cor: cor(n, i) }), h('span.cresce.corta', null, n),
    h('span.num.menor', null, `${Math.round(v / t * 100)}%`)))));
}

/** Colunas por dia (ou por mês), empilhadas por projeto. */
function colunas(l, periodo) {
  let eixos = [];
  if (periodo === 'Tudo') eixos = [...new Set(l.map((x) => x.d))].sort().slice(-12);
  else {
    const fim = periodo === 'Semana' ? maisDias(desde('Semana'), 6) : hoje();
    for (let d = desde(periodo); d <= fim; d = maisDias(d, 1)) eixos.push(d);
  }
  const L = 320, A = 150, x0 = 26, y0 = 8, y1 = A - 18, passo = (L - x0) / eixos.length;
  const cols = eixos.map((d) => somar(l.filter((x) => x.d === d), (x) => x.p || x.n));
  const maximo = Math.max(.5, ...cols.map((c) => c.reduce((s, x) => s + x[1], 0)));
  const escala = [.5, 1, 2, 4, 5, 10, 20, 50, 100, 200, 500].find((p) => maximo / p <= 4) || 1000;
  const teto = Math.ceil(maximo / escala) * escala, y = (v) => y1 - (y1 - y0) * v / teto;
  const cada = Math.ceil(eixos.length / 8), g = [];
  for (let v = 0; v <= teto + 1e-9; v += escala) {
    g.push(svg('line', { x1: x0, x2: L, y1: y(v), y2: y(v), stroke: '#333b47', 'stroke-width': .6 }),
      svg('text', { x: x0 - 5, y: y(v) + 3, 'text-anchor': 'end' }, String(v).replace('.', ',')));
  }
  eixos.forEach((d, i) => {
    let v = 0;
    for (const [k, x] of cols[i]) {
      g.push(svg('rect', { x: x0 + passo * (i + .16), width: passo * .68, y: y(v + x), height: Math.max(.5, y(v) - y(v + x)), fill: projeto(k).cor }));
      v += x;
    }
    if (i % cada === 0) {
      const t = periodo === 'Tudo' ? MESES[+d.slice(5, 7) - 1] : periodo === 'Semana' ? SEMANA[(i + 1) % 7].slice(0, 3) : String(+d.slice(8));
      g.push(svg('text', { x: x0 + passo * (i + .5), y: A - 4, 'text-anchor': 'middle' }, t));
    }
  });
  return h('div.painel', null, svg('svg', { viewBox: `0 0 ${L} ${A}`, role: 'img', 'aria-label': 'Horas por ' + (periodo === 'Tudo' ? 'mês' : 'dia') }, ...g));
}

function ecraAnalise() {
  const quem = gestor() ? ver.quem : eu(), l = doPeriodo(ver.periodo).filter((x) => !quem || x.c === quem);
  const topo = [segmentos(['Semana', 'Mês', 'Tudo'], ver.periodo, (v) => { ver.periodo = v; desenhar(); }),
    escolhaPessoa(quem, (v) => { ver.quem = v; desenhar(); }, true)];
  if (total(l) < 1e-6) return [...topo, h('div.lista', null, h('div.vazio', null, 'Sem registos neste período.')), ...kpis()];
  return [...topo, h('div.cartao', null, h('span.menor', null, 'Total'), h('strong', null, duracao(total(l)))),
    h('h2', null, ver.periodo === 'Tudo' ? 'Horas por mês' : 'Horas por dia'), colunas(l, ver.periodo),
    h('h2', null, 'Por projeto'), barrasProjeto(l),
    h('h2', null, 'Por software e atividade'), pizza(somar(l, (x) => x.s)), ...kpis()];
}

/** Horas gastas face às previstas. Só para gestores: um membro só tem as suas horas. */
function kpis() {
  if (!gestor()) return [];
  const t = new Map(somar(linhas(true).filter((x) => x.p), (x) => x.p));
  const l = [...projetos()].map(([id, p]) => ({ ...p, h: t.get(id) || 0 })).filter((p) => p.h || p.horas_previstas)
    .sort((a, b) => a.concluido - b.concluido || b.h - a.h);
  if (!l.length) return [];
  return [h('h2', null, 'KPI dos projetos'), h('div.lista', null, ...l.map((p) => {
    const gasto = p.horas_previstas ? p.h / p.horas_previstas : null, sub = [];
    if (p.concluido) sub.push('Concluído');
    sub.push(gasto === null ? `${duracao(p.h)}, sem horas previstas` : `${duracao(p.h)} de ${duracao(p.horas_previstas)}`);
    if (p.concluido && p.h > 0) {
      if (p.honorarios) sub.push(euros(p.honorarios / p.h) + '/h');
      if (p.area_m2) sub.push(`${(p.h / p.area_m2 * 100).toLocaleString('pt-PT', { maximumFractionDigits: 2 })} h/100 m²`);
    }
    const cor = gasto > 1 ? '#d2544f' : gasto > .85 ? '#e0a83c' : '#2f9e6b';
    return h('div.linha', null, h('div.cresce', null,
      barra(p.nome, gasto === null ? '' : `${Math.round(gasto * 100)}%`, cor, gasto, sub.join(' · '))));
  })), h('p.nota', null, '€/hora e h/100 m² aparecem quando o projeto é marcado como concluído, na app do PC.')];
}

function ecraEquipa() {
  const l = doPeriodo(ver.periodoEq), t = new Map(somar(l, (x) => x.c)), maximo = Math.max(1e-6, ...t.values());
  const ps = resumo.pessoas.filter((p) => p.ativo || t.get(p.id))
    .sort((a, b) => (t.get(b.id) || 0) - (t.get(a.id) || 0) || a.nome.localeCompare(b.nome));
  return [segmentos(['Hoje', 'Semana', 'Mês', 'Tudo'], ver.periodoEq, (v) => { ver.periodoEq = v; desenhar(); }),
    h('div.cartao', { style: 'margin-bottom:14px' }, h('span.menor', null, 'Total da equipa'), h('strong', null, duracao(total(l)))),
    h('div.lista', null, ...ps.map((p) => h('button.linha', { onclick: () => verPessoa(p, l.filter((y) => y.c === p.id)) },
      h('div.cresce', null, barra(p.nome, duracao(t.get(p.id) || 0), '#4f9cf0', (t.get(p.id) || 0) / maximo))))),
    h('p.nota', null, 'As horas contadas nos PCs chegam até 5 minutos depois. As contas gerem-se na app do PC.')];
}

function verPessoa(p, l) {
  const verRegistos = () => {
    fecharFolha();
    aba = 'registos';
    ver.pessoa = p.id;
    ver.dia = hoje();
    desenhar();
  };
  folha(p.nome, total(l) > 1e-6 ? barrasProjeto(l) : h('div.lista', null, h('div.vazio', null, 'Sem horas neste período.')),
    h('div', { style: 'height:16px' }), h('button.botao.azul', { onclick: verRegistos }, 'Ver registos'));
}

// -- Entrada ----------------------------------------------------------------------

function entrada(mensagem) {
  const instalada = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const erro = h('div.erro', { role: 'alert', hidden: !mensagem }, mensagem || '');
  const email = h('input', { type: 'email', autocomplete: 'username', autocapitalize: 'none' });
  const senha = h('input', { type: 'password', autocomplete: 'current-password' });
  const botao = h('button.botao.azul', { type: 'submit', style: 'margin-top:20px' }, 'Entrar');
  const falha = (t) => { erro.textContent = t; erro.hidden = false; };
  const entrar = async (e) => {
    e.preventDefault();
    if (!email.value.trim() || !senha.value) { falha('Escreve o email e a palavra-passe.'); return; }
    botao.disabled = true;
    botao.textContent = 'A entrar…';
    erro.hidden = true;
    try {
      const r = await pedir('entrar', { email: email.value.trim(), senha: await derivar(email.value, senha.value), aparelho: 'Telemóvel' });
      if (cofre.ler('ultimo', r.conta.id) !== r.conta.id) {     // outra pessoa: não herda nada
        fila = [];
        cofre.por('fila', fila);
        acabarContagem();
      }
      sessao = { token: r.token, conta: r.conta };
      cofre.por('sessao', sessao);
      cofre.por('ultimo', r.conta.id);
      desenhar();
      sincronizar();
    } catch (x) {
      falha(x.codigo === 0 ? 'Não foi possível chegar ao Google. Verifica a internet.' : x.message);
      botao.disabled = false;
      botao.textContent = 'Entrar';
    }
  };
  document.getElementById('app').replaceChildren(h('main', { style: 'padding-top:env(safe-area-inset-top)' }, h('div.entrada', null,
    h('img', { src: 'icone-180.png', alt: '' }), h('h1', { style: 'margin-top:14px' }, 'Contador de Horas'),
    ENDERECO ? h('form', { onsubmit: entrar, novalidate: true },
      h('p.nota', null, 'Entra com a conta que criaste na app do PC.'),
      h('label', null, 'Email', email), h('label', null, 'Palavra-passe', senha), erro, botao)
      : h('div.erro', null, 'Falta o endereço do Google no ficheiro config.js.'),
    instalada ? null : h('p.nota', { style: 'margin-top:26px' }, 'Para teres a app no ecrã principal do iPhone: no Safari, toca em Partilhar e em “Adicionar ao ecrã principal”. Entra só depois, já na app.'))));
}

// -- Arranque ---------------------------------------------------------------------

if (sessao) {
  desenhar();
  sincronizar();
} else entrada('');
setInterval(() => { if (!document.hidden) tique(); }, 1000);
setInterval(() => { if (!document.hidden) sincronizar(); }, 300000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !sessao) return;
  desenhar();
  if (fila.length || Date.now() - certoEm > 30000) sincronizar();
});
window.addEventListener('online', sincronizar);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
