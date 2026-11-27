'use strict';
/* ÁREA ADMINISTRATIVA — versão 7 (agenda com séries e feriados na versão 11)
   Abre com a senha do administrativo (ou com a senha mestra, que abre tudo).
   Aqui ficam: cadastro administrativo dos pacientes (nome, celular, CPF, valor, horários, nota fiscal),
   agenda de atendimentos, pagamentos com comprovante, mensagens, declarações de comparecimento e recibos.
   Nada de conteúdo clínico passa por aqui: fichas, sessões e documentos recebidos ficam na área clínica.
   Todos os registros daqui usam chaves "x:" e são cifrados com a chave administrativa. */

let cadastros = [];      // x:p:<id>
let atendimentos = [];   // x:a:<pid>:<id>  (data, hora, presença, pagamento, valor)
let notas = [];
let recadoExtras = [];   // versão 145: respostas e leituras dos recados (registros próprios, para não brigar na sincronização)   // versão 144: bloco de notas compartilhado (x:l:<id> com tipoRegistro 'nota')
let lembretesAdm = [];   // x:l:<id>  (versão 58: lembretes do Rodrigo para o administrativo; sem dados clínicos)
let pagamentos = [];     // x:g:<pid>:<id>  (data, valor, atendimentos pagos, comprovante, nota fiscal)
const lapides = new Map(); // registros excluídos, guardados só como marca para a troca entre aparelhos
let senhaTroca = null;
let papelAparelho = null;   // versão 99: 'principal' (tablet) ou 'celular' (segundo aparelho do Rodrigo); fica só neste aparelho   // senha dos arquivos trocados com o outro aparelho (guardada dentro do cofre)
let entradaIds = [];     // comprovantes recebidos pelo compartilhamento, ainda sem paciente
let pagamentoRasc = null;
let verTodosAtend = false;
let verArquivadosAdm = false;
let filtroAdm = 'atendendo';   // versão 112: mesma regra de "Atendendo agora" do aparelho do Rodrigo
let aparelhoComClinica = false;

const PRESENCA = { realizada: 'Veio', falta: 'Faltou', tardia: 'Desmarcou em cima da hora', cancelada: 'Desmarcou (24h ou mais)', remarcada: 'Remarcada' };
const chaveCad = c => 'x:p:' + c.id;
const chaveAt = a => `x:a:${a.pid}:${a.id}`;
const chavePag = g => `x:g:${g.pid}:${g.id}`;
const cadastroDe = id => cadastros.find(c => c.id === id) || null;
const salvarCadastro = c => agendarSalvar(chaveCad(c), c);
// versão 105: sessão de quem tem mensalidade fixa não é cobrada sozinha; garante a cobrança única do mês
// versões 110/111: o financeiro começa em novembro de 2026. Antes disso só conta o que foi lançado à mão
// ("Lançar dívida de meses anteriores" ou "Lançar sessão não paga").
const INICIO_FINANCEIRO = '2026-11-01';
const INICIO_TELA_PAG = '2026-11';   // versão 124: outubro foi deixado de lado a pedido do Rodrigo; tudo começa em novembro   // versão 123: a tela Pagamentos começa em outubro (só com os pagamentos registrados daquele mês)
const dentroDoFinanceiro = a => (a.data || '') >= INICIO_FINANCEIRO || a.origem === 'dívida anterior' || a.origem === 'lançada à mão';
const emAberto = a => a.pagamento === 'areceber' && dentroDoFinanceiro(a);
const salvarAt = a => { agendarSalvar(chaveAt(a), a); if (a.pagamento === 'mensalidade' && a.data) garantirMensalidade(cadastroDe(a.pid), a.data.slice(0, 7)); };
const salvarPag = g => agendarSalvar(chavePag(g), g);
const chaveLem = l => 'x:l:' + l.id;
const salvarLem = l => { l.atualizadoEm = agoraISO(); agendarSalvar(chaveLem(l), l); };
// Versão 65: o valor da sessão tem histórico com data. Mudar o valor vale a partir da data escolhida;
// as sessões anteriores continuam com o valor antigo. c.valores = [{ desde: 'aaaa-mm-dd', valor }].
function valorNaData(c, data) {
  if (!c) return perfil?.valorSessao || '';
  const hist = (c.valores || []).filter(v => v.desde <= (data || hojeISO())).sort((a, b) => a.desde.localeCompare(b.desde));
  if (hist.length) return hist[hist.length - 1].valor || perfil?.valorSessao || '';
  if (c.valores?.length) return c.valores.slice().sort((a, b) => a.desde.localeCompare(b.desde))[0].antes ?? (perfil?.valorSessao || '');
  return c.valor || perfil?.valorSessao || '';
}
const valorPadrao = (c, data) => valorNaData(c, data);
const valorDe = a => valorNum(a.valor) || valorNum(valorNaData(cadastroDe(a.pid), a.data));
const agoraISO = () => new Date().toISOString();
const nomeMes = ym => paraData(ym + '-01').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).replace(/^./, c => c.toUpperCase());
const somarMeses = (ym, n) => { const [a, m] = ym.split('-').map(Number); const d = new Date(a, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
function atendimentosDe(pid) {
  return atendimentos.filter(a => a.pid === pid).sort((x, y) => x.data.localeCompare(y.data) || (x.hora || '').localeCompare(y.hora || ''));
}
const pagamentosDe = pid => pagamentos.filter(g => g.pid === pid).sort((x, y) => y.data.localeCompare(x.data) || (y.criadoEm || '').localeCompare(x.criadoEm || ''));

function limparAdm() {
  cadastros = []; atendimentos = []; pagamentos = []; lembretesAdm = []; notas = []; recadoExtras = []; lapides.clear();
  senhaTroca = null; entradaIds = []; pagamentoRasc = null; verTodosAtend = false; tokenGoogle = null; importacaoDrive = null; notaRasc = null;
}

// ---------- Carregar e entrar ----------
async function carregarAdm() {
  const [cs, as, gs, ds, ls] = await Promise.all([Cofre.lerTodos('x:p:'), Cofre.lerTodos('x:a:'), Cofre.lerTodos('x:g:'), Cofre.lerTodos('x:d:'), Cofre.lerTodos('x:l:')]);
  lapides.clear();
  const separar = (lista, chave) => lista.filter(o => { if (o.excluido) { lapides.set(chave(o), o); return false; } return true; });
  cadastros = cs;
  atendimentos = separar(as, chaveAt);
  pagamentos = separar(gs, chavePag);
  const EXTRAS = ['resposta', 'leitura'];
  lembretesAdm = ls.filter(l => !l.excluido && l.tipoRegistro !== 'nota' && !EXTRAS.includes(l.tipoRegistro));
  recadoExtras = ls.filter(l => !l.excluido && EXTRAS.includes(l.tipoRegistro));
  for (const l of ls) if (l.excluido && l.tipoRegistro !== 'nota') lapides.set(chaveLem(l), l);   // apagar um recado vale nos dois aparelhos
  notas = ls.filter(l => l.tipoRegistro === 'nota' && !l.excluido);
  for (const n of ls) if (n.tipoRegistro === 'nota' && n.excluido) lapides.set(chaveLem(n), n);
  perfil = Object.assign(PERFIL_PADRAO(), (await Cofre.ler('x:perfil')) || {});
  if (modo === 'adm') assinatura = await Cofre.ler('x:assinatura');
  senhaTroca = (await Cofre.ler('x:senhatroca'))?.senha || null;
  papelAparelho = (await Cofre.ler('x:aparelho'))?.papel || null;   // versão 99
  documentos = modo === 'adm' ? ds : [...documentos.filter(d => !d.adm), ...ds];
  try { entradaIds = (await Cofre.listarEntrada()).map(i => i.id); } catch { entradaIds = []; }
}

async function entrarAdm() {
  ultimaAtividade = Date.now();
  modo = 'adm';
  aparelhoComClinica = await Cofre.temClinica();
  await Cofre.garantirChavesEntrada();
  await carregarAdm(); setTimeout(() => { try { verificarAvisosNotas(); } catch { } }, 1500);
  history.replaceState({ tela: 'lista' }, '');
  if (!(await abrirEntradaSePendente())) telaInicioAdm();
}

// Versão 81: recarregar sem trocar os objetos que estão abertos na tela.
// Antes, a sincronização automática relia tudo do cofre e trocava os objetos; o que se digitava na tela
// (ex.: a anamnese) ia para o objeto antigo e "sumia" ao sair e voltar. Agora o objeto aberto é mantido,
// e o que ainda está para ser salvo nunca é sobrescrito pelo que estava gravado.
function manterReferencias(antigos, novos, chave) {
  const porId = new Map(antigos.map(o => [o.id, o]));
  return novos.map(n => {
    const o = porId.get(n.id);
    if (!o || o === n) return n;
    if (pendentes.has(chave(o))) return o;            // tem alteração ainda não gravada: a da tela vale
    if ((o.atualizadoEm || '') > (n.atualizadoEm || '')) return o;
    if (JSON.stringify(o) === JSON.stringify(n)) return o;   // nada mudou: mantém o objeto (e os objetos internos) que a tela usa
    for (const k of Object.keys(o)) if (!(k in n)) delete o[k];
    return Object.assign(o, n);
  });
}
async function recarregarTudo({ clinica = true } = {}) {
  await salvarAgora();
  const antes = { pacientes, sessoes, cadastros, atendimentos, pagamentos };
  if (clinica && Cofre.clinicaAberta()) {
    const [ps, ss] = await Promise.all([Cofre.lerTodos('p:'), Cofre.lerTodos('s:')]);
    pacientes = manterReferencias(antes.pacientes || [], ps, x => 'p:' + x.id);
    sessoes = manterReferencias(antes.sessoes || [], ss, chaveSessao);
    await carregarExtras();
  }
  await carregarAdm();
  cadastros = manterReferencias(antes.cadastros || [], cadastros, chaveCad);
  atendimentos = manterReferencias(antes.atendimentos || [], atendimentos, chaveAt);
  pagamentos = manterReferencias(antes.pagamentos || [], pagamentos, chavePag);
  if (modo === 'dono') { await sincronizarCadastros(); await sincronizarAtendimentos(); await salvarAgora(); }
}

function renderAdm(s) {
  if (s.tela === 'adm') { telaAdm(s.id, s.aba || 'atendimentos'); return true; }
  if (s.tela === 'admInicio') { telaInicioAdm(); return true; }
  if (s.tela === 'admPacientes') { telaInicioAdm(true); return true; }
  if (s.tela === 'atencao') { telaAtencao(); return true; }
  if (s.tela === 'presencas') { telaPresencas(s); return true; }
  if (s.tela === 'notas') { telaNotas(s.filtro || 'abertas'); return true; }
  if (s.tela === 'avisos') { telaAvisos(); return true; }
  if (s.tela === 'emitir') { telaEmitir(s.filtro || 'pendentes'); return true; }
  if (s.tela === 'recibos') { abaMes = 'recibos'; telaMesAba(s.ym || hojeISO().slice(0, 7)); return true; }   // versão 88: tela própria (o voltar volta para Pagamentos)
  // versão 89: cada visão de Pagamentos é um passo do histórico, então o "voltar" volta para a tela anterior
  if (s.tela === 'detalheFin') { telaDetalheFin(s.tipo, s.periodo || hojeISO().slice(0, 7)); return true; }
  if (s.tela === 'devendo') { abaMes = 'devendo'; filtroDevendo = s.filtro || 'todos'; telaPagamentos(hojeISO().slice(0, 7)); return true; }
  if (s.tela === 'mes') setTimeout(limparOutubroUmaVez, 400);
  if (s.tela === 'mes') { abaMes = s.aba === 'ano' ? 'ano' : 'mes'; telaMes(s.ym || hojeISO().slice(0, 7)); return true; }
  if (s.tela === 'pagar') { telaPagar(s); return true; }
  if (s.tela === 'notaRecebida') { telaNotaRecebida(s); return true; }
  if (s.tela === 'drive') { telaDrive(); return true; }
  if (s.tela === 'driveImportar') { telaImportarDrive(); return true; }
  if (s.tela === 'agenda') { telaAgenda(s.semana); return true; }
  if (s.tela === 'agendaMes') { telaAgendaMes(s.ym); return true; }
  if (s.tela === 'confirmacoes') { telaConfirmacoes(s.semana); return true; }
  if (s.tela === 'listaSemana') { telaListaSemana(s.semana); return true; }
  if (s.tela === 'expediente') { telaExpediente(); return true; }
  if (s.tela === 'agendar') { telaAgendar(s.id); return true; }
  if (s.tela === 'feriados') { telaFeriados(s.ano); return true; }
  return false;
}

// ---------- Migração da versão 6 e ligação com a área clínica (só com a senha mestra) ----------
function novoCadastro(dados) {
  const agora = agoraISO();
  return Object.assign({ id: crypto.randomUUID(), nome: '', telefone: '', cpf: '', nascimento: '', valor: '', horarios: [], nf: false, pagador: '', cpfPagador: '', arquivado: false, criadoEm: agora, atualizadoEm: agora }, dados);
}
async function criarCadastro(dados) {
  const c = novoCadastro(dados);
  cadastros.push(c);
  await Cofre.salvar(chaveCad(c), c);
  return c;
}

async function migrarParaV7() {
  if (await Cofre.ler('x:migrado7')) return;
  if (perfilAntigo && !perfil.atualizadoEm) { perfil = Object.assign(PERFIL_PADRAO(), perfilAntigo); salvarPerfil(); }
  for (const p of pacientes) {
    if (cadastroDe(p.id)) continue;
    const c = novoCadastro({ id: p.id, nome: p.nome, telefone: p.dados.telefone || '', cpf: p.dados.cpf || '', nascimento: p.dados.nascimento || '', valor: p.dados.valorSessao || '', horarios: p.dados.horarios || [], arquivado: !!p.arquivado });
    cadastros.push(c); salvarCadastro(c);
  }
  await salvarAgora();
  await Cofre.salvar('x:migrado7', { tipoRegistro: 'migracao', em: agoraISO() });
  if (perfilAntigo) { await Cofre.apagar('c:perfil'); perfilAntigo = null; }
  if (modo === 'dono') await atualizarCopiaAssinatura();
}

// Nome, CPF e celular existem nos dois lados. O cadastro administrativo vale em caso de diferença;
// campos vazios de um lado são preenchidos pelo outro.
async function sincronizarCadastros() {
  if (modo !== 'dono') return;
  const pares = [['nome', p => p.nome, (p, v) => { p.nome = v; }], ['cpf', p => p.dados.cpf, (p, v) => { p.dados.cpf = v; }], ['telefone', p => p.dados.telefone, (p, v) => { p.dados.telefone = v; }],
    ['nascimento', p => p.dados.nascimento, (p, v) => { p.dados.nascimento = v; }]];
  for (const p of pacientes) {
    let c = cadastroDe(p.id);
    if (!c) { c = novoCadastro({ id: p.id, nome: p.nome, telefone: p.dados.telefone || '', cpf: p.dados.cpf || '', nascimento: p.dados.nascimento || '', arquivado: !!p.arquivado }); cadastros.push(c); salvarCadastro(c); continue; }
    let mudouP = false, mudouC = false;
    for (const [campo, lerP, gravarP] of pares) {
      const vp = (lerP(p) || '').trim(), vc = (c[campo] || '').trim();
      if (vc && vp !== vc) { gravarP(p, c[campo]); mudouP = true; }
      else if (!vc && vp) { c[campo] = lerP(p); mudouC = true; }
    }
    if (p.arquivado && !c.arquivado) { c.arquivado = true; mudouC = true; }
    if (mudouP) agendarSalvar('p:' + p.id, p);
    if (mudouC) salvarCadastro(c);
  }
  const agora = agoraISO();
  for (const c of cadastros) {
    if (pacientes.some(p => p.id === c.id)) continue;
    const p = { id: c.id, nome: c.nome, criadoEm: agora, atualizadoEm: agora, arquivado: !!c.arquivado,
      dados: { nascimento: c.nascimento || '', cpf: c.cpf || '', telefone: c.telefone || '', contatoEmergencia: '', inicio: '', frequencia: '' }, demanda: '', temas: '', observacoes: '' };
    pacientes.push(p); agendarSalvar('p:' + p.id, p);
  }
}
function copiarParaCadastro(p) {
  const c = cadastroDe(p.id);
  if (!c) return;
  c.nome = p.nome; c.cpf = p.dados.cpf || ''; c.telefone = p.dados.telefone || ''; c.nascimento = p.dados.nascimento || '';
  salvarCadastro(c);
}
function copiarParaFicha(c) {
  if (modo !== 'dono') return;
  const p = pacientes.find(x => x.id === c.id);
  if (!p) return;
  p.nome = c.nome; p.dados.cpf = c.cpf; p.dados.telefone = c.telefone; p.dados.nascimento = c.nascimento || '';
  agendarSalvar('p:' + p.id, p);
}
async function arquivarCadastro(pid, arquivado) {
  const c = cadastroDe(pid);
  if (!c) return;
  c.arquivado = arquivado; salvarCadastro(c); await salvarAgora();
}
async function excluirAdmDe(pid) {
  for (const a of atendimentos.filter(x => x.pid === pid)) await Cofre.apagar(chaveAt(a));
  for (const g of pagamentos.filter(x => x.pid === pid)) await Cofre.apagar(chavePag(g));
  for (const d of documentos.filter(x => x.pid === pid && x.adm)) { await Cofre.apagar(chaveDoc(d)); await Cofre.apagar(chaveConteudo(d)); }
  await Cofre.apagar('x:p:' + pid);
  atendimentos = atendimentos.filter(x => x.pid !== pid);
  pagamentos = pagamentos.filter(x => x.pid !== pid);
  documentos = documentos.filter(x => !(x.pid === pid && x.adm));
  cadastros = cadastros.filter(x => x.id !== pid);
}

// Cada sessão registrada na área clínica corresponde a um atendimento da agenda (sem o conteúdo).
// Regra do consultório: veio, faltou ou desmarcou com menos de 24h → cobra; desmarcou com 24h ou mais, ou remarcou → não cobra.
function pagamentoInicial(presenca, a = null) {
  const r = ['realizada', 'falta', 'tardia'].includes(presenca) ? 'areceber' : presenca ? 'naocobrar' : null;
  // versão 86: paciente atendido sem cobrança (combinado) a partir de uma data
  const c = a?.pid ? cadastroDe(a.pid) : null;
  if (r === 'areceber' && c?.semCobrancaDesde && (a.data || '') >= c.semCobrancaDesde) return 'naocobrar';
  if (r === 'areceber' && !a?.divida && temMensalidadeFixa(c) && (a.data || '') >= (c.mensalidadeDesde || '')) return 'mensalidade';
  return r;
}
// ---------- Versão 105: mensalidade fixa (mesmo valor com 4 ou 5 semanas no mês) ----------
const temMensalidadeFixa = c => !!(c && c.modoPagamento === 'mensal' && c.mensalidadeFixa && valorNum(c.valorMensal));
function garantirMensalidade(c, ym) {
  if (!temMensalidadeFixa(c) || ym < (c.mensalidadeDesde || '').slice(0, 7)) return null;
  const id = `mens-${c.id}-${ym}`;   // mesmo id em todos os aparelhos: a sincronização não duplica
  let m = atendimentos.find(a => a.id === id);
  if (m) return m;
  const agora = agoraISO();
  // versão 107: no mês de início, só as sessões a partir da primeira
  let valorMes = valorNum(c.valorMensal);
  if (c.inicioEm && c.inicioEm.slice(0, 7) === ym) {
    const p1 = c.inicioEm;
    const n = p1 ? ocorrenciasDoMes(c, ym, p1).length : 0, v = valorNum(valorPadrao(c, ym + '-01'));
    if (n && v && n * v < valorMes) valorMes = n * v;
  }
  m = { id, pid: c.id, data: ym + '-01', hora: '', presenca: null, pagamento: 'areceber', valor: String(valorMes), divida: true, mensalidade: true,
    obs: '', origem: 'mensalidade', criadoEm: agora, atualizadoEm: agora };
  atendimentos.push(m); usarCredito(m); agendarSalvar(chaveAt(m), m);
  return m;
}
const rotuloDivida = a => a.mensalidade ? `Mensalidade · ${nomeMes(a.data.slice(0, 7))}` : `Dívida anterior · ${nomeMes(a.data.slice(0, 7))}`;
function horaFixa(c, data) { return horariosDe(c).find(h => Number(h.dia) === paraData(data).getDay())?.hora || ''; }
async function sincronizarAtendimentos() {
  if (modo !== 'dono') return;
  const porSid = new Map(atendimentos.filter(a => a.sid).map(a => [a.sid, a]));
  const agora = agoraISO();
  for (const s of sessoes) {
    if (porSid.has(s.id)) continue;
    const livre = atendimentos.find(a => a.pid === s.pid && a.data === s.data && !a.sid);
    if (livre) { livre.sid = s.id; if (!livre.presenca) { livre.presenca = s.status; ajustarPagamentoAoStatus(livre); } salvarAt(livre); continue; }
    const c = cadastroDe(s.pid);
    // Sessões antigas ou importadas só entram na cobrança se já tinham controle de pagamento (versão 6).
    const a = { id: crypto.randomUUID(), sid: s.id, pid: s.pid, data: s.data, hora: horaFixa(c, s.data), presenca: s.status,
      pagamento: s.pagamento || null, valor: s.valor || '', pagoEm: s.pagoEm || null, pagamentoManual: !!s.pagamentoManual, criadoEm: agora, atualizadoEm: agora };
    atendimentos.push(a); salvarAt(a);
    if (a.pagamento === 'pago') {
      const g = { id: crypto.randomUUID(), pid: a.pid, data: a.pagoEm || a.data, valor: valorDe(a), atendimentos: [a.id], comprovanteId: null, nf: { emitida: false, numero: '' }, criadoEm: agora, atualizadoEm: agora };
      a.pagamentoId = g.id; pagamentos.push(g); salvarPag(g);
    }
  }
}
function vincularSessao(s, nova = false) {
  let a = atendimentos.find(x => x.sid === s.id);
  if (!a) a = atendimentos.find(x => x.pid === s.pid && x.data === s.data && !x.sid);
  if (!a) {
    const agora = agoraISO();
    a = { id: crypto.randomUUID(), pid: s.pid, data: s.data, hora: horaFixa(cadastroDe(s.pid), s.data), presenca: s.status,
      pagamento: nova ? pagamentoInicial(s.status, { pid: s.pid, data: s.data }) : null, valor: valorPadrao(cadastroDe(s.pid), s.data), criadoEm: agora, atualizadoEm: agora };
    atendimentos.push(a);
  }
  a.sid = s.id; a.data = s.data; a.presenca = s.status;
  if (!a.pagamento && nova) a.pagamento = pagamentoInicial(s.status, a);
  ajustarPagamentoAoStatus(a);
  salvarAt(a);
}
async function desvincularSessao(s) {
  const a = atendimentos.find(x => x.sid === s.id);
  if (!a) return;
  if (a.pagamento === 'pago') { a.sid = null; salvarAt(a); } else await excluirAtendimento(a);
}
function ajustarPagamentoAoStatus(a) {
  if (!a.pagamento || a.pagamento === 'pago' || a.pagamentoManual) return;
  a.pagamento = pagamentoInicial(a.presenca, a) || a.pagamento;
  if (a.pagamento === 'areceber') usarCredito(a);
}
// Pagamento adiantado (ou pacote do mês): cada atendimento novo consome o saldo que sobrou.
function saldoDe(g) {
  // versão 120: pagamento referente a um mês anterior ao dia em que foi pago (ex.: pago em novembro, referente a outubro)
  // quita aquele mês; não vira crédito para as sessões seguintes
  if (g.semCredito || (g.ref && g.ref < (g.data || '').slice(0, 7))) return 0;
  const usado = atendimentos.filter(x => (g.atendimentos || []).includes(x.id)).reduce((t, x) => t + valorDe(x), 0);
  return valorNum(g.valor) - usado;
}
function usarCredito(a) {
  const v = valorDe(a);
  if (!v) return;
  const g = pagamentos.filter(x => x.pid === a.pid).sort((x, y) => x.data.localeCompare(y.data)).find(x => saldoDe(x) >= v - 0.005);
  if (!g) return;
  g.atendimentos = [...(g.atendimentos || []), a.id]; salvarPag(g);
  a.pagamento = 'pago'; a.pagoEm = g.data; a.pagamentoId = g.id;
}
// Versão 101: crédito de quem paga adiantado (ex.: o mês inteiro no dia 5).
function creditoDe(pid) { return pagamentos.filter(g => g.pid === pid).reduce((t, g) => t + Math.max(0, saldoDe(g)), 0); }
function sessoesFuturasDoMes(c) {
  const hoje = hojeISO(), fim = somarDias(somarMeses(hoje.slice(0, 7), 1) + '-01', -1);
  try { return ocorrenciasNoPeriodo(c, hoje, fim).filter(o => !o.cancelada && !atendimentos.some(a => a.pid === c.id && a.data === o.data)); } catch { return []; }
}
async function abaterDoCredito(c) {
  const pend = atendimentosDe(c.id).filter(emAberto).sort((x, y) => x.data.localeCompare(y.data));
  let n = 0;
  for (const a of pend) { usarCredito(a); if (a.pagamento === 'pago') { a.atualizadoEm = agoraISO(); salvarAt(a); n++; } }
  await salvarAgora();
  indicarStatus(n ? `${n} ${n === 1 ? 'sessão abatida' : 'sessões abatidas'} do crédito` : 'O crédito não cobre a próxima sessão');
  render(history.state);
}
function cartaoAtendimentoSessao(p, s) {
  const a = atendimentos.find(x => x.sid === s.id);
  if (!a || !a.pagamento) return null;
  return el('button', { type: 'button', class: 'cartao atalho-largo', onclick: () => ir({ tela: 'adm', id: p.id, aba: 'pagamentos' }) },
    el('span', { class: 'ic-bolha' }, icone('moeda')),
    el('span', { class: 'info' }, el('strong', { text: 'Pagamento' }),
      el('small', { class: 'suave', text: `R$ ${reais(valorDe(a))}` })),
    el('span', { class: 'selo ' + a.pagamento, text: PAGAMENTO[a.pagamento] }), icone('seguinte'));
}

async function excluirAtendimento(a) {
  atendimentos = atendimentos.filter(x => x !== a);
  pendentes.delete(chaveAt(a));
  const l = { id: a.id, pid: a.pid, excluido: true, atualizadoEm: agoraISO() };
  lapides.set(chaveAt(a), l);
  await Cofre.salvar(chaveAt(a), l);
}

// ---------- Assinatura na área administrativa ----------
async function atualizarCopiaAssinatura() {
  if (modo !== 'dono') return;
  if (perfil.assinaturaNoAdm && assinatura) await Cofre.salvar('x:assinatura', { ...assinatura, atualizadoEm: agoraISO() });
  else await Cofre.apagar('x:assinatura');
}

// ---------- Agenda do dia (tela inicial) ----------
function marcarPresenca(c, data, hora, presenca) {
  let a = atendimentos.find(x => x.pid === c.id && x.data === data);
  if (!a) {
    const agora = agoraISO();
    a = { id: crypto.randomUUID(), pid: c.id, data, hora, presenca: null, pagamento: null, valor: valorPadrao(c, data), criadoEm: agora, atualizadoEm: agora };
    atendimentos.push(a);
  }
  a.presenca = presenca;
  if (!a.pagamento) a.pagamento = pagamentoInicial(presenca, a);
  ajustarPagamentoAoStatus(a);
  salvarAt(a);
  render(history.state);
}
function cartaoAgenda() {
  if (!cadastros.some(c => !c.arquivado && temAgenda(c))) return null;
  const hoje = hojeISO(), amanha = somarDias(hoje, 1);
  const linha = ({ c, hora }, dia) => {
    const a = atendimentos.find(x => x.pid === c.id && x.data === dia);
    let acoes;
    if (dia !== hoje) {
      // versão 74: dois lembretes na véspera — da sessão e do pagamento (com valor e chave Pix)
      const abrirModelo = nomeModelo => { rascunhoMsg[c.id] = { modelo: Math.max(0, MODELOS_MSG.findIndex(m => m.nome === nomeModelo)), data: dia, hora, texto: null }; ir({ tela: 'adm', id: c.id, aba: 'mensagem' }); };
      acoes = el('span', { class: 'chips' },
        el('button', { type: 'button', class: 'chip acao', text: 'Lembrete da sessão', onclick: () => abrirModelo('Lembrete') }),
        el('button', { type: 'button', class: 'chip acao', text: 'Lembrete de pagamento', onclick: () => abrirModelo('Lembrete de pagamento') }));
    } else {
      // Versão 29: presença direto na linha de hoje (veio, faltou, desmarcou com a regra das 24h, remarcou).
      const o = ocorrenciasNoPeriodo(c, dia, dia).find(x => (x.hora || '') === (hora || '')) || { c, data: dia, hora: hora || '' };
      const pres = atDaOcorrencia(c, dia, hora)?.presenca;
      const chipPres = el('button', { type: 'button', class: 'chip acao' + (pres ? '' : ' marcado'), text: pres ? CHIP_PRESENCA[pres] : 'Presença', 'aria-label': `Presença de ${c.nome}`, onclick: () => acoesListaPaciente(o) });
      if (modo === 'dono') {
        const feita = sessoesDe(c.id).find(s => s.data === hoje);
        const chipSessao = feita ? el('button', { type: 'button', class: 'chip acao', text: 'Anotação feita', onclick: () => ir({ tela: 'sessao', pid: c.id, sid: feita.id }) })
          : el('button', { type: 'button', class: 'chip acao', text: 'Anotar sessão', onclick: () => ir({ tela: 'ficha', id: c.id, aba: 'sessoes' }) }); // versões 71/73: abre a página do paciente, em Sessões e anotações
        acoes = el('span', { class: 'chips' }, chipPres, chipPagamentoSessao(c, atDaOcorrencia(c, dia, hora)), chipSessao);
      } else acoes = el('span', { class: 'chips' }, chipPres, chipPagamentoSessao(c, atDaOcorrencia(c, dia, hora)));
    }
    return el('div', { class: 'agenda-linha' },
      el('span', { class: 'agenda-hora', text: horaCurta(hora) || '—' }),
      el('button', { type: 'button', class: 'agenda-nome', onclick: () => ir(modo === 'dono' ? { tela: 'ficha', id: c.id, aba: 'retomar' } : { tela: 'adm', id: c.id, aba: 'atendimentos' }) }, avatar(c), el('span', { text: c.nome })),
      acoes,
      // versão 94: lixeira para tirar da agenda quem foi marcado por engano
      botaoIcone(`Tirar ${c.nome} da agenda deste dia`, 'lixeira', () => tirarDaAgenda(c, dia, hora)));
  };
  const hj = agendaDoDia(hoje, true), am = agendaDoDia(amanha);
  const titulo = d => `${paraData(d).toLocaleDateString('pt-BR', { weekday: 'long' })}, ${dataCurta(d).slice(0, 5)}`;
  return el('section', { class: 'cartao agenda' },
    el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('calendario')), el('span', { text: 'Hoje, ' + titulo(hoje) })),
    diaSemAtendimento(hoje) && el('p', { class: 'faixa', text: `Hoje: ${diaSemAtendimento(hoje).nome}. Sem atendimentos.` }),
    hj.length ? hj.map(i => linha(i, hoje)) : !diaSemAtendimento(hoje) && el('p', { class: 'suave pequeno', text: 'Nenhum atendimento hoje.' }),
    am.length > 0 && el('details', { class: 'agenda-amanha' },
      el('summary', { text: `Amanhã: ${am.length} ${am.length === 1 ? 'atendimento' : 'atendimentos'}` }),
      am.map(i => linha(i, amanha))),
    el('div', { class: 'botoes-linha' },
      el('button', { type: 'button', class: 'link', text: 'Ver a agenda da semana', onclick: () => ir({ tela: 'agenda' }) }),
      el('button', { type: 'button', class: 'link', text: 'Confirmações da semana', onclick: () => ir({ tela: 'confirmacoes' }) })));
}

// Versão 94: tirar da agenda do dia (marcado por engano). Some só este dia; o horário fixo continua nas outras semanas,
// a não ser que se escolha tirar o horário de vez. Presença e cobrança deste dia são apagadas; anotações clínicas não são tocadas.
async function tirarDaAgenda(c, dia, hora) {
  const o = ocorrenciasNoPeriodo(c, dia, dia).find(x => (x.hora || '') === (hora || '')) || { c, data: dia, hora: hora || '' };
  const h = o.hi !== undefined ? horariosDe(c)[o.hi] : null;
  const a = atDaOcorrencia(c, dia, hora);
  if (a?.pagamento === 'pago') return aviso('Já tem pagamento', `A sessão de ${dataCurta(dia).slice(0, 5)} de ${primeiroNome(c.nome)} já está paga. Para tirar da agenda, apague antes o pagamento em ${c.nome} → Pagamentos.`);
  const quando = `${dataComDia(dia)}${hora ? ', ' + horaCurta(hora) : ''}`;
  const botoes = [{ rotulo: 'Cancelar', valor: null }];
  if (h && !h.inicio) botoes.push({ rotulo: 'Tirar este horário de toda semana', valor: 'sempre', estilo: 'perigo' });
  botoes.push({ rotulo: 'Tirar só deste dia', valor: 'dia', estilo: 'primario' });
  const r = await janela(`Tirar ${c.nome} da agenda?`, [el('p', { text: quando }),
    el('p', { class: 'suave pequeno', text: (h && !h.inicio ? '"Só deste dia": o horário fixo continua nas próximas semanas. "De toda semana": o horário fixo sai a partir deste dia. ' : '')
      + (a?.presenca || a?.pagamento ? 'A presença e a cobrança deste dia também saem (não fica em "Quem deve"). ' : '') + 'Anotações de sessão não são apagadas.' })], botoes);
  if (!r) return;
  if (r === 'sempre') h.fim = dia;
  else if (o.avulsa) c.avulsos = (c.avulsos || []).filter(x => x.id !== o.avulsa);
  else if (!cancelado(c, dia, hora)) (c.excecoes ||= []).push({ data: dia, hora: hora || '' });
  if (a) await excluirAtendimento(a);
  c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora();
  indicarStatus(r === 'sempre' ? `Horário de ${primeiroNome(c.nome)} tirado da agenda` : `${primeiroNome(c.nome)} saiu da agenda de ${dataCurta(dia).slice(0, 5)}`);
  if (modo === 'dono' && typeof atualizarAgendaGoogle === 'function') atualizarAgendaGoogle({ silencioso: true });
  render(history.state);
}

// ---------- Aniversários ----------
function fazAniversario(c, ymd) {
  if (!c.nascimento || c.arquivado) return false;
  const md = c.nascimento.slice(5), [a, m, d] = ymd.split('-').map(Number);
  const bissexto = (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;
  return md === ymd.slice(5) || (md === '02-29' && !bissexto && m === 2 && d === 28);
}
function aniversariantes(ymd) { return cadastros.filter(c => fazAniversario(c, ymd)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')); }
function mandarParabens(c) {
  const modelos = [...MODELOS_MSG, ...(perfil.modelos || [])];
  const i = Math.max(0, modelos.findIndex(m => m.nome === 'Aniversário'));
  rascunhoMsg[c.id] = { modelo: i, data: '', hora: '', texto: null };
  ir({ tela: 'adm', id: c.id, aba: 'mensagem' });
}
function cartaoAniversarios() {
  const hoje = hojeISO();
  const hj = aniversariantes(hoje);
  const proximos = [];
  for (let n = 1; n <= 7; n++) { const d = somarDias(hoje, n); for (const c of aniversariantes(d)) proximos.push({ c, d }); }
  if (!hj.length && !proximos.length) return null;
  const anos = c => { const i = idade(c.nascimento); return i != null ? ` (${i} anos)` : ''; };
  return el('section', { class: 'cartao agenda aniversarios' },
    el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('bolo')),
      el('span', { text: hj.length ? (hj.length === 1 ? 'Aniversário hoje' : 'Aniversários hoje') : 'Aniversários da semana' })),
    hj.map(c => el('div', { class: 'agenda-linha' },
      el('button', { type: 'button', class: 'agenda-nome', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'cadastro' }) }, avatar(c), el('span', { text: c.nome + anos(c) })),
      el('button', { type: 'button', class: 'chip acao marcado', text: 'Parabéns', onclick: () => mandarParabens(c) }))),
    proximos.length > 0 && (hj.length
      ? el('details', { class: 'agenda-amanha' }, el('summary', { text: `Nos próximos 7 dias: ${proximos.length}` }), proximos.map(linhaProximo))
      : proximos.map(linhaProximo)));
  function linhaProximo({ c, d }) {
    return el('div', { class: 'agenda-linha' },
      el('span', { class: 'agenda-hora', text: dataCurta(d).slice(0, 5) }),
      el('button', { type: 'button', class: 'agenda-nome', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'cadastro' }) }, avatar(c), el('span', { text: c.nome })),
      el('span', { class: 'suave pequeno', text: diaSemana(d) }));
  }
}

function cartaoEntrada() {
  if (!entradaIds.length) return null;
  const n = entradaIds.length;
  return el('div', { class: 'aviso-backup aviso-entrada' },
    el('span', { class: 'ic-bolha' }, icone('clipe')),
    el('div', {},
      el('strong', { text: n === 1 ? '1 comprovante recebido' : `${n} comprovantes recebidos` }),
      el('small', { text: 'Escolha o paciente para registrar o pagamento.' })),
    el('button', { type: 'button', class: 'primario compacto', text: 'Abrir', onclick: () => ir({ tela: 'pagar', eid: entradaIds[0] }) }));
}
async function abrirEntradaSePendente() {
  const q = new URLSearchParams(location.search);
  if (!q.has('recebido')) return false;
  const erro = q.get('recebido') === 'erro';
  history.replaceState(history.state, '', location.pathname);
  if (erro) { setTimeout(() => aviso('Comprovante não recebido', 'O arquivo não pôde ser guardado. Abra o app uma vez com a senha e tente compartilhar de novo.'), 300); return false; }
  if (!entradaIds.length) return false;
  ir({ tela: 'pagar', eid: entradaIds[0] });
  return true;
}

// versão 112: a mesma regra de "Atendendo agora" do aparelho do Rodrigo (horário fixo, sessão marcada ou atendido nos últimos 45 dias)
const emAtendimentoAgora = c => !c.arquivado && !c.excluido && (typeof atendendoAgora === 'function' ? atendendoAgora({ id: c.id, arquivado: c.arquivado }) : true);
// ---------- Tela inicial do administrativo ----------
// Versão 48: a tela inicial mostra só o resumo; a lista completa fica em "Todos os pacientes".
function telaInicioAdm(todos = false) {
  if (!todos) verArquivadosAdm = false;
  const busca = el('input', { type: 'search', placeholder: 'Procurar pelo nome', 'aria-label': 'Procurar paciente pelo nome' });
  const lista = el('div', { class: 'cartoes' });
  const ym = hojeISO().slice(0, 7);
  const desenhar = () => {
    const q = semAcento(busca.value.trim());
    let itens = cadastros.filter(c => !!c.arquivado === verArquivadosAdm && (!q || semAcento(c.nome).includes(q))
      && (verArquivadosAdm || !todos || filtroAdm === 'todos' || q || emAtendimentoAgora(c)))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    if (!todos && cadastros.length) {
      if (!q) { lista.replaceChildren(); return; }   // na tela inicial, os nomes só aparecem quando a pessoa digita
      itens = itens.slice(0, 8);
    }
    lista.replaceChildren(...itens.map(c => {
      const px = proximoHorario(c);
      const r = resumoMes(c, ym);
      return el('button', { type: 'button', class: 'cartao paciente', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'atendimentos' }) },
        avatar(c),
        el('span', { class: 'info' },
          el('span', { class: 'nome', text: c.nome }),
          el('span', { class: 'meta' }, icone('calendario'), el('span', { text: px ? `Próximo: ${diaSemana(px.data)} ${dataCurta(px.data).slice(0, 5)}, ${horaCurta(px.hora)}` : 'Sem horário fixo' }))),
        r.status && el('span', { class: 'selo ' + r.status, text: SITUACAO_MES[r.status] }),
        icone('seguinte'));
    }));
    if (!itens.length) lista.append(el('div', { class: 'vazio' }, el('p', { text: q ? 'Nenhum nome encontrado.' : verArquivadosAdm ? 'Nenhum paciente arquivado.' : 'Nenhum paciente ainda.' }),
      !q && !verArquivadosAdm && modo === 'adm' && !cadastros.length && el('button', { type: 'button', class: 'secundario', text: 'Receber dados do aparelho do Rodrigo', onclick: importarAdm })));
  };
  busca.addEventListener('input', desenhar);
  const tot = totaisMes(ym);
  const nAtend = cadastros.filter(emAtendimentoAgora).length, nCad = cadastros.filter(c => !c.arquivado).length;
  mostrar(
    todos ? cabecalho(verArquivadosAdm ? 'Arquivados' : 'Todos os pacientes', { voltar: true, sub: `${nAtend} em atendimento · ${nCad} cadastrados` }) : cabecalho(modo === 'adm' ? 'Consultório' : 'Administrativo', {
      grande: modo === 'adm', voltar: modo === 'dono', sub: modo === 'adm' ? 'Área administrativa' : null,
      acoes: [botaoSincronizar(), botaoConfirmacoes(), botaoAgenda(), botaoIcone('Pagamentos do mês', 'moeda', () => ir({ tela: 'mes' })),
        botaoIcone('Bloquear agora', 'cadeado', trancar), botaoIcone('Configurações', 'ajustes', () => ir({ tela: 'config' }))]
    }),
    el('div', { class: 'conteudo' },
      !todos && caixasNotasAvisos(),
      !todos && cartaoEntrada(),
      !todos && cartaoAniversarios(),
      !todos && cartaoVencidos(),
      !todos && cartaoSemNota(),
      !todos && cartaoAgenda(),
      !todos && cartaoPagamentosInicio(ym, tot),
      todos && !verArquivadosAdm && segmentoEscolha({ atendendo: `Atendendo agora (${nAtend})`, todos: `Todos (${nCad})` }, filtroAdm, k => { filtroAdm = k; telaInicioAdm(true); }),
      el('label', { class: 'campo-busca' }, icone('busca'), busca),
      lista,
      !todos && cadastros.length > 0 && el('button', { type: 'button', class: 'cartao paciente todos-pacientes', onclick: () => ir({ tela: 'admPacientes' }) },
        el('span', { class: 'ic-bolha' }, icone('pessoa')),
        el('span', { class: 'info' }, el('span', { class: 'nome', text: 'Todos os pacientes' }), el('span', { class: 'meta' }, el('span', { text: `${nAtend} em atendimento agora · ${nCad} cadastrados` }))),
        icone('seguinte')),
      el('div', { class: 'atalhos' },
        el('button', { type: 'button', class: 'atalho', onclick: () => { if (!todos) { verArquivadosAdm = true; ir({ tela: 'admPacientes' }); return; } verArquivadosAdm = !verArquivadosAdm; telaInicioAdm(true); } },
          el('span', { class: 'ic-bolha' }, icone(verArquivadosAdm ? 'pessoa' : 'caixa')), el('span', { text: verArquivadosAdm ? 'Pacientes ativos' : 'Arquivados' })),
        !todos && el('button', { type: 'button', class: 'atalho', onclick: () => ir({ tela: 'drive' }) },
          el('span', { class: 'ic-bolha' }, icone('retomar')), el('span', { text: 'Google Drive' })),
        !todos && el('button', { type: 'button', class: 'atalho', onclick: () => abrirExterno(/^https:\/\//.test(perfil.nfUrl || '') ? perfil.nfUrl : 'https://www.nfse.gov.br/EmissorNacional/Login') },
          el('span', { class: 'ic-bolha' }, icone('moeda')), el('span', { text: 'Site da nota fiscal' })),
        !todos && modo === 'adm' && aparelhoComClinica && el('button', { type: 'button', class: 'atalho', onclick: entrarNaClinica },
          el('span', { class: 'ic-bolha' }, icone('cadeado')), el('span', { text: 'Área clínica' })))),
    !verArquivadosAdm && el('button', { type: 'button', class: 'fab', 'aria-label': 'Novo paciente', title: 'Novo paciente', onclick: novoPacienteAdm }, icone('mais'))
  );
  desenhar();
}

async function novoPacienteAdm() {
  const nome = await dialogo({ titulo: 'Novo paciente', campos: [{ rotulo: 'Nome' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Cadastrar', valor: true, estilo: 'primario' }] });
  if (!nome || !nome.trim()) return;
  const c = await criarCadastro({ nome: nome.trim(), valor: '' });
  if (modo === 'dono') { await sincronizarCadastros(); await salvarAgora(); }
  ir({ tela: 'adm', id: c.id, aba: 'cadastro' });
}

async function entrarNaClinica() {
  if (!(await Cofre.temClinica())) return aviso('Área clínica', 'Este aparelho não tem área clínica. As fichas e sessões ficam só no aparelho do Rodrigo.');
  const senha = await dialogo({
    titulo: 'Área clínica', texto: 'Fichas e sessões dos pacientes. Digite a senha mestra.',
    campos: [{ rotulo: 'Senha mestra', tipo: 'password', autocomplete: 'current-password' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Entrar', valor: true, estilo: 'primario' }]
  });
  if (!senha) return;
  await salvarAgora();
  try { await Cofre.abrirClinicaComSenha(senha); }
  catch { return aviso('Não foi possível entrar', 'Senha mestra incorreta.'); }
  await entrar();
}

// ---------- Paciente, na área administrativa ----------
function telaAdm(id, aba) {
  const c = cadastroDe(id);
  if (!c) { render({ tela: 'lista' }); return; }
  const chips = [];
  const hs = horariosDe(c).filter(h => h.hora);
  if (hs.length) chips.push(hs.map(h => `${DIAS[h.dia].slice(0, 3)} ${horaCurta(h.hora)}`).join(', '));
  // versão 133: quem tem mensalidade fixa mostra o valor do mês, não o da sessão
  if (temMensalidadeFixa(c)) chips.push(`R$ ${reais(valorNum(c.valorMensal))} por mês`);
  else if (valorPadrao(c)) chips.push('R$ ' + reais(valorNum(valorPadrao(c))) + ' por sessão');
  { const sit = situacaoPaciente(c); if (sit) chips.push(sit.texto); }
  const abas = [['atendimentos', 'Agenda', 'calendario'], ['pagamentos', 'Pagamentos', 'moeda'], ['mensagem', 'Mensagem', 'mensagem'],
    ['documentos', 'Documentos', 'assinar'], ['cadastro', 'Cadastro', 'pessoa']];
  const corpo = aba === 'pagamentos' ? abaPagamentosAdm(c)
    : aba === 'mensagem' ? abaMensagem(c)
      : aba === 'documentos' ? abaDocumentosAdm(c)
        : aba === 'cadastro' ? abaCadastro(c)
          : abaAtendimentos(c);
  mostrar(
    cabecalho(c.nome, { voltar: true, status: true, acoes: [modo === 'dono' && botaoIcone('Ficha clínica', 'pessoa', () => ir({ tela: 'ficha', id: c.id, aba: 'retomar' }))] }),
    el('div', { class: 'conteudo' },
      c.arquivado && el('p', { class: 'faixa', text: 'Paciente arquivado.' }),
      el('section', { class: 'hero' }, avatar(c, true),
        el('div', { class: 'hero-texto' },
          el('h2', { id: 'nome-hero', text: c.nome }),
          el('div', { class: 'chips' }, chips.map(t => el('span', { class: 'chip', text: t })),
            el('button', { type: 'button', class: 'chip acao' + (pedeRecibo(c) ? ' marcado' : ''), text: pedeRecibo(c) ? `🧾 Pede ${c.nf ? 'nota fiscal' : 'recibo'} ✏️` : '🧾 Não pede recibo ✏️', onclick: () => escolherTipoRecibo(c) })))),
      el('nav', { class: 'abas cinco', role: 'tablist' }, abas.map(([k, rotulo, ic]) => el('button', {
        type: 'button', role: 'tab', 'aria-selected': String(k === aba), class: 'aba' + (k === aba ? ' ativa' : ''),
        onclick: () => ir({ tela: 'adm', id, aba: k }, false)
      }, icone(ic), el('span', { text: rotulo })))),
      corpo),
    aba === 'pagamentos' && el('button', { type: 'button', class: 'fab estendido', onclick: () => { pagamentoRasc = null; ir({ tela: 'pagar', pid: c.id }); } }, icone('mais'), el('span', { text: 'Registrar pagamento' }))
  );
  app.querySelectorAll('textarea').forEach(crescer);
}

function cartaoHorarios(c) {
  const salvar = () => salvarCadastro(c);
  const caixa = el('div', { class: 'horarios' });
  const desenhar = () => {
    const hs = c.horarios || (c.horarios = []);
    caixa.replaceChildren(
      ...hs.map((h, i) => {
        if (h.hora === undefined) return null;
        if (h.inicio) { // série criada pela agenda
          const r = resumoSerie(c, h, i);
          return el('div', { class: 'pag-linha' },
            el('span', { class: 'pag-info' }, el('strong', { text: h.fim ? 'Série encerrada' : 'Série' }), el('span', { class: 'suave', text: r.texto })),
            !h.fim && el('button', { type: 'button', class: 'secundario compacto', text: 'Renovar', onclick: () => renovarSerie(c, h) }),
            botaoIcone('Remover série', 'lixeira', async () => {
              const ok = await dialogo({ titulo: 'Remover esta série?', texto: 'Os agendamentos futuros desta série somem da agenda. Atendimentos já registrados continuam.', botoes: [{ rotulo: 'Voltar', valor: null }, { rotulo: 'Remover', valor: true, estilo: 'perigo' }] });
              if (ok) { hs.splice(i, 1); salvar(); desenhar(); }
            }));
        }
        if (h.fim && h.fim <= hojeISO()) return el('div', { class: 'pag-linha' },
          el('span', { class: 'pag-info' }, el('strong', { text: `${DIAS[h.dia]}, ${horaCurta(h.hora || '')}` }), el('span', { class: 'suave', text: `Horário encerrado em ${dataCurta(h.fim)}` })));
        return el('div', { class: 'horario-linha' },
          (() => {
            const sel = el('select', { 'aria-label': 'Dia da semana' }, [1, 2, 3, 4, 5, 6, 0].map(d => el('option', { value: String(d), text: DIAS[d] })));
            sel.value = String(h.dia);
            sel.addEventListener('change', () => { h.dia = Number(sel.value); salvar(); });
            return sel;
          })(),
          el('input', { type: 'time', value: h.hora || '', 'aria-label': 'Horário', onchange: e => { h.hora = e.target.value; salvar(); } }),
          botaoIcone('Remover horário', 'lixeira', () => { hs.splice(i, 1); salvar(); desenhar(); }));
      }),
      ...(c.avulsos || []).filter(a => a.data >= hojeISO()).sort((x, y) => x.data.localeCompare(y.data)).map(a => el('div', { class: 'pag-linha' },
        el('span', { class: 'pag-info' }, el('strong', { text: 'Sessão avulsa' }), el('span', { class: 'suave', text: `${dataComDia(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}` })))),
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'primario com-icone', onclick: () => { agendamentoRasc = null; ir({ tela: 'agendar', id: c.id }); } }, icone('calendario'), el('span', { text: 'Agendar sessões' })),
        el('button', { type: 'button', class: 'link com-icone', onclick: () => {
          hs.push({ dia: hs.length ? hs[hs.length - 1].dia : 1, hora: '' });
          salvar(); desenhar();
        } }, icone('mais'), el('span', { text: 'Horário fixo sem data final' }))));
  };
  desenhar();
  const explicacao = el('p', { class: 'suave pequeno', text: FREQ_DICA[freqDe(c)] });
  const freq = el('select', { 'aria-label': 'Frequência' }, Object.entries(FREQUENCIAS).map(([k, v]) => el('option', { value: k, text: v })));
  freq.value = freqDe(c);
  freq.addEventListener('change', () => { c.frequencia = freq.value; salvar(); explicacao.textContent = FREQ_DICA[freq.value]; });
  return cartao('Horários e sessões agendadas', 'relogio',
    c.encerradoEm && el('p', { class: 'faixa', text: `Atendimento encerrado em ${dataCurta(c.encerradoEm)}. O paciente não aparece mais na agenda nem em "Atendendo agora"; o que ele deve continua em "Quem deve".` }),
    el('label', { class: 'campo' }, el('span', { text: 'Frequência' }), freq), explicacao, caixa,
    c.encerradoEm
      ? el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => retomarAtendimento(c) }, icone('retomar'), el('span', { text: 'Retomar atendimento' }))
      : el('button', { type: 'button', class: 'secundario perigo-texto com-icone centralizado', onclick: () => encerrarAtendimento(c) }, icone('lixeira'), el('span', { text: 'Encerrar atendimento (parou de vir)' })));
}

function abaAtendimentos(c) {
  const todos = [...atendimentosDe(c.id)].filter(a => !a.divida).reverse();   // versão 78: dívidas anteriores aparecem só em Pagamentos
  const lista = verTodosAtend ? todos : todos.slice(0, 15);
  return el('div', { class: 'pilha' },
    cartaoHorarios(c),
    el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => dialogoAtendimento(c, null) }, icone('mais'), el('span', { text: 'Registrar atendimento' })),
    el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => ir({ tela: 'presencas', pid: c.id, ym: hojeISO().slice(0, 7) }) }, icone('calendario'), el('span', { text: 'Histórico de presença' })),
    todos.length ? cartao('Atendimentos', 'calendario',
      lista.map(a => el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => dialogoAtendimento(c, a) },
        el('span', { class: 'pag-info' },
          el('strong', { text: `${dataCurta(a.data)}, ${diaSemana(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}` }),
          el('span', { class: 'suave', text: (a.presenca ? PRESENCA[a.presenca] : 'Agendado') + (a.pagamento ? ` · R$ ${reais(valorDe(a))}` : '') })),
        a.pagamento && el('span', { class: 'selo ' + a.pagamento, text: PAGAMENTO[a.pagamento] }))),
      todos.length > 15 && el('button', { type: 'button', class: 'link', text: verTodosAtend ? 'Mostrar só os recentes' : `Ver todos os ${todos.length}`, onclick: () => { verTodosAtend = !verTodosAtend; render(history.state); } }))
      : el('div', { class: 'cartao vazio-cartao' }, el('span', { class: 'ic-bolha grande' }, icone('calendario')),
        el('p', { text: 'Nenhum atendimento ainda. Marque "Veio" ou "Faltou" na agenda do dia, ou registre aqui.' })));
}

// Janela com conteúdo livre.
function janela(titulo, conteudo, botoes) {
  return new Promise(resolve => {
    const d = el('dialog', { class: 'dialogo largo-dialogo' });
    const fim = v => { d.close(); d.remove(); resolve(v); };
    d.addEventListener('cancel', e => { e.preventDefault(); fim(null); });
    d.append(el('h2', { text: titulo }), ...[conteudo].flat().filter(n => n != null && n !== false),
      el('div', { class: 'botoes' }, ...botoes.map(b => el('button', { type: 'button', class: b.estilo || 'secundario', text: b.rotulo, onclick: () => fim(b.valor) }))));
    document.body.append(d);
    d.showModal();
  });
}
function segmentoEscolha(opcoes, atual, aoMudar, extra = '') {
  const caixa = el('div', { class: 'segmento ' + extra, role: 'radiogroup' });
  const desenhar = v => caixa.replaceChildren(...Object.entries(opcoes).map(([k, rot]) => el('button', {
    type: 'button', role: 'radio', 'aria-checked': String(v === k), class: v === k ? 'ativo ' + k : '', text: rot,
    onclick: () => { aoMudar(k); desenhar(k); }
  })));
  desenhar(atual);
  return caixa;
}

async function dialogoAtendimento(c, a) {
  const novo = !a;
  const r = a ? { ...a } : { data: hojeISO(), hora: horaFixa(c, hojeISO()), presenca: 'realizada', pagamento: 'areceber', valor: valorPadrao(c) };
  const data = el('input', { type: 'date', value: r.data, 'aria-label': 'Data' });
  const hora = el('input', { type: 'time', value: r.hora || '', 'aria-label': 'Horário' });
  const valor = el('input', { type: 'text', inputmode: 'decimal', value: r.valor ?? '', placeholder: valorPadrao(c) || '200,00', 'aria-label': 'Valor (R$)' });
  const pago = r.pagamento === 'pago';
  let pagManual = false;
  const segPag = pago ? null : segmentoEscolha({ areceber: 'A receber', naocobrar: 'Não cobrar' }, r.pagamento || 'naocobrar', k => { r.pagamento = k; pagManual = true; }, 'dois');
  const conteudo = [
    el('div', { class: 'grade duas' }, el('label', { class: 'campo' }, el('span', { text: 'Data' }), data), el('label', { class: 'campo' }, el('span', { text: 'Horário' }), hora)),
    el('p', { class: 'rotulo-campo', text: 'Presença' }),
    segmentoEscolha(PRESENCA, r.presenca, k => { r.presenca = k; if (!pago && !pagManual && segPag) { r.pagamento = pagamentoInicial(k); segPag.replaceWith(segPag2()); } }),
    el('p', { class: 'rotulo-campo', text: 'Pagamento' }),
    pago ? el('p', { class: 'faixa', text: `Pago em ${dataCurta(r.pagoEm || r.data)}. Para desfazer, exclua o pagamento na aba Pagamentos.` }) : segPag,
    el('label', { class: 'campo espaco-cima' }, el('span', { text: 'Valor (R$)' }), valor),
    a?.sid && el('p', { class: 'suave pequeno', text: 'Ligado a uma sessão registrada na área clínica.' })];
  let segAtual = segPag;
  function segPag2() { segAtual = segmentoEscolha({ areceber: 'A receber', naocobrar: 'Não cobrar' }, r.pagamento || 'naocobrar', k => { r.pagamento = k; pagManual = true; }, 'dois'); return segAtual; }
  const acao = await janela(novo ? 'Registrar atendimento' : 'Atendimento', conteudo, [
    !novo && !pago && !a.sid && { rotulo: 'Excluir', valor: 'excluir', estilo: 'secundario perigo-texto' },
    { rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: 'salvar', estilo: 'primario' }].filter(Boolean));
  if (acao === 'excluir') {
    const ok = await dialogo({ titulo: 'Excluir este atendimento?', botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Excluir', valor: true, estilo: 'perigo' }] });
    if (ok) { await excluirAtendimento(a); render(history.state); }
    return;
  }
  if (acao !== 'salvar' || !data.value) return;
  const alvo = a || { id: crypto.randomUUID(), pid: c.id, criadoEm: agoraISO() };
  alvo.data = data.value; alvo.hora = hora.value; alvo.presenca = r.presenca; alvo.valor = valor.value;
  if (!pago) { alvo.pagamento = r.pagamento === 'areceber' ? 'areceber' : alvo.pagamento === 'mensalidade' ? 'mensalidade' : 'naocobrar'; alvo.pagamentoManual = pagManual || alvo.pagamentoManual; }
  if (novo) { atendimentos.push(alvo); if (alvo.pagamento === 'areceber') usarCredito(alvo); }
  salvarAt(alvo);
  render(history.state);
}

// ---------- Pagamentos ----------
const SITUACAO_MES = { pago: 'Pago', parcial: 'Parcial', areceber: 'A receber' };
function resumoMes(c, ym) {
  const ats = atendimentosDe(c.id).filter(a => a.data.slice(0, 7) === ym && dentroDoFinanceiro(a) && (a.pagamento === 'areceber' || a.pagamento === 'pago'));
  const pendentesMes = ats.filter(emAberto);
  const gs = pagamentos.filter(g => g.pid === c.id && g.data.slice(0, 7) === ym);
  const pago = gs.reduce((t, g) => t + valorNum(g.valor), 0);
  const aReceber = pendentesMes.reduce((t, a) => t + valorDe(a), 0);
  const anteriores = atendimentosDe(c.id).filter(a => emAberto(a) && a.data.slice(0, 7) < ym).reduce((t, a) => t + valorDe(a), 0);
  const status = !ats.length && !pago ? null : !pendentesMes.length ? 'pago' : pago > 0 || ats.some(a => a.pagamento === 'pago') ? 'parcial' : 'areceber';
  const nfPendente = !!c.nf && gs.some(g => !g.nf?.emitida);
  return { ats, pendentesMes, gs, pago, aReceber, anteriores, status, nfPendente };
}
function totaisMes(ym) {
  const t = { recebido: 0, aReceber: 0, anteriores: 0 };
  for (const c of cadastros) {
    const r = resumoMes(c, ym);
    t.recebido += r.pago; t.aReceber += r.aReceber; t.anteriores += r.anteriores;
  }
  return t;
}

let filtroMes = 'todos';
let abaMes = 'mes';
const ABAS_MES = { mes: 'Mês', ano: 'Ano' };   // versão 89: só tempo nas abas; "Quem deve" é uma tela própria
const pedeRecibo = c => !c.arquivado && !!(c.recibo || c.nf);
function telaMes(ym) {
  if ({ resumo: 1, fechamento: 1, lista: 1 }[abaMes]) abaMes = 'mes';
  if (abaMes === 'mensais') abaMes = 'ano';
  if (abaMes === 'mes' || abaMes === 'devendo' || abaMes === 'ano') return telaPagamentos(ym);
  if (abaMes !== 'resumo') return telaMesAba(ym);
  const linhas = [];
  let recebido = 0, aReceber = 0, anteriores = 0, qtdPagos = 0;
  for (const c of [...cadastros].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))) {
    const r = resumoMes(c, ym);
    recebido += r.pago; aReceber += r.aReceber; anteriores += r.anteriores;
    if (!r.status) continue;
    if (r.status === 'pago') qtdPagos++;
    if (filtroMes === 'pagos' && r.status !== 'pago') continue;
    if (filtroMes === 'areceber' && r.status === 'pago') continue;
    if (filtroMes === 'nota' && !r.nfPendente) continue;
    linhas.push(el('button', { type: 'button', class: 'cartao paciente', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }) },
      avatar(c),
      el('span', { class: 'info' },
        el('span', { class: 'nome', text: c.nome }),
        el('span', { class: 'meta' },
          el('span', { class: 'selo ' + r.status, text: SITUACAO_MES[r.status] }),
          r.aReceber > 0 && el('span', { text: `falta R$ ${reais(r.aReceber)}` }),
          r.nfPendente && el('span', { class: 'selo nota', text: 'Nota pendente' }))),
      el('strong', { class: 'valor-lista', text: r.pago ? 'R$ ' + reais(r.pago) : '—' })));
  }
  const filtro = (k, rot) => el('button', { type: 'button', class: 'chip acao' + (filtroMes === k ? ' marcado' : ''), text: rot, onclick: () => { filtroMes = k; telaMes(ym); } });
  mostrar(
    cabecalho('Pagamentos', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      segmentoAbasMes(ym),
      el('div', { class: 'navega' },
        el('button', { type: 'button', class: 'secundario compacto com-icone', onclick: () => ir({ tela: 'mes', ym: somarMeses(ym, -1) }, false) }, icone('voltar'), el('span', { text: 'Anterior' })),
        el('strong', { text: nomeMes(ym) }),
        el('button', { type: 'button', class: 'secundario compacto com-icone', disabled: ym >= hojeISO().slice(0, 7), onclick: () => ir({ tela: 'mes', ym: somarMeses(ym, 1) }, false) }, el('span', { text: 'Seguinte' }), icone('seguinte'))),
      el('div', { class: 'cartao destaque total-clinica' },
        el('small', { text: 'Total recebido pela clínica' }),
        el('strong', { text: 'R$ ' + reais(recebido) }),
        el('span', { text: `${qtdPagos} ${qtdPagos === 1 ? 'paciente em dia' : 'pacientes em dia'} neste mês` })),
      el('div', { class: 'resumo-fin' },
        el('div', { class: 'cartao numero' }, el('small', { text: 'A receber neste mês' }), el('strong', { text: 'R$ ' + reais(aReceber) })),
        el('div', { class: 'cartao numero' }, el('small', { text: 'De meses anteriores' }), el('strong', { text: 'R$ ' + reais(anteriores) }))),
      el('div', { class: 'chips' }, filtro('todos', 'Todos'), filtro('pagos', 'Pagos'), filtro('areceber', 'A receber'), filtro('nota', 'Nota pendente')),
      linhas.length ? linhas : el('div', { class: 'cartao vazio-cartao' }, el('span', { class: 'ic-bolha grande' }, icone('moeda')), el('p', { text: 'Nenhum paciente nesta lista.' }))),
    el('button', { type: 'button', class: 'fab estendido', onclick: () => { pagamentoRasc = null; ir({ tela: 'pagar' }); } }, icone('mais'), el('span', { text: 'Registrar pagamento' })));
}

function abaPagamentosAdm(c) {
  const hoje = hojeISO(), ym = hoje.slice(0, 7);
  const pend = atendimentosDe(c.id).filter(emAberto).reverse();
  const totalPend = pend.reduce((t, a) => t + valorDe(a), 0);
  const r = resumoMes(c, ym);
  const gs = pagamentosDe(c.id);
  // versão 121: a mesma conta da tela Pagamentos, mês a mês (pelo "referente a" de cada pagamento)
  const mesesConta = [...new Set([ym, ...gs.map(refDe)])].filter(m => m >= INICIO_FINANCEIRO.slice(0, 7) || gs.some(g => refDe(g) === m)).sort().reverse().slice(0, 3);
  const contaMes = m => {
    const x = typeof contaPagamentoMes === 'function' ? contaPagamentoMes(c, m) : null;
    const pagoRef = gs.filter(g => refDe(g) === m).reduce((t, g) => t + valorNum(g.valor), 0);
    const previsto = x ? x.previsto : 0, pago = x ? Math.max(x.pago, pagoRef) : pagoRef, falta = Math.max(0, previsto - pago);
    const base = temMensalidadeFixa(c) ? `mensalidade fixa R$ ${reais(previsto)}` : `sessões feitas R$ ${reais(previsto)}`;
    return el('div', { class: 'linha-grupo' }, el('span', { class: 'pag-info' }, el('strong', { text: nomeMes(m) }),
      el('span', { class: 'suave pequeno', text: `${base} · pago R$ ${reais(pago)}${previsto ? (falta > 0.005 ? ` · falta R$ ${reais(falta)}` : ' · ✅ quitado') : ''}` })));
  };
  return el('div', { class: 'pilha' },
    cartao('Conta do mês', 'moeda', ...mesesConta.map(contaMes)),
    el('div', { class: 'resumo-fin' },
      el('div', { class: 'cartao numero' }, el('small', { text: 'Sessões feitas e não pagas' }), el('strong', { text: 'R$ ' + reais(totalPend) }), el('span', { class: 'suave pequeno', text: `${pend.length} ${pend.length === 1 ? 'sessão' : 'sessões'}` })),
      el('div', { class: 'cartao numero' }, el('small', { text: 'Dinheiro que entrou este mês' }), el('strong', { text: 'R$ ' + reais(r.pago) }), el('span', { class: 'suave pequeno', text: `${r.gs.length} ${r.gs.length === 1 ? 'pagamento' : 'pagamentos'}` }))),
    (() => { const cr = creditoDe(c.id); if (cr < 0.005) return null; const v = valorPadrao(c) ? valorNum(valorPadrao(c)) : 0;
      return el('div', { class: 'cartao credito' }, el('strong', { text: `💰 Pago adiantado: R$ ${reais(cr)} de crédito` }),
        el('span', { class: 'suave pequeno', text: (v ? `Cobre mais ${Math.floor((cr + 0.005) / v)} ${Math.floor((cr + 0.005) / v) === 1 ? 'sessão' : 'sessões'}. ` : '') + 'Ao marcar a presença, a sessão já entra como paga, sem cobrar de novo.' }),
        pend.length > 0 && el('button', { type: 'button', class: 'primario compacto', text: 'Abater as sessões em aberto deste crédito', onclick: () => abaterDoCredito(c) })); })(),
    el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => escolherRecibo(c, { soPagas: true }) }, icone('assinar'), el('span', { text: 'Recibo ou nota fiscal' })),
    c.nf && r.nfPendente && el('p', { class: 'faixa', text: 'Há pagamento deste mês sem nota fiscal emitida. Toque no pagamento para emitir.' }),
    cartao('Consultas ainda não pagas', 'moeda',
      pend.length ? Object.entries(pend.reduce((m, a) => ((m[a.data.slice(0, 7)] ||= []).push(a), m), {})).sort((x, y) => y[0].localeCompare(x[0])).map(([mes, lista]) =>
        el('div', { class: 'pilha-pequena' },
          el('div', { class: 'mes-titulo' }, el('strong', { text: nomeMes(mes) }), el('span', { class: 'suave', text: `${lista.length} ${lista.length === 1 ? 'consulta' : 'consultas'} · R$ ${reais(lista.reduce((t, a) => t + valorDe(a), 0))}` })),
          ...lista.sort((x, y) => x.data.localeCompare(y.data)).map(a => el('div', { class: 'pag-linha' },
            el('span', { class: 'pag-info' }, el('strong', { text: a.divida ? rotuloDivida(a) : `${dataCurta(a.data)}, ${diaSemana(a.data)}` }),
              // versão 104: o valor da sessão em aberto se muda tocando nele
              el('span', { class: 'suave valor-editavel', role: 'button', tabindex: '0', onclick: () => mudarValorSessao(c, a), text: `R$ ${reais(valorDe(a))} ✏️${a.divida && a.obs ? ' · ' + a.obs : ''}${a.presenca === 'falta' ? ' (faltou: cobrada)' : a.presenca === 'tardia' ? ' (desmarcou em cima da hora: cobrada)' : ''}` })),
            botaoIcone('Corrigir ou excluir esta cobrança', 'lixeira', () => corrigirCobranca(c, a)),
            el('button', { type: 'button', class: 'chip acao marcado', text: 'Pagou', onclick: () => pagarSessao(c, a) })))))
        : el('p', { class: 'suave', text: 'Nada pendente. 🎉' })),
    el('div', { class: 'botoes-linha' },
      el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => lancarSessaoNaoPaga(c) }, icone('mais'), el('span', { text: 'Lançar sessão não paga' })),
      el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => lancarDividaAnterior(c) }, icone('mais'), el('span', { text: 'Dívida de meses anteriores' }))),
    cartao('Pagamentos recebidos', 'sessoes',
      gs.length > 0 && el('p', { class: 'suave pequeno', text: 'Pagamento lançado errado? Toque nele: dá para corrigir o valor, a data e o mês a que se refere, ou excluir.' }),
      gs.length ? gs.slice(0, 24).map(g => el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => dialogoPagamento(c, g) },
        el('span', { class: 'pag-info' }, el('strong', { text: `R$ ${reais(valorNum(g.valor))}` }),
          el('span', { class: 'suave', text: `pago em ${dataCurta(g.data)} · referente a ${nomeMesCurto(refDe(g))}${g.comprovanteId ? ' · com comprovante' : ''}` }),
          gs.some(o => o !== g && o.data === g.data && Math.abs(valorNum(o.valor) - valorNum(g.valor)) < 0.01) && el('span', { class: 'texto-alerta pequeno', text: '⚠️ Parece repetido (mesmo dia e valor)' })),
        (c.nf || g.nf?.emitida) && el('span', { class: 'selo ' + (g.nf?.emitida ? 'pago' : 'nota'), text: g.nf?.emitida ? 'Nota emitida' : 'Nota pendente' }))) : el('p', { class: 'suave', text: 'Nenhum pagamento registrado.' })),
    el('p', { class: 'suave pequeno', text: 'Sessões em que o paciente veio, faltou ou desmarcou com menos de 24h entram como "a receber" com o valor do cadastro. Toque em "Pagou" quando o paciente pagar. O Rodrigo pode abonar uma sessão.' }));
}

async function registrarPagamento(c, { valor, data, ids, arquivo, ref, semPerguntar }) {
  const agora = agoraISO();
  // versão 121: evita lançar o mesmo pagamento duas vezes
  const igual = pagamentos.find(g => g.pid === c.id && g.data === data && Math.abs(valorNum(g.valor) - valorNum(valor)) < 0.01);
  if (igual && !semPerguntar && !(await dialogo({ titulo: 'Pagamento repetido?', texto: `${c.nome} já tem um pagamento de R$ ${reais(valorNum(valor))} em ${dataCurta(data)}. Registrar outro igual mesmo assim?`,
    botoes: [{ rotulo: 'Não registrar', valor: null }, { rotulo: 'Registrar outro', valor: true, estilo: 'primario' }] }))) return igual;
  // versão 115: "referente a" — o mês que este pagamento paga (ex.: pago em novembro, referente a outubro)
  if (!ref) { const meses = atendimentos.filter(x => ids.includes(x.id)).map(a => a.data.slice(0, 7)).sort(); ref = meses[0] || (data || hojeISO()).slice(0, 7); }
  const g = { id: crypto.randomUUID(), pid: c.id, data, ref, valor: valorNum(valor), atendimentos: ids, comprovanteId: null, nf: { emitida: false, numero: '' }, criadoEm: agora, atualizadoEm: agora };
  if (arquivo) {
    const d = await guardarDocumento(c, 'comprovante', { nome: arquivo.nome, mime: arquivo.mime, bytes: arquivo.bytes, descricao: `Comprovante de R$ ${reais(g.valor)}`, data, adm: true });
    g.comprovanteId = d.id;
  }
  for (const a of atendimentos.filter(x => ids.includes(x.id))) { a.pagamento = 'pago'; a.pagoEm = data; a.pagamentoId = g.id; a.pagamentoManual = true; salvarAt(a); }
  pagamentos.push(g);
  salvarPag(g);
  await salvarAgora();
  return g;
}
async function excluirPagamento(g) {
  for (const a of atendimentos.filter(x => x.pagamentoId === g.id)) {
    a.pagamento = a.presenca === 'realizada' || !a.presenca ? 'areceber' : 'naocobrar'; a.pagoEm = null; a.pagamentoId = null; salvarAt(a);
  }
  const d = documentos.find(x => x.id === g.comprovanteId);
  if (d) { await Cofre.apagar(chaveDoc(d)); await Cofre.apagar(chaveConteudo(d)); documentos = documentos.filter(x => x !== d); }
  pagamentos = pagamentos.filter(x => x !== g);
  pendentes.delete(chavePag(g));
  const l = { id: g.id, pid: g.pid, excluido: true, atualizadoEm: agoraISO() };
  lapides.set(chavePag(g), l);
  await Cofre.salvar(chavePag(g), l);
  await salvarAgora();
}
function desligarComprovante(d) {
  for (const g of pagamentos.filter(x => x.comprovanteId === d.id)) { g.comprovanteId = null; salvarPag(g); }
}

// Versão 113: corrigir valor ou data de um pagamento marcado errado. As sessões ligadas são refeitas pelo novo valor.
async function editarPagamento(c, g) {
  const r = await dialogo({ titulo: `Corrigir pagamento · ${c.nome}`, texto: 'Mude o valor, a data em que pagou ou o mês a que o pagamento se refere (ex.: pago em novembro, referente a outubro). As sessões quitadas são refeitas; o que sobrar vira crédito.',
    campos: [{ rotulo: 'Valor (R$)', valor: reais(valorNum(g.valor)) }, { rotulo: 'Data', tipo: 'date', valor: g.data }, { rotulo: 'Referente ao mês', tipo: 'month', valor: refDe(g) }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const v = valorNum(r[0]);
  if (!v) return aviso('Falta o valor', 'Digite o valor pago. Para apagar o pagamento, use "Excluir".');
  for (const a of atendimentos.filter(x => x.pagamentoId === g.id)) { a.pagamento = a.presenca === 'realizada' || !a.presenca ? 'areceber' : 'naocobrar'; a.pagoEm = null; a.pagamentoId = null; a.atualizadoEm = agoraISO(); salvarAt(a); }
  g.valor = reais(v); g.data = r[1] || g.data; g.ref = r[2] || refDe(g); g.atendimentos = []; g.atualizadoEm = agoraISO();
  let resta = v;
  for (const a of atendimentos.filter(x => x.pid === c.id && emAberto(x) && x.data <= fimDoMes(g.ref)).sort((x, y) => x.data.localeCompare(y.data))) {
    const va = valorDe(a); if (!va || va > resta + 0.005) continue;
    a.pagamento = 'pago'; a.pagoEm = g.data; a.pagamentoId = g.id; a.atualizadoEm = agoraISO(); salvarAt(a); g.atendimentos.push(a.id); resta -= va;
  }
  salvarPag(g); await salvarAgora();
  indicarStatus(`Pagamento corrigido: R$ ${reais(v)} em ${dataCurta(g.data).slice(0, 5)}`);
  render(history.state);
}
// Versão 114: ações diretas "Corrigir" e "Desfazer" (para quando o "Pagou" foi tocado por engano)
async function escolherPagamentoMes(c, ym, verbo) {
  const gs = pagamentos.filter(g => g.pid === c.id && (refDe(g) === ym || g.data.slice(0, 7) === ym)).sort((a, b) => a.data.localeCompare(b.data));
  if (!gs.length) { await aviso('Sem pagamento', 'Não há pagamento registrado neste mês.'); return null; }
  if (gs.length === 1) return gs[0];
  const r = await janela(`${verbo} · ${c.nome}`, [el('p', { class: 'suave pequeno', text: 'Qual destes pagamentos?' })],
    [{ rotulo: 'Cancelar', valor: null }, ...gs.map((g, i) => ({ rotulo: `${dataCurta(g.data).slice(0, 5)} · R$ ${reais(valorNum(g.valor))}`, valor: String(i) }))]);
  return r == null ? null : gs[Number(r)];
}
async function corrigirPagamentoMes(c, ym) { const g = await escolherPagamentoMes(c, ym, 'Corrigir'); if (g) return editarPagamento(c, g); }
async function desfazerPagamento(c, g) {
  const ok = await dialogo({ titulo: 'Desfazer este pagamento?', texto: `${c.nome} · R$ ${reais(valorNum(g.valor))} em ${dataCurta(g.data).slice(0, 5)}. O pagamento é apagado e as sessões voltam a ficar "a receber". Vale para tudo: Pagamentos, Quem deve e a página do paciente.`,
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Desfazer', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  await excluirPagamento(g);
  indicarStatus('Pagamento desfeito');
  render(history.state);
}
async function desfazerPagamentoMes(c, ym) { const g = await escolherPagamentoMes(c, ym, 'Desfazer'); if (g) return desfazerPagamento(c, g); }
// Escolhe qual pagamento do mês corrigir (quando há mais de um)
async function corrigirPagamentosDoMes(c, ym) {
  const gs = pagamentos.filter(g => g.pid === c.id && g.data.slice(0, 7) >= ym && g.data <= somarMeses(ym, 1) + '-05').sort((a, b) => a.data.localeCompare(b.data));
  if (!gs.length) return aviso('Sem pagamento', 'Não há pagamento registrado neste mês.');
  if (gs.length === 1) return dialogoPagamento(c, gs[0]);
  const r = await janela(`Pagamentos · ${c.nome}`, [el('p', { class: 'suave pequeno', text: 'Qual pagamento você quer corrigir ou excluir?' })],
    [{ rotulo: 'Cancelar', valor: null }, ...gs.map((g, i) => ({ rotulo: `${dataCurta(g.data).slice(0, 5)} · R$ ${reais(valorNum(g.valor))}`, valor: String(i) }))]);
  if (r != null) return dialogoPagamento(c, gs[Number(r)]);
}
async function dialogoPagamento(c, g) {
  const ats = atendimentos.filter(a => (g.atendimentos || []).includes(a.id)).sort((a, b) => a.data.localeCompare(b.data));
  const doc = documentos.find(d => d.id === g.comprovanteId);
  g.nf ||= { emitida: false, numero: '' };
  const notaDoc = g.nf.docId && documentos.find(d => d.id === g.nf.docId);
  const numero = el('input', { type: 'text', value: g.nf.numero || '', placeholder: 'Número da nota (opcional)', 'aria-label': 'Número da nota', oninput: e => { g.nf.numero = e.target.value; salvarPag(g); } });
  const conteudo = [
    el('p', { text: `${dataCurta(g.data)} · R$ ${reais(valorNum(g.valor))}` }),
    el('p', { class: 'suave pequeno', text: ats.length ? 'Atendimentos: ' + listaNatural(ats.map(a => dataCurta(a.data))) + '.' : 'Sem atendimento ligado (pagamento adiantado ou avulso).' }),
    saldoDe(g) > 0.005 && el('p', { class: 'faixa', text: `Saldo de R$ ${reais(saldoDe(g))}: os próximos atendimentos com presença serão abatidos daqui.` }),
    el('div', { class: 'botoes-linha' },
      doc ? el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => { fecharDialogos(); abrirDocumento(c, doc); } }, icone('clipe'), el('span', { text: 'Ver comprovante' }))
        : el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: async () => { fecharDialogos(); await anexarComprovante(c, g); } }, icone('clipe'), el('span', { text: 'Anexar comprovante' })),
      notaDoc ? el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => { fecharDialogos(); abrirDocumento(c, notaDoc); } }, icone('arquivo'), el('span', { text: 'Ver nota' }))
        : el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => { fecharDialogos(); abrirNotaFiscal(c, g); } }, icone('arquivo'), el('span', { text: 'Emitir nota fiscal' }))),
    !notaDoc && el('button', { type: 'button', class: 'link', text: 'Anexar PDF ou XML da nota', onclick: () => { fecharDialogos(); anexarNota(c, g); } }),
    notaDoc && el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => { fecharDialogos(); enviarNotaWhatsApp(c, notaDoc, g); } }, icone('mensagem'), el('span', { text: `Enviar nota para ${primeiroNome(c.nome)} pelo WhatsApp` })),
    el('label', { class: 'marcar espaco-cima' },
      el('input', { type: 'checkbox', checked: !!g.nf.emitida, onchange: e => { g.nf.emitida = e.target.checked; salvarPag(g); } }),
      el('span', { text: 'Nota fiscal emitida' })),
    numero];
  const acao = await janela(`Pagamento · ${c.nome}`, conteudo, [
    { rotulo: 'Excluir', valor: 'excluir', estilo: 'secundario perigo-texto' },
    { rotulo: '✏️ Corrigir valor ou data', valor: 'editar' },
    { rotulo: 'Fechar', valor: null, estilo: 'primario' }]);
  if (acao === 'editar') return editarPagamento(c, g);
  if (acao === 'excluir') {
    const ok = await dialogo({ titulo: 'Excluir este pagamento?', texto: 'Os atendimentos voltam a ficar "a receber" e o comprovante é apagado.', botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Excluir', valor: true, estilo: 'perigo' }] });
    if (ok) await excluirPagamento(g);
  }
  await salvarAgora();
  if (Cofre.aberto()) render(history.state);
}

async function lerArquivoComprovante(f) {
  let bytes = new Uint8Array(await f.arrayBuffer());
  let mime = f.type || 'application/octet-stream';
  let nome = f.name || 'comprovante';
  if (/^image\/(jpeg|png|webp|heic|heif)/.test(mime) && bytes.length > 1.5 * 1048576) {
    const menor = await reduzirImagem(new Blob([bytes], { type: mime }));
    if (menor && menor.length < bytes.length) { bytes = menor; mime = 'image/jpeg'; nome = nome.replace(/\.\w+$/, '') + '.jpg'; }
  }
  return { nome, mime, bytes };
}
async function anexarComprovante(c, g) {
  const [f] = await escolherArquivos({ accept: 'image/*,application/pdf,.pdf' });
  if (!f) return;
  const arq = await lerArquivoComprovante(f);
  const d = await guardarDocumento(c, 'comprovante', { ...arq, descricao: `Comprovante de R$ ${reais(valorNum(g.valor))}`, data: g.data, adm: true });
  g.comprovanteId = d.id; salvarPag(g); await salvarAgora();
  render(history.state);
}

// ---------- Registrar pagamento (com ou sem comprovante recebido) ----------
async function telaPagar(s) {
  if (!pagamentoRasc || pagamentoRasc.eid !== (s.eid || null) || (s.pid && pagamentoRasc.pid !== s.pid && !pagamentoRasc.pidEscolhido)) {
    pagamentoRasc = { eid: s.eid || null, pid: s.pid || null, ids: null, valor: '', valorEditado: false, data: hojeISO(), arquivo: null, carregando: !!s.eid };
    if (s.eid) {
      try {
        const item = (await Cofre.listarEntrada()).find(i => i.id === s.eid);
        if (!item) { pagamentoRasc = null; entradaIds = entradaIds.filter(i => i !== s.eid); history.back(); return; }
        const bytes = await Cofre.lerEntrada(item);
        if (!s.comoComprovante && (/xml/.test(item.mime) || /\.xml$/i.test(item.nome) || /nfs-?e|nota/i.test(item.nome))) { pagamentoRasc = null; ir({ tela: 'notaRecebida', eid: s.eid }, false); return; }
        const arq = await lerArquivoComprovante(new File([bytes], item.nome, { type: item.mime }));
        pagamentoRasc.arquivo = arq; pagamentoRasc.recebidoEm = item.recebidoEm;
      } catch { pagamentoRasc.erro = true; }
      pagamentoRasc.carregando = false;
    }
  }
  const r = pagamentoRasc;
  if (!Cofre.aberto()) return;
  const ativos = cadastros.filter(c => !c.arquivado).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const c = cadastroDe(r.pid);
  const pend = c ? atendimentosDe(c.id).filter(emAberto) : [];
  if (c && r.ids === null) r.ids = new Set(pend.map(a => a.id));
  const soma = () => pend.filter(a => r.ids.has(a.id)).reduce((t, a) => t + valorDe(a), 0);
  if (c && !r.valorEditado) r.valor = soma() ? reais(soma()) : (valorPadrao(c) || '');

  const previa = el('div', { class: 'visualizador' });
  if (r.erro) previa.append(el('p', { class: 'erro-msg', text: 'Não foi possível abrir o arquivo recebido.' }));
  else if (r.arquivo?.mime.startsWith('image/')) { const cv = el('canvas', { class: 'imagem-doc', 'aria-label': 'Comprovante' }); previa.append(cv); desenharImagem(cv, r.arquivo.bytes, r.arquivo.mime, 900).catch(() => { }); }
  else if (r.arquivo) previa.append(el('p', { class: 'suave', text: `${r.arquivo.nome}, ${tamanhoLegivel(r.arquivo.bytes.length)}` }));
  else previa.append(el('p', { class: 'suave', text: 'Sem comprovante. É opcional.' }));

  const sel = el('select', { 'aria-label': 'Paciente' }, el('option', { value: '', text: 'Escolha o paciente' }), ativos.map(x => el('option', { value: x.id, text: x.nome })));
  sel.value = r.pid || '';
  sel.addEventListener('change', () => { r.pid = sel.value || null; r.pidEscolhido = true; r.ids = null; r.valorEditado = false; telaPagar({ ...history.state }); });
  const valor = el('input', { type: 'text', inputmode: 'decimal', value: r.valor, 'aria-label': 'Valor recebido (R$)', oninput: e => { r.valor = e.target.value; r.valorEditado = true; } });
  const data = el('input', { type: 'date', value: r.data, 'aria-label': 'Data do pagamento', onchange: e => { if (e.target.value) r.data = e.target.value; } });

  const restantes = entradaIds.filter(i => i !== r.eid).length;
  mostrar(
    cabecalho('Registrar pagamento', { voltar: true, sub: r.eid && restantes ? `mais ${restantes} na fila` : null }),
    el('div', { class: 'conteudo pilha' },
      cartao(r.eid ? 'Comprovante recebido' : 'Comprovante', 'clipe', previa,
        !r.eid && el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: async () => {
          const [f] = await escolherArquivos({ accept: 'image/*,application/pdf,.pdf' });
          if (f) { r.arquivo = await lerArquivoComprovante(f); telaPagar({ ...history.state }); }
        } }, icone('clipe'), el('span', { text: r.arquivo ? 'Trocar arquivo' : 'Anexar foto ou PDF' })),
        r.eid && r.arquivo?.mime === 'application/pdf' && el('button', { type: 'button', class: 'link', text: 'É uma nota fiscal emitida', onclick: () => { pagamentoRasc = null; ir({ tela: 'notaRecebida', eid: r.eid }, false); } }),
        r.eid && el('button', { type: 'button', class: 'link perigo-texto', text: 'Descartar este arquivo', onclick: descartarEntrada })),
      cartao('De quem é', 'pessoa', sel),
      c && cartao('O que está sendo pago', 'calendario',
        pend.length ? el('div', { class: 'lista-marcar' }, pend.map(a => el('label', { class: 'marcar' },
          el('input', { type: 'checkbox', checked: r.ids.has(a.id), onchange: e => { if (e.target.checked) r.ids.add(a.id); else r.ids.delete(a.id); r.valorEditado = false; telaPagar({ ...history.state }); } }),
          el('span', { text: `${dataCurta(a.data)}, ${diaSemana(a.data)} · R$ ${reais(valorDe(a))}` }))))
          : el('p', { class: 'suave pequeno', text: 'Nenhum atendimento a receber. O pagamento fica registrado como adiantado.' })),
      c && cartao('Valor e data', 'moeda',
        el('div', { class: 'grade duas' }, el('label', { class: 'campo' }, el('span', { text: 'Valor (R$)' }), valor), el('label', { class: 'campo' }, el('span', { text: 'Data' }), data)),
        // versão 101: pagar adiantado o resto do mês
        (() => { const fut = sessoesFuturasDoMes(c); if (!fut.length) return null;
          const tf = fut.reduce((t, o) => t + valorNum(valorPadrao(c, o.data)), 0); if (!tf) return null;
          return el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => { r.valor = reais(soma() + tf); r.valorEditado = true; telaPagar({ ...history.state }); } },
            icone('calendario'), el('span', { text: `Somar o resto do mês adiantado: ${fut.length} ${fut.length === 1 ? 'sessão' : 'sessões'} (${fut.map(o => ddmm(o.data)).join(', ')}) · R$ ${reais(tf)}` })); })(),
        creditoDe(c.id) > 0.005 && el('p', { class: 'suave pequeno', text: `Já tem R$ ${reais(creditoDe(c.id))} de crédito adiantado.` })),
      c && el('p', { class: 'suave pequeno', text: 'Valor maior que as sessões marcadas acima vira crédito: cada sessão seguinte com presença já entra como paga.' }),
      el('p', { class: 'suave pequeno', text: 'O app não lê o valor escrito no comprovante: confira e ajuste o valor acima. O comprovante fica guardado cifrado, junto do pagamento.' })),
    el('button', { type: 'button', class: 'fab estendido', disabled: !c, onclick: concluirPagamento }, icone('moeda'), el('span', { text: 'Registrar' })));
}
async function concluirPagamento() {
  const r = pagamentoRasc;
  const c = cadastroDe(r.pid);
  if (!c) return;
  if (!valorNum(r.valor)) return aviso('Falta o valor', 'Informe o valor recebido.');
  const g = await registrarPagamento(c, { valor: r.valor, data: r.data, ids: [...(r.ids || [])], arquivo: r.erro ? null : r.arquivo });
  if (r.eid) { await Cofre.apagarEntrada(r.eid); entradaIds = entradaIds.filter(i => i !== r.eid); }
  pagamentoRasc = null;
  indicarStatus('Salvo');
  if (entradaIds.length) { ir({ tela: 'pagar', eid: entradaIds[0] }, false); return; }
  const querNota = pedeRecibo(c) && await dialogo({ titulo: 'Pagamento registrado', texto: `${c.nome} pede ${c.nf ? 'nota fiscal' : 'recibo'}. Emitir agora? Com "Depois", fica nas pendências do administrativo.`, botoes: [{ rotulo: 'Depois', valor: null }, { rotulo: c.nf ? 'Emitir nota' : 'Emitir recibo', valor: true, estilo: 'primario' }] });
  ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }, false);
  if (querNota && g) emitirPendencia(c, g);
}
async function descartarEntrada() {
  const r = pagamentoRasc;
  const ok = await dialogo({ titulo: 'Descartar este arquivo?', texto: 'Ele é apagado deste app. O original continua no WhatsApp.', botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Descartar', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  await Cofre.apagarEntrada(r.eid);
  entradaIds = entradaIds.filter(i => i !== r.eid);
  pagamentoRasc = null;
  if (entradaIds.length) ir({ tela: 'pagar', eid: entradaIds[0] }, false); else history.back();
}

// ---------- Nota fiscal: o app prepara os dados e abre o site; a emissão é feita no site ----------
async function copiar(texto, botao) {
  try { await navigator.clipboard.writeText(texto); botao.textContent = 'Copiado'; setTimeout(() => { botao.textContent = 'Copiar'; }, 1800); }
  catch { botao.textContent = 'Selecione e copie'; }
}
function descricaoNota(c, g) {
  const ats = atendimentos.filter(a => (g.atendimentos || []).includes(a.id)).sort((a, b) => a.data.localeCompare(b.data));
  const datas = ats.length ? listaNatural(ats.map(a => dataCurta(a.data))) : dataCurta(g.data);
  return (perfil.nfDescricao || '').replaceAll('{datas}', datas).replaceAll('{nome}', c.nome).replaceAll('{mes}', nomeMes(g.data.slice(0, 7)).toLowerCase());
}
// Versão 56: "Recibo" oferece os dois jeitos — recibo feito no aplicativo ou nota fiscal no site do governo (Emissor Nacional).
async function escolherRecibo(c, opcoes = {}) {
  const r = await janela('Recibo', [el('p', { text: c.nome }),
    el('p', { class: 'suave pequeno', text: 'Recibo do aplicativo: sai em PDF com seu logo e dados, pronto para enviar. Nota fiscal: abre o site do governo; depois de emitir, anexe a nota e envie ao paciente pelo WhatsApp.' })],
    [{ rotulo: 'Fechar', valor: null }, { rotulo: '🏛️ Nota fiscal (site)', valor: 'nota' }, { rotulo: '📄 Recibo do aplicativo', valor: 'recibo', estilo: 'primario' }]);
  if (r === 'recibo') return novaDeclaracao(c, { modelo: 'recibo', soPagas: !!opcoes.soPagas, de: opcoes.de, ate: opcoes.ate });
  if (r !== 'nota') return;
  const gs = pagamentosDe(c.id).filter(g => !opcoes.de || (g.data >= opcoes.de && g.data <= opcoes.ate));
  const semNota = gs.filter(g => !g.nf?.emitida);
  const candidatos = (semNota.length ? semNota : gs).slice(0, 5);
  if (candidatos.length === 1) return abrirNotaFiscal(c, candidatos[0]);
  if (!candidatos.length) {   // nenhum pagamento registrado: só abre o site e depois oferece guardar a nota
    abrirExterno(/^https:\/\//.test(perfil.nfUrl || '') ? perfil.nfUrl : 'https://www.nfse.gov.br/EmissorNacional/Login');
    setTimeout(async () => {
      if (!Cofre.aberto()) return;
      const q = await janela('Nota emitida?', [el('p', { text: 'Se já emitiu, anexe o PDF da nota: ela fica guardada e dá para enviar ao paciente.' })],
        [{ rotulo: 'Agora não', valor: null }, { rotulo: 'Anexar a nota', valor: true, estilo: 'primario' }]);
      if (q) anexarNota(c, null);
    }, 1500);
    return;
  }
  const g = await janela('Nota de qual pagamento?', [el('p', { class: 'suave pequeno', text: semNota.length ? 'Pagamentos ainda sem nota fiscal:' : 'Todos já têm nota. Escolha um para emitir de novo:' })],
    [{ rotulo: 'Fechar', valor: null }, ...candidatos.map(x => ({ rotulo: `${dataCurta(x.data)} · R$ ${reais(valorNum(x.valor))}`, valor: x }))]);
  if (g) abrirNotaFiscal(c, g);
}
async function abrirNotaFiscal(c, g) {
  const tomador = (c.pagador || '').trim() || c.nome;
  const cpf = (c.cpfPagador || '').trim() || (c.cpf || '').trim();
  const ats = atendimentos.filter(a => (g.atendimentos || []).includes(a.id)).sort((a, b) => a.data.localeCompare(b.data));
  const competencia = dataCurta(ats.length ? ats[ats.length - 1].data : g.data);
  const itens = [['Data de competência', competencia], ['CPF do tomador', cpf], ['Nome do tomador', tomador], ['Descrição do serviço', descricaoNota(c, g)], ['Valor do serviço', reais(valorNum(g.valor))]];
  const conteudo = [
    el('p', { class: 'suave pequeno', text: 'Na ordem em que o Emissor Nacional pede. Copie cada dado e cole no site, depois de entrar pelo gov.br.' }),
    ...itens.map(([rot, val]) => {
      const b = el('button', { type: 'button', class: 'secundario compacto', text: 'Copiar' });
      b.addEventListener('click', () => copiar(val, b));
      return el('div', { class: 'linha-copiar' }, el('div', { class: 'linha-texto' }, el('small', { class: 'suave', text: rot }), el('p', { text: val || '(vazio no cadastro)' })), b);
    }),
    !cpf && el('p', { class: 'faixa', text: 'Falta o CPF no cadastro do paciente.' }),
    el('p', { class: 'suave pequeno', text: 'Depois de emitir, baixe o PDF ou o XML da nota e compartilhe com o Consultório: ele liga a nota a este pagamento.' })];
  const acao = await janela('Nota fiscal', conteudo, [
    { rotulo: 'Fechar', valor: null },
    { rotulo: 'Anexar a nota', valor: 'anexar' },
    { rotulo: 'Abrir o site', valor: 'site', estilo: 'primario' }]);
  if (acao === 'site') {
    if (!/^https:\/\//.test(perfil.nfUrl || '')) return aviso('Site não definido', 'Defina o endereço do site da nota em Configurações.');
    abrirExterno(perfil.nfUrl);
    setTimeout(() => { if (Cofre.aberto()) perguntarNotaEmitida(g); }, 1500);
  } else if (acao === 'anexar') await anexarNota(c, g);
}
async function perguntarNotaEmitida(g, direto = false) {
  const n = await dialogo({
    titulo: direto ? 'Nota emitida' : 'Depois de emitir no site',
    texto: 'Anote o número da nota e confirme. Se baixar o PDF ou o XML, compartilhe com o Consultório para guardar a nota junto do pagamento.',
    campos: [{ rotulo: 'Número da nota (opcional)' }],
    botoes: [{ rotulo: 'Ainda não', valor: null }, { rotulo: 'Marcar como emitida', valor: true, estilo: 'primario' }]
  });
  if (n === null) return;
  g.nf = { emitida: true, numero: (n || '').trim(), em: hojeISO() };
  salvarPag(g); await salvarAgora();
  render(history.state);
}

// ---------- Nota emitida de volta para o app (PDF ou XML baixado do Emissor Nacional) ----------
// Tudo é lido aqui dentro do aparelho. O XML traz os dados exatos; do PDF o app tenta ler o texto e pede conferência.
let notaRasc = null;
const ehXml = arq => /xml/.test(arq?.mime || '') || /\.xml$/i.test(arq?.nome || '');
async function inflar(bytes) {
  // Lê o que der: alguns PDFs deixam bytes sobrando depois do fim do trecho comprimido.
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter(); w.write(bytes).catch(() => { }); w.close().catch(() => { });
  const leitor = ds.readable.getReader(), pedacos = [];
  try { for (;;) { const { done, value } = await leitor.read(); if (done) break; pedacos.push(value); } } catch { }
  const total = pedacos.reduce((t, x) => t + x.length, 0), out = new Uint8Array(total);
  let i = 0; for (const x of pedacos) { out.set(x, i); i += x.length; }
  return out;
}
const latin1 = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return s; };
function textoDeConteudo(c) {
  const partes = [];
  const lit = s => s.replace(/\\([nrtbf()\\])/g, (_, x) => ({ n: '\n', r: '', t: ' ', b: '', f: '' }[x] ?? x)).replace(/\\(\d{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  const re = /\[((?:\\.|[^\]])*)\]\s*TJ|\(((?:\\.|[^\\)])*)\)\s*(?:Tj|'|")|(T\*|ET|Td|TD)/g;
  let m;
  while ((m = re.exec(c))) {
    if (m[1] != null) partes.push((m[1].match(/\(((?:\\.|[^\\)])*)\)/g) || []).map(x => lit(x.slice(1, -1))).join(''));
    else if (m[2] != null) partes.push(lit(m[2]));
    else partes.push(m[3] === 'Td' || m[3] === 'TD' ? ' ' : '\n');
  }
  return partes.join('');
}
async function textoDoPdf(bytes) {
  const bruto = latin1(bytes);
  let texto = '';
  const re = /<<([^]*?)>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(bruto))) {
    const ini = m.index + m[0].length, fim = bruto.indexOf('endstream', ini);
    if (fim < 0) break;
    let f = fim; while (f > ini && (bytes[f - 1] === 10 || bytes[f - 1] === 13)) f--;
    let dados = bytes.subarray(ini, f);
    try { if (/FlateDecode/.test(m[1])) dados = await inflar(dados); else if (/Filter/.test(m[1])) continue; } catch { continue; }
    const c = latin1(dados);
    if (/\b(Tj|TJ)\b/.test(c)) texto += textoDeConteudo(c) + '\n';
  }
  return texto;
}
function dadosDoXml(bytes) {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
  const tag = (nome, raiz = doc) => raiz.getElementsByTagNameNS('*', nome)[0]?.textContent?.trim() || '';
  const toma = doc.getElementsByTagNameNS('*', 'toma')[0];
  const quando = tag('dhProc') || tag('dhEmi') || tag('dCompet');
  return { numero: tag('nNFSe') || tag('nDPS'), data: quando.slice(0, 10), valor: tag('vServ') || tag('vLiq'),
    cpf: toma ? (tag('CPF', toma) || tag('CNPJ', toma)) : '', nome: toma ? tag('xNome', toma) : '', lido: !!(tag('nNFSe') || tag('vServ')) };
}
function dadosDoTexto(t) {
  const plano = t.replace(/[ \t]+/g, ' ');
  const numero = plano.match(/N[úu]mero da NFS-?e\s*[:\-]?\s*\n?\s*(\d{1,15})/i)?.[1] || '';
  const d = plano.match(/(?:Data e Hora da emiss[ãa]o da NFS-?e|Emiss[ãa]o)[^\d]{0,40}(\d{2})\/(\d{2})\/(\d{4})/i) || plano.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const valor = plano.match(/Valor (?:do Servi[çc]o|L[íi]quido(?: da NFS-?e)?)[^\d]{0,30}([\d.]+,\d{2})/i)?.[1] || '';
  const meu = soDigitos(perfil?.cpf);
  const cpf = (plano.match(/\d{3}\.\d{3}\.\d{3}-\d{2}/g) || []).map(soDigitos).find(x => x !== meu) || '';
  return { numero, data: d ? `${d[3]}-${d[2]}-${d[1]}` : '', valor: valor.replace(/\./g, '').replace(',', '.'), cpf, nome: '', lido: !!(numero || valor) };
}
async function lerDadosNota(arq) {
  try { return ehXml(arq) ? dadosDoXml(arq.bytes) : await dadosDoPdf(arq); } catch { return { numero: '', data: '', valor: '', cpf: '', nome: '', lido: false }; }
}
async function dadosDoPdf(arq) { return dadosDoTexto(await textoDoPdf(arq.bytes)); }
function pacientePorCpf(cpf) {
  const d = soDigitos(cpf);
  if (d.length < 11) return null;
  return cadastros.find(c => soDigitos(c.cpf) === d || soDigitos(c.cpfPagador) === d) || null;
}
const semNota = c => pagamentosDe(c.id).filter(g => !g.nf?.emitida);
function pagamentoProvavel(c, valor) {
  const gs = semNota(c);
  const v = Number(valor) || 0;
  return (v && gs.find(g => Math.abs(valorNum(g.valor) - v) < 0.01)) || gs[0] || null;
}
async function guardarNota(c, g, arq, dados) {
  const numero = (dados.numero || '').trim();
  const outro = numero && pagamentos.find(x => x !== g && x.nf?.numero === numero);
  if (outro) {
    const co = cadastroDe(outro.pid);
    const ok = await dialogo({ titulo: 'Nota já registrada', texto: `A nota ${numero} já está ligada a um pagamento de ${co?.nome || 'outro paciente'} em ${dataCurta(outro.data)}. Guardar mesmo assim?`,
      botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Guardar', valor: true, estilo: 'primario' }] });
    if (!ok) return null;
  }
  const d = await guardarDocumento(c, 'nota', { ...arq, descricao: `Nota fiscal${numero ? ' ' + numero : ''}${dados.valor ? ' · R$ ' + reais(Number(dados.valor)) : ''}`, data: dados.data || hojeISO(), adm: true });
  if (g) { g.nf = { emitida: true, numero, em: dados.data || hojeISO(), docId: d.id }; salvarPag(g); }
  await salvarAgora();
  return d;
}
async function anexarNota(c, g) {
  const [f] = await escolherArquivos({ accept: 'application/pdf,.pdf,text/xml,application/xml,.xml' });
  if (!f) return;
  const arq = { nome: f.name || 'nota', mime: f.type || (/\.xml$/i.test(f.name) ? 'text/xml' : 'application/pdf'), bytes: new Uint8Array(await f.arrayBuffer()) };
  notaRasc = { eid: null, arq, pid: c.id, gid: g?.id || null };
  notaRasc.dados = await lerDadosNota(arq);
  ir({ tela: 'notaRecebida' });
}
async function telaNotaRecebida(s) {
  if (s.eid && (!notaRasc || notaRasc.eid !== s.eid)) {
    try {
      const item = (await Cofre.listarEntrada()).find(i => i.id === s.eid);
      if (!item) { history.back(); return; }
      const bytes = await Cofre.lerEntrada(item);
      const arq = { nome: item.nome, mime: item.mime, bytes };
      const dados = await lerDadosNota(arq);
      const c = pacientePorCpf(dados.cpf);
      notaRasc = { eid: s.eid, arq, dados, pid: c?.id || null, gid: null };
    } catch { notaRasc = null; await aviso('Não foi possível abrir', 'O arquivo recebido não pôde ser lido.'); history.back(); return; }
  }
  const r = notaRasc;
  if (!r || !Cofre.aberto()) { history.back(); return; }
  const c = cadastroDe(r.pid);
  if (c && !r.gid) r.gid = pagamentoProvavel(c, r.dados.valor)?.id || '';
  const ativos = cadastros.filter(x => !x.arquivado).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const sel = el('select', { 'aria-label': 'Paciente' }, el('option', { value: '', text: 'Escolha o paciente' }), ativos.map(x => el('option', { value: x.id, text: x.nome })));
  sel.value = r.pid || '';
  sel.addEventListener('change', () => { r.pid = sel.value || null; r.gid = null; telaNotaRecebida({ ...history.state }); });
  const campo = (rot, chave, tipo = 'text', extra = {}) => el('label', { class: 'campo' }, el('span', { text: rot }),
    el('input', { type: tipo, value: r.dados[chave] || '', ...extra, oninput: e => { r.dados[chave] = e.target.value; } }));
  const gs = c ? semNota(c) : [];
  const escolha = c && el('div', { class: 'lista-marcar' },
    gs.map(g => el('label', { class: 'marcar' },
      el('input', { type: 'radio', name: 'pag-nota', checked: r.gid === g.id, onchange: () => { r.gid = g.id; } }),
      el('span', { text: `${dataCurta(g.data)} · R$ ${reais(valorNum(g.valor))}` }))),
    el('label', { class: 'marcar' },
      el('input', { type: 'radio', name: 'pag-nota', checked: r.gid === '', onchange: () => { r.gid = ''; } }),
      el('span', { text: gs.length ? 'Nenhum destes (só guardar a nota)' : 'Sem pagamento aberto: só guardar a nota' })));
  mostrar(
    cabecalho('Nota fiscal recebida', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      cartao('Arquivo', 'arquivo', el('p', { class: 'suave', text: `${r.arq.nome}, ${tamanhoLegivel(r.arq.bytes.length)}` }),
        el('p', { class: r.dados.lido ? 'suave pequeno' : 'faixa', text: r.dados.lido ? (ehXml(r.arq) ? 'Dados lidos do XML da nota.' : 'Dados lidos do PDF. Confira antes de guardar.') : 'Não consegui ler os dados deste arquivo. Preencha abaixo.' }),
        r.eid && el('button', { type: 'button', class: 'link', text: 'Na verdade é um comprovante de pagamento', onclick: () => { notaRasc = null; ir({ tela: 'pagar', eid: r.eid, comoComprovante: true }, false); } })),
      cartao('Dados da nota', 'nota', el('div', { class: 'grade duas' },
        campo('Número', 'numero', 'text', { inputmode: 'numeric' }), campo('Data de emissão', 'data', 'date'),
        campo('Valor (R$)', 'valor', 'text', { inputmode: 'decimal' }), campo('CPF do tomador', 'cpf', 'text', { inputmode: 'numeric' }))),
      cartao('De quem é', 'pessoa', sel),
      c && cartao('Qual pagamento esta nota cobre', 'moeda', escolha)),
    el('button', { type: 'button', class: 'fab estendido', disabled: !c, onclick: concluirNota }, icone('arquivo'), el('span', { text: 'Guardar nota' })));
}
async function concluirNota() {
  const r = notaRasc;
  const c = cadastroDe(r.pid);
  if (!c) return;
  r.dados.valor = String(valorNum(r.dados.valor) || '');
  const g = r.gid ? pagamentos.find(x => x.id === r.gid) : null;
  const d = await guardarNota(c, g, r.arq, r.dados);
  if (!d) return;
  if (r.eid) { await Cofre.apagarEntrada(r.eid); entradaIds = entradaIds.filter(i => i !== r.eid); }
  notaRasc = null;
  indicarStatus('Nota guardada');
  const enviar = await dialogo({ titulo: 'Nota guardada', texto: `A nota ficou guardada junto do pagamento de ${c.nome}. Quer enviá-la agora pelo WhatsApp?`,
    botoes: [{ rotulo: 'Agora não', valor: null }, { rotulo: `Enviar para ${primeiroNome(c.nome)}`, valor: true, estilo: 'primario' }] });
  if (enviar) await enviarNotaWhatsApp(c, d, g);
  if (entradaIds.length) { ir({ tela: 'pagar', eid: entradaIds[0] }, false); return; }
  ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }, false);
}
// Pagamentos de quem recebe nota e ainda estão sem ela (últimos três meses).
// Versão 92: pendências de recibo / nota fiscal, por pagamento.
// Um pagamento de quem pede recibo fica pendente até: sair a nota (gov.br), sair um recibo do app depois dele,
// ter comprovante anexado, ou alguém tocar em "Já foi feito" (emitido fora do aplicativo).
const TIPOS_RECIBO = { nao: 'Não pede', recibo: 'Recibo', nota: 'Nota fiscal' };
const tipoRecibo = c => c.nf ? 'nota' : c.recibo ? 'recibo' : 'nao';
function comprovantePendente(c, g) {
  if (!pedeRecibo(c) || g.nf?.emitida || g.comprovanteId || g.comprovanteOk) return false;
  return !docsDe(c.id, 'emitido').some(d => d.modelo === 'recibo' && ((d.data || '') >= g.data || (d.criadoEm || '').slice(0, 10) >= g.data));
}
function pendenciasComprovante(limite = somarMeses(hojeISO().slice(0, 7), -3) + '-01') {
  const lista = [];
  for (const c of cadastros) if (pedeRecibo(c) && !c.excluido) for (const g of pagamentosDe(c.id)) if (g.data >= limite && comprovantePendente(c, g)) lista.push({ c, g });
  return lista.sort((a, b) => a.g.data.localeCompare(b.g.data));
}
async function emitirPendencia(c, g) {
  if (c.nf) return abrirNotaFiscal(c, g);
  return escolherRecibo(c, { soPagas: true, de: g.data.slice(0, 8) + '01', ate: g.data.slice(0, 8) + '31' });
}
async function marcarComprovanteFeito(c, g) {
  const ok = await dialogo({ titulo: 'Já foi feito?', texto: `${c.nome} · pagamento de ${dataCurta(g.data)} · R$ ${reais(valorNum(g.valor))}. Marque se o ${c.nf ? 'a nota fiscal' : 'recibo'} já foi emitido fora do aplicativo. Sai das pendências.`,
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Já foi feito', valor: true, estilo: 'primario' }] });
  if (!ok) return;
  g.comprovanteOk = hojeISO(); g.atualizadoEm = agoraISO(); salvarPag(g); await salvarAgora();
  indicarStatus('Saiu das pendências');
  render(history.state);
}
function linhaPendencia({ c, g }) {
  return el('div', { class: 'agenda-linha' },
    el('span', { class: 'agenda-hora', text: dataCurta(g.data).slice(0, 5) }),
    el('button', { type: 'button', class: 'agenda-nome', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }) }, avatar(c),
      el('span', { text: `${c.nome} · ${c.nf ? 'nota fiscal' : 'recibo'} · R$ ${reais(valorNum(g.valor))}` })),
    el('button', { type: 'button', class: 'chip', text: 'Já foi feito', onclick: () => marcarComprovanteFeito(c, g) }),
    el('button', { type: 'button', class: 'chip acao', text: 'Emitir', onclick: () => emitirPendencia(c, g) }));
}
function cartaoSemNota() {
  const lista = pendenciasComprovante();
  if (!lista.length) return null;
  const total = lista.reduce((t, x) => t + valorNum(x.g.valor), 0);
  return el('section', { class: 'cartao agenda sem-nota' },
    el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('arquivo')), el('span', { text: `🧾 Pendências: recibo ou nota a emitir (${lista.length}) · R$ ${reais(total)}` })),
    lista.slice(0, 8).map(linhaPendencia),
    el('button', { type: 'button', class: 'link', text: lista.length > 8 ? `Ver todas (${lista.length})` : 'Ver a lista de quem pede recibo', onclick: () => ir({ tela: 'recibos', ym: hojeISO().slice(0, 7) }) }));
}
// Versão 98: WhatsApp e lixeira na lista "Quem pede recibo".
async function enviarComprovanteWhats(c, ym, gs) {
  const recibos = docsDe(c.id, 'emitido').filter(d => d.modelo === 'recibo' && (d.data || '').slice(0, 7) === ym).map(d => ({ d, g: gs[gs.length - 1] }));
  const notas = gs.filter(g => g.nf?.docId).map(g => ({ d: documentos.find(d => d.id === g.nf.docId), g })).filter(x => x.d);
  const todos = [...recibos, ...notas].sort((a, b) => (a.d.criadoEm || a.d.data || '').localeCompare(b.d.criadoEm || b.d.data || ''));
  if (todos.length) { const ult = todos[todos.length - 1]; return enviarNotaWhatsApp(c, ult.d, ult.g); }
  const n = numeroWhats(c.telefone);
  const r = await janela(`WhatsApp · ${c.nome}`, [el('p', { text: `Ainda não há recibo nem nota de ${nomeMes(ym).split(' ')[0].toLowerCase()} guardado no aplicativo.` }),
    el('p', { class: 'suave pequeno', text: 'Emita primeiro: no fim, o aplicativo oferece enviar pelo WhatsApp. Ou abra só a conversa.' })],
    [{ rotulo: 'Cancelar', valor: null }, n && { rotulo: 'Abrir conversa', valor: 'conversa' }, { rotulo: 'Emitir', valor: 'emitir', estilo: 'primario' }].filter(Boolean));
  if (r === 'conversa') abrirExterno(`https://wa.me/${n}`);
  if (r === 'emitir') escolherRecibo(c, { soPagas: true, de: ym + '-01', ate: ym + '-31' });
}
async function tirarDaListaRecibo(c) {
  const ok = await dialogo({ titulo: 'Tirar da lista?', texto: `${c.nome} deixa de aparecer em "Quem pede recibo" e nas pendências de recibo ou nota. Os recibos e notas já emitidos continuam guardados. Dá para marcar de novo quando quiser.`,
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Tirar da lista', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  c.recibo = false; c.nf = false; c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora();
  indicarStatus(`${primeiroNome(c.nome)} saiu da lista de recibo`);
  render(history.state);
}
// Escolha rápida: não pede / recibo / nota fiscal. Usada na lista de pacientes, na página do paciente e depois do pagamento.
async function escolherTipoRecibo(c, depois) {
  const r = await janela('Comprovante de pagamento', [el('p', { text: c.nome }),
    el('p', { class: 'suave pequeno', text: 'Quem pede recibo ou nota entra na lista "Quem pede recibo" e, a cada pagamento, nas pendências do administrativo até o comprovante sair.' })],
    Object.entries(TIPOS_RECIBO).map(([k, v]) => ({ rotulo: (tipoRecibo(c) === k ? '✓ ' : '') + v, valor: k, estilo: tipoRecibo(c) === k ? 'primario' : undefined })));
  if (!r || r === tipoRecibo(c)) return;
  c.recibo = r !== 'nao'; c.nf = r === 'nota'; c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora();
  indicarStatus(r === 'nao' ? `${primeiroNome(c.nome)}: não pede recibo` : `${primeiroNome(c.nome)}: pede ${TIPOS_RECIBO[r].toLowerCase()}`);
  if (depois) depois(); else render(history.state);
}

// ---------- Documentos e cadastro ----------
function abaDocumentosAdm(c) {
  const lista = docsDe(c.id, 'emitido').filter(d => d.adm);
  return el('div', { class: 'pilha' },
    el('div', { class: 'botoes-linha' },
      el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => novaDeclaracao(c) }, icone('assinar'), el('span', { text: 'Declaração de comparecimento' })),
      el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => escolherRecibo(c) }, icone('moeda'), el('span', { text: 'Recibo' })),
      // Versão 55: a declaração de reembolso tem diagnóstico; por sigilo, só aparece no aparelho do Rodrigo.
      modo === 'dono' && el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => novaDeclaracao(c, { modelo: 'reembolso' }) }, icone('assinar'), el('span', { text: 'Declaração de reembolso' }))),
    modo === 'adm' && !assinatura && el('p', { class: 'faixa', text: 'Os documentos saem sem a imagem da assinatura, para Rodrigo assinar à mão ou pelo gov.br.' }),
    lista.length ? lista.map(d => itemDocumento(c, d))
      : el('div', { class: 'cartao vazio-cartao' }, el('span', { class: 'ic-bolha grande' }, icone('assinar')),
        el('p', { text: 'Declarações de comparecimento e recibos emitidos para este paciente ficam aqui.' })));
}

function abaCadastro(c) {
  const salvar = () => { salvarCadastro(c); copiarParaFicha(c); };
  const campo = (rotulo, chave, extra = {}, largo = false) => el('label', { class: 'campo' + (largo ? ' largo' : '') }, el('span', { text: rotulo }),
    el('input', { type: 'text', value: c[chave] || '', ...extra, oninput: e => {
      if (chave === 'nome' && !e.target.value.trim()) return;
      c[chave] = chave === 'nome' ? e.target.value.trim() : e.target.value;
      if (chave === 'nome') { document.getElementById('titulo-tela').textContent = c.nome; document.getElementById('nome-hero').textContent = c.nome; }
      salvar();
    } }));
  return el('div', { class: 'pilha' },
    cartao('Dados para agenda e cobrança', 'pessoa',
      el('div', { class: 'grade' },
        campo('Nome', 'nome', {}, true),
        campo('Celular (WhatsApp)', 'telefone', { type: 'tel', inputmode: 'tel' }),
        campo('Nome na lista da semana', 'nomeLista', { placeholder: 'Ex.: Ana Paula 1 (se vazio, usa o nome)' }),
        campo('CPF', 'cpf', { inputmode: 'numeric' }),
        campo('Data de nascimento', 'nascimento', { type: 'date' }),
        el('div', { class: 'campo' }, el('span', { text: 'Valor da sessão' }),
          el('button', { type: 'button', class: 'secundario com-icone', onclick: () => alterarValorSessao(c) }, icone('moeda'),
            el('span', { text: valorNum(valorNaData(c)) ? `R$ ${reais(valorNum(valorNaData(c)))} · Alterar` : 'Definir valor' })),
          c.semCobrancaDesde
            ? el('button', { type: 'button', class: 'secundario com-icone', onclick: () => voltarACobrar(c) }, el('span', { text: `🚫 Sem cobrança desde ${dataCurta(c.semCobrancaDesde)} · Voltar a cobrar` }))
            : el('button', { type: 'button', class: 'link', text: 'Atender sem cobrar (por enquanto)', onclick: () => atenderSemCobrar(c) })))),
    cartao('Contato', 'telefone',
      el('div', { class: 'grade' },
        campo('Telefone 2', 'telefone2', { type: 'tel', inputmode: 'tel' }),
        campo('E-mail', 'email', { type: 'email' }, true),
        campo('Pix ou conta para estorno', 'pix', {}, true))),
    cartao('Forma de pagamento', 'calendario',
      (() => { const sel = el('select', { 'aria-label': 'Modo de pagamento' }, el('option', { value: '', text: 'Não definido' }), Object.entries(MODOS_PAG).map(([k, v]) => el('option', { value: k, text: v })));
        sel.value = c.modoPagamento || ''; sel.addEventListener('change', () => { c.modoPagamento = sel.value; salvar(); }); return sel; })(),
      el('label', { class: 'marcar' }, el('input', { type: 'checkbox', checked: !!c.pagaAdiantado, onchange: e => { c.pagaAdiantado = e.target.checked; salvar(); } }),
        el('span', { text: 'Paga o mês adiantado (só vale para quem paga mensal)' })),
      el('div', { class: 'grade duas' },
        campo('Dia do pagamento (opcional)', 'diaPagamento', { inputmode: 'numeric', placeholder: 'Ex.: 10' }),
        campo('Valor mensal (R$)', 'valorMensal', { inputmode: 'decimal' }))),
    cartao('Recibo e quem paga', 'moeda',
      // Versão 57: nem todo paciente pede recibo; os marcados aqui entram na lista "Recibos" dos pagamentos.
      (() => {
        const cxRecibo = el('input', { type: 'checkbox', checked: !!(c.recibo || c.nf), onchange: e => { c.recibo = e.target.checked; if (!c.recibo) { c.nf = false; cxNf.checked = false; } salvar(); } });
        const cxNf = el('input', { type: 'checkbox', checked: !!c.nf, onchange: e => { c.nf = e.target.checked; if (c.nf) { c.recibo = true; cxRecibo.checked = true; } salvar(); } });
        return [el('label', { class: 'marcar' }, cxRecibo, el('span', { text: 'Este paciente pede recibo' })),
          el('label', { class: 'marcar' }, cxNf, el('span', { text: 'Prefere nota fiscal (site do governo)' }))];
      })(),
      el('div', { class: 'grade' },
        campo('Pago por (se não for o paciente)', 'pagador', { placeholder: 'Nome do responsável' }),
        campo('CPF de quem paga', 'cpfPagador', { inputmode: 'numeric' }))),
    cartaoHorarios(c),
    modo === 'adm' && el('button', { type: 'button', class: 'secundario', text: c.arquivado ? 'Desarquivar' : 'Arquivar paciente', onclick: async () => {
      await arquivarCadastro(c.id, !c.arquivado); history.back();
    } }),
    modo === 'dono' && el('p', { class: 'suave pequeno', text: 'Nome, CPF, celular e nascimento são os mesmos da ficha clínica: mudar aqui muda lá.' }));
}

// ---------- Configurações ----------
function secaoAdministrativo(linha, secao) {
  return secao('Área administrativa',
    linha('cadeado', 'Senha do administrativo', temSenhaAdmCache ? 'Criada. Abre agenda, pagamentos, mensagens e declarações, sem acesso às fichas.' : 'Ainda não criada.',
      el('div', { class: 'botoes-mini' },
        temSenhaAdmCache && el('button', { type: 'button', class: 'secundario compacto perigo-texto', text: 'Remover', onclick: removerSenhaAdm }),
        el('button', { type: 'button', class: 'secundario compacto', text: temSenhaAdmCache ? 'Trocar' : 'Criar', onclick: criarSenhaAdm }))),
    linha('assinar', 'Assinatura nos documentos do administrativo',
      perfil.assinaturaNoAdm ? 'Ativada: declarações e recibos do administrativo saem com a imagem do seu carimbo e assinatura.' : 'Desativada: saem sem a imagem, para você assinar depois.',
      el('button', { type: 'button', class: 'secundario compacto', text: perfil.assinaturaNoAdm ? 'Desativar' : 'Ativar', onclick: alternarAssinaturaAdm })),
    linha('arquivo', 'Site da nota fiscal', perfil.nfUrl || 'Não definido.', el('button', { type: 'button', class: 'secundario compacto', text: 'Editar', onclick: editarNota })),
    linha('retomar', 'Google Drive', 'Lê as listas de pacientes, presença e pagamentos do Drive.', el('button', { type: 'button', class: 'secundario compacto', text: 'Abrir', onclick: () => ir({ tela: 'drive' }) })),
    linha('calendario', 'Feriados e dias sem atendimento', 'Feriados do ano, férias e recessos. Aviso 5 dias antes.', el('button', { type: 'button', class: 'secundario compacto', text: 'Abrir', onclick: () => ir({ tela: 'feriados' }) })),
    linha('repetir', 'Sincronizar com o administrativo pelo Drive', driveCfg().pastaSync ? 'Pasta definida. Um toque envia e recebe.' : 'Defina a pasta compartilhada em Google Drive.',
      el('button', { type: 'button', class: 'primario compacto', text: 'Sincronizar', onclick: sincronizarDrive })),
    linhaAvisos(linha),
    linha('retomar', 'Enviar dados ao administrativo', 'Gera um arquivo cifrado com agenda, cadastros e pagamentos, sem nada clínico, para o aparelho do administrativo.',
      el('button', { type: 'button', class: 'secundario compacto', text: 'Enviar', onclick: exportarAdm })),
    linha('clipe', 'Receber dados do administrativo', 'Traz os pagamentos e a agenda que ele registrou.',
      el('button', { type: 'button', class: 'secundario compacto', text: 'Receber', onclick: importarAdm })),
    linha('cadeado', 'Senha dos arquivos de troca', senhaTroca ? 'Definida e guardada neste aparelho. O administrativo digita a mesma senha uma vez, no celular dele.' : 'Ainda não definida. Crie aqui antes de enviar os dados ao administrativo.',
      el('button', { type: 'button', class: 'secundario compacto', text: senhaTroca ? 'Trocar' : 'Criar', onclick: definirSenhaTroca })));
}
let temSenhaAdmCache = false;
const telaConfigOriginal = telaConfig;
telaConfig = async function () { temSenhaAdmCache = await Cofre.temSenhaAdm(); return telaConfigOriginal(); }; // eslint-disable-line no-func-assign

async function criarSenhaAdm() {
  const r = await dialogo({
    titulo: temSenhaAdmCache ? 'Trocar senha do administrativo' : 'Criar senha do administrativo',
    texto: 'Precisa ser diferente da sua senha mestra. Quem tiver esta senha vê agenda, pagamentos, mensagens e declarações, mas não as fichas e sessões.',
    campos: [{ rotulo: 'Senha do administrativo', tipo: 'password', autocomplete: 'new-password' }, { rotulo: 'Repita a senha', tipo: 'password', autocomplete: 'new-password' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]
  });
  if (!r) return;
  const [s1, s2] = r;
  if (s1.length < 8) return aviso('Senha não criada', 'Use pelo menos 8 caracteres.');
  if (s1 !== s2) return aviso('Senha não criada', 'As duas senhas estão diferentes.');
  if (await Cofre.confereSenhaMestra(s1)) return aviso('Senha não criada', 'Esta é a sua senha mestra. Escolha outra para o administrativo.');
  await Cofre.definirSenhaAdm(s1);
  await aviso('Senha do administrativo salva', 'Na abertura do app, quem digitar esta senha entra só na área administrativa.');
  telaConfig();
}
async function removerSenhaAdm() {
  const ok = await dialogo({ titulo: 'Remover a senha do administrativo?', texto: 'Neste aparelho, só a senha mestra passa a abrir o app. Os dados administrativos continuam guardados.', botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Remover', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  await Cofre.removerSenhaAdm();
  telaConfig();
}
async function alternarAssinaturaAdm() {
  if (!perfil.assinaturaNoAdm) {
    if (!assinatura) return aviso('Falta a imagem', 'Cadastre primeiro o carimbo e a assinatura em Dados profissionais.');
    const ok = await dialogo({
      titulo: 'Liberar sua assinatura para o administrativo?',
      texto: 'A imagem do carimbo e da assinatura vai para a área administrativa e, pelo arquivo de envio, para o aparelho do administrativo. Ele poderá emitir declarações e recibos assinados em seu nome sem que você veja antes.',
      botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Liberar', valor: true, estilo: 'primario' }]
    });
    if (!ok) return;
  }
  perfil.assinaturaNoAdm = !perfil.assinaturaNoAdm;
  salvarPerfil(); await salvarAgora();
  await atualizarCopiaAssinatura();
  if (!perfil.assinaturaNoAdm) await aviso('Assinatura retirada', 'Neste aparelho, já foi. No aparelho do administrativo, ela é apagada quando ele receber o próximo arquivo que você enviar.');
  telaConfig();
}
async function editarNota() {
  const r = await dialogo({
    titulo: 'Nota fiscal',
    texto: 'Endereço do site onde a nota é emitida e o texto padrão da descrição. No texto, {datas} vira as datas dos atendimentos pagos e {mes}, o mês.',
    campos: [{ rotulo: 'Endereço do site (https://…)' }, { rotulo: 'Descrição padrão do serviço' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]
  });
  if (!r) return;
  const [url, desc] = r;
  if (url.trim()) {
    if (!/^https:\/\/\S+$/.test(url.trim())) return aviso('Endereço não salvo', 'O endereço precisa começar com https://');
    perfil.nfUrl = url.trim();
  }
  if (desc.trim()) perfil.nfDescricao = desc.trim();
  salvarPerfil(); await salvarAgora();
  render(history.state);
}

async function telaConfigAdm() {
  const persistente = await navigator.storage?.persisted?.().catch(() => false);
  const temClin = await Cofre.temClinica();
  if (!Cofre.aberto()) return;
  const tempo = seletorTempo('Tempo até o bloqueio automático', config.bloqueioMin, async v => { config.bloqueioMin = v; await Cofre.salvarConfig(config); });
  const tempoFora = seletorTempo('Tempo fora do app até pedir a senha', minutosFora(), async v => { config.foraMin = v; await Cofre.salvarConfig(config); }, true);
  const linha = (ic, titulo, detalhe, controle) => el('div', { class: 'linha-config' },
    el('span', { class: 'ic-bolha' }, icone(ic)),
    el('div', { class: 'linha-texto' }, el('p', { text: titulo }), detalhe && el('small', { text: detalhe })), controle);
  const secao = (titulo, ...linhas) => el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: titulo }), ...linhas);
  mostrar(
    cabecalho('Configurações', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      secao('Acesso',
        linha('relogio', 'Bloqueio automático', 'Com o app aberto e sem uso por este tempo, ele se fecha e pede a senha.', tempo),
        linha('cadeado', 'Ao sair para outro app', 'Se voltar dentro deste tempo, não precisa da senha. Passou do tempo, ele pede de novo.', tempoFora),
        linha('cadeado', 'Senha do administrativo', null, el('button', { type: 'button', class: 'secundario compacto', text: 'Trocar', onclick: trocarSenhaAdmAtual })),
        temClin && linha('pessoa', 'Área clínica', 'Só com a senha mestra do Rodrigo.', el('button', { type: 'button', class: 'secundario compacto', text: 'Entrar', onclick: entrarNaClinica }))),
      secao('Aparência', linhaAparencia(linha)),
      secao('Troca de dados com o outro aparelho',
        linha('repetir', 'Sincronizar pelo Drive', driveCfg().pastaSync ? 'Pasta definida. Um toque envia e recebe.' : 'Defina a pasta compartilhada em Google Drive.',
          el('button', { type: 'button', class: 'primario compacto', text: 'Sincronizar', onclick: sincronizarDrive })),
        linhaAvisos(linha),
        linha('retomar', 'Enviar dados', 'Gera um arquivo cifrado com a agenda, os cadastros e os pagamentos. Serve também de cópia de segurança.',
          el('button', { type: 'button', class: 'primario compacto', text: 'Enviar', onclick: exportarAdm })),
        linha('clipe', 'Receber dados', 'Abre o arquivo enviado pelo outro aparelho e junta com o que já está aqui.',
          el('button', { type: 'button', class: 'secundario compacto', text: 'Receber', onclick: importarAdm })),
        senhaTroca && linha('cadeado', 'Senha dos arquivos lembrada', 'Envio e recebimento em um toque.',
          el('button', { type: 'button', class: 'secundario compacto', text: 'Esquecer', onclick: esquecerSenhaTroca }))),
      secao('Documentos e nota fiscal',
        linha('assinar', 'Dados profissionais', perfil.nome ? `${perfil.nome}${perfil.crp ? ', CRP ' + perfil.crp : ''}. ${assinatura ? 'Com assinatura.' : 'Documentos saem sem assinatura.'}` : 'Ainda não recebidos do aparelho do Rodrigo.', null),
        linha('arquivo', 'Site da nota fiscal', perfil.nfUrl || 'Não definido.', el('button', { type: 'button', class: 'secundario compacto', text: 'Editar', onclick: editarNota })),
        linha('retomar', 'Google Drive', 'Lê as listas de pacientes, presença e pagamentos do Drive.', el('button', { type: 'button', class: 'secundario compacto', text: 'Abrir', onclick: () => ir({ tela: 'drive' }) })),
        linha('calendario', 'Feriados e dias sem atendimento', 'Feriados do ano, férias e recessos. Aviso 5 dias antes.', el('button', { type: 'button', class: 'secundario compacto', text: 'Abrir', onclick: () => ir({ tela: 'feriados' }) }))),
      secao('Armazenamento',
        linha('nota', 'Proteção contra limpeza automática',
          persistente ? 'Ativa: o Android não apaga estes dados para liberar espaço.' : 'Inativa: o Android pode apagar os dados se faltar espaço.',
          !persistente && el('button', { type: 'button', class: 'secundario compacto', text: 'Ativar', onclick: async () => { await navigator.storage?.persist?.(); telaConfigAdm(); } }))),
      el('p', { class: 'suave pequeno centro', text: `Consultório, ${VERSAO}, área administrativa. O app só se conecta ao Google Drive, e só quando você toca em "Atualizar do Drive".` })));
}
async function trocarSenhaAdmAtual() {
  const r = await dialogo({
    titulo: 'Trocar senha do administrativo',
    campos: [{ rotulo: 'Senha atual', tipo: 'password', autocomplete: 'current-password' }, { rotulo: 'Nova senha', tipo: 'password', autocomplete: 'new-password' }, { rotulo: 'Repita a nova senha', tipo: 'password', autocomplete: 'new-password' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Trocar', valor: true, estilo: 'primario' }]
  });
  if (!r) return;
  const [atual, nova, repete] = r;
  if (nova.length < 8) return aviso('Senha não trocada', 'Use pelo menos 8 caracteres.');
  if (nova !== repete) return aviso('Senha não trocada', 'As duas novas senhas estão diferentes.');
  if (await Cofre.temClinica() && await Cofre.confereSenhaMestra(nova)) return aviso('Senha não trocada', 'Escolha uma senha diferente da senha mestra.');
  try { await Cofre.trocarSenhaAdm(atual, nova); await aviso('Senha trocada', 'Use a nova senha a partir de agora.'); }
  catch { await aviso('Senha não trocada', 'A senha atual está incorreta.'); }
}

// ---------- Troca de arquivo entre os aparelhos ----------
const FORA_DA_TROCA = new Set(['x:aparelho', 'x:entradapriv', 'x:senhatroca', 'x:conexaogoogle', 'x:conexaoagenda', 'x:migrado7', 'c:chaveadm', 'c:senhabackup']);
async function registrosAdm(paraBackup) {
  await salvarAgora();
  const r = {};
  cadastros.forEach(c => { r[chaveCad(c)] = c; });
  atendimentos.forEach(a => { r[chaveAt(a)] = a; });
  pagamentos.forEach(g => { r[chavePag(g)] = g; });
  lembretesAdm.forEach(l => { r[chaveLem(l)] = l; });
  notas.forEach(n => { r[chaveLem(n)] = n; });
  recadoExtras.forEach(x => { r[chaveLem(x)] = x; });
  for (const [k, o] of lapides) r[k] = o;
  r['x:perfil'] = perfil.atualizadoEm ? perfil : { ...perfil, atualizadoEm: '2000-01-01T00:00:00.000Z' }; // vai sempre (sem data, não passa por cima do outro lado)
  for (const d of documentos.filter(x => x.adm)) {
    r[chaveDoc(d)] = d;
    const cont = await Cofre.ler(chaveConteudo(d));
    if (cont) r[chaveConteudo(d)] = cont;
  }
  const copia = await Cofre.ler('x:assinatura');
  if (copia && (paraBackup || perfil.assinaturaNoAdm)) r['x:assinatura'] = copia;
  return r;
}
const CAMPOS_PROFISSIONAIS = ['nome', 'titulo', 'crp', 'clinica', 'cnpj', 'cidade', 'endereco', 'telefone', 'email', 'logo', 'nfUrl', 'nfDescricao', 'assinaturaNoAdm', 'whatsAdm', 'whatsDono', 'pixChave'];
async function mesclarRegistros(registros, filtro, origem = null) {
  let novos = 0, atualizados = 0, mantidos = 0;
  const conteudo = k => k.startsWith('a:') || k.startsWith('x:f:');
  const entradas = Object.entries(registros).map(([k, o]) => [k === 'c:perfil' ? 'x:perfil' : k, o])
    .filter(([k]) => !FORA_DA_TROCA.has(k) && filtro(k))
    .sort(([a], [b]) => (conteudo(a) ? 0 : 1) - (conteudo(b) ? 0 : 1)); // arquivos antes das descrições
  for (const [k, o] of entradas) {
    let atual = null;
    try { atual = await Cofre.ler(k); } catch { continue; }
    if (!atual) { await Cofre.salvar(k, o); novos++; }
    else if (k === 'x:perfil') {
      // Versão 51: o perfil é juntado campo a campo. Os dados profissionais (nome, CRP, logo, endereço…) valem os do aparelho do Rodrigo;
      // nos demais campos vale o mais recente, e campo vazio nunca apaga campo preenchido.
      const novo = (o.atualizadoEm || '') > (atual.atualizadoEm || '');
      const [maisNovo, maisVelho] = novo ? [o, atual] : [atual, o];
      const junto = { ...maisNovo };
      const vazio = v => v === undefined || v === '' || v === null || (Array.isArray(v) && !v.length);
      for (const [campo, v] of Object.entries(maisVelho)) if (vazio(junto[campo]) && !vazio(v)) junto[campo] = v;
      // versão 99: os dados profissionais valem os do tablet (aparelho principal). O celular do Rodrigo recebe os do tablet;
      // o tablet e o administrativo nunca pegam esses campos do celular. A configuração do Google de cada aparelho do Rodrigo fica a dele.
      const doCelular = origem === 'celular', souCelular = modo === 'dono' && papelAparelho === 'celular';
      const doRodrigo = modo === 'dono' ? (souCelular && !doCelular && origem !== 'adm' ? o : atual) : (doCelular ? atual : o);
      if (modo === 'dono' && atual.drive?.clientId) junto.drive = atual.drive;
      for (const campo of CAMPOS_PROFISSIONAIS) if (doRodrigo[campo] !== undefined && doRodrigo[campo] !== '' && doRodrigo[campo] !== null) junto[campo] = doRodrigo[campo];
      if (JSON.stringify(junto) !== JSON.stringify(atual)) { await Cofre.salvar(k, junto); atualizados++; } else mantidos++;
    }
    else if (!conteudo(k) && (o.atualizadoEm || '') > (atual.atualizadoEm || '')) { await Cofre.salvar(k, o); atualizados++; }
    else mantidos++;
  }
  return { novos, atualizados, mantidos };
}

async function senhaDosArquivos(texto) {
  if (senhaTroca) return { senha: senhaTroca, nova: false };
  const r = await dialogo({
    titulo: 'Senha dos arquivos de troca', texto,
    campos: [{ rotulo: 'Senha dos arquivos', tipo: 'password', autocomplete: 'off' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Continuar', valor: true, estilo: 'primario' }]
  });
  if (!r) return null;
  if (r.length < 8) { await aviso('Senha curta', 'Use pelo menos 8 caracteres.'); return null; }
  return { senha: r, nova: true };
}
async function oferecerLembrarSenha(s) {
  // versão 147: a senha dos arquivos fica guardada (cifrada, dentro do cofre) depois da primeira sincronização que deu certo,
  // para a sincronização seguir sozinha sem pedir a senha de novo
  if (!s?.senha || senhaTroca === s.senha) return;
  senhaTroca = s.senha;
  await Cofre.salvar('x:senhatroca', { tipoRegistro: 'senhatroca', senha: s.senha, atualizadoEm: agoraISO() });
}
// Versão 38: criar ou trocar a senha dos arquivos direto em Configurações, já guardada neste aparelho.
async function definirSenhaTroca() {
  const r = await dialogo({ titulo: senhaTroca ? 'Trocar a senha dos arquivos' : 'Criar a senha dos arquivos',
    texto: 'Ela protege o arquivo que vai para o celular do administrativo e a sincronização pelo Drive. Ele digita a mesma senha uma vez, no celular dele. Anote-a.',
    campos: [{ rotulo: 'Nova senha (8 ou mais caracteres)', tipo: 'password', autocomplete: 'off' }, { rotulo: 'Repita a senha', tipo: 'password', autocomplete: 'off' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const [a, b] = r;
  if ((a || '').length < 8) return aviso('Senha curta', 'Use pelo menos 8 caracteres.');
  if (a !== b) return aviso('As senhas não conferem', 'Digite a mesma senha nos dois campos.');
  senhaTroca = a;
  await Cofre.salvar('x:senhatroca', { tipoRegistro: 'senhatroca', senha: a, atualizadoEm: agoraISO() });
  await salvarAgora();
  await aviso('Senha salva', 'Agora toque em "Enviar dados ao administrativo" e mande o arquivo para ele. No celular dele, a mesma senha é pedida uma única vez.');
  render(history.state);
}
async function esquecerSenhaTroca() {
  await Cofre.apagar('x:senhatroca');
  senhaTroca = null;
  render(history.state);
}

async function entregarArquivo(arquivo, titulo) {
  const destino = await dialogo({
    titulo: 'Arquivo pronto e cifrado',
    texto: 'Mande pelo WhatsApp ou pelo Drive para o outro aparelho. Sem a senha, o arquivo é ilegível.',
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Baixar', valor: 'baixar' }, { rotulo: 'Enviar', valor: 'compartilhar', estilo: 'primario' }]
  });
  if (destino === 'compartilhar') {
    if (navigator.canShare?.({ files: [arquivo] })) {
      ignorarOcultacao = true;
      try { await navigator.share({ files: [arquivo], title: titulo }); return true; }
      catch (e) { if (e.name !== 'AbortError') await aviso('Não foi possível enviar', 'Use "Baixar" e mande o arquivo pelo app do WhatsApp ou do Drive.'); }
      finally { ignorarOcultacao = false; }
    } else await aviso('Envio indisponível', 'Use "Baixar" e mande o arquivo pelo app do WhatsApp ou do Drive.');
  } else if (destino === 'baixar') {
    const url = URL.createObjectURL(arquivo);
    const a = el('a', { href: url, download: arquivo.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  }
  return false;
}
async function exportarAdm() {
  const s = await senhaDosArquivos('Escolha uma senha para os arquivos trocados entre os dois aparelhos. O outro aparelho vai pedir a mesma senha.');
  if (!s) return;
  const registros = await registrosAdm(false);
  const texto = await Cofre.cifrarPacote(s.senha, { formato: 'consultorio-adm', versao: 1, de: modo, papel: modo === 'dono' ? (papelAparelho || 'principal') : 'adm', criadoEm: agoraISO(), registros });
  const arquivo = new File([texto], `consultorio-administrativo-${hojeISO()}.cifrado.txt`, { type: 'text/plain' });
  if (await entregarArquivo(arquivo, 'Dados do administrativo')) await oferecerLembrarSenha(s);
  if (Cofre.aberto()) render(history.state);
}
async function importarAdm() {
  const [arquivo] = await escolherArquivos({ accept: ACEITA_PACOTE }); // aceita qualquer arquivo, mas abre o seletor de documentos (sem filtro, o Android abria só fotos e vídeos)
  if (!arquivo) return;
  const s = await senhaDosArquivos(arquivo.name);
  if (!s) return;
  let pacote;
  try { pacote = await Cofre.decifrarPacote(s.senha, await textoDoPacote(arquivo)); }
  catch (e) { return aviso('Não foi possível abrir', e.message === 'senha-incorreta' ? 'Senha incorreta.' : 'Este arquivo não é do Consultório.'); }
  if (pacote.formato !== 'consultorio-adm') return aviso('Arquivo diferente', 'Este é um backup completo. Aqui entra só o arquivo gerado em "Enviar dados ao administrativo".');
  await salvarAgora();
  const r = await mesclarRegistros(pacote.registros || {}, k => k.startsWith('x:'));
  if (modo === 'adm' && pacote.registros?.['x:perfil'] && !pacote.registros['x:perfil'].assinaturaNoAdm) await Cofre.apagar('x:assinatura');
  await recarregarTudo();
  await oferecerLembrarSenha(s);
  await aviso('Dados recebidos', `${r.novos} registros novos, ${r.atualizados} atualizados e ${r.mantidos} já estavam em dia.`);
  render(history.state);
}

// ---------- Primeiro uso num aparelho do administrativo ----------
function telaCriacaoAdm() {
  const s1 = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Senha do administrativo', 'aria-label': 'Senha do administrativo' });
  const s2 = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Repita a senha', 'aria-label': 'Repita a senha' });
  const msg = el('p', { class: 'erro-msg', role: 'alert' });
  const botao = el('button', { type: 'button', class: 'primario', text: 'Começar' });
  botao.addEventListener('click', async () => {
    msg.textContent = '';
    if (s1.value.length < 8) { msg.textContent = 'Use pelo menos 8 caracteres.'; return; }
    if (s1.value !== s2.value) { msg.textContent = 'As duas senhas estão diferentes.'; return; }
    botao.disabled = true; botao.textContent = 'Preparando…';
    await Cofre.criarSoAdm(s1.value);
    s1.value = s2.value = '';
    try { await navigator.storage?.persist?.(); } catch { }
    await entrarAdm();
  });
  mostrar(porta(
    el('p', { class: 'suave centro', text: 'Neste aparelho fica só a parte administrativa: agenda, pagamentos, mensagens e declarações. Fichas e sessões nunca vêm para cá.' }),
    s1, s2, msg, botao,
    el('p', { class: 'suave pequeno centro', text: 'Depois, para trazer os pacientes: Configurações → Receber dados, com o arquivo enviado pelo aparelho do Rodrigo.' }),
    el('button', { type: 'button', class: 'link centro', text: 'Voltar', onclick: telaCriacao })));
  s1.focus();
}

// =====================================================================
// Google Drive: lê as listas da clínica (informações dos pacientes, lista de presença,
// pagamentos mensais) direto do Drive, só para leitura. A conexão vai do aparelho ao Google;
// nada passa por outro servidor. As mesmas listas podem vir de um arquivo escolhido à mão.
// =====================================================================
const FONTES_DRIVE = {
  pacientes: { nome: 'Informações dos pacientes', dica: 'Planilha com nome, nascimento, CPF, telefones e valores (a do Google Forms)', tipo: 'tabela' },
  presenca: { nome: 'Lista de presença', dica: 'O documento com as consultas da semana (✅ ❌ ⭕ 💸 💵 💰)', tipo: 'texto' },
  pagamentos: { nome: 'Pagamentos mensais', dica: 'Planilha com o nome e o dia de pagamento de cada paciente', tipo: 'tabela' }
};
const MODOS_PAG = { sessao: 'Por sessão', semanal: 'Semanal', quinzenal: 'Quinzenal', mensal: 'Mensal' };
// Versão 102: forma de pagamento editável direto da lista, com "paga adiantado".
function textoFormaPagamento(c) {
  if (!c.modoPagamento) return 'Forma de pagamento não definida ✏️';
  const modo = { sessao: 'por sessão', semanal: 'por semana', quinzenal: 'a cada quinze dias', mensal: 'por mês' }[c.modoPagamento] || c.modoPagamento || '';
  return `Paga ${modo}${temMensalidadeFixa(c) ? ` · mensalidade fixa R$ ${reais(valorNum(c.valorMensal))}` : ''}${c.pagaAdiantado && c.modoPagamento === 'mensal' ? ' · adiantado 💰' : ''}${c.diaPagamento ? ` · dia ${c.diaPagamento}` : ''} ✏️`;
}
async function editarFormaPagamento(c, depois) {
  const sel = el('select', { 'aria-label': 'Como paga' }, el('option', { value: '', text: 'Não definido' }), Object.entries(MODOS_PAG).map(([k, v]) => el('option', { value: k, text: v })));
  sel.value = c.modoPagamento || '';
  const quando = el('select', { 'aria-label': 'Quando paga' }, el('option', { value: 'depois', text: 'Depois das sessões' }), el('option', { value: 'adiantado', text: 'Adiantado (antes das sessões)' }));
  quando.value = c.pagaAdiantado ? 'adiantado' : 'depois';
  const dia = el('input', { type: 'text', inputmode: 'numeric', value: c.diaPagamento || '', placeholder: 'Opcional', 'aria-label': 'Dia do pagamento' });
  const mensal = el('input', { type: 'text', inputmode: 'decimal', value: c.valorMensal || '', placeholder: 'Opcional', 'aria-label': 'Valor mensal' });
  // versão 103: "Quando paga" e "Valor mensal" só aparecem para quem paga por mês
  const tipoMes = el('select', { 'aria-label': 'Valor do mês' }, el('option', { value: 'sessoes', text: 'Soma das sessões do mês (cada sessão é cobrada)' }),
    el('option', { value: 'fixo', text: 'Mensalidade fixa (mesmo valor com 4 ou 5 semanas)' }));
  tipoMes.value = c.mensalidadeFixa ? 'fixo' : 'sessoes';
  const rotMensal = el('span', { text: '' });
  const atualizaRot = () => { rotMensal.textContent = tipoMes.value === 'fixo' ? 'Valor da mensalidade (R$)' : 'Valor mensal combinado (R$) · opcional, só para conferência'; };
  tipoMes.addEventListener('change', atualizaRot); atualizaRot();
  const soMensal = [el('label', { class: 'campo' }, el('span', { text: 'Quando paga o mês' }), quando),
    el('label', { class: 'campo' }, el('span', { text: 'Valor do mês' }), tipoMes),
    el('label', { class: 'campo' }, rotMensal, mensal)];
  const mostrarMensal = () => soMensal.forEach(x => { x.style.display = sel.value === 'mensal' ? '' : 'none'; });
  sel.addEventListener('change', mostrarMensal); mostrarMensal();
  const ok = await janela(`Forma de pagamento · ${c.nome}`, [
    el('label', { class: 'campo' }, el('span', { text: 'Como paga' }), sel),
    ...soMensal,
    el('label', { class: 'campo' }, el('span', { text: 'Dia do pagamento (opcional)' }), dia),
    el('p', { class: 'suave pequeno', text: 'O valor de cada sessão continua sendo o da linha "por sessão". Por mês, o previsto é: valor mensal fechado, se houver; se não, sessões do mês × valor da sessão. Quem paga o mês adiantado entra no quadro "Pagam adiantado" em Pagamentos → Mês; o que pagar a mais vira crédito para as próximas sessões.' })],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]);
  if (!ok) return;
  if (sel.value === 'mensal' && tipoMes.value === 'fixo' && !valorNum(mensal.value)) return aviso('Falta o valor', 'Digite o valor da mensalidade.');
  const eraFixa = temMensalidadeFixa(c);
  c.modoPagamento = sel.value; c.pagaAdiantado = sel.value === 'mensal' && quando.value === 'adiantado';
  c.diaPagamento = dia.value.replace(/\D/g, '').slice(0, 2); c.valorMensal = sel.value === 'mensal' ? mensal.value.trim() : '';
  c.mensalidadeFixa = sel.value === 'mensal' && tipoMes.value === 'fixo';
  if (c.mensalidadeFixa && !eraFixa) {
    // começa no mês atual; se já houve sessão paga avulsa neste mês, começa no mês que vem (para não cobrar duas vezes)
    const ym = hojeISO().slice(0, 7), doMes = atendimentosDe(c.id).filter(a => !a.divida && a.data.slice(0, 7) === ym);
    const desde = doMes.some(a => a.pagamento === 'pago') ? somarMeses(ym, 1) : ym;
    c.mensalidadeDesde = desde + '-01';
    let n = 0;
    for (const a of atendimentosDe(c.id)) if (!a.divida && a.data >= c.mensalidadeDesde && a.pagamento === 'areceber') { a.pagamento = 'mensalidade'; a.atualizadoEm = agoraISO(); salvarAt(a); n++; }
    c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora();
    await aviso('Mensalidade fixa', `${c.nome}: R$ ${reais(valorNum(c.valorMensal))} por mês, a partir de ${nomeMes(desde).toLowerCase()}. As sessões deixam de ser cobradas uma a uma; cada mês com sessão gera uma cobrança única "Mensalidade".`
      + (n ? ` ${n} ${n === 1 ? 'sessão em aberto passou' : 'sessões em aberto passaram'} para a mensalidade.` : '') + (desde !== ym ? ' Este mês já tem sessão paga avulsa, por isso começa no mês que vem.' : ''));
  } else if (!c.mensalidadeFixa && eraFixa) {
    for (const a of atendimentosDe(c.id)) if (a.pagamento === 'mensalidade' && a.data >= hojeISO().slice(0, 7) + '-01') { a.pagamento = 'areceber'; a.atualizadoEm = agoraISO(); salvarAt(a); }
  }
  c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora();
  indicarStatus('Forma de pagamento salva');
  if (depois) depois(); else render(history.state);
}
// Conta do mês de quem paga adiantado: previsto (valor mensal ou sessões da agenda) × pago no mês + crédito.
function contaAdiantados(ym) {
  const ini = ym + '-01', fim = somarDias(somarMeses(ym, 1) + '-01', -1);
  return cadastros.filter(c => !c.arquivado && c.pagaAdiantado && c.modoPagamento === 'mensal' && !c.encerradoEm).map(c => {
    let ocs = []; try { ocs = ocorrenciasNoPeriodo(c, ini, fim).filter(o => !o.cancelada); } catch { }
    const previsto = valorNum(c.valorMensal) || ocs.reduce((t, o) => t + valorNum(valorPadrao(c, o.data)), 0);
    const pago = pagamentos.filter(g => g.pid === c.id && (g.data || '').slice(0, 7) === ym).reduce((t, g) => t + valorNum(g.valor), 0);
    return { c, previsto, pago, falta: Math.max(0, previsto - pago), sessoes: ocs.length, credito: creditoDe(c.id) };
  }).sort((a, b) => (b.falta > 0) - (a.falta > 0) || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
}
let tokenGoogle = null;   // só na memória, some ao bloquear
let importacaoDrive = null;
const driveCfg = () => (perfil.drive ||= { clientId: '', fontes: {} });

// ---------- Leitura dos formatos ----------
const norm = s => semAcento(s || '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const soDigitos = s => (s || '').replace(/\D/g, '');
function formatarCpf(v) {
  const d = soDigitos(v);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : (v || '').trim();
}
function dataNascimento(v) {
  v = (v || '').trim();
  if (!v) return '';
  const serie = /^\d{5}(\.\d+)?$/.test(v) && dataDeCelula(v);
  if (serie) return serie;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let d, m, a;
  if (iso) [a, m, d] = [+iso[1], +iso[2], +iso[3]];
  else {
    const ext = semAcento(v).match(/(\d{1,2})\s*(?:de\s+)?(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s*(?:de\s+)?(\d{2,4})/);
    const num = v.replace(/\s/g, '').match(/^(\d{1,2})[./\-]+(\d{1,2})[./\-]+(\d{2,4})$/);
    const junto = v.match(/^(\d{2})(\d{2})(\d{4})$/);
    if (ext) [d, m, a] = [+ext[1], MESES[ext[2]], +ext[3]];
    else if (num) [d, m, a] = [+num[1], +num[2], +num[3]];
    else if (junto) [d, m, a] = [+junto[1], +junto[2], +junto[3]];
    else return '';
    if (a < 100) a += a > (new Date().getFullYear() % 100) ? 1900 : 2000;
  }
  const dt = new Date(a, m - 1, d);
  if (dt.getMonth() !== m - 1 || dt.getDate() !== d || a < 1900 || dt > new Date()) return '';
  return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function valorDeTexto(v) {
  const t = (v || '').replace(/[R$\s]/g, '');
  if (!/\d/.test(t)) return '';
  const n = /,\d{1,2}$/.test(t) ? Number(t.replace(/\./g, '').replace(',', '.')) : Number(t.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n < 100000 ? reais(n) : '';
}
function modoDeTexto(v) {
  const t = norm(v);
  return /quinz/.test(t) ? 'quinzenal' : /mens/.test(t) ? 'mensal' : /seman/.test(t) ? 'semanal' : /sess|avuls|consulta/.test(t) ? 'sessao' : '';
}

// Planilha "Informações dos pacientes" (respostas do Google Forms).
function lerInformacoes(linhas) {
  const hi = linhas.slice(0, 8).findIndex(r => r.some(c => /^nome/.test(norm(c))) && r.some(c => /cpf|nascimento/.test(norm(c))));
  if (hi < 0) throw new Error('Não encontrei a linha de títulos (Nome completo, CPF…).');
  const cab = linhas[hi].map(norm);
  const col = re => cab.findIndex(c => re.test(c));
  const C = {
    nome: col(/^nome/), nascimento: col(/nascimento/), cpf: col(/^cpf/), pix: col(/pix|estorno/), email: col(/^e ?mail/),
    telefone: col(/^tele\w* ?1$|^telefone$|^celular/), telefone2: col(/^tele\w* ?2/), modo: col(/modalidade|^atend/),
    valor: col(/valor de consu|valor da consu|valor da sess/), valorMensal: col(/valor mensal/)
  };
  const porChave = new Map();
  for (const r of linhas.slice(hi + 1)) {
    const v = k => C[k] >= 0 ? (r[C[k]] || '').trim() : '';
    const nome = v('nome').replace(/\s+/g, ' ');
    if (!/\p{L}{2}/u.test(nome) || /^nome/i.test(nome)) continue;
    const apelidoParen = (nome.match(/\(([^)]+)\)/) || [])[1];
    const rec = {
      nome: nome.replace(/\s*\([^)]*\)\s*/g, ' ').trim().replace(/\b(\p{L})(\p{L}*)/gu, (x, a, b) => nome === nome.toUpperCase() ? a + b.toLowerCase() : x),
      nascimento: dataNascimento(v('nascimento')), cpf: soDigitos(v('cpf')).length >= 10 ? formatarCpf(v('cpf')) : '',
      pix: v('pix'), email: /@/.test(v('email')) ? v('email').replace(/\s/g, '') : '', telefone: v('telefone'), telefone2: v('telefone2'),
      modo: modoDeTexto(v('modo')), valor: valorDeTexto(v('valor')), valorMensal: valorDeTexto(v('valorMensal')), apelidos: apelidoParen ? [apelidoParen] : []
    };
    const chave = soDigitos(rec.cpf).length === 11 ? 'cpf' + soDigitos(rec.cpf) : 'nome' + norm(rec.nome);
    const outraChave = 'nome' + norm(rec.nome);
    const antigo = porChave.get(chave) || porChave.get(outraChave);
    if (antigo) { for (const [k, x] of Object.entries(rec)) if (k === 'apelidos') antigo.apelidos.push(...x); else if (x) antigo[k] = x; }
    else { porChave.set(chave, rec); porChave.set(outraChave, rec); }
  }
  return [...new Set(porChave.values())];
}

// Documento "Lista de presença", no formato das mensagens da semana.
const NAO_PACIENTE = /\b(mestrado|almoco|orientador\w*|professor\w*|musculacao|academia|funcional|jump|gap|heylocal|aula|step|ferias|feriado)\b/;
function lerPresenca(texto) {
  const hoje = hojeISO(), anoAtual = Number(hoje.slice(0, 4));
  let semana = null, dia = null;
  const itens = [];
  for (const bruto of texto.split(/\r?\n|(?=✔️)/)) {
    const l = bruto.trim();
    if (!l) continue;
    const s = l.match(/consultas\s+de\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
    if (s) { const a = +s[3] < 100 ? 2000 + +s[3] : +s[3]; semana = { mes: +s[2], ano: a }; continue; }
    const d = semAcento(l).match(/(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?\s*[-–]\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
    if (d) {
      const [dd, mm] = [+d[2], +d[3]];
      let ano = d[4] ? (+d[4] < 100 ? 2000 + +d[4] : +d[4]) : semana ? (mm < semana.mes - 6 ? semana.ano + 1 : semana.ano) : anoAtual;
      let ymd = `${ano}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
      if (!d[4] && !semana && ymd > somarDias(hoje, 60)) ymd = `${ano - 1}${ymd.slice(4)}`;
      dia = ymd;
      continue;
    }
    const e = l.match(/^(?:✔️|✔)?\s*(\d{1,2})\s*h\s*(\d{2})?\s*[-–]\s*(.*)$/);
    if (!e || !dia) continue;
    const resto = e[3];
    // 📅 = horário de paciente sem forma de pagamento definida (usado nos arquivos de agenda montados à parte).
    if (!/[💸💵💰✅❌⭕❓⁉💱📅]|\b1x\b/i.test(resto)) continue;
    const nomeBruto = resto.split(/\s*[-–]\s*|[💸💵💰✅❌⭕❓⁉💱🟡🔴🟢📲📅]/u)[0];
    const tokens = nomeBruto.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(t => t && (/\p{L}/u.test(t) || /^\d$/.test(t)));
    const apelido = tokens.filter(t => !/^\d$/.test(t) || tokens.length > 1).join(' ');
    if (!/\p{L}{2}/u.test(apelido) || NAO_PACIENTE.test(norm(apelido))) continue;
    const marcas = [...resto.matchAll(/✅|❌|⭕|💱/g)].map(x => x[0]);
    const ultima = marcas[marcas.length - 1];
    const status = ultima === '✅' ? 'realizada' : ultima === '⭕' ? 'falta' : ultima === '❌' ? 'cancelada' : ultima === '💱' ? 'remarcada' : null;
    const modo = /💸/u.test(resto) ? 'mensal' : /💵/u.test(resto) ? 'semanal' : /💰/u.test(resto) ? 'sessao' : /\b1x\b/i.test(resto) ? 'avulso' : '';
    itens.push({ apelido, data: dia, hora: `${String(+e[1]).padStart(2, '0')}:${e[2] || '00'}`, status, modo });
  }
  return itens;
}

// Planilha "Pagamentos mensais": nome e dia do pagamento (só o primeiro bloco, o do ano mais recente).
function lerPagamentosMensais(linhas) {
  const hi = linhas.findIndex(r => /^nome/.test(norm(r[0])) || r.some(c => /^nome$/.test(norm(c))));
  if (hi < 0) throw new Error('Não encontrei a coluna NOME.');
  const cab = linhas[hi].map(norm);
  const cNome = cab.findIndex(c => /^nome/.test(c));
  const cDia = cab.findIndex(c => /^dt\b|^dia|^pagamento|vencim/.test(c));
  const cModo = cab.findIndex(c => /^modo/.test(c));
  const res = [];
  for (const r of linhas.slice(hi + 1)) {
    if (r.some(c => /pagamentos mensais|^nome\b/i.test(norm(c)))) break;
    const nome = (r[cNome] || '').replace(/[.,;:]+\s*$/, '').replace(/[.,;:]+$/, '').trim();
    if (!/\p{L}{2}/u.test(nome) || /^[❌🔴🟡🟢]/u.test(nome)) continue;
    const bruto = cDia >= 0 ? (r[cDia] || '') : '';
    const quinz = /15\s*\/\s*15|¹⁵\/¹⁵|quinzen/i.test(bruto) || /quinzen/i.test(r.join(' '));
    const dia = quinz ? 15 : Number((bruto.match(/\d{1,2}/) || [])[0]) || 0;
    res.push({ apelido: nome, dia: dia >= 1 && dia <= 31 ? dia : 0, modo: quinz ? 'quinzenal' : 'mensal', antecipado: cModo >= 0 ? /antecip/i.test(r[cModo] || '') : null });
  }
  return res;
}

// ---------- Apelidos: "Itala", "Ana Paula 1" → paciente do cadastro ----------
const apelidos = () => (perfil.apelidos ||= {});
function distancia(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 9;
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length];
}
function sugerirCadastro(apelido, candidatos) {
  const ts = norm(apelido).split(' ').filter(t => !/^\d+$/.test(t));
  if (!ts.length) return null;
  const bate = (t, nomeTs) => nomeTs.some(n => n === t || (t.length >= 4 && n.startsWith(t)) || (t.length >= 5 && distancia(t, n) <= 1));
  const achados = candidatos.filter(c => { const nomeTs = norm([c.nome, ...(c.apelidos || [])].join(' ')).split(' '); return ts.every(t => bate(t, nomeTs)); });
  return achados.length === 1 ? achados[0].id : null;
}

// ---------- Conexão com o Google ----------
function carregarGoogle() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (carregarGoogle.p) return carregarGoogle.p;
  carregarGoogle.p = new Promise((ok, erro) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => ok(); s.onerror = () => { carregarGoogle.p = null; erro(new Error('sem-internet')); };
    document.head.append(s);
  });
  return carregarGoogle.p;
}
function pedirTokenGoogle(escopo = 'https://www.googleapis.com/auth/drive.readonly') {
  // Precisa ser chamado direto no toque do botão, para o Android não bloquear a janela do Google.
  // A sincronização pede o escopo de escrita; ele também permite ler as listas.
  const ESCRITA = 'https://www.googleapis.com/auth/drive';
  return new Promise((ok, erro) => {
    if (tokenGoogle && tokenGoogle.expira > Date.now() + 60000 && (tokenGoogle.escopo === escopo || tokenGoogle.escopo === ESCRITA)) return ok(tokenGoogle.valor);
    if (!window.google?.accounts?.oauth2) return erro(new Error('carregando'));
    const cliente = google.accounts.oauth2.initTokenClient({
      client_id: driveCfg().clientId.trim(),
      scope: escopo,
      callback: r => { if (r.error || !r.access_token) return erro(new Error(r.error || 'recusado')); tokenGoogle = { valor: r.access_token, expira: Date.now() + (Number(r.expires_in) || 3600) * 1000, escopo }; ok(r.access_token); },
      error_callback: e => erro(new Error(e?.type || 'cancelado'))
    });
    liberarSaidaTemporaria();
    cliente.requestAccessToken({ prompt: tokenGoogle ? '' : undefined });
  });
}
const idDoLink = link => ((link || '').match(/\/d\/([\w-]{20,})/) || (link || '').match(/[?&]id=([\w-]{20,})/) || (link || '').match(/^([\w-]{25,})$/) || [])[1] || null;
async function baixarDoDrive(id, token) {
  const h = { Authorization: 'Bearer ' + token };
  const api = 'https://www.googleapis.com/drive/v3/files/' + id;
  const rm = await fetch(api + '?fields=name,mimeType&supportsAllDrives=true', { headers: h });
  if (!rm.ok) throw new Error(rm.status === 404 ? 'nao-encontrado' : rm.status === 401 || rm.status === 403 ? 'sem-permissao' : 'falha');
  const meta = await rm.json();
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  let url = api + '?alt=media&supportsAllDrives=true', nome = meta.name, tipo = meta.mimeType;
  if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') { url = api + '/export?mimeType=' + encodeURIComponent(XLSX); nome += '.xlsx'; tipo = XLSX; }
  else if (meta.mimeType === 'application/vnd.google-apps.document') { url = api + '/export?mimeType=text%2Fplain'; nome += '.txt'; tipo = 'text/plain'; }
  const r = await fetch(url, { headers: h });
  if (!r.ok) throw new Error('falha');
  return new File([await r.arrayBuffer()], nome, { type: tipo });
}
async function lerFonte(chave, arquivo) {
  const n = arquivo.name.toLowerCase();
  if (n.endsWith('.pdf') || arquivo.type === 'application/pdf') throw new Error('Arquivo em PDF: use a planilha ou o documento original.');
  if (FONTES_DRIVE[chave].tipo === 'texto') return lerPresenca(await extrairTexto(arquivo.name.includes('.') ? arquivo : new File([arquivo], arquivo.name + '.txt')));
  const linhas = n.endsWith('.xlsx') ? await lerXlsx(await arquivo.arrayBuffer()) : lerTabelaTexto(await arquivo.text());
  return chave === 'pacientes' ? lerInformacoes(linhas) : lerPagamentosMensais(linhas);
}

async function atualizarDoDrive() {
  const cfg = driveCfg();
  const fontes = Object.keys(FONTES_DRIVE).filter(k => idDoLink(cfg.fontes[k]));
  if (!cfg.clientId || !fontes.length) { ir({ tela: 'drive' }); return; }
  let token;
  try { token = await pedirTokenGoogle(); }
  catch (e) {
    return aviso('Não foi possível entrar no Google', e.message === 'carregando' ? 'A conexão com o Google ainda estava carregando. Toque de novo em "Atualizar do Drive".'
      : e.message === 'popup_closed' || e.message === 'cancelado' ? 'A janela do Google foi fechada antes de terminar.'
        : 'Confira a internet e a chave de conexão em Configurações → Google Drive.');
  }
  indicarStatus('Lendo o Drive…');
  const dados = {}, erros = [];
  for (const k of fontes) {
    try { dados[k] = await lerFonte(k, await baixarDoDrive(idDoLink(cfg.fontes[k]), token)); }
    catch (e) {
      erros.push(`${FONTES_DRIVE[k].nome}: ${e.message === 'nao-encontrado' ? 'arquivo não encontrado (confira o link)' : e.message === 'sem-permissao' ? 'sem permissão para abrir' : e.message === 'falha' ? 'não foi possível baixar' : e.message}`);
      if (e.message === 'sem-permissao') tokenGoogle = null;
    }
  }
  indicarStatus('');
  prepararImportacao(dados, erros);
}
async function importarArquivoManual(chave) {
  const [f] = await escolherArquivos({ accept: FONTES_DRIVE[chave].tipo === 'texto' ? '.txt,.docx,.odt,text/plain' : '.xlsx,.csv,.tsv,.txt' });
  if (!f) return;
  try { prepararImportacao({ [chave]: await lerFonte(chave, f) }, []); }
  catch (e) { aviso('Não foi possível ler', e.message === 'desconhecido' ? 'Formato não reconhecido.' : e.message); }
}

// ---------- Conferência antes de gravar ----------
function prepararImportacao(dados, erros) {
  const novos = [], completados = [];
  const candidatos = cadastros.map(c => ({ id: c.id, nome: c.nome, apelidos: [] }));
  for (const r of dados.pacientes || []) {
    let c = cadastros.find(x => (soDigitos(r.cpf).length === 11 && soDigitos(x.cpf) === soDigitos(r.cpf)) || norm(x.nome) === norm(r.nome));
    // Versão 28: paciente criado antes só com o apelido da lista (cadastro provisório) é completado pela ficha do Forms, sem duplicar.
    if (!c) {
      const prov = cadastros.filter(x => x.provisorio && !soDigitos(x.cpf) && !completados.some(k => k.c === x)
        && sugerirCadastro(x.nomeLista || x.nome, [{ id: 'ficha', nome: r.nome, apelidos: r.apelidos }]) === 'ficha');
      if (prov.length === 1) c = prov[0];
    }
    if (c) completados.push({ c, r });
    else { const id = crypto.randomUUID(); novos.push({ id, r }); candidatos.push({ id, nome: r.nome, apelidos: r.apelidos, novo: true }); }
  }
  for (const { c, r } of completados) { const k = candidatos.find(x => x.id === c.id); k.apelidos = r.apelidos; }
  const mapa = apelidos();
  const nomes = new Map();
  for (const i of [...(dados.presenca || []), ...(dados.pagamentos || [])]) {
    const k = norm(i.apelido);
    if (!nomes.has(k)) nomes.set(k, { apelido: i.apelido, n: 0 });
    nomes.get(k).n++;
  }
  const escolhas = {};
  for (const [k, { apelido }] of nomes) {
    const salvo = mapa[k];
    escolhas[k] = salvo && (salvo === 'ignorar' || candidatos.some(c => c.id === salvo)) ? salvo : (sugerirCadastro(apelido, candidatos) || '');
  }
  const datas = (dados.presenca || []).map(i => i.data).sort();
  importacaoDrive = { dados, erros, novos, completados, candidatos, nomes, escolhas, jaSalvos: new Set([...nomes.keys()].filter(k => mapa[k])),
    controleDesde: hojeISO().slice(0, 8) + '01', arquivarInativos: false, de: datas[0], ate: datas[datas.length - 1] };
  ir({ tela: 'driveImportar' });
}

function telaImportarDrive() {
  const m = importacaoDrive;
  if (!m) { history.back(); return; }
  const opcoes = [...m.candidatos].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const linhaApelido = k => {
    const { apelido, n } = m.nomes.get(k);
    const sel = el('select', { 'aria-label': 'Paciente para ' + apelido },
      el('option', { value: '', text: 'Escolha…' }), el('option', { value: 'novo', text: '+ Novo paciente (provisório: completa quando preencher o Forms)' }), el('option', { value: 'ignorar', text: 'Não é paciente / ignorar' }),
      opcoes.map(c => el('option', { value: c.id, text: c.nome + (c.novo ? ' (novo)' : '') })));
    sel.value = m.escolhas[k] || '';
    sel.addEventListener('change', () => { m.escolhas[k] = sel.value; resumo(); });
    return el('div', { class: 'coluna-map' + (m.escolhas[k] === 'ignorar' ? ' ignorado' : '') },
      el('div', { class: 'coluna-info' }, el('strong', { text: apelido }), el('small', { class: 'suave', text: `${n} ${n === 1 ? 'vez' : 'vezes'} na lista` })), sel);
  };
  const pendentes = [...m.nomes.keys()].filter(k => !m.jaSalvos.has(k)).sort((a, b) => (m.escolhas[a] ? 1 : 0) - (m.escolhas[b] ? 1 : 0) || a.localeCompare(b));
  const ligados = [...m.nomes.keys()].filter(k => m.jaSalvos.has(k));
  const caixaResumo = el('div', { class: 'pilha-pequena' });
  const resumo = () => {
    const faltam = [...m.nomes.keys()].filter(k => !m.escolhas[k]).length;
    const at = (m.dados.presenca || []).filter(i => i.status !== 'cancelada' && m.escolhas[norm(i.apelido)] && m.escolhas[norm(i.apelido)] !== 'ignorar').length;
    caixaResumo.replaceChildren(...[
      faltam ? el('p', { class: 'faixa', text: `${faltam} ${faltam === 1 ? 'nome ainda sem paciente escolhido: ele fica' : 'nomes ainda sem paciente escolhido: eles ficam'} de fora desta vez.` }) : null,
      m.dados.presenca && el('p', { class: 'suave pequeno', text: `${at} atendimentos serão conferidos${m.de ? `, de ${dataCurta(m.de)} a ${dataCurta(m.ate)}` : ''}. Os que já estão no app não são duplicados.` })].filter(Boolean));
  };
  resumo();
  mostrar(
    cabecalho('Conferir antes de importar', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      m.erros.length > 0 && el('div', { class: 'faixa' }, m.erros.map(e => el('p', { text: e }))),
      m.dados.pacientes && cartao('Informações dos pacientes', 'pessoa',
        el('p', { text: `${m.novos.length} ${m.novos.length === 1 ? 'paciente novo' : 'pacientes novos'} e ${m.completados.length} já ${m.completados.length === 1 ? 'cadastrado' : 'cadastrados'}.` }),
        el('p', { class: 'suave pequeno', text: 'Nos já cadastrados, o app só preenche o que está vazio: o que foi digitado no app não é trocado.' }),
        m.novos.length > 0 && el('details', {}, el('summary', { class: 'link', text: 'Ver os novos' }), el('p', { class: 'suave pequeno', text: listaNatural(m.novos.map(x => x.r.nome)) + '.' }))),
      m.nomes.size > 0 && cartao('Nomes usados nas listas', 'tag',
        el('p', { class: 'suave pequeno', text: 'As listas usam apelidos. Confira a quem cada um corresponde; o app lembra na próxima vez.' }),
        pendentes.map(linhaApelido),
        ligados.length > 0 && el('details', {}, el('summary', { class: 'link', text: `Rever ${ligados.length} já ligados antes` }), ligados.map(linhaApelido))),
      m.dados.presenca && cartao('Atendimentos', 'calendario',
        el('label', { class: 'campo' }, el('span', { text: 'Controlar pagamentos a partir de' }),
          el('input', { type: 'date', value: m.controleDesde, onchange: e => { if (e.target.value) m.controleDesde = e.target.value; } })),
        el('p', { class: 'suave pequeno', text: 'Atendimentos antes desta data entram só como histórico, sem cobrança. A lista de presença não diz se já foi pago; os pagamentos entram pelo registro de pagamento.' }),
        el('label', { class: 'marcar' }, el('input', { type: 'checkbox', checked: m.arquivarInativos, onchange: e => { m.arquivarInativos = e.target.checked; } }),
          el('span', { text: 'Arquivar quem não aparece na lista nos últimos 60 dias' }))),
      caixaResumo),
    el('button', { type: 'button', class: 'fab estendido', onclick: concluirImportacaoDrive }, icone('mais'), el('span', { text: 'Importar' })));
}

async function concluirImportacaoDrive() {
  const m = importacaoDrive;
  const agora = agoraISO();
  const mapa = apelidos();
  const idsNovos = new Map();
  let criados = 0, completos = 0, atNovos = 0, atAtualizados = 0, horariosDef = 0, arquivados = 0, modos = 0, reativados = 0;
  const preencher = (c, r) => {
    let mudou = false;
    if (c.provisorio && r.nome) { if (!c.nomeLista) c.nomeLista = c.nome; c.nome = r.nome; c.provisorio = false; mudou = true; }
    for (const k of ['cpf', 'nascimento', 'email', 'telefone', 'telefone2', 'pix', 'valor', 'valorMensal']) if (r[k] && !c[k]) { c[k] = r[k]; mudou = true; }
    if (r.modo && !c.modoPagamento) { c.modoPagamento = r.modo; mudou = true; }
    return mudou;
  };
  for (const { id, r } of m.novos) {
    const c = novoCadastro({ id, nome: r.nome });
    preencher(c, r); cadastros.push(c); salvarCadastro(c); criados++;
  }
  for (const { c, r } of m.completados) if (preencher(c, r)) { salvarCadastro(c); completos++; }
  const alvo = k => {
    const e = m.escolhas[k];
    if (!e || e === 'ignorar') return null;
    if (e === 'novo') {
      if (!idsNovos.has(k)) { const ap = m.nomes.get(k).apelido; const c = novoCadastro({ nome: ap, nomeLista: ap, provisorio: true }); cadastros.push(c); salvarCadastro(c); idsNovos.set(k, c); criados++; }
      return idsNovos.get(k);
    }
    return cadastroDe(e);
  };
  for (const k of m.nomes.keys()) if (m.escolhas[k]) mapa[k] = m.escolhas[k] === 'novo' ? (alvo(k)?.id || '') : m.escolhas[k];
  // O nome curto usado pelo administrativo vira o "Nome na lista da semana", se ainda estiver vazio.
  for (const k of m.nomes.keys()) { const c = alvo(k); if (c && !c.nomeLista && norm(c.nome) !== k) { c.nomeLista = m.nomes.get(k).apelido; salvarCadastro(c); } }
  for (const { id, r } of m.novos) for (const ap of r.apelidos) mapa[norm(ap)] ||= id;
  for (const { c, r } of m.completados) for (const ap of r.apelidos) mapa[norm(ap)] ||= c.id;
  // Presença
  const itens = m.dados.presenca || [];
  const hoje = hojeISO();
  for (const i of itens) {
    const c = alvo(norm(i.apelido));
    if (!c || i.status === 'cancelada' || (!i.status && i.data < hoje)) continue;
    if (i.modo && i.modo !== 'avulso' && !c.modoPagamento) { c.modoPagamento = i.modo; salvarCadastro(c); modos++; }
    const a = atendimentos.find(x => x.pid === c.id && x.data === i.data && (x.hora || '') === i.hora) || atendimentos.find(x => x.pid === c.id && x.data === i.data && !x.hora);
    if (a) {
      if (!a.presenca && i.status) { a.presenca = i.status; if (!a.pagamento && i.data >= m.controleDesde) a.pagamento = pagamentoInicial(i.status); ajustarPagamentoAoStatus(a); salvarAt(a); atAtualizados++; }
      continue;
    }
    const n = { id: crypto.randomUUID(), pid: c.id, data: i.data, hora: i.hora, presenca: i.status, origem: 'lista de presença',
      pagamento: i.data >= m.controleDesde ? pagamentoInicial(i.status) : null, valor: '', criadoEm: agora, atualizadoEm: agora };
    atendimentos.push(n); ajustarPagamentoAoStatus(n); salvarAt(n); atNovos++;
  }
  // Horários fixos a partir da semana mais recente da lista
  if (itens.length) {
    const ultima = itens.map(i => i.data).sort().pop();
    const inicio = somarDias(ultima, -6);
    const porPaciente = new Map();
    for (const i of itens) {
      if (i.data < inicio || i.status === 'cancelada' || i.modo === 'avulso') continue;
      const c = alvo(norm(i.apelido));
      if (c && i.modo && !c.modoPagamento) { c.modoPagamento = i.modo; salvarCadastro(c); modos++; }
      if (!c || horariosDe(c).length) continue;
      const lista = porPaciente.get(c) || [];
      const dia = paraData(i.data).getDay();
      if (!lista.some(h => h.dia === dia && h.hora === i.hora)) lista.push({ dia, hora: i.hora });
      porPaciente.set(c, lista);
    }
    for (const [c, hs] of porPaciente) { c.horarios = hs; salvarCadastro(c); horariosDef++; }
    // Versão 34: quem aparece na lista importada está em atendimento: volta a ficar ativo se estava arquivado.
    const naLista = new Set();
    for (const i of itens) { const c = alvo(norm(i.apelido)); if (c) naLista.add(c.id); }
    for (const id of naLista) { const c = cadastroDe(id); if (c?.arquivado) { c.arquivado = false; salvarCadastro(c); reativados++; const p = pacientes.find(x => x.id === id); if (p?.arquivado) { p.arquivado = false; agendarSalvar('p:' + p.id, p); } } }
    if (m.arquivarInativos) {
      const limite = somarDias(hoje, -60);
      const ativos = new Set([...atendimentos.filter(a => a.data >= limite).map(a => a.pid), ...naLista, ...cadastros.filter(c => (c.horarios || []).length).map(c => c.id)]);
      for (const c of cadastros) if (!c.arquivado && !ativos.has(c.id)) { c.arquivado = true; salvarCadastro(c); arquivados++; }
    }
  }
  // Pagamentos mensais: dia e modo
  for (const i of m.dados.pagamentos || []) {
    const c = alvo(norm(i.apelido));
    if (!c) continue;
    let mudou = false;
    // A lista de pagamentos mensais manda no modo, mas só na primeira vez: depois vale o que for editado no app.
    if (i.dia && !c.diaPagamento) { c.diaPagamento = i.dia; c.modoPagamento = i.modo; mudou = true; }
    else if (!c.modoPagamento) { c.modoPagamento = i.modo; mudou = true; }
    if (mudou) { salvarCadastro(c); modos++; }
  }
  const cfg = driveCfg(); cfg.ultimaAtualizacao = agora;
  salvarPerfil();
  await salvarAgora();
  if (modo === 'dono') { await sincronizarCadastros(); await sincronizarAtendimentos(); await salvarAgora(); }
  importacaoDrive = null;
  await aviso('Importação concluída', [
    `${criados} ${criados === 1 ? 'paciente novo' : 'pacientes novos'}, ${completos} completados.`,
    itens.length ? `${atNovos} atendimentos novos, ${atAtualizados} atualizados, horários fixos definidos para ${horariosDef}.` : '',
    reativados ? `${reativados} ${reativados === 1 ? 'paciente arquivado voltou' : 'pacientes arquivados voltaram'} para os ativos.` : '',
    arquivados ? `${arquivados} sem atendimento nos últimos 60 dias foram arquivados (dá para desarquivar).` : '',
    modos ? `Modo ou dia de pagamento definido em ${modos} cadastros.` : ''].filter(Boolean).join(' '));
  history.replaceState({ tela: 'lista' }, ''); render(history.state);
}

// ---------- Tela de configuração do Drive ----------
async function editarChaveGoogle() {
  const r = await dialogo({
    titulo: 'Chave de conexão (ID do cliente)', texto: 'O texto que termina em .apps.googleusercontent.com, criado no Google Cloud.',
    campos: [{ rotulo: '….apps.googleusercontent.com' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]
  });
  if (r === null) return;
  if (r.trim() && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(r.trim())) return aviso('Chave não salva', 'Ela precisa terminar em .apps.googleusercontent.com.');
  driveCfg().clientId = r.trim(); tokenGoogle = null; salvarPerfil(); await salvarAgora(); render(history.state);
}
async function editarFonte(k) {
  const r = await dialogo({
    titulo: FONTES_DRIVE[k].nome, texto: 'Cole o link do arquivo. No Drive: toque nos três pontinhos do arquivo → Compartilhar → Copiar link. O acesso pode continuar "Restrito".',
    campos: [{ rotulo: 'https://docs.google.com/…' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]
  });
  if (r === null) return;
  if (r.trim() && !idDoLink(r.trim())) return aviso('Link não reconhecido', 'Copie o link pelo botão Compartilhar do Drive.');
  driveCfg().fontes[k] = r.trim(); salvarPerfil(); await salvarAgora(); render(history.state);
}
function telaDrive() {
  const cfg = driveCfg();
  carregarGoogle().catch(() => { });
  const linha = (ic, titulo, detalhe, ...controles) => el('div', { class: 'linha-config' }, el('span', { class: 'ic-bolha' }, icone(ic)),
    el('div', { class: 'linha-texto' }, el('p', { text: titulo }), detalhe && el('small', { text: detalhe })), el('div', { class: 'botoes-mini' }, ...controles));
  const pronto = cfg.clientId && Object.values(cfg.fontes || {}).some(idDoLink);
  mostrar(
    cabecalho('Google Drive', { voltar: true, status: true }),
    el('div', { class: 'conteudo pilha' },
      el('button', { type: 'button', class: 'primario com-icone centralizado', disabled: !pronto, onclick: atualizarDoDrive }, icone('retomar'), el('span', { text: 'Atualizar do Drive' })),
      el('p', { class: 'suave pequeno centro', text: cfg.ultimaAtualizacao ? `Última atualização: ${dataBR(cfg.ultimaAtualizacao)}.` : 'Nenhuma atualização ainda.' }),
      el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: 'Arquivos' }),
        Object.entries(FONTES_DRIVE).map(([k, f]) => linha(k === 'presenca' ? 'calendario' : k === 'pacientes' ? 'pessoa' : 'moeda', f.nome,
          idDoLink(cfg.fontes[k]) ? 'Link definido.' : f.dica,
          el('button', { type: 'button', class: 'secundario compacto', text: idDoLink(cfg.fontes[k]) ? 'Trocar' : 'Colar link', onclick: () => editarFonte(k) }),
          el('button', { type: 'button', class: 'secundario compacto', text: 'Arquivo', title: 'Ler de um arquivo escolhido à mão', onclick: () => importarArquivoManual(k) })))),
      el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: 'Sincronização com o outro aparelho' }),
        linha('repetir', 'Pasta compartilhada', cfg.pastaSync ? 'Pasta definida.' : 'Crie uma pasta no Drive, compartilhe com a conta Google do outro aparelho e cole o link aqui.',
          el('button', { type: 'button', class: 'secundario compacto', text: cfg.pastaSync ? 'Trocar' : 'Colar link', onclick: editarPastaSync })),
        modo === 'dono' && linha('pessoa', 'Este aparelho', papelAparelho ? NOMES_PAPEL[papelAparelho] : 'Ainda não escolhido: o app pergunta na primeira sincronização.',
          el('button', { type: 'button', class: 'secundario compacto', text: papelAparelho ? 'Trocar' : 'Escolher', onclick: () => escolherPapelAparelho() })),
        el('button', { type: 'button', class: 'primario com-icone centralizado', disabled: !(cfg.clientId && cfg.pastaSync), onclick: sincronizarDrive }, icone('repetir'), el('span', { text: 'Sincronizar agora' })),
        el('p', { class: 'suave pequeno', text: (() => { let u = null; try { u = localStorage.getItem('consultorio-ultima-sync'); } catch { } return u ? `Última sincronização neste aparelho: ${dataBR(u)}, ${new Date(u).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.` : 'Nenhuma sincronização ainda neste aparelho.'; })() })),
      el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: 'Conexão' }),
        linha('cadeado', 'Chave de conexão do Google', cfg.clientId ? 'Definida.' : 'Falta criar no Google Cloud (uma vez só).',
          el('button', { type: 'button', class: 'secundario compacto', text: cfg.clientId ? 'Trocar' : 'Colar', onclick: editarChaveGoogle })),
        // versão 76: conexão permanente — sincroniza sozinho sem precisar reconectar a cada hora
        linha('cadeado', 'Chave secreta do cliente', cfg.clientSecret ? 'Definida.' : 'Para a conexão permanente: a "Chave secreta do cliente", na mesma tela do Google Cloud.',
          el('button', { type: 'button', class: 'secundario compacto', text: cfg.clientSecret ? 'Trocar' : 'Colar', onclick: editarSegredoGoogle })),
        linha('repetir', 'Conexão permanente', conexaoPermanente.ativa ? 'Ativa neste aparelho: sincroniza sozinho, sem pedir para reconectar.' : cfg.clientSecret ? 'Ainda não ativada neste aparelho.' : 'Cole a chave secreta acima para ativar.',
          el('button', { type: 'button', class: conexaoPermanente.ativa ? 'secundario compacto' : 'primario compacto', text: conexaoPermanente.ativa ? 'Refazer' : 'Ativar', onclick: () => faltaChaveGoogle().then(ok => ok && ativarConexaoPermanente()) }))),
      modo === 'dono' && cartaoAgendaGoogle(linha),
      el('p', { class: 'suave pequeno', text: 'O app só lê as listas acima e só escreve os dois arquivos cifrados da sincronização, na pasta compartilhada. Tudo vai direto do aparelho ao Google, sem passar por nenhum outro servidor. A conexão permanente fica guardada cifrada só neste aparelho; para cortá-la, toque em Trancar e troque a chave secreta, ou remova o acesso em myaccount.google.com.' })));
}

// ---------- Pagamentos vencidos ----------
function vencidos() {
  const hoje = hojeISO(), ym = hoje.slice(0, 7), dia = Number(hoje.slice(8));
  return cadastros.filter(c => !c.arquivado && (c.modoPagamento === 'mensal' || c.modoPagamento === 'quinzenal') && c.diaPagamento && dia > Number(c.diaPagamento)
    && !pagamentos.some(g => g.pid === c.id && g.data.slice(0, 7) === ym))
    .sort((a, b) => Number(a.diaPagamento) - Number(b.diaPagamento));
}
function cartaoVencidos() {
  const vs = vencidos();
  if (!vs.length) return null;
  const cobrar = c => {
    const modelos = [...MODELOS_MSG, ...(perfil.modelos || [])];
    rascunhoMsg[c.id] = { modelo: Math.max(0, modelos.findIndex(x => x.nome === 'Pagamento')), data: '', hora: '', texto: null };
    ir({ tela: 'adm', id: c.id, aba: 'mensagem' });
  };
  return el('section', { class: 'cartao agenda vencidos' },
    el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('moeda')), el('span', { text: `Pagamento do mês em aberto (${vs.length})` })),
    vs.slice(0, 8).map(c => el('div', { class: 'agenda-linha' },
      el('span', { class: 'agenda-hora', text: 'dia ' + c.diaPagamento }),
      el('button', { type: 'button', class: 'agenda-nome', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }) }, avatar(c), el('span', { text: c.nome })),
      el('button', { type: 'button', class: 'chip acao', text: 'Cobrar', onclick: () => cobrar(c) }))),
    vs.length > 8 && el('button', { type: 'button', class: 'link', text: 'Ver todos no mês', onclick: () => ir({ tela: 'mes' }) }));
}

// ---------- Início ----------
(async function iniciar() {
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !window.SEM_SW) navigator.serviceWorker.register('sw.js').catch(() => { });
  Object.assign(config, await Cofre.lerConfig());
  if (await Cofre.existe()) telaBloqueio();
  else telaCriacao();
})();

// =====================================================================
// Versão 11: agenda com séries (até 30 sessões), sessões avulsas, cancelar e remarcar um dia,
// feriados calculados no próprio aparelho (sem internet) e aviso 5 dias antes.
// Os horários ficam no cadastro administrativo: horarios[] = { dia, hora, inicio?, sessoes?, freq?, fim? }.
// Horário sem "inicio" é um horário fixo sem data final (como nas versões anteriores).
// =====================================================================
const DIAS_AVISO_FERIADO = 5;
const MAX_SESSOES_SERIE = 30;
const DIAS_LONGO = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const diaDaSemana = ymd => paraData(ymd).getDay();
const dataComDia = ymd => `${DIAS[diaDaSemana(ymd)]}, ${dataCurta(ymd).slice(0, 5)}`;

function pascoa(ano) { // algoritmo de Meeus/Jones/Butcher
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}
const feriadosCache = new Map();
function feriadosDoAno(ano) {
  if (feriadosCache.has(ano)) return feriadosCache.get(ano);
  const p = pascoa(ano);
  const fixo = (md, id, nome, tipo, padrao = true) => ({ id, data: `${ano}-${md}`, nome, tipo, padrao });
  const movel = (n, id, nome, tipo, padrao = true) => ({ id, data: somarDias(p, n), nome, tipo, padrao });
  const lista = [
    fixo('01-01', 'ano-novo', 'Confraternização Universal', 'Nacional'),
    fixo('01-20', 'sao-sebastiao', 'São Sebastião', 'Municipal (Rio)'),
    movel(-48, 'carnaval-seg', 'Carnaval (segunda-feira)', 'Ponto facultativo'),
    movel(-47, 'carnaval-ter', 'Carnaval (terça-feira)', 'Ponto facultativo'),
    movel(-46, 'cinzas', 'Quarta-feira de Cinzas', 'Ponto facultativo', false),
    movel(-2, 'sexta-santa', 'Sexta-feira Santa', 'Nacional'),
    fixo('04-21', 'tiradentes', 'Tiradentes', 'Nacional'),
    fixo('04-23', 'sao-jorge', 'São Jorge', 'Estadual (RJ)'),
    fixo('05-01', 'trabalho', 'Dia do Trabalho', 'Nacional'),
    movel(60, 'corpus-christi', 'Corpus Christi', 'Municipal (Rio)'),
    fixo('09-07', 'independencia', 'Independência do Brasil', 'Nacional'),
    fixo('10-12', 'aparecida', 'Nossa Senhora Aparecida', 'Nacional'),
    fixo('11-02', 'finados', 'Finados', 'Nacional'),
    fixo('11-15', 'republica', 'Proclamação da República', 'Nacional'),
    fixo('11-20', 'consciencia-negra', 'Zumbi e Consciência Negra', 'Nacional'),
    fixo('12-25', 'natal', 'Natal', 'Nacional')
  ].sort((x, y) => x.data.localeCompare(y.data));
  feriadosCache.set(ano, lista);
  return lista;
}
const cfgAgenda = () => {
  const a = (perfil.agenda ||= {});
  a.feriados ||= {}; a.folgas ||= []; a.avisados ||= {};
  return a;
};
const feriadoAtivo = fr => { const v = cfgAgenda().feriados[fr.id]; return v === undefined ? fr.padrao : !!v; };
function diaSemAtendimento(ymd) {
  const fr = feriadosDoAno(Number(ymd.slice(0, 4))).find(x => x.data === ymd && feriadoAtivo(x));
  if (fr) return { nome: fr.nome, feriado: true };
  const fo = cfgAgenda().folgas.find(f => f.de && ymd >= f.de && ymd <= (f.ate || f.de));
  return fo ? { nome: fo.nome || 'Sem atendimento', feriado: false } : null;
}
function primeiroDiaNaSemana(desde, dia) {
  let d = desde;
  for (let i = 0; i < 7 && diaDaSemana(d) !== Number(dia); i++) d = somarDias(d, 1);
  return d;
}
const cancelado = (c, data, hora) => (c.excecoes || []).some(x => x.data === data && (x.hora || '') === (hora || ''));

// Todas as datas de uma série com início. A sessão que cai em feriado ou folga não conta:
// a série se estende para manter o número de sessões.
function datasSerie(c, h, hi) {
  const out = [];
  if (!h.inicio) return out;
  const passo = 7 * (Number(h.freq) === 2 ? 2 : 1), total = Math.max(1, Number(h.sessoes) || 1);
  let d = primeiroDiaNaSemana(h.inicio, h.dia), n = 0, guarda = 0;
  while (n < total && guarda++ < 300) {
    if (h.fim && d >= h.fim) break;
    const sem = diaSemAtendimento(d);
    out.push({ c, data: d, hora: h.hora || '', hi, feriado: sem?.nome || null, cancelada: cancelado(c, d, h.hora) });
    if (!sem) n++;
    d = somarDias(d, passo);
  }
  return out;
}
// Ocorrências (séries, horários fixos e avulsas) de um paciente num período, em ordem.
function ocorrenciasNoPeriodo(c, de, ate) {
  const out = [];
  horariosDe(c).forEach((h, hi) => {
    if (h.inicio) { for (const o of datasSerie(c, h, hi)) if (o.data >= de && o.data <= ate) out.push(o); return; }
    if (h.dia === undefined || h.dia === '') return;
    for (let d = primeiroDiaNaSemana(h.desde && h.desde > de ? h.desde : de, h.dia); d <= ate; d = somarDias(d, 7)) {   // versão 141: horário fixo novo vale a partir de "desde"
      if (h.fim && d >= h.fim) break;
      out.push({ c, data: d, hora: h.hora || '', hi, fixo: true, feriado: null, feriadoAviso: diaSemAtendimento(d)?.nome || null, cancelada: cancelado(c, d, h.hora) });   // versão 134: no feriado o horário fixo continua na lista; o Rodrigo decide
    }
  });
  for (const a of c.avulsos || []) if (a.data >= de && a.data <= ate)
    out.push({ c, data: a.data, hora: a.hora || '', avulsa: a.id, feriadoAviso: diaSemAtendimento(a.data)?.nome || null, cancelada: !!a.cancelada });   // versão 138: a exceção do horário fixo não apaga uma sessão remarcada para o mesmo horário
  // versão 138: o mesmo paciente não aparece duas vezes no mesmo dia e hora (fica a sessão que vale)
  const vistos = new Map();
  for (const o of out) { const k = `${o.data} ${parseInt(o.hora) || 0}`; const j = vistos.get(k);
    if (!j || (j.cancelada && !o.cancelada)) vistos.set(k, o); }
  return [...vistos.values()].sort((x, y) => x.data.localeCompare(y.data) || x.hora.localeCompare(y.hora));
}
const temAgenda = c => horariosDe(c).length > 0 || (c.avulsos || []).length > 0;

function agendaDoDia(ymd, comDesmarcadas = false) {
  const itens = [];
  for (const c of cadastros) {
    if (c.arquivado) continue;
    for (const o of ocorrenciasNoPeriodo(c, ymd, ymd)) if (!o.feriado && (!o.cancelada || (comDesmarcadas && atDaOcorrencia(c, ymd, o.hora)?.presenca))) itens.push({ c, hora: o.hora, o });
  }
  return itens.sort((a, b) => a.hora.localeCompare(b.hora) || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
}

// Resumo de uma série para o perfil do paciente.
function resumoSerie(c, h, hi) {
  const freq = Number(h.freq) === 2 ? 'a cada 15 dias' : 'toda semana';
  const base = `${DIAS[h.dia]}, ${horaCurta(h.hora) || 'sem horário'}`;
  if (!h.inicio) return { texto: `${base}, ${freq === 'toda semana' ? 'toda semana' : freq}, sem data final${h.fim ? ` (encerrado em ${dataCurta(h.fim)})` : ''}`, restantes: null };
  const lista = datasSerie(c, h, hi).filter(o => !o.feriado);
  const hoje = hojeISO();
  const futuras = lista.filter(o => o.data >= hoje && !o.cancelada);
  const ultima = lista[lista.length - 1]?.data;
  return {
    texto: `${base}, ${freq}. ${futuras.length} de ${lista.length} ${lista.length === 1 ? 'sessão restante' : 'sessões restantes'}${ultima ? `, até ${dataCurta(ultima)}` : ''}.`,
    restantes: futuras.length, ultima
  };
}

// ---------- Avisos: feriado nos próximos 5 dias e séries terminando ----------
function feriadosProximos() {
  const hoje = hojeISO(), cfg = cfgAgenda(), res = [];
  for (let n = 0; n <= DIAS_AVISO_FERIADO; n++) {
    const d = somarDias(hoje, n), sem = diaSemAtendimento(d);
    if (!sem || cfg.avisados[d]) continue;
    const afetados = [];
    for (const c of cadastros) {
      if (c.arquivado) continue;
      const o = ocorrenciasNoPeriodo(c, d, d).find(x => (x.feriado || x.feriadoAviso) && !x.cancelada);
      if (o) afetados.push({ c, o });
    }
    if (afetados.length) res.push({ data: d, nome: sem.nome, afetados });
  }
  return res;
}
function seriesTerminando() {
  const res = [];
  for (const c of cadastros) {
    if (c.arquivado) continue;
    horariosDe(c).forEach((h, hi) => {
      if (!h.inicio || h.fim || h.renovacaoDispensada) return;
      const r = resumoSerie(c, h, hi);
      if (r.restantes !== null && r.restantes > 0 && r.restantes <= 2) res.push({ c, h, hi, r });
    });
  }
  return res;
}
const temAvisoAgenda = () => feriadosProximos().length > 0 || seriesTerminando().length > 0 || combinarPendentes().length > 0;

function mensagemFeriado(c, data, nome) {
  const prox = ocorrenciasNoPeriodo(c, somarDias(data, 1), somarDias(data, 45)).find(o => !o.feriado && !o.cancelada);
  const quando = `${DIAS_LONGO[diaDaSemana(data)]}, ${dataCurta(data).slice(0, 5)}`;
  return `Olá, ${primeiroNome(c.nome)}! Passando para avisar que ${quando}, é feriado (${nome}) e não teremos sessão.` +
    (prox ? ` Nos vemos ${DIAS_LONGO[diaDaSemana(prox.data)]}, ${dataCurta(prox.data).slice(0, 5)}${prox.hora ? `, às ${horaCurta(prox.hora)}` : ''}.` : '');
}
async function avisarFeriado(f) {
  const itens = f.afetados.map(({ c }) => {
    const n = numeroWhats(c.telefone);
    const b = el('button', { type: 'button', class: 'secundario com-icone', disabled: !n }, icone('mensagem'), el('span', { text: n ? `Avisar ${c.nome}` : `${c.nome}: sem celular no cadastro` }));
    if (n) b.addEventListener('click', () => { b.classList.add('marcado'); b.lastChild.textContent = `Aberto: ${c.nome}`; abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(mensagemFeriado(c, f.data, f.nome))}`); });
    return b;
  });
  const r = await janela(`Avisar sobre ${dataComDia(f.data)}`,
    [el('p', { class: 'suave pequeno', text: 'Cada botão abre o WhatsApp com a mensagem pronta. Depois de enviar, volte para o app.' }), el('div', { class: 'pilha-pequena' }, itens)],
    [{ rotulo: 'Fechar', valor: null }, { rotulo: 'Pronto, todos avisados', valor: true, estilo: 'primario' }]);
  if (r) marcarAvisado(f.data);
}
function marcarAvisado(data) {
  cfgAgenda().avisados[data] = true;
  salvarPerfil(); render(history.state);
}
async function renovarSerie(c, h) {
  const r = await dialogo({ titulo: `Renovar a série de ${primeiroNome(c.nome)}`, texto: `Quantas sessões a mais? (1 a ${MAX_SESSOES_SERIE})`,
    campos: [{ rotulo: 'Número de sessões', tipo: 'number' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Renovar', valor: true, estilo: 'primario' }] });
  const n = Math.round(Number(r));
  if (!r || !n || n < 1) return;
  h.sessoes = (Number(h.sessoes) || 0) + Math.min(n, MAX_SESSOES_SERIE);
  delete h.renovacaoDispensada;
  salvarCadastro(c); render(history.state);
}
function dispensarRenovacao(c, h) { h.renovacaoDispensada = true; salvarCadastro(c); render(history.state); }

// Faixas de aviso no alto da tela inicial.
function cartaoAvisosAgenda() {
  const fs = feriadosProximos(), ss = seriesTerminando(), cs = combinarPendentes();
  if (!fs.length && !ss.length && !cs.length) return null;
  const forte = 'border-left:5px solid #c62828';
  return el('div', { class: 'pilha-pequena' },
    fs.map(f => el('div', { class: 'faixa', style: forte, role: 'alert' },
      el('p', {}, el('strong', { text: `⚠️ ${dataComDia(f.data)}: ${f.nome}` })),
      el('p', { text: `${f.afetados.length} ${f.afetados.length === 1 ? 'paciente seria atendido' : 'pacientes seriam atendidos'} nesse dia: ${listaNatural(f.afetados.map(a => a.c.nome))}. As sessões dessas séries passam para o fim.` }),
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'primario compacto', text: 'Avisar pelo WhatsApp', onclick: () => avisarFeriado(f) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Ok, já avisei', onclick: () => marcarAvisado(f.data) })))),
    ss.map(({ c, h, r }) => el('div', { class: 'faixa' },
      el('p', {}, el('strong', { text: `Série de ${c.nome} terminando` })),
      el('p', { text: `${r.restantes === 1 ? 'Falta 1 sessão' : `Faltam ${r.restantes} sessões`} (${DIAS[h.dia]}, ${horaCurta(h.hora)}), a última em ${dataCurta(r.ultima)}.` }),
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'primario compacto', text: 'Renovar', onclick: () => renovarSerie(c, h) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Não renovar', onclick: () => dispensarRenovacao(c, h) })))),
    cs.map(x => el('div', { class: 'faixa', style: 'border-left:5px solid #1565c0' },
      el('p', {}, el('strong', { text: x.titulo })),
      el('p', { text: x.texto }),
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'primario compacto', text: x.mes ? 'Marcar os dias' : 'Marcar horários', onclick: () => { agendamentoRasc = null; ir({ tela: 'agendar', id: x.c.id }); } }),
        numeroWhats(x.c.telefone) && el('button', { type: 'button', class: 'secundario compacto', text: 'WhatsApp', onclick: () => abrirExterno(`https://wa.me/${numeroWhats(x.c.telefone)}`) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Já combinei', onclick: () => { (x.c.combinado ||= {})[x.chave] = true; salvarCadastro(x.c); render(history.state); } })))));
}
// Ícone da agenda no cabeçalho, com ponto vermelho quando há aviso pendente.
function botaoAgenda() {
  const b = botaoIcone('Agenda', 'calendario', () => ir({ tela: 'agenda' }));
  if (temAvisoAgenda()) {
    b.style.position = 'relative';
    b.append(el('span', { 'aria-label': 'Aviso pendente', style: 'position:absolute;top:4px;right:4px;width:10px;height:10px;border-radius:50%;background:#d32f2f;border:2px solid #fff' }));
  }
  return b;
}

// ---------- Tela da agenda (semana) ----------
const segundaDaSemana = ymd => somarDias(ymd, -((diaDaSemana(ymd) + 6) % 7));
function telaAgenda(inicio) {
  const seg = segundaDaSemana(inicio || hojeISO()), hoje = hojeISO(), dom = somarDias(seg, 6);
  const ocs = cadastros.filter(c => !c.arquivado).flatMap(c => ocorrenciasNoPeriodo(c, seg, dom));
  const fmt = d => paraData(d).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  const dias = [0, 1, 2, 3, 4, 5, 6].map(i => somarDias(seg, i));
  const claroAg = document.documentElement.dataset.paleta === 'claro';
  const livresSemana = claroAg ? horariosLivres(seg) : [];
  const blocos = dias.map(d => {
    const livresDia = (livresSemana.find(x => x.d === d) || {}).hs || [];
    const sem = diaSemAtendimento(d);
    const doDia = ocs.filter(o => o.data === d).sort((a, b) => a.hora.localeCompare(b.hora) || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
    if (diaDaSemana(d) === 0 && !doDia.length && !sem) return null;
    return el('section', { class: 'cartao' + (d === hoje ? ' destaque' : '') },
      el('button', { type: 'button', class: 'cartao-titulo dia-botao', 'aria-label': `Opções de ${DIAS[diaDaSemana(d)]}, ${dataCurta(d).slice(0, 5)}`, onclick: () => acoesDiaAgenda(d) },
        el('span', { class: 'ic-bolha' }, icone('calendario')),
        el('span', { text: `${DIAS[diaDaSemana(d)]}, ${dataCurta(d).slice(0, 5)}${d === hoje ? ' (hoje)' : ''}` }),
        el('span', { class: 'dia-mais', 'aria-hidden': 'true', text: '+' })),
      sem && el('p', { class: 'faixa', text: `${sem.feriado ? 'Feriado' : 'Sem atendimento'}: ${sem.nome}` }),
      valoresDia(doDia),
      ...(claroAg && (doDia.length || livresDia.length) ? linhasDiaClaro(doDia, d, livresDia) :
      doDia.length ? doDia.map(o => {
        const riscado = o.feriado || o.cancelada;
        // versão 136: quando a sessão sai do dia, o horário aparece como livre (e para onde foi, se foi remarcada)
        const pra = o.cancelada && (o.c.avulsos || []).find(a => a.remarcadaDe === o.data);
        const etiqueta = o.cancelada ? `🟢 Horário livre${pra ? ` · ${primeiroNome(o.c.nome)} remarcado para ${DIAS[diaDaSemana(pra.data)].slice(0, 3)} ${dataCurta(pra.data).slice(0, 5)}, ${horaCurta(pra.hora)}` : ` · ${primeiroNome(o.c.nome)} saiu deste dia`} · toque para agendar outro paciente` : o.feriado ? 'Feriado: vai para o fim da série' : o.avulsa ? (freqDe(o.c).startsWith('variavel') ? 'Combinado' : 'Avulsa') : o.fixo ? 'Horário fixo' : 'Série';
        return el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => acoesOcorrencia(o) },
          el('span', { class: 'pag-info' },
            el('strong', { style: riscado ? 'text-decoration:line-through;opacity:.6' : null, text: `${horaCurta(o.hora) || '—'}  ${o.c.nome}` }),
            el('span', { class: o.cancelada ? 'texto-livre' : o.feriadoAviso && !riscado ? 'texto-alerta' : 'suave', text: etiqueta + (o.feriadoAviso && !riscado ? ` · ⚠️ ${o.feriadoAviso}: toque para remarcar ou tirar` : '') + (!riscado && estadoConfirmacao(o.c, o.data, o.hora) ? ' · ' + ROTULO_CONF[estadoConfirmacao(o.c, o.data, o.hora)] : '') })));
      }) : [el('button', { type: 'button', class: 'link', text: 'Nenhum atendimento. Toque para agendar neste dia.', onclick: () => acoesDiaAgenda(d) })]),
      rodapeDia(d, doDia));
  });
  const vista = el('select', { class: 'sel-vista', 'aria-label': 'Ver como' }, el('option', { value: 'semana', text: 'Semana' }), el('option', { value: 'lista', text: 'Lista' }), el('option', { value: 'mes', text: 'Mês' }));
  vista.addEventListener('change', () => { if (vista.value === 'mes') ir({ tela: 'agendaMes', ym: seg.slice(0, 7) }, false); if (vista.value === 'lista') ir({ tela: 'listaSemana', semana: seg }, false); });
  mostrar(
    claroAg ? topoBanner('calendario', 'Agenda', 'Atendimentos e organização da semana', vista)
      : cabecalho('Agenda', { voltar: true, sub: `${fmt(seg)} a ${fmt(dom)}`, acoes: [botaoIcone('Feriados e dias sem atendimento', 'ajustes', () => ir({ tela: 'feriados' }))] }),
    el('div', { class: 'conteudo pilha' },
      cartaoAvisosAgenda(),
      claroAg && el('div', { class: 'nav-semana' },
        botaoIcone('Semana anterior', 'voltar', () => ir({ tela: 'agenda', semana: somarDias(seg, -7) }, false)),
        el('button', { type: 'button', class: 'nav-semana-meio', onclick: () => ir({ tela: 'agenda' }, false) }, icone('calendario'), el('span', { text: `${fmt(seg)} a ${fmt(dom)}` })),
        botaoIcone('Próxima semana', 'seguinte', () => ir({ tela: 'agenda', semana: somarDias(seg, 7) }, false))),
      !claroAg && segmentoEscolha({ semana: 'Semana', lista: 'Lista', mes: 'Mês' }, 'semana', k => { if (k === 'mes') ir({ tela: 'agendaMes', ym: seg.slice(0, 7) }, false); if (k === 'lista') ir({ tela: 'listaSemana', semana: seg }, false); }),
      !claroAg && el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'secundario compacto', text: '‹ Semana anterior', onclick: () => ir({ tela: 'agenda', semana: somarDias(seg, -7) }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Hoje', onclick: () => ir({ tela: 'agenda' }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Próxima ›', onclick: () => ir({ tela: 'agenda', semana: somarDias(seg, 7) }, false) })),
      resumoSemanaAgenda(seg, dias, ocs),
      el('button', { type: 'button', class: 'secundario com-icone centralizado largo', onclick: () => ir({ tela: 'presencas', ym: seg.slice(0, 7) }) }, icone('calendario'), el('span', { text: 'Histórico de presença' })),
      ...blocos,
      el('button', { type: 'button', class: 'link', text: 'Feriados, expediente e dias sem atendimento', onclick: () => ir({ tela: 'feriados' }) })),
    el('button', { type: 'button', class: 'fab estendido', onclick: () => { agendamentoRasc = null; ir({ tela: 'agendar' }); } }, icone('mais'), el('span', { text: 'Novo agendamento' })));
}

// versão 143: valores no início de cada dia e da semana
function valorOcorrencia(o) {
  const c = o.c;
  if (c.semCobrancaDesde && o.data >= c.semCobrancaDesde) return 0;
  if (temMensalidadeFixa(c) && o.data >= (c.mensalidadeDesde || '')) {
    const ym = o.data.slice(0, 7), n = ocorrenciasNoPeriodo(c, ym + '-01', fimDoMes(ym)).filter(x => !x.cancelada && !x.feriado).length;
    return valorNum(c.valorMensal) / Math.max(1, n);
  }
  const at = atDaOcorrencia(c, o.data, o.hora);
  return at ? valorDe(at) : valorNum(valorPadrao(c, o.data));
}
function contasDia(doDia) {
  const marcados = doDia.filter(o => !o.cancelada && !o.feriado);
  const pres = o => atDaOcorrencia(o.c, o.data, o.hora)?.presenca;
  const feitos = marcados.filter(o => ['realizada', 'falta', 'tardia'].includes(pres(o)));
  const soma = l => Math.round(l.reduce((t, o) => t + valorOcorrencia(o), 0));
  return { n: marcados.length, total: soma(marcados), feito: soma(feitos), nFeitos: feitos.length };
}
function valoresDia(doDia) {
  const k = contasDia(doDia);
  if (!k.n) return null;
  return el('div', { class: 'valores-dia' },
    el('span', { class: 'vd-total' }, el('small', { text: 'Valor do dia' }), el('strong', { text: 'R$ ' + reaisCurto(k.total) })),
    el('span', { class: 'vd-feito' }, el('small', { text: 'Já realizado' }), el('strong', { text: 'R$ ' + reaisCurto(k.feito) })));
}
function resumoSemanaAgenda(seg, dias, ocs) {
  let total = 0, feito = 0, n = 0, vagas = 0;
  for (const d of dias) {
    const doDia = ocs.filter(o => o.data === d), k = contasDia(doDia);
    total += k.total; feito += k.feito; n += k.n; vagas += vagasDoDia(d, doDia);
  }
  if (!n && !vagas) return null;
  const caixa = (rot, val, cls) => el('div', { class: 'rs-caixa ' + cls }, el('small', { text: rot }), el('strong', { text: val }));
  return el('section', { class: 'cartao resumo-semana' },
    el('h3', { class: 'rs-titulo', text: 'Resumo da semana' }),
    el('div', { class: 'rs-grade' },
      caixa('Valor da semana', 'R$ ' + reaisCurto(total), 'rs-total'),
      caixa('Já realizado', 'R$ ' + reaisCurto(feito), 'rs-feito'),
      caixa('Falta realizar', 'R$ ' + reaisCurto(Math.max(0, total - feito)), 'rs-falta'),
      caixa('Sessões', String(n), 'rs-n'),
      caixa('Vagas', String(vagas), 'rs-vagas')),
    el('p', { class: 'suave pequeno', text: 'Valor das sessões marcadas na agenda. "Já realizado" conta as sessões com presença marcada (veio, ou falta cobrada). Mensalidade fixa entra dividida pelas sessões do mês.' }));
}
// versão 142: rodapé de cada dia — pacientes marcados, vagas e consultas feitas
function vagasDoDia(d, doDia) {
  const dia = diaDaSemana(d), g = gradeDia(dia);
  if (!g || diaSemAtendimento(d)) return 0;
  const ocupadas = new Set(doDia.filter(o => !o.cancelada && !o.feriado).map(o => parseInt(o.hora) || 0));
  for (const x of cadastros) if (!x.arquivado) for (const o of ocorrenciasNoPeriodo(x, d, d)) if (!o.cancelada && !o.feriado) ocupadas.add(parseInt(o.hora) || 0);
  let n = 0;
  for (let h = g.de; h < g.ate; h++) {
    if (ocupadas.has(h)) continue;
    if (fixosSemPaciente().some(f => Number(f.dia) === dia && h >= f.de && h < f.ate)) continue;
    if (bloqueiosDia().some(b => b.data === d && Number(b.h) === h)) continue;
    n++;
  }
  return n;
}
function rodapeDia(d, doDia) {
  const marcados = doDia.filter(o => !o.cancelada && !o.feriado);
  const pres = o => atDaOcorrencia(o.c, o.data, o.hora)?.presenca;
  const feitas = marcados.filter(o => pres(o) === 'realizada').length;
  const faltas = marcados.filter(o => ['falta', 'tardia'].includes(pres(o))).length;
  const vagas = vagasDoDia(d, doDia);
  if (!marcados.length && !vagas) return null;
  const item = (n, um, varios, cls) => el('span', { class: 'rd-item ' + cls }, el('strong', { text: String(n) }), el('span', { text: n === 1 ? um : varios }));
  return el('div', { class: 'rodape-dia' },
    item(marcados.length, 'paciente', 'pacientes', 'rd-pac'),
    item(vagas, 'vaga', 'vagas', 'rd-vaga'),
    item(feitas, `feita de ${marcados.length}`, `feitas de ${marcados.length}`, 'rd-feita'),
    faltas ? item(faltas, 'falta', 'faltas', 'rd-falta') : null);
}
// versão 137: linhas da agenda no visual claro — hora | iniciais | nome | ›; horário que ficou vago vira "Horário disponível"
function ocupadoPorOutro(o) {
  return cadastros.some(x => x !== o.c && !x.arquivado && ocorrenciasNoPeriodo(x, o.data, o.data).some(y => !y.cancelada && !y.feriado && (parseInt(y.hora) || 0) === (parseInt(o.hora) || 0)));
}
function linhasDiaClaro(doDia, d, livresDia = []) {
  const out = [];
  // versão 139: todo horário vago do expediente aparece como "Horário disponível", na ordem das horas
  const hDe = o => parseInt(o.hora) || 0;
  const jaTem = new Set(doDia.map(hDe));
  const itens = [...doDia, ...livresDia.filter(h => !jaTem.has(h)).map(h => ({ vago: true, data: d, hora: `${String(h).padStart(2, '0')}:00` }))]
    .sort((a, b) => hDe(a) - hDe(b) || (a.vago ? 1 : 0) - (b.vago ? 1 : 0));
  for (const o of itens) {
    if (o.vago) {
      out.push(el('button', { type: 'button', class: 'ag-linha livre', onclick: () => dialogoVago(o) },
        el('span', { class: 'ag-hora', text: horaCurta(o.hora).replace(/^(\d)h/, '0$1h') }), icone('calendario'), el('strong', { class: 'ag-nome', text: 'Horário disponível' }), icone('seguinte')));
      continue;
    }
    const hora = el('span', { class: 'ag-hora', text: (horaCurta(o.hora) || '—').replace(/^(\d)h/, '0$1h') });
    if (o.cancelada) {
      const pra = (o.c.avulsos || []).find(a => a.remarcadaDe === o.data);
      // versão 140: tocar na faixa devolve a sessão para o horário original
      out.push(el('button', { type: 'button', class: 'ag-nota ag-nota-botao', 'aria-label': `Voltar ${o.c.nome} para este horário`, onclick: () => confirmarRestaurar(o) }, icone('repetir'), el('span', {}, el('strong', { text: o.c.nome }),
        el('span', { text: pra ? ` · remarcado para ${DIAS_LONGO[diaDaSemana(pra.data)].replace("-feira", "")}, ${dataCurta(pra.data).slice(0, 5)} às ${horaCurta(pra.hora)}` : ' · saiu deste dia' }),
        el('small', { class: 'ag-nota-dica', text: 'Toque para voltar a sessão para cá' }))));
      if (!ocupadoPorOutro(o)) out.push(el('button', { type: 'button', class: 'ag-linha livre', onclick: () => dialogoHorarioLivre(o, pra) }, hora, icone('calendario'), el('strong', { class: 'ag-nome', text: 'Horário disponível' }), icone('seguinte')));
      continue;
    }
    const etiqueta = o.feriado ? 'Feriado: vai para o fim da série' : o.avulsa ? (o.c.avulsos?.find(a => a.id === o.avulsa)?.remarcadaDe ? 'Remarcada' : 'Avulsa') : o.fixo ? 'Horário fixo' : 'Série';
    const conf = estadoConfirmacao(o.c, o.data, o.hora);
    // versão 146: a presença aparece também na agenda da semana (e dá para marcar ali mesmo)
    const pres = marcasDaOcorrencia(o).pres;
    out.push(el('button', { type: 'button', class: 'ag-linha' + (o.feriadoAviso ? ' aviso' : '') + (pres ? ' com-pres pres-' + pres : ''), onclick: () => acoesOcorrencia(o) }, hora, avatar(o.c),
      el('span', { class: 'ag-nome' }, el('strong', { text: o.c.nome }), el('small', { class: o.feriadoAviso ? 'texto-alerta' : 'suave', text: etiqueta + (o.feriadoAviso ? ` · ⚠️ ${o.feriadoAviso}` : '') + (conf && !pres ? ' · ' + ROTULO_CONF[conf] : '') }),
        pres ? el('span', { class: 'ag-pres-chip pres-' + pres, text: CHIP_PRESENCA[pres] || PRESENCA[pres] }) : null),
      icone('seguinte')));
    if (!pres && o.data <= hojeISO()) out.push(el('div', { class: 'ag-pres-botoes' },
      el('span', { class: 'suave pequeno', text: 'Presença:' }),
      el('button', { type: 'button', class: 'compacto pres-veio', text: '✅ Veio', onclick: () => definirPresencaLista(o, 'realizada') }),
      el('button', { type: 'button', class: 'compacto pres-falta', text: '⭕ Faltou', onclick: () => definirPresencaLista(o, 'falta') }),
      el('button', { type: 'button', class: 'compacto secundario', text: 'Outras…', onclick: () => acoesListaPaciente(o) })));
  }
  return out;
}
async function restaurarSessao(o) {
  const c = o.c, mesma = h => (parseInt(h) || 0) === (parseInt(o.hora) || 0);
  c.avulsos = (c.avulsos || []).filter(a => a.remarcadaDe !== o.data && !(a.data === o.data && mesma(a.hora)));
  c.excecoes = (c.excecoes || []).filter(x => !(x.data === o.data && mesma(x.hora)));
  c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora(); indicarStatus(`Sessão de ${primeiroNome(c.nome)} restaurada`); render(history.state);
}
async function confirmarRestaurar(o) {
  const pra = (o.c.avulsos || []).find(a => a.remarcadaDe === o.data);
  const quando = `${DIAS[diaDaSemana(o.data)]}, ${dataCurta(o.data).slice(0, 5)} às ${horaCurta(o.hora)}`;
  const outro = ocupadoPorOutro(o) && cadastros.find(x => x !== o.c && !x.arquivado && ocorrenciasNoPeriodo(x, o.data, o.data).some(y => !y.cancelada && !y.feriado && (parseInt(y.hora) || 0) === (parseInt(o.hora) || 0)));
  const ok = await dialogo({ titulo: `Voltar ${primeiroNome(o.c.nome)} para cá?`,
    texto: `A sessão volta para ${quando}${pra ? `, e sai de ${DIAS[diaDaSemana(pra.data)]}, ${dataCurta(pra.data).slice(0, 5)} às ${horaCurta(pra.hora)}` : ''}.` + (outro ? ` Atenção: ${outro.nome} já está marcado neste horário.` : ''),
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Voltar a sessão', valor: true, estilo: 'primario' }] });
  if (ok) await restaurarSessao(o);
}
async function dialogoHorarioLivre(o, pra) {
  const c = o.c, h = o.hi !== undefined ? horariosDe(c)[o.hi] : null;
  const r = await janela('Horário disponível', [
    el('p', { class: 'hl-quando', text: `${DIAS[diaDaSemana(o.data)]}, ${dataCurta(o.data).slice(0, 5)} às ${horaCurta(o.hora)}` }),
    el('div', { class: 'ag-nota' }, icone('repetir'), el('span', {}, el('strong', { text: c.nome }),
      el('span', { text: pra ? ` · remarcado para ${DIAS_LONGO[diaDaSemana(pra.data)].replace("-feira", "")}, ${dataCurta(pra.data).slice(0, 5)} às ${horaCurta(pra.hora)}.` : ' · saiu deste dia.' }))),
    el('button', { type: 'button', class: 'primario com-icone centralizado largo', onclick: () => { fecharDialogos(); agendamentoRasc = { pid: '', data: o.data, hora: o.hora || '', repetir: 'nao', sessoes: '1', extras: [], ajustado: true }; ir({ tela: 'agendar' }); } }, icone('mais'), el('span', { text: 'Agendar paciente' })),
    el('div', { class: 'botoes-linha' },
      el('button', { type: 'button', class: 'secundario com-icone', onclick: async () => { fecharDialogos(); await restaurarSessao(o); } }, icone('repetir'), el('span', { text: 'Restaurar sessão' })),
      el('button', { type: 'button', class: 'secundario com-icone', onclick: () => { fecharDialogos(); ir(modo === 'dono' ? { tela: 'ficha', id: c.id, aba: 'retomar' } : { tela: 'adm', id: c.id, aba: 'atendimentos' }); } }, icone('pessoa'), el('span', { text: 'Ver paciente' }))),
    h && el('button', { type: 'button', class: 'perigo-caixa', onclick: async () => {
      fecharDialogos();
      const ok = await dialogo({ titulo: 'Encerrar a série?', texto: `As sessões de ${primeiroNome(c.nome)} deixam de aparecer a partir de ${dataCurta(o.data)}, inclusive.`, botoes: [{ rotulo: 'Voltar', valor: null }, { rotulo: 'Encerrar', valor: true, estilo: 'perigo' }] });
      if (!ok) return; h.fim = o.data; c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora(); render(history.state);
    } }, icone('lixeira'), el('span', {}, el('strong', { text: 'Encerrar série' }), el('small', { text: 'Finaliza os atendimentos recorrentes deste paciente a partir desta data.' })))],
    [{ rotulo: 'Fechar', valor: null }]);
  return r;
}
async function acoesOcorrencia(o) {
  if (o.cancelada && document.documentElement.dataset.paleta === 'claro') return dialogoHorarioLivre(o, (o.c.avulsos || []).find(a => a.remarcadaDe === o.data));
  const c = o.c, h = o.hi !== undefined ? horariosDe(c)[o.hi] : null;
  const botoes = [{ rotulo: 'Fechar', valor: null }];
  if (o.cancelada) {
    if (!cadastros.some(x => x !== c && ocorrenciasNoPeriodo(x, o.data, o.data).some(y => !y.cancelada && !y.feriado && (parseInt(y.hora) || 0) === (parseInt(o.hora) || 0))))
      botoes.push({ rotulo: '➕ Agendar outro paciente neste horário', valor: 'ocupar', estilo: 'primario' });
    botoes.push({ rotulo: `Voltar a ter sessão de ${primeiroNome(c.nome)} neste dia`, valor: 'desfazer' });
  }
  else if (!o.feriado) {
    botoes.push({ rotulo: '🗑️ ' + (o.avulsa ? 'Excluir este agendamento' : 'Tirar só deste dia'), valor: o.avulsa ? 'excluir' : 'cancelar' });
    botoes.push({ rotulo: '🔁 Remarcar para um horário livre', valor: 'remarcar', estilo: o.feriadoAviso ? 'primario' : undefined });
  }
  if (h) botoes.push({ rotulo: 'Encerrar a série a partir daqui', valor: 'encerrar' });
  botoes.push({ rotulo: 'Abrir paciente', valor: 'abrir', estilo: 'primario' });
  const info = o.avulsa ? 'Sessão avulsa.' : h ? resumoSerie(c, h, o.hi).texto : '';
  const r = await janela(c.nome, [el('p', { text: `${dataComDia(o.data)}${o.hora ? ', ' + horaCurta(o.hora) : ''}` }), info && el('p', { class: 'suave pequeno', text: info }),
    o.feriado && el('p', { class: 'faixa', text: `${o.feriado}: não haverá sessão, e ela passa para o fim da série.` }),
    o.feriadoAviso && !o.cancelada && el('p', { class: 'faixa', text: `${o.feriadoAviso}. Escolha: tirar só deste dia, ou remarcar para um horário livre.` })], botoes);
  if (!r) return;
  if (r === 'ocupar') { agendamentoRasc = { pid: '', data: o.data, hora: o.hora || '', repetir: 'nao', sessoes: '1', extras: [], ajustado: true }; return ir({ tela: 'agendar' }); }
  if (r === 'abrir') return ir(modo === 'dono' ? { tela: 'ficha', id: c.id, aba: 'retomar' } : { tela: 'adm', id: c.id, aba: 'atendimentos' });
  if (r === 'cancelar' && !cancelado(c, o.data, o.hora)) { (c.excecoes ||= []).push({ data: o.data, hora: o.hora }); }
  if (r === 'desfazer') { c.excecoes = (c.excecoes || []).filter(x => !(x.data === o.data && (x.hora || '') === (o.hora || ''))); }
  if (r === 'excluir') { c.avulsos = (c.avulsos || []).filter(a => a.id !== o.avulsa); }
  if (r === 'encerrar') {
    const ok = await dialogo({ titulo: 'Encerrar a série?', texto: `As sessões de ${primeiroNome(c.nome)} deixam de aparecer a partir de ${dataCurta(o.data)}, inclusive. As anteriores ficam como estão.`,
      botoes: [{ rotulo: 'Voltar', valor: null }, { rotulo: 'Encerrar', valor: true, estilo: 'perigo' }] });
    if (!ok) return;
    h.fim = o.data;
  }
  if (r === 'remarcar') {
    const v = await escolherHorarioLivre(c, o);
    if (!v || !v[0]) return;
    return remarcarVarias(o, v[0], v[1] || o.hora);
  }
  salvarCadastro(c); render(history.state);
}

// versão 138/139: move uma sessão para outra data/hora sem duplicar (se for o horário fixo original, só restaura)
function moverOcorrencia(o, data, hNova) {
  const c = o.c, mesmaHora = (a, b) => (parseInt(a) || 0) === (parseInt(b) || 0);
  const remAvulsa = (o.avulsa && c.avulsos?.find(a => a.id === o.avulsa)) || null;
  const origem = remAvulsa?.remarcadaDe || o.data;
  if (o.avulsa) c.avulsos = (c.avulsos || []).filter(a => a.id !== o.avulsa);
  else if (!cancelado(c, o.data, o.hora)) (c.excecoes ||= []).push({ data: o.data, hora: o.hora });
  const fixoLa = (c.excecoes || []).find(x => x.data === data && mesmaHora(x.hora, hNova));
  if (fixoLa) c.excecoes = c.excecoes.filter(x => x !== fixoLa);
  else if (!(c.avulsos || []).some(a => a.data === data && mesmaHora(a.hora, hNova)))
    (c.avulsos ||= []).push({ id: crypto.randomUUID(), data, hora: hNova, remarcadaDe: origem });
  c.atualizadoEm = agoraISO();
}
// versão 141: remarcar uma ou várias semanas seguidas (30 dias, 60 dias...) ou mudar o horário fixo,
// mostrando quem já está no novo horário em cada semana
const mesmaHoraH = (a, b) => (parseInt(a) || 0) === (parseInt(b) || 0);
function quemOcupa(c, data, hora) {
  for (const x of cadastros) { if (x === c || x.arquivado) continue;
    const y = ocorrenciasNoPeriodo(x, data, data).find(y => !y.cancelada && !y.feriado && mesmaHoraH(y.hora, hora));
    if (y) return y; }
  return null;
}
function planoRemarcar(o, data, hora, semanas) {
  const plano = [];
  for (let k = 0; k < semanas; k++) {
    const od = somarDias(o.data, 7 * k), td = somarDias(data, 7 * k);
    const orig = k === 0 ? o : ocorrenciasNoPeriodo(o.c, od, od).find(y => !y.cancelada && !y.feriado && mesmaHoraH(y.hora, o.hora));
    if (!orig) continue;
    plano.push({ orig, data: td, hora, ocupa: quemOcupa(o.c, td, hora), feriado: diaSemAtendimento(td)?.nome || null });
  }
  return plano;
}
async function remarcarVarias(o, data, hora) {
  const c = o.c, h = o.hi !== undefined ? horariosDe(c)[o.hi] : null, serie = !!h;
  let semanas = 1, sempre = false;
  if (serie) {
    const r = await dialogo({ titulo: `Remarcar ${primeiroNome(c.nome)}`, texto: `De ${DIAS[diaDaSemana(o.data)]}, ${dataCurta(o.data).slice(0, 5)} às ${horaCurta(o.hora)} para ${DIAS[diaDaSemana(data)]}, ${dataCurta(data).slice(0, 5)} às ${horaCurta(hora)}. Quantas semanas?`,
      botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Só esta sessão', valor: '1', estilo: 'primario' }, { rotulo: '4 semanas seguidas (30 dias)', valor: '4' }, { rotulo: '8 semanas seguidas (60 dias)', valor: '8' }, { rotulo: 'Outro número de semanas', valor: 'outro' },
        ...(o.fixo ? [{ rotulo: 'Mudar o horário fixo daqui para frente', valor: 'sempre' }] : [])] });
    if (!r) return;
    if (r === 'outro') {
      const n = await dialogo({ titulo: 'Quantas semanas seguidas?', campos: [{ rotulo: 'Número de semanas', tipo: 'number', valor: '6' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Continuar', valor: true, estilo: 'primario' }] });
      if (!n) return; semanas = Math.max(1, Math.min(52, parseInt(Array.isArray(n) ? n[0] : n) || 1));
    } else if (r === 'sempre') { sempre = true; semanas = 8; }
    else semanas = Number(r);
  }
  return revisarRemarcacao(o, data, hora, semanas, sempre, null);
}
async function revisarRemarcacao(o, data, hora, semanas, sempre, pular) {
  const c = o.c, plano = planoRemarcar(o, data, hora, semanas);
  pular ||= new Set(plano.filter(p => p.ocupa).map(p => p.data));   // semana com conflito começa desmarcada
  const conflitos = plano.filter(p => p.ocupa).length;
  if (plano.length === 1 && !conflitos && !sempre) { moverOcorrencia(o, data, hora); salvarCadastro(c); await salvarAgora(); render(history.state); return; }
  const fmt = (d, hh) => `${DIAS[diaDaSemana(d)].slice(0, 3)} ${dataCurta(d).slice(0, 5)} ${horaCurta(hh)}`;
  let acao = null, sair;
  const saida = new Promise(res => { sair = res; });
  const linhas = plano.map(p => {
    const marca = el('input', { type: 'checkbox', 'aria-label': `Remarcar ${fmt(p.orig.data, p.orig.hora)}` });
    marca.checked = !pular.has(p.data);
    marca.addEventListener('change', () => { if (marca.checked) pular.delete(p.data); else pular.add(p.data); });
    return el('div', { class: 'rem-linha' + (p.ocupa ? ' conflito' : '') },
      el('label', { class: 'rem-topo' }, marca, el('span', { text: `${fmt(p.orig.data, p.orig.hora)}  →  ${fmt(p.data, p.hora)}` })),
      p.feriado && el('small', { class: 'texto-alerta', text: `⚠️ Feriado: ${p.feriado}` }),
      p.ocupa && el('div', { class: 'rem-aviso' },
        el('small', { class: 'texto-alerta', text: `⚠️ ${p.ocupa.c.nome} já está marcado neste horário` }),
        el('button', { type: 'button', class: 'secundario compacto', text: `Mexer em ${primeiroNome(p.ocupa.c.nome)}`, onclick: () => { acao = p.ocupa; fecharDialogos(); sair(null); } })));
  });
  const r = await Promise.race([saida, janela(sempre ? `Novo horário fixo de ${primeiroNome(c.nome)}` : `Remarcar ${primeiroNome(c.nome)}`, [
    el('p', { class: 'suave pequeno', text: sempre ? `A partir de ${dataCurta(data)}, toda ${DIAS_LONGO[diaDaSemana(data)].toLowerCase()} às ${horaCurta(hora)}. Abaixo, as próximas 8 semanas.` : 'Desmarque a semana que não deve mudar.' }),
    conflitos ? el('p', { class: 'faixa', text: `⚠️ Em ${conflitos} ${conflitos === 1 ? 'semana já tem' : 'semanas já tem'} outro paciente no novo horário. Essas semanas ficam desmarcadas — toque em "Mexer em…" para remarcar ou tirar o outro paciente.` }) : null,
    ...linhas], [{ rotulo: 'Cancelar', valor: null }, { rotulo: sempre ? 'Mudar horário fixo' : 'Remarcar', valor: true, estilo: 'primario' }])]);
  if (acao) {
    const antes = new Set(plano.filter(p => p.ocupa).map(p => p.data));
    await acoesOcorrencia(acao);
    // semana que ficou livre depois de mexer no outro paciente volta a ficar marcada
    for (const p of planoRemarcar(o, data, hora, semanas)) if (antes.has(p.data) && !p.ocupa) pular.delete(p.data);
    return revisarRemarcacao(o, data, hora, semanas, sempre, pular);
  }
  if (!r) return;
  if (sempre) {
    const h = horariosDe(c)[o.hi], novo = { ...h, dia: diaDaSemana(data), hora, desde: data };
    delete novo.fim; delete novo.fimAntes;
    h.fim = o.data;
    (c.horarios ||= []).push(novo);
    // semanas desmarcadas (conflito): o paciente fica fora desse dia no horário novo
    for (const d of pular) (c.excecoes ||= []).push({ data: d, hora });
  } else {
    for (const p of plano) if (!pular.has(p.data)) moverOcorrencia(p.orig, p.data, p.hora);
  }
  c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora();
  const n = plano.filter(p => !pular.has(p.data)).length;
  indicarStatus(sempre ? `Horário fixo de ${primeiroNome(c.nome)} mudado` : `${n} ${n === 1 ? 'sessão remarcada' : 'sessões remarcadas'}`);
  render(history.state);
}
// versão 139: toque num horário vago da agenda — agendar alguém ou trazer uma sessão de outro dia
async function dialogoVago(v) {
  const quando = `${DIAS[diaDaSemana(v.data)]}, ${dataCurta(v.data).slice(0, 5)} às ${horaCurta(v.hora)}`;
  const r = await janela('Horário disponível', [el('p', { class: 'hl-quando', text: quando }),
    el('button', { type: 'button', class: 'primario com-icone centralizado largo', onclick: () => { fecharDialogos(); agendamentoRasc = { pid: '', data: v.data, hora: v.hora, repetir: 'nao', sessoes: '1', extras: [], ajustado: true }; ir({ tela: 'agendar' }); } }, icone('mais'), el('span', { text: 'Agendar paciente' })),
    el('button', { type: 'button', class: 'secundario com-icone centralizado largo', onclick: () => { fecharDialogos(); trazerSessaoPara(v); } }, icone('repetir'), el('span', { text: 'Remarcar uma sessão para cá' }))],
    [{ rotulo: 'Fechar', valor: null }]);
  return r;
}
async function trazerSessaoPara(v) {
  const seg = segundaDaSemana(v.data), hoje = hojeISO();
  const ocs = cadastros.filter(c => !c.arquivado).flatMap(c => ocorrenciasNoPeriodo(c, seg, somarDias(seg, 13)))
    .filter(o => !o.cancelada && !o.feriado && o.data >= hoje && !(o.data === v.data && (parseInt(o.hora) || 0) === (parseInt(v.hora) || 0)))
    .sort((a, b) => a.data.localeCompare(b.data) || a.hora.localeCompare(b.hora));
  const busca = el('input', { type: 'search', placeholder: 'Procurar paciente', 'aria-label': 'Procurar paciente' });
  const caixa = el('div', { class: 'pilha-pequena' });
  const desenhar = () => {
    const t = semAcento(busca.value);
    const lista = ocs.filter(o => !t || semAcento(o.c.nome).includes(t)).slice(0, 40);
    caixa.replaceChildren(...(lista.length ? lista.map(o => el('button', { type: 'button', class: 'ag-linha', onclick: async () => {
      fecharDialogos();
      moverOcorrencia(o, v.data, v.hora); salvarCadastro(o.c); await salvarAgora();
      indicarStatus(`${primeiroNome(o.c.nome)} remarcado para ${DIAS[diaDaSemana(v.data)]}, ${horaCurta(v.hora)}`); render(history.state);
    } }, el('span', { class: 'ag-hora', text: horaCurta(o.hora) }), avatar(o.c),
      el('span', { class: 'ag-nome' }, el('strong', { text: o.c.nome }), el('small', { class: 'suave', text: `${DIAS[diaDaSemana(o.data)]}, ${dataCurta(o.data).slice(0, 5)}` })), icone('seguinte')))
      : [el('p', { class: 'suave', text: 'Nenhuma sessão encontrada.' })]));
  };
  busca.addEventListener('input', desenhar); desenhar();
  await janela(`Trazer para ${DIAS[diaDaSemana(v.data)]}, ${dataCurta(v.data).slice(0, 5)} às ${horaCurta(v.hora)}`,
    [el('p', { class: 'suave pequeno', text: 'Escolha a sessão que vai mudar para este horário (desta semana e da próxima).' }), busca, caixa], [{ rotulo: 'Cancelar', valor: null }]);
}
// Versão 134: horários livres da semana (expediente − sessões marcadas − compromissos − feriados)
function horariosLivres(seg) {
  const ocupados = new Set();
  for (const c of cadastros.filter(c => !c.arquivado)) for (const o of ocorrenciasNoPeriodo(c, seg, somarDias(seg, 6)))
    if (!o.cancelada && !o.feriado) ocupados.add(`${o.data} ${String(parseInt(o.hora) || 0).padStart(2, '0')}`);
  const hoje = hojeISO(), agoraH = new Date().getHours(), out = [];
  for (let i = 0; i < 7; i++) {
    const d = somarDias(seg, i), dia = diaDaSemana(d), g = gradeDia(dia);
    if (!g || diaSemAtendimento(d) || d < hoje) continue;
    const hs = [];
    for (let h = g.de; h < g.ate; h++) {
      if (d === hoje && h <= agoraH) continue;
      if (ocupados.has(`${d} ${String(h).padStart(2, '0')}`)) continue;
      if (fixosSemPaciente().some(f => Number(f.dia) === dia && h >= f.de && h < f.ate)) continue;
      if (bloqueiosDia().some(b => b.data === d && Number(b.h) === h)) continue;
      hs.push(h);
    }
    if (hs.length) out.push({ d, hs });
  }
  return out;
}
function escolherHorarioLivre(c, o) {
  return new Promise(resolve => {
    let seg = segundaDaSemana(o.data);
    const caixa = el('div', { class: 'pilha-pequena' });
    let ocupado = false;
    const fim = v => { ocupado = true; fecharDialogos(); resolve(v); };
    const desenhar = () => {
      const livres = horariosLivres(seg);
      caixa.replaceChildren(
        el('div', { class: 'botoes-linha' },
          el('button', { type: 'button', class: 'secundario compacto', text: '‹ Semana anterior', onclick: () => { seg = somarDias(seg, -7); desenhar(); } }),
          el('strong', { text: `${dataCurta(seg).slice(0, 5)} a ${dataCurta(somarDias(seg, 5)).slice(0, 5)}` }),
          el('button', { type: 'button', class: 'secundario compacto', text: 'Próxima ›', onclick: () => { seg = somarDias(seg, 7); desenhar(); } })),
        ...(livres.length ? livres.map(({ d, hs }) => el('div', { class: 'livres-dia' }, el('strong', { text: `${DIAS[diaDaSemana(d)]}, ${dataCurta(d).slice(0, 5)}` }),
          el('div', { class: 'chips' }, hs.map(h => el('button', { type: 'button', class: 'chip acao', text: `${h}h`, onclick: () => fim([d, `${String(h).padStart(2, '0')}:00`]) })))))
          : [el('p', { class: 'suave', text: 'Nenhum horário livre nesta semana.' })]),
        el('button', { type: 'button', class: 'link', text: 'Outra data ou horário (digitar)', onclick: async () => {
          ocupado = true; fecharDialogos();
          const v = await dialogo({ titulo: 'Remarcar', texto: `Nova data e horário para a sessão de ${dataComDia(o.data)}.`,
            campos: [{ rotulo: 'Nova data', tipo: 'date' }, { rotulo: 'Novo horário', tipo: 'time' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Remarcar', valor: true, estilo: 'primario' }] });
          resolve(v);
        } }));
    };
    desenhar();
    janela(`Remarcar ${c.nome}`, [el('p', { class: 'suave pequeno', text: `Sessão de ${dataComDia(o.data)}${o.hora ? ', ' + horaCurta(o.hora) : ''}. Toque num horário livre (pelo seu expediente, sem sessões nem compromissos).` }), caixa],
      [{ rotulo: 'Cancelar', valor: null }]).then(v => { if (!ocupado) resolve(null); });
  });
}
// ---------- Novo agendamento ----------
let agendamentoRasc = null;
function telaAgendar(pid) {
  const r = agendamentoRasc ||= { pid: pid || '', data: hojeISO(), hora: '', repetir: 'semanal', sessoes: String(MAX_SESSOES_SERIE), extras: [] };
  if (pid && !r.pid) r.pid = pid;
  r.extras ||= [];
  if (!r.ajustado && r.pid) { // o padrão segue a frequência do paciente
    const f = freqDe(cadastroDe(r.pid) || {});
    r.repetir = f === 'quinzenal' ? 'quinzenal' : f.startsWith('variavel') ? 'varios' : 'semanal';
    r.ajustado = true;
  }
  const ativos = cadastros.filter(c => !c.arquivado).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const previa = el('p', { class: 'suave' });
  const desenharPrevia = () => {
    const c = cadastroDe(r.pid);
    if (!c || !r.data) { previa.textContent = 'Escolha o paciente e a data.'; return; }
    const conf = conflitosDoRascunho(r);
    const aviso = conf.length ? ` ⚠️ Horário ocupado: ${conf.slice(0, 3).map(o => `${dataCurta(o.data).slice(0, 5)} ${horaCurta(o.hora)} (${o.c.nome})`).join('; ')}${conf.length > 3 ? ` e mais ${conf.length - 3}` : ''}.` : '';
    if (r.repetir === 'nao' || r.repetir === 'varios') {
      const ds = datasDoRascunho(r);
      previa.textContent = (ds.length === 1 ? `Sessão em ${dataComDia(ds[0].data)}${ds[0].hora ? ', ' + horaCurta(ds[0].hora) : ''}.` : `${ds.length} sessões: ${ds.map(d => dataCurta(d.data).slice(0, 5) + (d.hora ? ' ' + horaCurta(d.hora) : '')).join(', ')}.`) +
        ds.filter(d => diaSemAtendimento(d.data)).map(d => ` Atenção: ${dataCurta(d.data).slice(0, 5)} é ${diaSemAtendimento(d.data).nome}.`).join('') + aviso;
      return;
    }
    const n = Math.min(MAX_SESSOES_SERIE, Math.max(1, Math.round(Number(r.sessoes)) || 1));
    const h = { dia: diaDaSemana(r.data), hora: r.hora, inicio: r.data, sessoes: n, freq: r.repetir === 'quinzenal' ? 2 : 1 };
    const lista = datasSerie(c, h, -1), puladas = lista.filter(o => o.feriado);
    const ultima = lista.filter(o => !o.feriado).pop()?.data;
    previa.textContent = `${n} ${n === 1 ? 'sessão' : 'sessões'}, ${DIAS[h.dia].toLowerCase()}${r.hora ? ' às ' + horaCurta(r.hora) : ''}, ${h.freq === 2 ? 'a cada 15 dias' : 'toda semana'}, de ${dataCurta(r.data)} até ${ultima ? dataCurta(ultima) : '—'}.` +
      (puladas.length ? ` ${puladas.length === 1 ? 'Um feriado foi pulado' : `${puladas.length} feriados foram pulados`} (${puladas.map(o => dataCurta(o.data).slice(0, 5)).join(', ')}); a série foi estendida.` : '') + aviso;
  };
  const sel = el('select', { 'aria-label': 'Paciente' }, el('option', { value: '', text: 'Escolha o paciente' }),
    el('option', { value: '__novo', text: '+ Paciente que não está na lista (escrever o nome)' }), ativos.map(c => el('option', { value: c.id, text: c.nome })));
  sel.value = r.pid;
  sel.addEventListener('change', async () => {
    if (sel.value === '__novo') {
      const c = await pacienteRapido();
      sel.value = r.pid;
      if (!c) return;
      r.pid = c.id; r.ajustado = false; telaAgendar(); return;
    }
    r.pid = sel.value; r.ajustado = false; telaAgendar();
  });
  const campoSessoes = el('label', { class: 'campo', hidden: r.repetir === 'nao' || r.repetir === 'varios' }, el('span', { text: `Número de sessões (1 a ${MAX_SESSOES_SERIE})` }),
    el('input', { type: 'number', min: '1', max: String(MAX_SESSOES_SERIE), inputmode: 'numeric', value: r.sessoes, oninput: e => { r.sessoes = e.target.value; desenharPrevia(); } }));
  const listaExtras = el('div', { class: 'pilha-pequena', hidden: r.repetir !== 'varios' });
  const desenharExtras = () => listaExtras.replaceChildren(
    ...r.extras.map((x, i) => el('div', { class: 'grade duas' },
      el('label', { class: 'campo' }, el('span', { text: `Dia ${i + 2}` }), el('input', { type: 'date', value: x.data, onchange: e => { x.data = e.target.value; desenharPrevia(); } })),
      el('label', { class: 'campo' }, el('span', { text: 'Horário' }), el('input', { type: 'time', value: x.hora, onchange: e => { x.hora = e.target.value; desenharPrevia(); } })))),
    el('button', { type: 'button', class: 'link com-icone', onclick: () => { const ult = r.extras[r.extras.length - 1] || { data: r.data, hora: r.hora }; r.extras.push({ data: ult.data ? somarDias(ult.data, 7) : '', hora: ult.hora || r.hora }); desenharExtras(); desenharPrevia(); } }, icone('mais'), el('span', { text: 'Adicionar outro dia' })),
    r.extras.length ? el('button', { type: 'button', class: 'link', text: 'Remover o último dia', onclick: () => { r.extras.pop(); desenharExtras(); desenharPrevia(); } }) : null);
  desenharExtras();
  const repetir = segmentoEscolha({ nao: 'Uma vez', varios: 'Vários dias', semanal: 'Semanal', quinzenal: 'Quinzenal' }, r.repetir, k => { r.repetir = k; campoSessoes.hidden = k === 'nao' || k === 'varios'; listaExtras.hidden = k !== 'varios'; desenharPrevia(); }, 'quatro');
  mostrar(
    cabecalho('Novo agendamento', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      cartao('Paciente', 'pessoa', el('label', { class: 'campo' }, el('span', { text: 'Paciente' }), sel),
        !ativos.length && el('p', { class: 'suave pequeno', text: 'Cadastre o paciente primeiro, pelo botão + da tela inicial.' })),
      cartao('Quando', 'calendario', el('div', { class: 'grade duas' },
        el('label', { class: 'campo' }, el('span', { text: 'Primeira sessão' }), el('input', { type: 'date', value: r.data, onchange: e => { r.data = e.target.value; desenharPrevia(); } })),
        el('label', { class: 'campo' }, el('span', { text: 'Horário' }), el('input', { type: 'time', value: r.hora, onchange: e => { r.hora = e.target.value; desenharPrevia(); } })))),
      cartao('Repetir', 'retomar', repetir, campoSessoes, listaExtras),
      cartao('Resumo', 'texto', previa)),
    el('button', { type: 'button', class: 'fab estendido', onclick: salvarAgendamento }, icone('calendario'), el('span', { text: 'Agendar' })));
  desenharPrevia();
}
async function salvarAgendamento() {
  const r = agendamentoRasc, c = r && cadastroDe(r.pid);
  if (!c) return aviso('Falta o paciente', 'Escolha o paciente.');
  if (!r.data) return aviso('Falta a data', 'Escolha a data da primeira sessão.');
  if (!r.hora) return aviso('Falta o horário', 'Escolha o horário da sessão.');
  const conf = conflitosDoRascunho(r);
  if (conf.length) {
    const ok = await dialogo({ titulo: 'Horário ocupado', texto: conf.slice(0, 6).map(o => `${dataComDia(o.data)}, ${horaCurta(o.hora)}: ${o.c.nome}`).join('\n') + (conf.length > 6 ? `\n… e mais ${conf.length - 6}.` : ''),
      botoes: [{ rotulo: 'Voltar', valor: null }, { rotulo: 'Agendar mesmo assim', valor: true, estilo: 'primario' }] });
    if (!ok) return;
  }
  if (r.repetir === 'nao' || r.repetir === 'varios') {
    for (const d of datasDoRascunho(r)) (c.avulsos ||= []).push({ id: crypto.randomUUID(), data: d.data, hora: d.hora });
  }
  else {
    const n = Math.min(MAX_SESSOES_SERIE, Math.max(1, Math.round(Number(r.sessoes)) || 1));
    (c.horarios ||= []).push({ dia: diaDaSemana(r.data), hora: r.hora, inicio: r.data, sessoes: n, freq: r.repetir === 'quinzenal' ? 2 : 1 });
  }
  salvarCadastro(c); await salvarAgora();
  agendamentoRasc = null;
  history.back();
}

// ---------- Feriados e dias sem atendimento ----------
function telaFeriados(ano) {
  ano = Number(ano) || Number(hojeISO().slice(0, 4));
  const cfg = cfgAgenda();
  const lista = feriadosDoAno(ano).map(fr => el('label', { class: 'marcar largo' },
    el('input', { type: 'checkbox', checked: feriadoAtivo(fr), onchange: e => { cfg.feriados[fr.id] = e.target.checked; salvarPerfil(); } }),
    el('span', { text: `${dataCurta(fr.data).slice(0, 5)} (${diaSemana(fr.data)}) · ${fr.nome} · ${fr.tipo}` })));
  const nova = { de: '', ate: '', nome: '' };
  const folgas = cfg.folgas.slice().sort((a, b) => (a.de || '').localeCompare(b.de || '')).map(f => el('div', { class: 'pag-linha' },
    el('span', { class: 'pag-info' }, el('strong', { text: f.nome || 'Sem atendimento' }),
      el('span', { class: 'suave', text: f.ate && f.ate !== f.de ? `${dataCurta(f.de)} a ${dataCurta(f.ate)}` : dataCurta(f.de) })),
    botaoIcone('Remover', 'lixeira', () => { cfg.folgas = cfg.folgas.filter(x => x !== f); salvarPerfil(); telaFeriados(ano); })));
  mostrar(
    cabecalho('Feriados e dias sem atendimento', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'secundario compacto', text: `‹ ${ano - 1}`, onclick: () => telaFeriados(ano - 1) }),
        el('strong', { text: String(ano) }),
        el('button', { type: 'button', class: 'secundario compacto', text: `${ano + 1} ›`, onclick: () => telaFeriados(ano + 1) })),
      cartao(`Feriados de ${ano}`, 'calendario',
        el('p', { class: 'suave pequeno', text: 'Marcados: não há sessão, e a sessão da série passa para o fim. As datas são calculadas no próprio aparelho. Para conferir, as fontes oficiais são a portaria anual do governo federal e o decreto da Prefeitura do Rio.' }),
        el('div', { class: 'grade' }, lista)),
      cartao('Suas datas (férias, recesso, congressos)', 'pessoa',
        folgas.length ? folgas : el('p', { class: 'suave pequeno', text: 'Nenhuma data cadastrada.' }),
        el('div', { class: 'grade duas' },
          el('label', { class: 'campo' }, el('span', { text: 'De' }), el('input', { type: 'date', onchange: e => { nova.de = e.target.value; } })),
          el('label', { class: 'campo' }, el('span', { text: 'Até (opcional)' }), el('input', { type: 'date', onchange: e => { nova.ate = e.target.value; } }))),
        el('label', { class: 'campo' }, el('span', { text: 'Descrição' }), el('input', { type: 'text', placeholder: 'Ex.: férias', oninput: e => { nova.nome = e.target.value; } })),
        el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => {
          if (!nova.de) return aviso('Falta a data', 'Escolha ao menos a data inicial.');
          cfg.folgas.push({ id: crypto.randomUUID(), de: nova.de, ate: nova.ate && nova.ate >= nova.de ? nova.ate : nova.de, nome: nova.nome.trim() });
          salvarPerfil(); telaFeriados(ano);
        } }, icone('mais'), el('span', { text: 'Adicionar' }))),
      el('p', { class: 'suave pequeno', text: `O aviso aparece na tela inicial ${DIAS_AVISO_FERIADO} dias antes de cada feriado ou data sem atendimento em que haja pacientes agendados.` })));
}

// ---------- Versão 12: enviar a nota fiscal ao paciente pelo WhatsApp ----------
// O Android exige escolher o contato quando se envia um arquivo; a mensagem vai junto e também fica copiada.
function mensagemNota(c, d, g) {
  const numero = (g?.nf?.numero || '').trim();
  const ref = g?.data ? nomeMes(g.data.slice(0, 7)).toLowerCase() : '';
  if (d?.modelo === 'recibo') return `Olá, ${primeiroNome(c.nome)}! Segue o recibo${ref ? ` referente às sessões de ${ref}` : ''}. Qualquer dúvida, estou à disposição.`;
  return `Olá, ${primeiroNome(c.nome)}! Segue a nota fiscal${numero ? ' nº ' + numero : ''}${ref ? ` referente às sessões de ${ref}` : ''}. Qualquer dúvida, estou à disposição.`;
}
async function enviarNotaWhatsApp(c, d, g) {
  const texto = mensagemNota(c, d, g);
  try { await navigator.clipboard?.writeText(texto); } catch { }
  const ok = await dialogo({ titulo: `Enviar ${d?.modelo === 'recibo' ? 'recibo' : 'nota'} para ${c.nome}`,
    texto: `Vai abrir a lista de compartilhamento: escolha o WhatsApp e depois ${primeiroNome(c.nome)}. A mensagem vai junto; se não aparecer, é só colar, porque ela já está copiada.`,
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Abrir WhatsApp', valor: true, estilo: 'primario' }] });
  if (!ok) return;
  let bytes;
  try { bytes = await lerConteudo(d); } catch { return aviso('Arquivo não encontrado', 'Não consegui abrir a nota guardada.'); }
  const arquivo = new File([bytes], d.nome || 'nota-fiscal.pdf', { type: d.mime || 'application/pdf' });
  const dados = { files: [arquivo], text: texto, title: d.descricao || 'Nota fiscal' };
  const podeComTexto = navigator.canShare?.(dados);
  if (podeComTexto || navigator.canShare?.({ files: [arquivo] })) {
    liberarSaidaTemporaria();
    try { await navigator.share(podeComTexto ? dados : { files: [arquivo], title: dados.title }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  await salvarNoAparelho(d, bytes);
  const n = numeroWhats(c.telefone);
  if (n) abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(texto)}`);
  aviso('Nota salva no aparelho', 'Não deu para anexar direto. A nota foi salva nos Downloads: no WhatsApp, toque no clipe e anexe o arquivo.');
}

// ---------- Versão 13: agenda do mês ----------
function telaAgendaMes(ym) {
  ym = ym || hojeISO().slice(0, 7);
  const hoje = hojeISO(), primeiro = ym + '-01';
  const inicio = segundaDaSemana(primeiro);
  const ultimoDoMes = somarDias(somarMeses(ym, 1) + '-01', -1);
  const fim = somarDias(segundaDaSemana(ultimoDoMes), 6);
  const ocs = cadastros.filter(c => !c.arquivado).flatMap(c => ocorrenciasNoPeriodo(c, inicio, fim));
  const validas = d => ocs.filter(o => o.data === d && !o.feriado && !o.cancelada).sort((a, b) => a.hora.localeCompare(b.hora) || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
  let totalMes = 0, feriadosMes = 0;
  const celulas = [];
  for (let d = inicio; d <= fim; d = somarDias(d, 1)) {
    const doMes = d.slice(0, 7) === ym, sem = diaSemAtendimento(d), lista = validas(d);
    if (doMes) { totalMes += lista.length; if (sem) feriadosMes++; }
    const estilo = ['min-height:58px', 'padding:4px 5px', 'border-radius:10px', 'text-align:left', 'display:flex', 'flex-direction:column', 'gap:2px',
      'border:' + (d === hoje ? '2px solid currentColor' : '1px solid rgba(128,128,128,.25)'),
      'background:' + (sem ? 'rgba(198,40,40,.12)' : 'transparent'), doMes ? '' : 'opacity:.35'].filter(Boolean).join(';');
    celulas.push(el('button', { type: 'button', style: estilo, 'aria-label': `${dataComDia(d)}: ${sem ? sem.nome + '. ' : ''}${lista.length} ${lista.length === 1 ? 'sessão' : 'sessões'}`,
      onclick: () => abrirDiaDoMes(d, lista, sem) },
      el('span', { style: 'font-weight:600', text: String(Number(d.slice(8))) }),
      lista.length ? el('span', { style: 'font-size:.8em;font-weight:700', text: `${lista.length} ${lista.length === 1 ? 'sessão' : 'sessões'}` }) : null,
      sem ? el('span', { style: 'font-size:.7em;line-height:1.1', text: sem.nome }) : null));
  }
  const cab = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map(t => el('span', { class: 'suave pequeno', style: 'text-align:center', text: t }));
  mostrar(
    cabecalho('Agenda', { voltar: true, sub: nomeMes(ym), acoes: [botaoIcone('Feriados e dias sem atendimento', 'ajustes', () => ir({ tela: 'feriados' }))] }),
    el('div', { class: 'conteudo pilha' },
      cartaoAvisosAgenda(),
      segmentoEscolha({ semana: 'Semana', lista: 'Lista', mes: 'Mês' }, 'mes', k => { if (k === 'semana') ir({ tela: 'agenda', semana: ym === hoje.slice(0, 7) ? hoje : primeiro }, false); if (k === 'lista') ir({ tela: 'listaSemana', semana: ym === hoje.slice(0, 7) ? hoje : primeiro }, false); }),
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'secundario compacto', text: '‹ Mês anterior', onclick: () => ir({ tela: 'agendaMes', ym: somarMeses(ym, -1) }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Este mês', onclick: () => ir({ tela: 'agendaMes' }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Próximo ›', onclick: () => ir({ tela: 'agendaMes', ym: somarMeses(ym, 1) }, false) })),
      el('p', { class: 'suave pequeno', text: `${totalMes} ${totalMes === 1 ? 'sessão agendada' : 'sessões agendadas'} em ${nomeMes(ym).toLowerCase()}${feriadosMes ? ` · ${feriadosMes} ${feriadosMes === 1 ? 'dia sem atendimento' : 'dias sem atendimento'}` : ''}. Toque num dia para ver os horários.` }),
      el('div', { style: 'display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px' }, cab, celulas)),
    el('button', { type: 'button', class: 'fab estendido', onclick: () => { agendamentoRasc = null; ir({ tela: 'agendar' }); } }, icone('mais'), el('span', { text: 'Novo agendamento' })));
}
async function abrirDiaDoMes(d, lista, sem) {
  const botoes = lista.map((o, i) => ({ rotulo: `${horaCurta(o.hora) || '—'}  ${o.c.nome}`, valor: String(i) }));
  botoes.push({ rotulo: 'Ver a semana', valor: 'semana' }, { rotulo: 'Fechar', valor: null, estilo: 'primario' });
  const r = await janela(dataComDia(d), [
    sem && el('p', { class: 'faixa', text: `${sem.feriado ? 'Feriado' : 'Sem atendimento'}: ${sem.nome}` }),
    el('p', { class: 'suave pequeno', text: lista.length ? 'Toque num horário para cancelar, remarcar ou abrir o paciente.' : 'Nenhuma sessão neste dia.' })], botoes);
  if (r === 'semana') return ir({ tela: 'agenda', semana: d });
  if (r !== null && r !== undefined && lista[Number(r)]) acoesOcorrencia(lista[Number(r)]);
}

// ---------- Versão 15: sincronizar pelo Google Drive (botão nos dois aparelhos) ----------
// Cada aparelho guarda na pasta compartilhada um arquivo seu, cifrado com a senha dos arquivos,
// só com a parte administrativa (registros "x:"). Ao sincronizar: lê o do outro, junta, e grava o seu.
const ARQ_SYNC = { dono: 'consultorio-sync-principal.cifrado.txt', adm: 'consultorio-sync-administrativo.cifrado.txt', celular: 'consultorio-sync-celular.cifrado.txt' };
// Versão 99: três aparelhos. Cada um grava o próprio arquivo e lê os de todos os outros.
const ehArquivoSync = nome => /^consultorio-sync-[\w-]+\.cifrado\.txt$/.test(nome || '');
const meuArquivoSync = () => modo === 'adm' ? ARQ_SYNC.adm : papelAparelho === 'celular' ? ARQ_SYNC.celular : ARQ_SYNC.dono;
const NOMES_PAPEL = { principal: 'Tablet (aparelho principal)', celular: 'Meu celular (segundo aparelho)' };
async function escolherPapelAparelho(primeiraVez = false) {
  const r = await janela('Qual é este aparelho?', [
    el('p', { class: 'suave pequeno', text: (primeiraVez ? 'Este aparelho ainda não sincronizou. ' : '') + 'O tablet é o aparelho principal. No celular, escolha "Meu celular": ele recebe e envia só a parte administrativa (pacientes, agenda, pagamentos, recados). Fichas e anotações de sessão não passam de um aparelho para o outro.' })],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: NOMES_PAPEL.principal, valor: 'principal', estilo: papelAparelho === 'principal' ? 'primario' : undefined },
      { rotulo: NOMES_PAPEL.celular, valor: 'celular', estilo: papelAparelho !== 'principal' ? 'primario' : undefined }]);
  if (!r) return null;
  papelAparelho = r; await Cofre.salvar('x:aparelho', { papel: r, em: agoraISO() });
  if (!primeiraVez) render(history.state);
  return r;
}
const idDaPasta = link => ((link || '').match(/folders\/([\w-]{20,})/) || [])[1] || idDoLink(link);
function botaoSincronizar() {
  if (!driveCfg().pastaSync || !driveCfg().clientId) return null;
  carregarGoogle().catch(() => { });
  const b = botaoIcone(tokenSyncValido() && senhaTroca ? 'Sincronizar agora (já sincroniza sozinho)' : 'Sincronizar com o outro aparelho: toque para ligar a sincronização automática', 'repetir', () => sincronizarDrive());
  if (!(tokenSyncValido() && senhaTroca)) {
    b.style.position = 'relative';
    b.append(el('span', { 'aria-hidden': 'true', style: 'position:absolute;top:4px;right:4px;width:10px;height:10px;border-radius:50%;background:#e0a526;border:2px solid #fff' }));
  }
  setTimeout(sincronizarSozinho, 800);
  return b;
}
async function editarPastaSync() {
  const r = await dialogo({
    titulo: 'Pasta de sincronização', texto: 'No Drive: crie uma pasta (ex.: "Consultório – sincronização"), toque nos três pontinhos → Compartilhar → adicione a conta Google do outro aparelho como Editor → Copiar link. Cole aqui. Use a mesma pasta nos dois aparelhos.',
    campos: [{ rotulo: 'https://drive.google.com/drive/folders/…' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]
  });
  if (r === null) return;
  if (r.trim() && !idDaPasta(r.trim())) return aviso('Link não reconhecido', 'Copie o link da pasta pelo botão Compartilhar do Drive.');
  driveCfg().pastaSync = r.trim(); salvarPerfil(); await salvarAgora(); render(history.state);
}
async function driveApi(url, token, opcoes = {}) {
  const r = await fetch(url, { ...opcoes, headers: { Authorization: 'Bearer ' + token, ...(opcoes.headers || {}) } });
  if (!r.ok) throw new Error(r.status === 404 ? 'nao-encontrado' : r.status === 401 || r.status === 403 ? 'sem-permissao' : 'falha');
  return r;
}
let sincronizando = false;
// Versão 35: depois do primeiro toque no 🔁 em cada sessão, a sincronização roda sozinha
// (ao abrir uma tela, a cada 2 minutos e ao voltar para o app), sem janelas, enquanto a autorização do Google valer (1 hora).
const ESCOPO_ESCRITA = 'https://www.googleapis.com/auth/drive';
const tokenSyncValido = () => !!(tokenGoogle && tokenGoogle.escopo === ESCOPO_ESCRITA && tokenGoogle.expira > Date.now() + 60000);
let ultimaSyncAuto = 0;
async function sincronizarSozinho() {
  setTimeout(() => { if (modo === 'dono') atualizarAgendaGoogle({ silencioso: true }); }, 4000);   // versão 83
  if (!sincronizando && Cofre.aberto() && senhaTroca && !tokenSyncValido()) await renovarTokenPermanente();   // versão 76
  if (sincronizando || !Cofre.aberto() || !senhaTroca || !tokenSyncValido()) return; // versão 60: também com o app minimizado, enquanto o Android deixar
  if (!driveCfg().pastaSync || !driveCfg().clientId || Date.now() - ultimaSyncAuto < 15000) return;
  ultimaSyncAuto = Date.now();
  await sincronizarDrive({ silencioso: true });
}
setInterval(() => { if (!document.hidden) sincronizarSozinho(); }, 60000);   // versão 147: a cada minuto com o app aberto
setInterval(() => { if (document.hidden) sincronizarSozinho(); }, 180000);
// versão 147: sincroniza sozinho alguns segundos depois de qualquer mudança (presença, pagamento, recado, anotação...)
let timerSyncMudanca = null, fimUltimaSync = 0;
function aposSalvar() {
  if (sincronizando || Date.now() - fimUltimaSync < 4000) return;   // gravações da própria sincronização não disparam outra
  clearTimeout(timerSyncMudanca);
  timerSyncMudanca = setTimeout(() => { ultimaSyncAuto = 0; sincronizarSozinho(); }, 6000);
}
// Versão 75: faixa bem visível quando a sincronização para (a autorização do Google vence em 1 hora).
// Antes era só um pontinho amarelo no 🔁, fácil de não ver — e aí um aparelho ficava horas sem mandar nada.
async function atualizarFaixaSync() {
  if (Cofre.aberto() && senhaTroca && !tokenSyncValido()) await renovarTokenPermanente();   // versão 76: com a conexão permanente, a faixa quase nunca aparece
  let faixa = document.getElementById('faixa-sync');
  const cfg = typeof driveCfg === 'function' ? driveCfg() : {};
  const parada = Cofre.aberto() && cfg.pastaSync && cfg.clientId && senhaTroca && !tokenSyncValido() && !sincronizando;
  if (!parada) { faixa?.remove(); return; }
  let ult = ''; try { ult = localStorage.getItem('consultorio-ultima-sync') || ''; } catch { }
  const quando = ult ? (ult.slice(0, 10) === hojeISO() ? 'hoje às ' + new Date(ult).toTimeString().slice(0, 5) : dataCurta(ult.slice(0, 10)) + ' às ' + new Date(ult).toTimeString().slice(0, 5)) : 'ainda não sincronizou';
  await lerConexaoPermanente();
  // versão 147: com a chave secreta já no aparelho (vem do tablet pela sincronização), um toque liga a conexão permanente e acaba com os pedidos
  const umToque = !!driveCfg().clientSecret && !conexaoPermanente.ativa;
  const texto = umToque
    ? `⚠️ Sincronização parada (última: ${quando}). Toque aqui UMA VEZ e escolha a conta do Google: depois ela sincroniza sozinha, sem pedir de novo.`
    : `⚠️ Sincronização parada — o outro aparelho não está recebendo o que você muda. Última: ${quando}. Toque aqui para reconectar.${driveCfg().clientSecret ? '' : ' (Para não precisar mais: Configurações → Google Drive → Conexão permanente.)'}`;
  if (!faixa) {
    faixa = el('button', { type: 'button', id: 'faixa-sync', class: 'faixa-sync' });
    document.body.append(faixa);
  }
  faixa.onclick = umToque ? () => { faixa.remove(); ativarConexaoPermanente(); } : async () => { faixa.remove(); await sincronizarDrive(); atualizarFaixaSync(); };
  faixa.textContent = texto;
}
setInterval(atualizarFaixaSync, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(atualizarFaixaSync, 2500); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(sincronizarSozinho, 1500); });
async function sincronizarDrive(opcoes = {}) {
  const silencioso = opcoes.silencioso === true;
  if (sincronizando) return;
  const cfg = driveCfg(), pasta = idDaPasta(cfg.pastaSync);
  if (!cfg.clientId) return silencioso ? null : aviso('Falta a chave do Google', 'Em Configurações → Google Drive, cole a chave de conexão (ID do cliente).');
  if (!pasta) return silencioso ? null : aviso('Falta a pasta', 'Em Configurações → Google Drive, cole o link da pasta compartilhada.');
  const s = silencioso ? (senhaTroca ? { senha: senhaTroca, nova: false } : null) : await senhaDosArquivos('A senha dos arquivos, a mesma nos dois aparelhos. Ela cifra tudo antes de ir para o Drive.');
  if (!s) return;
  let token;
  if (silencioso) { if (!tokenSyncValido()) return; token = tokenGoogle.valor; }
  else {
    try { if (!tokenSyncValido()) await renovarTokenPermanente(); if (tokenSyncValido()) token = tokenGoogle.valor; else { await carregarGoogle(); token = await pedirTokenGoogle(ESCOPO_ESCRITA); } }
    catch (e) { return aviso('Sem conexão com o Google', e.message === 'sem-internet' ? 'Verifique a internet e tente de novo.' : 'O acesso ao Google não foi concedido. Toque em Sincronizar de novo e entre na conta.'); }
  }
  // versão 99: num aparelho do Rodrigo que nunca sincronizou, pergunta antes se é o tablet ou o celular
  if (modo === 'dono' && !papelAparelho) {
    let ja = null; try { ja = localStorage.getItem('consultorio-ultima-sync'); } catch { }
    if (ja) { papelAparelho = 'principal'; await Cofre.salvar('x:aparelho', { papel: 'principal', em: agoraISO() }); }
    else if (silencioso || !(await escolherPapelAparelho(true))) return;
  }
  sincronizando = true; indicarStatus('Sincronizando…');
  try { lerConexaoPermanente(); } catch { }
  let mudou = false;
  try {
    const q = encodeURIComponent(`'${pasta}' in parents and trashed = false`);
    const lista = await (await driveApi(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=100`, token)).json();
    const achar = nome => (lista.files || []).find(f => f.name === nome);
    let r = { novos: 0, atualizados: 0, mantidos: 0 }, recebeu = false, outraSenha = false;
    // versão 99: lê o arquivo de cada um dos outros aparelhos (tablet, celular do Rodrigo, administrativo)
    const outros = (lista.files || []).filter(f => ehArquivoSync(f.name) && f.name !== meuArquivoSync());
    const antes = fotoParaAvisos();
    for (const doOutro of outros) {
      const texto = await (await driveApi(`https://www.googleapis.com/drive/v3/files/${doOutro.id}?alt=media&supportsAllDrives=true`, token)).text();
      // Versão 52: arquivo do outro aparelho com outra senha (antigo, ou o outro ainda não sincronizou com a senha nova):
      // não trava; envia os dados deste aparelho e avisa.
      let pacote = null;
      try { pacote = await Cofre.decifrarPacote(s.senha, texto); if (pacote.formato !== 'consultorio-adm') pacote = null; }
      catch (e) { if (e.message === 'senha-incorreta') outraSenha = true; else pacote = null; }
      if (!pacote) continue;
      await salvarAgora();
      const ri = await mesclarRegistros(pacote.registros || {}, k => k.startsWith('x:'), pacote.papel || (pacote.de === 'dono' ? 'principal' : 'adm'));
      r = { novos: r.novos + ri.novos, atualizados: r.atualizados + ri.atualizados, mantidos: r.mantidos + ri.mantidos };
      if (modo === 'adm' && pacote.papel !== 'celular' && pacote.registros?.['x:perfil'] && !pacote.registros['x:perfil'].assinaturaNoAdm) await Cofre.apagar('x:assinatura');
      recebeu = true;
    }
    if (recebeu) {
      mudou = (r.novos || 0) + (r.atualizados || 0) > 0;
      await recarregarTudo({ clinica: false });   // a troca só traz dados administrativos; a área clínica não muda
      if (mudou) avisarNovidades(antes);
    }
    // Versão 66: quem preencheu o Google Forms entra (ou é atualizado) sozinho, a cada sincronização.
    let doForms = null;
    try { doForms = await autoImportarForms(token, !silencioso); } catch { doForms = null; }
    await salvarAgora();
    const registros = await registrosAdm(false);
    const conteudo = await Cofre.cifrarPacote(s.senha, { formato: 'consultorio-adm', versao: 1, de: modo, criadoEm: agoraISO(), registros });
    const meu = achar(meuArquivoSync());
    if (meu) await driveApi(`https://www.googleapis.com/upload/drive/v3/files/${meu.id}?uploadType=media&supportsAllDrives=true`, token, { method: 'PATCH', headers: { 'Content-Type': 'text/plain' }, body: conteudo });
    else {
      const limite = 'consultorio' + Date.now();
      const corpo = `--${limite}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: meuArquivoSync(), parents: [pasta], mimeType: 'text/plain' })}\r\n--${limite}\r\nContent-Type: text/plain\r\n\r\n${conteudo}\r\n--${limite}--`;
      await driveApi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true', token, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + limite }, body: corpo });
    }
    try { localStorage.setItem('consultorio-ultima-sync', agoraISO()); } catch { } // fora do perfil, para não sobrescrever dados do outro aparelho
    document.getElementById('faixa-sync')?.remove();
    if (doForms && (doForms.novos || doForms.atualizados)) {
      const t = [doForms.novos ? `${doForms.novos} ${doForms.novos === 1 ? 'paciente novo' : 'pacientes novos'} do formulário` : '', doForms.atualizados ? `${doForms.atualizados} ${doForms.atualizados === 1 ? 'cadastro atualizado' : 'cadastros atualizados'} pelo formulário` : ''].filter(Boolean).join(' · ');
      mostrarNotificacao('Consultório', t);
      mudou = true;
      if (silencioso) { indicarStatus(t); return; }
      await aviso('Formulário', t + (doForms.nomes.length ? ': ' + listaNatural(doForms.nomes) + '.' : '.'));
    }
    if (silencioso) { indicarStatus(outraSenha ? 'Enviado. O outro aparelho ainda usa outra senha.' : 'Sincronizado às ' + new Date().toTimeString().slice(0, 5)); return; }
    await oferecerLembrarSenha(s);
    if (!senhaTroca && s.senha) senhaTroca = s.senha;
    indicarStatus('Sincronizado. Agora sincroniza sozinho enquanto o app estiver aberto.');
    await aviso(outraSenha ? 'Seus dados foram enviados' : 'Sincronizado', outraSenha
      ? 'O arquivo do outro aparelho que está no Drive usa outra senha: é antigo, ou o outro aparelho ainda não sincronizou com a senha nova. Os seus dados foram enviados. Quando o outro aparelho tocar no 🔁 com a mesma senha, os dois ficam iguais.'
      : recebeu ? `Recebidos dos outros aparelhos: ${r.novos} novos, ${r.atualizados} atualizados. Os seus dados também foram enviados.`
        : 'Os seus dados foram enviados. O outro aparelho ainda não sincronizou nenhuma vez.');
  } catch (e) {
    console.warn('sincronização', e);
    indicarStatus('');
    if (silencioso) { if (e.message === 'sem-permissao') tokenGoogle = null; return; }
    if (e.message === 'sem-permissao') tokenGoogle = null;
    const msg = {
      'sem-permissao': 'A conta Google não tem acesso à pasta. Confira se a pasta foi compartilhada com esta conta como Editor.',
      'nao-encontrado': 'A pasta não foi encontrada. Confira o link em Configurações → Google Drive.',
      'senha-incorreta': 'A senha dos arquivos está diferente da usada no outro aparelho.',
      'arquivo-invalido': 'O arquivo do outro aparelho não pôde ser lido.'
    }[e.message] || 'Não foi possível sincronizar agora. Verifique a internet e tente de novo.';
    await aviso('Sincronização não concluída', msg);
  } finally {
    sincronizando = false; fimUltimaSync = Date.now();
    // Na sincronização automática, só redesenha a tela se chegou algo novo e a pessoa não está digitando.
    const digitando = document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (Cofre.aberto() && (!silencioso || (mudou && !digitando))) render(history.state);
  }
}

// ---------- Versão 16 (Etapa 1): frequência de cada paciente, avisos para combinar e horários bloqueados ----------
const FREQUENCIAS = { semanal: 'Semanal', quinzenal: 'Quinzenal', 'variavel-semana': 'Variável: combinado a cada semana', 'variavel-mes': 'Variável: dias do mês marcados no início do mês' };
const FREQ_DICA = {
  semanal: 'Mesmo dia e horário toda semana. Use "Agendar sessões" → Semanal.',
  quinzenal: 'Mesmo dia e horário a cada 15 dias. Use "Agendar sessões" → Quinzenal.',
  'variavel-semana': 'Os horários são combinados a cada semana. A partir de quinta-feira, o app avisa para combinar a semana seguinte. Use "Agendar sessões" → Vários dias.',
  'variavel-mes': 'Todos os dias do mês são marcados no início do mês. A partir do dia 25, o app avisa para combinar o mês seguinte. Os dias marcados ficam bloqueados na agenda.'
};
const freqDe = c => c.frequencia || (horariosDe(c).some(h => Number(h.freq) === 2) ? 'quinzenal' : 'semanal');
// Datas escolhidas no rascunho de agendamento ("Uma vez" ou "Vários dias").
function datasDoRascunho(r) {
  const ds = [{ data: r.data, hora: r.hora }];
  if (r.repetir === 'varios') for (const x of r.extras || []) if (x.data) ds.push({ data: x.data, hora: x.hora || r.hora });
  return ds.filter(d => d.data).sort((a, b) => a.data.localeCompare(b.data));
}
// Horário bloqueado: qualquer sessão válida de outro paciente no mesmo dia e hora.
function ocupadoEm(data, hora, exceto) {
  if (!hora) return [];
  return cadastros.filter(c => !c.arquivado && c.id !== exceto)
    .flatMap(c => ocorrenciasNoPeriodo(c, data, data)).filter(o => !o.feriado && !o.cancelada && o.hora === hora);
}
function conflitosDoRascunho(r) {
  if (!r.data || !r.hora) return [];
  let datas;
  if (r.repetir === 'nao' || r.repetir === 'varios') datas = datasDoRascunho(r);
  else {
    const n = Math.min(MAX_SESSOES_SERIE, Math.max(1, Math.round(Number(r.sessoes)) || 1));
    datas = datasSerie({ id: '_' }, { dia: diaDaSemana(r.data), hora: r.hora, inicio: r.data, sessoes: n, freq: r.repetir === 'quinzenal' ? 2 : 1 }, -1).filter(o => !o.feriado);
  }
  return datas.flatMap(d => ocupadoEm(d.data, d.hora || r.hora, r.pid));
}
// Avisos: "combinar os horários da próxima semana" (a partir de quinta) e "combinar os dias do próximo mês" (a partir do dia 25).
function semanaChave(ymd) { return 'S' + segundaDaSemana(ymd); }
function combinarPendentes() {
  const hoje = hojeISO(), dow = diaDaSemana(hoje), dia = Number(hoje.slice(8)), res = [];
  const proxSeg = somarDias(segundaDaSemana(hoje), 7), proxDom = somarDias(proxSeg, 6);
  const proxMes = somarMeses(hoje.slice(0, 7), 1), iniMes = proxMes + '-01', fimMes = somarDias(somarMeses(proxMes, 1) + '-01', -1);
  for (const c of cadastros) {
    if (c.arquivado) continue;
    const f = freqDe(c), feito = c.combinado || {};
    if (f === 'variavel-semana' && (dow >= 4 || dow === 0)) {
      const chave = semanaChave(proxSeg);
      if (!feito[chave] && !ocorrenciasNoPeriodo(c, proxSeg, proxDom).some(o => !o.feriado && !o.cancelada))
        res.push({ c, chave, titulo: `Combinar a próxima semana com ${c.nome}`, texto: `Semana de ${dataCurta(proxSeg).slice(0, 5)} a ${dataCurta(proxDom).slice(0, 5)}: ainda sem horário marcado.` });
    }
    if (f === 'variavel-mes' && dia >= 25) {
      const chave = 'M' + proxMes;
      if (!feito[chave] && !ocorrenciasNoPeriodo(c, iniMes, fimMes).some(o => !o.feriado && !o.cancelada))
        res.push({ c, chave, mes: true, titulo: `Combinar os dias de ${nomeMes(proxMes).toLowerCase()} com ${c.nome}`, texto: 'Marque todos os dias do próximo mês; eles ficam bloqueados na agenda.' });
    }
  }
  return res;
}

// ---------- Versão 17: painel de confirmações da semana ----------
// Situação guardada no cadastro (sincroniza com o outro aparelho): confirmacoes["aaaa-mm-dd hh:mm"] = { enviada, confirmada }.
const MSG_CONFIRMACAO_PADRAO = 'Olá, {nome}! Tudo bem? Podemos confirmar sua sessão de {dia}, {data}, às {hora}? Responda, por favor, para confirmar. Obrigado!';
const ROTULO_CONF = { enviada: '📨 mensagem enviada', confirmada: '✓ confirmada' };
const chaveConf = (data, hora) => `${data} ${hora || ''}`.trim();
function estadoConfirmacao(c, data, hora) {
  const x = (c.confirmacoes || {})[chaveConf(data, hora)];
  return x?.confirmada ? 'confirmada' : x?.enviada ? 'enviada' : '';
}
function marcarConfirmacao(c, data, hora, campo, valor = true) {
  const k = chaveConf(data, hora), cf = (c.confirmacoes ||= {});
  cf[k] = { ...(cf[k] || {}) };
  if (valor) cf[k][campo] = agoraISO(); else delete cf[k][campo];
  if (!cf[k].enviada && !cf[k].confirmada) delete cf[k];
  salvarCadastro(c);
}
function mensagemConfirmacao(c, data, hora) {
  return (perfil.msgConfirmacao || MSG_CONFIRMACAO_PADRAO)
    .replaceAll('{nome}', primeiroNome(c.nome)).replaceAll('{dia}', DIAS_LONGO[diaDaSemana(data)])
    .replaceAll('{data}', dataCurta(data).slice(0, 5)).replaceAll('{hora}', horaCurta(hora) || '');
}
function enviarConfirmacao(c, data, hora) {
  const n = numeroWhats(c.telefone);
  if (!n) return aviso('Sem celular', `Cadastre o celular de ${c.nome} (paciente → Cadastro).`);
  if (estadoConfirmacao(c, data, hora) !== 'confirmada') marcarConfirmacao(c, data, hora, 'enviada');
  abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(mensagemConfirmacao(c, data, hora))}`);
}
function botaoConfirmacoes() { return botaoIcone('Confirmações da semana', 'mensagem', () => ir({ tela: 'confirmacoes' })); }
async function editarMsgConfirmacao() {
  const r = await dialogo({ titulo: 'Mensagem de confirmação', texto: 'Use {nome}, {dia}, {data} e {hora}; o app troca pelos dados de cada paciente.',
    campos: [{ rotulo: 'Mensagem', valor: perfil.msgConfirmacao || MSG_CONFIRMACAO_PADRAO }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Padrão', valor: 'padrao' }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (r === null) return;
  perfil.msgConfirmacao = r === 'padrao' ? '' : String(r).trim();
  salvarPerfil(); render(history.state);
}
async function enviarDiaInteiro(dia, itens) {
  const pend = itens.filter(i => estadoConfirmacao(i.c, i.data, i.hora) !== 'confirmada');
  if (!pend.length) return aviso('Tudo confirmado', 'Todos deste dia já confirmaram.');
  const botoes = pend.map(i => {
    const n = numeroWhats(i.c.telefone);
    const b = el('button', { type: 'button', class: 'secundario com-icone', disabled: !n }, icone('mensagem'),
      el('span', { text: n ? `${horaCurta(i.hora)} · ${i.c.nome}` : `${i.c.nome}: sem celular` }));
    if (n) b.addEventListener('click', () => { enviarConfirmacao(i.c, i.data, i.hora); b.classList.add('marcado'); b.lastChild.textContent = `Aberto: ${i.c.nome}`; });
    return b;
  });
  await janela(`Confirmações de ${dataComDia(dia)}`, [el('p', { class: 'suave pequeno', text: 'Toque em cada paciente: o WhatsApp abre com a mensagem pronta. Envie e volte para o próximo.' }), el('div', { class: 'pilha-pequena' }, botoes)],
    [{ rotulo: 'Pronto', valor: true, estilo: 'primario' }]);
  render(history.state);
}
function telaConfirmacoes(inicio) {
  const hoje = hojeISO();
  const padrao = diaDaSemana(hoje) >= 5 || diaDaSemana(hoje) === 0 ? somarDias(segundaDaSemana(hoje), 7) : hoje; // de sexta em diante, já mostra a próxima semana
  const seg = segundaDaSemana(inicio || padrao), dom = somarDias(seg, 6);
  const ocs = cadastros.filter(c => !c.arquivado).flatMap(c => ocorrenciasNoPeriodo(c, seg, dom)).filter(o => !o.feriado && !o.cancelada);
  let total = 0, enviadas = 0, confirmadas = 0;
  const blocos = [0, 1, 2, 3, 4, 5, 6].map(i => somarDias(seg, i)).map(d => {
    const sem = diaSemAtendimento(d);
    const itens = ocs.filter(o => o.data === d).sort((a, b) => a.hora.localeCompare(b.hora) || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
    if (diaDaSemana(d) === 0 && !itens.length) return null;
    total += itens.length;
    const linhas = itens.map(o => {
      const st = estadoConfirmacao(o.c, o.data, o.hora); if (st === 'enviada') enviadas++; if (st === 'confirmada') confirmadas++;
      const n = numeroWhats(o.c.telefone);
      return el('div', { class: 'pag-linha' },
        el('span', { class: 'pag-info' }, el('strong', { text: `${horaCurta(o.hora) || '—'}  ${o.c.nome}` }),
          el('span', { class: 'suave', text: st ? ROTULO_CONF[st] : n ? 'Ainda não enviada' : 'Sem celular no cadastro' })),
        st !== 'confirmada' && n && el('button', { type: 'button', class: 'secundario compacto', text: st === 'enviada' ? 'Reenviar' : 'Enviar', onclick: () => { enviarConfirmacao(o.c, o.data, o.hora); render(history.state); } }),
        st === 'enviada' && el('button', { type: 'button', class: 'primario compacto', text: 'Confirmou', onclick: () => { marcarConfirmacao(o.c, o.data, o.hora, 'confirmada'); render(history.state); } }),
        st === 'confirmada' && el('button', { type: 'button', class: 'link', text: 'Desfazer', onclick: () => { marcarConfirmacao(o.c, o.data, o.hora, 'confirmada', false); render(history.state); } }));
    });
    return el('section', { class: 'cartao' + (d === hoje ? ' destaque' : '') },
      el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('calendario')),
        el('span', { text: `${DIAS[diaDaSemana(d)]}, ${dataCurta(d).slice(0, 5)}${d === hoje ? ' (hoje)' : ''}` })),
      sem && el('p', { class: 'faixa', text: `${sem.feriado ? 'Feriado' : 'Sem atendimento'}: ${sem.nome}` }),
      itens.length ? linhas : el('p', { class: 'suave pequeno', text: 'Nenhuma sessão.' }),
      itens.some(o => estadoConfirmacao(o.c, o.data, o.hora) !== 'confirmada') && el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => enviarDiaInteiro(d, itens) },
        icone('mensagem'), el('span', { text: `Enviar confirmações de ${DIAS[diaDaSemana(d)].toLowerCase()}` })));
  });
  const fmt = d => paraData(d).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  mostrar(
    cabecalho('Confirmações da semana', { voltar: true, sub: `${fmt(seg)} a ${fmt(dom)}` }),
    el('div', { class: 'conteudo pilha' },
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'secundario compacto', text: '‹ Anterior', onclick: () => ir({ tela: 'confirmacoes', semana: somarDias(seg, -7) }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Esta semana', onclick: () => ir({ tela: 'confirmacoes', semana: hoje }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Próxima ›', onclick: () => ir({ tela: 'confirmacoes', semana: somarDias(seg, 7) }, false) })),
      el('p', { class: 'suave pequeno', text: `${total} ${total === 1 ? 'sessão' : 'sessões'} · ${confirmadas} ${confirmadas === 1 ? 'confirmada' : 'confirmadas'} · ${enviadas} aguardando resposta · ${total - confirmadas - enviadas} sem mensagem.` }),
      ocs.some(o => estadoConfirmacao(o.c, o.data, o.hora) !== 'confirmada') && el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => enviarSemanaInteira(seg, ocs) },
        icone('mensagem'), el('span', { text: 'Enviar confirmações da semana toda' })),
      resumoSemanaAgenda(seg, [0, 1, 2, 3, 4, 5, 6].map(i => somarDias(seg, i)), ocs),
      ...blocos,
      el('button', { type: 'button', class: 'link', text: 'Editar o texto da mensagem', onclick: editarMsgConfirmacao })));
}

// ---------- Versão 18: enviar a semana toda (uma mensagem por paciente, com todas as sessões dele na semana) ----------
function mensagemSemana(c, lista) {
  if (lista.length === 1) return mensagemConfirmacao(c, lista[0].data, lista[0].hora);
  const partes = lista.map(o => `${DIAS_LONGO[diaDaSemana(o.data)]}, ${dataCurta(o.data).slice(0, 5)}${o.hora ? `, às ${horaCurta(o.hora)}` : ''}`);
  return `Olá, ${primeiroNome(c.nome)}! Tudo bem? Podemos confirmar suas sessões desta semana: ${listaNatural(partes)}? Responda, por favor, para confirmar. Obrigado!`;
}
async function enviarSemanaInteira(seg, ocs) {
  const porPaciente = new Map();
  for (const o of ocs) {
    if (estadoConfirmacao(o.c, o.data, o.hora) === 'confirmada') continue;
    if (!porPaciente.has(o.c.id)) porPaciente.set(o.c.id, { c: o.c, lista: [] });
    porPaciente.get(o.c.id).lista.push(o);
  }
  const grupos = [...porPaciente.values()].map(g => ({ ...g, lista: g.lista.sort((a, b) => a.data.localeCompare(b.data) || a.hora.localeCompare(b.hora)) }))
    .sort((a, b) => a.lista[0].data.localeCompare(b.lista[0].data) || a.lista[0].hora.localeCompare(b.lista[0].hora));
  if (!grupos.length) return aviso('Tudo confirmado', 'Todos os pacientes desta semana já confirmaram.');
  const botoes = grupos.map(g => {
    const n = numeroWhats(g.c.telefone);
    const quando = g.lista.map(o => `${DIAS[diaDaSemana(o.data)].slice(0, 3)} ${horaCurta(o.hora)}`).join(', ');
    const b = el('button', { type: 'button', class: 'secundario com-icone', disabled: !n }, icone('mensagem'),
      el('span', { text: n ? `${g.c.nome} · ${quando}` : `${g.c.nome}: sem celular` }));
    if (n) b.addEventListener('click', () => {
      for (const o of g.lista) marcarConfirmacao(g.c, o.data, o.hora, 'enviada');
      abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(mensagemSemana(g.c, g.lista))}`);
      b.classList.add('marcado'); b.lastChild.textContent = `Aberto: ${g.c.nome}`;
    });
    return b;
  });
  await janela(`Confirmações da semana (${grupos.length} ${grupos.length === 1 ? 'paciente' : 'pacientes'})`,
    [el('p', { class: 'suave pequeno', text: 'Uma mensagem por paciente, com todos os horários dele na semana. Toque no nome, envie no WhatsApp e volte para o próximo.' }), el('div', { class: 'pilha-pequena' }, botoes)],
    [{ rotulo: 'Pronto', valor: true, estilo: 'primario' }]);
  render(history.state);
}

// =====================================================================
// Versão 25: Lista da semana no formato do administrativo (o mesmo da "Lista de presença" do Drive),
// com a regra das 24 horas, o resumo semanal calculado e a mensagem pronta para o WhatsApp.
// =====================================================================
const GRADE_PADRAO = { 1: { de: 9, ate: 21 }, 2: { de: 9, ate: 21 }, 3: { de: 9, ate: 21 }, 4: { de: 9, ate: 21 }, 5: { de: 9, ate: 21 }, 6: { de: 9, ate: 14 } };
const gradeDia = dia => (cfgAgenda().grade || GRADE_PADRAO)[dia] || null;
const fixosSemPaciente = () => (cfgAgenda().fixos ||= []);      // { id, dia, de, ate, nome } — com nome: ⚠️ compromisso; sem nome: 🔴 sem atendimento
const bloqueiosDia = () => (cfgAgenda().bloqueiosDia ||= []);   // { data, h } — 🔴 só naquele dia
const CHIP_PRESENCA = { realizada: '✅ Veio', falta: '⭕ Faltou', tardia: '⭕ Desmarcou <24h', cancelada: '❌ Desmarcou', remarcada: '💱 Remarcada' };
const LEGENDA_LISTA = [
  ['📲', 'Mensagem de confirmação enviada'], ['🟢', 'Consulta confirmada'],
  ['💰', 'Paga por sessão'], ['💵', 'Pagamento semanal'], ['💸', 'Pagamento mensal'], ['1X', 'Sessão avulsa'],
  ['✅', 'Foi à consulta (cobra)'], ['❌', 'Desmarcou com 24h ou mais (não cobra)'], ['⭕', 'Faltou ou desmarcou com menos de 24h (cobra)'],
  ['💱', 'Reagendou (não cobra; vai para a nova data)'], ['🤝', 'Abonada pelo Rodrigo (não cobra)'],
  ['🟡', 'Horário vago'], ['🔴', 'Sem atendimento neste horário'], ['⚠️', 'Compromisso do Rodrigo'],
  ['🟩', '10 ou mais pacientes no dia (ótimo)'], ['🟨', 'Entre 7 e 9 pacientes (razoável)'], ['🟥', '6 ou menos pacientes (péssimo)']];
const EMOJI_MODO = { sessao: '💰', semanal: '💵', quinzenal: '💸', mensal: '💸' };
const nomeNaLista = c => (c.nomeLista || '').trim() || c.nome;
const horaInt = hora => hora ? Number(hora.slice(0, 2)) : -1;
const rotuloHora = hora => { const [h, m] = (hora || '').split(':'); return h ? `${Number(h)}h${m && m !== '00' ? m : ''}` : '—'; };
const corDoDia = n => n >= 10 ? '🟩' : n >= 7 ? '🟨' : '🟥';

function atDaOcorrencia(c, data, hora, criar = false) {
  let a = atendimentos.find(x => x.pid === c.id && x.data === data && (x.hora || '') === (hora || ''))
    || atendimentos.find(x => x.pid === c.id && x.data === data && !x.hora);
  if (!a && criar) {
    const agora = agoraISO();
    a = { id: crypto.randomUUID(), pid: c.id, data, hora: hora || '', presenca: null, pagamento: null, valor: valorPadrao(c, data), criadoEm: agora, atualizadoEm: agora };
    atendimentos.push(a);
  }
  return a;
}
function marcasDaOcorrencia(o) {
  const a = atDaOcorrencia(o.c, o.data, o.hora);
  const conf = estadoConfirmacao(o.c, o.data, o.hora);
  const pres = a?.presenca;
  let m = o.avulsa && !o.c.modoPagamento ? '1X ' : (EMOJI_MODO[o.c.modoPagamento] || '');
  if (pres === 'realizada') m += '✅';
  else if (pres === 'falta' || pres === 'tardia') m += '⭕';
  else if (pres === 'remarcada') m += '💱' + (a.remarcadaPara ? ' ' + dataCurta(a.remarcadaPara).slice(0, 5) : '');
  else if (pres === 'cancelada' || o.cancelada) m += '❌';
  else if (conf === 'confirmada') m += '🟢';
  else if (conf === 'enviada') m += '📲';
  if (a?.abonada) m += '🤝';
  return { texto: m.trim(), a, pres: pres || (o.cancelada ? 'cancelada' : null) };
}
// Monta a semana: dias (seg a sáb, e domingo se tiver sessão), cada um com as linhas hora a hora.
function montarSemana(seg) {
  const dom = somarDias(seg, 6);
  const ativos = cadastros.filter(c => !c.arquivado);
  const ocs = ativos.flatMap(c => ocorrenciasNoPeriodo(c, seg, dom)).filter(o => !o.feriado);
  const dias = [];
  const tot = { marcadas: 0, feitas: 0, naoVeio: 0, canceladas: 0, vagos: 0, confirmadas: 0 };
  for (let i = 0; i < 7; i++) {
    const d = somarDias(seg, i), dia = diaDaSemana(d), g = gradeDia(dia);
    const doDia = ocs.filter(o => o.data === d);
    if (!g && !doDia.length) continue;
    const sem = diaSemAtendimento(d);
    const linhas = [];
    let pacientes = 0;
    const vagos = [];
    const horas = new Set();
    if (g && !sem) for (let h = g.de; h <= g.ate; h++) horas.add(h);
    doDia.forEach(o => horas.add(horaInt(o.hora)));
    for (const h of [...horas].sort((a, b) => a - b)) {
      const naHora = doDia.filter(o => horaInt(o.hora) === h).sort((a, b) => a.hora.localeCompare(b.hora));
      const fixos = fixosSemPaciente().filter(f => Number(f.dia) === dia && h >= Number(f.de) && h <= Number(f.ate));
      const comp = fixos.find(f => (f.nome || '').trim());
      const bloq = fixos.some(f => !(f.nome || '').trim()) || bloqueiosDia().some(b => b.data === d && Number(b.h) === h);
      let ocupado = false;
      for (const o of naHora) {
        const mk = marcasDaOcorrencia(o);
        const saiu = ['cancelada', 'tardia', 'remarcada'].includes(mk.pres);
        if (!saiu) { ocupado = true; pacientes++; }
        if (mk.pres === 'cancelada') tot.canceladas++;
        else { tot.marcadas++; if (mk.pres === 'realizada') tot.feitas++; if (mk.pres === 'falta' || mk.pres === 'tardia') tot.naoVeio++; }
        if (estadoConfirmacao(o.c, o.data, o.hora) === 'confirmada') tot.confirmadas++;
        linhas.push({ tipo: 'paciente', h, o, mk, saiu, texto: `✔️ ${rotuloHora(o.hora)} - ${nomeNaLista(o.c)} - ${mk.texto}` });
      }
      if (comp) linhas.push({ tipo: 'compromisso', h, texto: `✔️ ${h}h - ⚠️ ${comp.nome.trim()} ⚠️` });
      else if (!ocupado && g && h >= g.de && h <= g.ate) {
        if (bloq) linhas.push({ tipo: 'bloqueado', h, d, texto: `✔️ ${h}h - 🔴🔴🔴🔴🔴 -` });
        else { linhas.push({ tipo: 'vago', h, d, texto: `✔️ ${h}h - 🟡🟡🟡🟡🟡 -` }); vagos.push(h); tot.vagos++; }
      }
    }
    dias.push({ d, dia, sem, linhas, pacientes, vagos });
  }
  const pacientesAtivos = ativos.filter(temAgenda).length;
  return { seg, sab: somarDias(seg, 5), dias, tot, pacientesAtivos };
}
const listaHoras = hs => !hs.length ? '❌' : hs.length === 1 ? `${String(hs[0]).padStart(2, '0')}h` : hs.slice(0, -1).map(h => String(h).padStart(2, '0')).join(', ') + ` e ${String(hs[hs.length - 1]).padStart(2, '0')}h`;
const ABREV = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
function textoListaSemana(S, comLegenda = true) {
  const ddmmaa = d => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(2, 4)}`;
  const fim = S.dias.length ? S.dias[S.dias.length - 1].d : S.sab;
  const t = [`*➡️CONSULTAS DE ${ddmmaa(S.seg)} A ${ddmmaa(fim)}*`, `*➡️Confirmação de consultas:* ${S.tot.confirmadas}`];
  if (comLegenda) t.push('', ...LEGENDA_LISTA.map(([e, s]) => `${e} ${s}`));
  t.push('', '', '*⚠️RESUMO SEMANAL:⚠️*',
    `*➡️Consultas marcadas:* ${S.tot.marcadas}`, `*➡️Pacientes ativos:* ${S.pacientesAtivos}`, `*➡️Consultas feitas:* ${S.tot.feitas}`,
    `*➡️Não veio ou desmarcou em cima da hora:* ${S.tot.naoVeio}`, `*➡️Consultas canceladas (24h ou mais):* ${S.tot.canceladas}`, `*➡️Horários vagos:* ${S.tot.vagos}`,
    ...S.dias.filter(x => !x.sem).map(x => `${ABREV[x.dia]}: ${listaHoras(x.vagos)}`));
  for (const x of S.dias) {
    t.push('', '', `*✅ ${DIAS[x.dia]}${x.dia >= 1 && x.dia <= 5 ? '-feira' : ''} - ${dataCurta(x.d).slice(0, 5)}:*`);
    if (x.sem) { t.push(`_${x.sem.feriado ? 'Feriado' : 'Sem atendimento'}: ${x.sem.nome}_`); continue; }
    t.push(`_${corDoDia(x.pacientes)} - ${String(x.pacientes).padStart(2, '0')} ${x.pacientes === 1 ? 'paciente' : 'pacientes'}_`);
    t.push(...x.linhas.map(l => l.texto));
  }
  return t.join('\n');
}

let listaComLegenda = true;
function telaListaSemana(inicio) {
  const hoje = hojeISO(), seg = segundaDaSemana(inicio || hoje);
  const S = montarSemana(seg);
  const fmt = d => paraData(d).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  const linhaEl = l => {
    const cls = 'lista-linha' + (l.saiu ? ' saiu' : '') + (l.tipo !== 'paciente' ? ' ' + l.tipo : '');
    const quando = l.tipo === 'paciente' ? () => acoesListaPaciente(l.o) : l.tipo === 'vago' ? () => acoesListaVago(l.d, l.h) : l.tipo === 'bloqueado' ? () => acoesListaBloqueado(l.d, l.h) : null;
    const linha = quando ? el('button', { type: 'button', class: cls, onclick: quando, text: l.texto }) : el('div', { class: cls, text: l.texto });
    const chip = l.tipo === 'paciente' ? chipPagamentoSessao(l.o.c, l.mk.a) : null;
    return chip ? el('div', { class: 'lista-linha-pag' }, linha, chip) : linha;
  };
  const cartaoResumo = el('section', { class: 'cartao' },
    el('h3', { class: 'secao-titulo', text: '⚠️ Resumo semanal' }),
    el('div', { class: 'lista-resumo' },
      ...[['Consultas marcadas', S.tot.marcadas], ['Pacientes ativos', S.pacientesAtivos], ['Consultas feitas', S.tot.feitas], ['Não veio ou desmarcou em cima da hora', S.tot.naoVeio],
        ['Canceladas (24h ou mais)', S.tot.canceladas], ['Horários vagos', S.tot.vagos], ['Confirmadas', S.tot.confirmadas]].map(([r, v]) => el('div', {}, el('span', { text: r }), el('strong', { text: String(v) })))),
    el('p', { class: 'suave pequeno', text: S.dias.filter(x => !x.sem).map(x => `${ABREV[x.dia]}: ${listaHoras(x.vagos)}`).join(' · ') }));
  const legenda = el('details', { class: 'cartao' }, el('summary', { text: 'Legenda dos símbolos' }),
    el('div', { class: 'lista-legenda' }, ...LEGENDA_LISTA.map(([e, s]) => el('div', {}, el('span', { class: 'lista-emoji', text: e }), el('span', { text: s })))));
  const blocos = S.dias.map(x => el('section', { class: 'cartao' + (x.d === hoje ? ' destaque' : '') },
    el('h3', { class: 'cartao-titulo' }, el('span', { text: `${x.sem ? '' : corDoDia(x.pacientes) + ' '}${DIAS[x.dia]}, ${dataCurta(x.d).slice(0, 5)}${x.d === hoje ? ' (hoje)' : ''}` })),
    x.sem ? el('p', { class: 'faixa', text: `${x.sem.feriado ? 'Feriado' : 'Sem atendimento'}: ${x.sem.nome}` })
      : [el('p', { class: 'suave pequeno', text: `${x.pacientes} ${x.pacientes === 1 ? 'paciente' : 'pacientes'} · vagos: ${listaHoras(x.vagos)}` }), el('div', { class: 'lista-dia' }, x.linhas.map(linhaEl))]));
  const chk = el('input', { type: 'checkbox', checked: listaComLegenda, onchange: e => { listaComLegenda = e.target.checked; } });
  mostrar(
    cabecalho('Lista da semana', { voltar: true, sub: `${fmt(seg)} a ${fmt(somarDias(seg, 5))}`, acoes: [botaoIcone('Expediente e compromissos', 'ajustes', () => ir({ tela: 'expediente' }))] }),
    el('div', { class: 'conteudo pilha' },
      segmentoEscolha({ semana: 'Semana', lista: 'Lista', mes: 'Mês' }, 'lista', k => { if (k === 'semana') ir({ tela: 'agenda', semana: seg }, false); if (k === 'mes') ir({ tela: 'agendaMes', ym: seg.slice(0, 7) }, false); }),
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'secundario compacto', text: '‹ Anterior', onclick: () => ir({ tela: 'listaSemana', semana: somarDias(seg, -7) }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Esta semana', onclick: () => ir({ tela: 'listaSemana', semana: hoje }, false) }),
        el('button', { type: 'button', class: 'secundario compacto', text: 'Próxima ›', onclick: () => ir({ tela: 'listaSemana', semana: somarDias(seg, 7) }, false) })),
      el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => enviarListaSemana(S) }, icone('mensagem'), el('span', { text: 'Enviar a lista pelo WhatsApp' })),
      el('label', { class: 'marcar' }, chk, el('span', { text: 'Incluir a legenda na mensagem' })),
      el('p', { class: 'suave pequeno', text: 'Toque numa linha para marcar: mensagem enviada, confirmou, veio, desmarcou, faltou ou reagendou. Toque num horário vago para agendar.' }),
      cartaoResumo, legenda, ...blocos));
}
async function enviarListaSemana(S) {
  const texto = textoListaSemana(S, listaComLegenda);
  try { await navigator.clipboard?.writeText(texto); } catch { }
  if (navigator.share) {
    ignorarOcultacao = true;
    try { await navigator.share({ text: texto }); return; } catch (e) { if (e.name === 'AbortError') return; } finally { ignorarOcultacao = false; }
  }
  abrirExterno('https://wa.me/?text=' + encodeURIComponent(texto));
}

// ---------- Ações numa linha de paciente ----------
async function acoesListaPaciente(o) {
  const c = o.c, mk = marcasDaOcorrencia(o), a = mk.a, conf = estadoConfirmacao(c, o.data, o.hora);
  const pago = a?.pagamento === 'pago';
  const situacao = mk.pres ? PRESENCA[mk.pres] + (a?.abonada ? ' · abonada' : '') + (a?.pagamento === 'areceber' ? ' · será cobrada' : a?.pagamento === 'pago' ? ' · paga' : a?.pagamento === 'naocobrar' ? ' · não cobrada' : '')
    : conf === 'confirmada' ? '🟢 Confirmou' : conf === 'enviada' ? '📲 Mensagem enviada' : 'Ainda sem marcação';
  const botoes = [{ rotulo: 'Fechar', valor: null }];
  if (a?.pagamento === 'areceber') botoes.push({ rotulo: valorDe(a) ? `✅ Pagou esta sessão (R$ ${reais(valorDe(a))})` : '✅ Pagou esta sessão', valor: 'pagar', estilo: 'primario' });
  if (!mk.pres) {
    if (o.data >= hojeISO()) botoes.push({ rotulo: '💬 Lembrete da sessão', valor: 'lembreteSessao' }, { rotulo: '💲 Lembrete de pagamento', valor: 'lembretePix' });   // versão 74
    if (conf !== 'enviada' && conf !== 'confirmada') botoes.push({ rotulo: '📲 Mensagem enviada', valor: 'enviada' });
    if (conf !== 'confirmada') botoes.push({ rotulo: '🟢 Confirmou', valor: 'confirmada' });
    botoes.push({ rotulo: '✅ Veio', valor: 'realizada', estilo: 'primario' }, { rotulo: '❌ Desmarcou', valor: 'desmarcou' }, { rotulo: '⭕ Faltou', valor: 'falta' }, { rotulo: '💱 Reagendar', valor: 'reagendar' });
  } else {
    if (modo === 'dono' && a && !pago && !a.abonada && a.pagamento === 'areceber') botoes.push({ rotulo: '🤝 Abonar (não cobrar)', valor: 'abonar' });
    if (modo === 'dono' && a?.abonada) botoes.push({ rotulo: 'Voltar a cobrar', valor: 'desabonar' });
    if (!pago) botoes.push({ rotulo: 'Desfazer a marcação', valor: 'desfazer' });
  }
  botoes.push({ rotulo: 'Abrir paciente', valor: 'abrir' });
  const r = await janela(nomeNaLista(c), [el('p', { text: `${dataComDia(o.data)}${o.hora ? ', ' + horaCurta(o.hora) : ''}` }), el('p', { class: 'suave', text: situacao }),
    a?.avisoEm && el('p', { class: 'suave pequeno', text: `Avisou em ${dataCurta(a.avisoEm.slice(0, 10))}, ${a.avisoEm.slice(11, 16)}.` }),
    pago && mk.pres && el('p', { class: 'suave pequeno', text: 'Já está paga: para mudar, desfaça o pagamento na aba Pagamentos.' })], botoes);
  if (!r) return;
  if (r === 'abrir') return ir(modo === 'dono' ? { tela: 'ficha', id: c.id, aba: 'retomar' } : { tela: 'adm', id: c.id, aba: 'atendimentos' });
  if (r === 'pagar') return pagarSessao(c, a);
  if (r === 'lembretePix' || r === 'lembreteSessao') { rascunhoMsg[c.id] = { modelo: Math.max(0, MODELOS_MSG.findIndex(m => m.nome === (r === 'lembretePix' ? 'Lembrete de pagamento' : 'Lembrete'))), data: o.data, hora: o.hora, texto: null }; return ir({ tela: 'adm', id: c.id, aba: 'mensagem' }); }
  if (r === 'enviada' || r === 'confirmada') { marcarConfirmacao(c, o.data, o.hora, r); return render(history.state); }
  if (r === 'realizada' || r === 'falta') return definirPresencaLista(o, r);
  if (r === 'desmarcou') {
    const agora = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const v = await dialogo({ titulo: 'Quando o paciente avisou?', texto: `Sessão: ${dataComDia(o.data)}${o.hora ? ', ' + horaCurta(o.hora) : ''}. Com 24 horas ou mais de antecedência, não cobra; com menos, cobra.`,
      campos: [{ rotulo: 'Data e hora do aviso', tipo: 'datetime-local', valor: agora }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Registrar', valor: true, estilo: 'primario' }] });
    if (!v) return;
    const sessao = new Date(`${o.data}T${o.hora || '00:00'}`), aviso_ = new Date(v);
    const horas = (sessao - aviso_) / 3600000;
    const tipo = horas >= 24 ? 'cancelada' : 'tardia';
    await definirPresencaLista(o, tipo, { avisoEm: v, liberar: true });
    return aviso(tipo === 'cancelada' ? '❌ Desmarcou a tempo' : '⭕ Desmarcou em cima da hora',
      tipo === 'cancelada' ? `Avisou com ${Math.floor(horas)} horas de antecedência: não será cobrada. O horário ficou livre.`
        : `Avisou com ${Math.max(0, Math.floor(horas))} ${Math.floor(horas) === 1 ? 'hora' : 'horas'} de antecedência (menos de 24h): a sessão será cobrada. O horário ficou livre para outro paciente.${modo === 'dono' ? ' Se quiser, toque de novo na linha e escolha "Abonar".' : ' Só o Rodrigo pode abonar.'}`);
  }
  if (r === 'reagendar') {
    const v = await dialogo({ titulo: 'Reagendar', texto: `Nova data e horário para a sessão de ${dataComDia(o.data)}.`,
      campos: [{ rotulo: 'Nova data', tipo: 'date' }, { rotulo: 'Novo horário', tipo: 'time', valor: o.hora }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Reagendar', valor: true, estilo: 'primario' }] });
    if (!v || !v[0]) return;
    const nova = { id: crypto.randomUUID(), data: v[0], hora: v[1] || o.hora, remarcadaDe: o.data };
    (c.avulsos ||= []).push(nova);
    return definirPresencaLista(o, 'remarcada', { liberar: true, remarcadaPara: v[0], avulsoNovo: nova.id });
  }
  if (r === 'abonar' || r === 'desabonar') {
    a.abonada = r === 'abonar' ? { em: agoraISO() } : null;
    a.pagamento = r === 'abonar' ? 'naocobrar' : 'areceber'; a.pagamentoManual = r === 'abonar';
    if (a.pagamento === 'areceber') usarCredito(a);
    salvarAt(a); return render(history.state);
  }
  if (r === 'desfazer') {
    c.excecoes = (c.excecoes || []).filter(x => !(x.data === o.data && (x.hora || '') === (o.hora || '')));
    if (a?.avulsoNovo) c.avulsos = (c.avulsos || []).filter(x => x.id !== a.avulsoNovo);
    salvarCadastro(c);
    if (a) { a.presenca = null; a.pagamento = null; a.pagamentoManual = false; a.abonada = null; a.avisoEm = null; a.remarcadaPara = null; a.avulsoNovo = null; salvarAt(a); }
    return render(history.state);
  }
}
async function definirPresencaLista(o, presenca, extra = {}) {
  const c = o.c, a = atDaOcorrencia(c, o.data, o.hora, true);
  a.presenca = presenca;
  a.avisoEm = extra.avisoEm || null; a.remarcadaPara = extra.remarcadaPara || null; a.avulsoNovo = extra.avulsoNovo || null;
  if (a.pagamento !== 'pago') { a.pagamento = pagamentoInicial(presenca, a); a.pagamentoManual = false; a.abonada = null; if (a.pagamento === 'areceber') usarCredito(a); }
  salvarAt(a);
  if (extra.liberar && !(c.excecoes || []).some(x => x.data === o.data && (x.hora || '') === (o.hora || ''))) (c.excecoes ||= []).push({ data: o.data, hora: o.hora });
  if (extra.liberar && o.avulsa) { const av = (c.avulsos || []).find(x => x.id === o.avulsa); if (av) av.cancelada = true; }   // versão 138
  salvarCadastro(c);
  render(history.state);
}
async function acoesListaVago(d, h) {
  const r = await janela(`${dataComDia(d)}, ${h}h`, [el('p', { class: 'suave', text: '🟡 Horário vago.' })],
    [{ rotulo: 'Fechar', valor: null }, { rotulo: '🔴 Sem atendimento neste dia', valor: 'bloquear' }, { rotulo: 'Agendar aqui', valor: 'agendar', estilo: 'primario' }]);
  if (r === 'bloquear') { bloqueiosDia().push({ data: d, h }); salvarPerfil(); render(history.state); }
  if (r === 'agendar') { agendamentoRasc = { pid: '', data: d, hora: `${String(h).padStart(2, '0')}:00`, repetir: 'nao', sessoes: String(MAX_SESSOES_SERIE), extras: [], ajustado: true }; ir({ tela: 'agendar' }); }
}
async function acoesListaBloqueado(d, h) {
  const doDia = bloqueiosDia().some(b => b.data === d && Number(b.h) === h);
  const r = await janela(`${dataComDia(d)}, ${h}h`, [el('p', { class: 'suave', text: doDia ? '🔴 Bloqueado só neste dia.' : '🔴 Sem atendimento toda semana neste horário (em Expediente e compromissos).' })],
    doDia ? [{ rotulo: 'Fechar', valor: null }, { rotulo: 'Liberar este horário', valor: 'liberar', estilo: 'primario' }] : [{ rotulo: 'Fechar', valor: null }, { rotulo: 'Abrir Expediente', valor: 'exp', estilo: 'primario' }]);
  if (r === 'liberar') { cfgAgenda().bloqueiosDia = bloqueiosDia().filter(b => !(b.data === d && Number(b.h) === h)); salvarPerfil(); render(history.state); }
  if (r === 'exp') ir({ tela: 'expediente' });
}

// ---------- Expediente e compromissos ----------
function telaExpediente() {
  const a = cfgAgenda();
  a.grade ||= JSON.parse(JSON.stringify(GRADE_PADRAO));
  const opcoesHora = () => Array.from({ length: 16 }, (_, i) => i + 7).map(h => el('option', { value: String(h), text: `${h}h` }));
  const selHora = (v, aoMudar) => { const s = el('select', {}, opcoesHora()); s.value = String(v); s.addEventListener('change', () => aoMudar(Number(s.value))); return s; };
  const dias = [1, 2, 3, 4, 5, 6, 0].map(dia => {
    const g = a.grade[dia];
    const chk = el('input', { type: 'checkbox', checked: !!g, onchange: e => { if (e.target.checked) a.grade[dia] = { de: 9, ate: dia === 6 ? 14 : 21 }; else delete a.grade[dia]; salvarPerfil(); render(history.state); } });
    return el('div', { class: 'linha-config' }, el('label', { class: 'marcar' }, chk, el('span', { text: DIAS[dia] })),
      g ? el('div', { class: 'botoes-mini' }, el('span', { class: 'suave pequeno', text: 'das' }), selHora(g.de, v => { g.de = v; salvarPerfil(); }), el('span', { class: 'suave pequeno', text: 'às' }), selHora(g.ate, v => { g.ate = v; salvarPerfil(); }))
        : el('span', { class: 'suave pequeno', text: 'Não atende' }));
  });
  const fixos = fixosSemPaciente().slice().sort((x, y) => ((x.dia || 7) - (y.dia || 7)) || x.de - y.de).map(f => el('div', { class: 'pag-linha' },
    el('span', { class: 'pag-info' }, el('strong', { text: `${(f.nome || '').trim() ? '⚠️ ' + f.nome : '🔴 Sem atendimento'}` }),
      el('span', { class: 'suave', text: `${DIAS[f.dia]}, ${f.de === f.ate ? `às ${f.de}h` : `das ${f.de}h às ${f.ate}h`}` })),
    el('button', { type: 'button', class: 'link perigo-texto', text: 'Excluir', onclick: () => { a.fixos = fixosSemPaciente().filter(x => x.id !== f.id); salvarPerfil(); render(history.state); } })));
  const novo = async tipo => {
    const sd = el('select', { 'aria-label': 'Dia' }, [1, 2, 3, 4, 5, 6, 0].map(d => el('option', { value: String(d), text: DIAS[d] })));
    const de = el('select', { 'aria-label': 'Das' }, opcoesHora()), ate = el('select', { 'aria-label': 'Até' }, opcoesHora());
    de.value = '12'; ate.value = '12';
    const nome = el('input', { type: 'text', placeholder: 'Ex.: Mestrado, Almoço, Orientadora', 'aria-label': 'Nome do compromisso' });
    const ok = await janela(tipo === 'comp' ? 'Novo compromisso fixo' : 'Novo horário sem atendimento', [
      el('label', { class: 'campo' }, el('span', { text: 'Dia da semana' }), sd),
      el('div', { class: 'grade duas' }, el('label', { class: 'campo' }, el('span', { text: 'Primeiro horário' }), de), el('label', { class: 'campo' }, el('span', { text: 'Último horário' }), ate)),
      tipo === 'comp' && el('label', { class: 'campo' }, el('span', { text: 'Nome' }), nome),
      el('p', { class: 'suave pequeno', text: 'Vale toda semana. Exemplo: Mestrado de 10h a 16h ocupa as linhas 10h, 11h, 12h, 13h, 14h, 15h e 16h.' })],
      [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]);
    if (!ok) return;
    if (tipo === 'comp' && !nome.value.trim()) return aviso('Falta o nome', 'Escreva o nome do compromisso.');
    const [x, y] = [Number(de.value), Number(ate.value)].sort((p, q) => p - q);
    fixosSemPaciente().push({ id: crypto.randomUUID(), dia: Number(sd.value), de: x, ate: y, nome: tipo === 'comp' ? nome.value.trim() : '' });
    salvarPerfil(); render(history.state);
  };
  mostrar(
    cabecalho('Expediente e compromissos', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: 'Horários de atendimento' }),
        el('p', { class: 'suave pequeno', text: 'As linhas da lista da semana vão do primeiro ao último horário de cada dia.' }), ...dias),
      el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: 'Compromissos e horários fixos sem paciente' }),
        fixos.length ? fixos : el('p', { class: 'suave pequeno', text: 'Nenhum ainda.' }),
        el('div', { class: 'botoes-linha' },
          el('button', { type: 'button', class: 'secundario compacto', text: '+ ⚠️ Compromisso', onclick: () => novo('comp') }),
          el('button', { type: 'button', class: 'secundario compacto', text: '+ 🔴 Sem atendimento', onclick: () => novo('bloq') })))));
}

// Versão 27: tocar no dia da agenda abre as opções daquele dia.
async function acoesDiaAgenda(d) {
  const r = await janela(dataComDia(d), [el('p', { class: 'suave', text: 'O que deseja fazer neste dia?' })],
    [{ rotulo: 'Fechar', valor: null }, { rotulo: 'Ver na Lista da semana', valor: 'lista' }, { rotulo: 'Feriados e dias sem atendimento', valor: 'feriados' },
      { rotulo: '+ Agendar neste dia', valor: 'agendar', estilo: 'primario' }]);
  if (r === 'agendar') { agendamentoRasc = { pid: '', data: d, hora: '', repetir: 'semanal', sessoes: String(MAX_SESSOES_SERIE), extras: [], ajustado: true }; ir({ tela: 'agendar' }); }
  if (r === 'lista') ir({ tela: 'listaSemana', semana: d });
  if (r === 'feriados') ir({ tela: 'feriados' });
}

// Versão 31: cadastrar na hora, pelo nome, quem ainda não preencheu o Google Forms.
// Fica como cadastro provisório: quando a ficha do Forms chegar, "Atualizar do Drive" completa este mesmo cadastro.
async function pacienteRapido() {
  const v = await dialogo({ titulo: 'Paciente novo', texto: 'Escreva o nome como ele é chamado. Quando a ficha do Google Forms chegar, o cadastro é completado sem duplicar.',
    campos: [{ rotulo: 'Nome' }, { rotulo: 'Celular (WhatsApp), se tiver', tipo: 'tel' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Cadastrar', valor: true, estilo: 'primario' }] });
  if (!v || !(v[0] || '').trim()) return null;
  const nome = v[0].trim().replace(/\s+/g, ' ');
  const igual = cadastros.find(c => !c.arquivado && norm(c.nome) === norm(nome));
  if (igual) { await aviso('Já existe', `${igual.nome} já está cadastrado: foi escolhido na lista.`); return igual; }
  const c = await criarCadastro({ nome, nomeLista: nome, telefone: (v[1] || '').trim(), provisorio: true });
  if (modo === 'dono' && !pacientes.some(p => p.id === c.id)) {
    const agora = agoraISO();
    const p = { id: c.id, nome, criadoEm: agora, atualizadoEm: agora, arquivado: false,
      dados: { nascimento: '', cpf: '', telefone: c.telefone, contatoEmergencia: '', inicio: '', frequencia: '' }, demanda: '', temas: '', observacoes: '' };
    await Cofre.salvar('p:' + p.id, p);
    pacientes.push(p);
  }
  return c;
}

// =====================================================================
// Versão 43: pagamentos mais organizados — cartão claro na tela inicial e abas
// Resumo · Quem deve · Lista do mês (formato da "Lista de pagamentos") · Mensais (formato de "Pagamentos mensais").
// =====================================================================
function segmentoAbasMes(ym) {
  return segmentoEscolha(ABAS_MES, abaMes === 'ano' ? 'ano' : 'mes', k => ir({ tela: 'mes', ym, aba: k }, false), 'dois');
}
function devedores() {
  const ym = hojeISO().slice(0, 7);
  return cadastros.map(c => {
    const pend = atendimentosDe(c.id).filter(emAberto); // marcou que veio (ou falta cobrada): já deve, mesmo que a data seja futura
    const total = pend.reduce((t, a) => t + valorDe(a), 0);
    const atraso = pend.filter(a => a.data.slice(0, 7) < ym).reduce((t, a) => t + valorDe(a), 0);
    return { c, pend, total, atraso, desde: pend.map(a => a.data).sort()[0] };
  }).filter(x => x.pend.length > 0).sort((a, b) => b.atraso - a.atraso || b.total - a.total); // aparece mesmo sem valor no cadastro
}
function cartaoPagamentosInicio(ym, tot) {
  // versão 80: nomes claros (um número não inclui o outro) e o total devido
  const ds = devedores(), emAtraso = ds.filter(x => x.atraso > 0);
  const mesNome = nomeMes(ym).split(' ')[0];
  const caixa = (rot, valor, extra, cls = '', aba = null) => el(aba ? 'button' : 'div', { type: aba ? 'button' : undefined, class: 'pag-numero ' + cls + (aba ? ' tocavel' : ''), onclick: aba ? () => { const [a2, f2] = aba.split(':'); ir(a2 === 'devendo' ? { tela: 'devendo', filtro: f2 || 'todos' } : { tela: 'mes', aba: a2 }); } : undefined },
    el('small', { text: rot }), el('strong', { text: 'R$ ' + reais(valor) }), extra && el('span', { class: 'suave pequeno', text: extra }));
  return el('section', { class: 'cartao pagamentos-inicio' },
    el('button', { type: 'button', class: 'cartao-titulo dia-botao', onclick: () => ir({ tela: 'mes', aba: 'mes' }) },
      el('span', { class: 'ic-bolha' }, icone('moeda')), el('span', { text: `Pagamentos de ${mesNome.toLowerCase()}` }), el('span', { class: 'dia-mais', 'aria-hidden': 'true', text: '›' })),
    el('div', { class: 'pag-numeros' },
      caixa('Recebido no mês', tot.recebido, null, 'ok', 'mes'),
      caixa(`${mesNome}: falta receber`, tot.aReceber, null, '', 'devendo:mes'),
      caixa('Meses anteriores: falta receber', tot.anteriores, emAtraso.length ? `${emAtraso.length} ${emAtraso.length === 1 ? 'paciente' : 'pacientes'}` : 'ninguém', tot.anteriores > 0 ? 'alerta' : '', 'devendo:anteriores')),
    el('p', { class: 'suave pequeno', text: `Total devido hoje: R$ ${reais(tot.aReceber + tot.anteriores)}` }),
    el('div', { class: 'botoes-linha' },
      el('button', { type: 'button', class: 'primario compacto', text: 'Mês', onclick: () => ir({ tela: 'mes', aba: 'mes' }) }),
      el('button', { type: 'button', class: 'secundario compacto', text: 'Ano', onclick: () => ir({ tela: 'mes', aba: 'ano' }) }),
      el('button', { type: 'button', class: 'secundario compacto', text: `Quem deve (${ds.length})`, onclick: () => ir({ tela: 'devendo', filtro: 'todos' }) })));
}
const MESES_CURTOS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const ddmm = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
function telaMesAba(ym) {
  const telaNav = abaMes === 'recibos' ? 'recibos' : 'mes';
  const nav = el('div', { class: 'navega' },
    el('button', { type: 'button', class: 'secundario compacto com-icone', onclick: () => ir({ tela: telaNav, ym: somarMeses(ym, -1) }, false) }, icone('voltar'), el('span', { text: 'Anterior' })),
    el('strong', { text: abaMes === 'mensais' ? 'Últimos 12 meses' : nomeMes(ym) }),
    el('button', { type: 'button', class: 'secundario compacto com-icone', disabled: ym >= hojeISO().slice(0, 7), onclick: () => ir({ tela: telaNav, ym: somarMeses(ym, 1) }, false) }, el('span', { text: 'Seguinte' }), icone('seguinte')));
  let corpo;
  if (abaMes === 'fechamento') corpo = corpoFechamento(ym);
  else if (abaMes === 'devendo') {
    const ds = devedores(), total = ds.reduce((t, x) => t + x.total, 0);
    corpo = [
      el('div', { class: 'cartao destaque total-clinica' }, el('small', { text: 'Total em aberto (sessões já realizadas ou cobradas)' }), el('strong', { text: 'R$ ' + reais(total) }),
        el('span', { text: `${ds.length} ${ds.length === 1 ? 'paciente' : 'pacientes'}` })),
      ds.length ? ds.map(x => el('button', { type: 'button', class: 'cartao paciente', onclick: () => ir({ tela: 'adm', id: x.c.id, aba: 'pagamentos' }) },
        avatar(x.c),
        el('span', { class: 'info' }, el('span', { class: 'nome', text: x.c.nome }),
          el('span', { class: 'meta' },
            x.atraso > 0 ? el('span', { class: 'selo areceber', text: `Em atraso R$ ${reais(x.atraso)}` }) : el('span', { class: 'selo parcial', text: 'Deste mês' }),
            el('span', { text: `${x.pend.length} ${x.pend.length === 1 ? 'sessão' : 'sessões'} desde ${ddmm(x.desde)}` }),
            )),
        el('strong', { class: 'valor-lista', text: x.total ? 'R$ ' + reais(x.total) : 'valor a definir' })))
        : el('div', { class: 'cartao vazio-cartao' }, el('span', { class: 'ic-bolha grande' }, icone('moeda')), el('p', { text: 'Ninguém devendo. 🎉' })),
      el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => lancarDividaAnterior() }, icone('mais'), el('span', { text: 'Lançar dívida de meses anteriores' })),
      el('p', { class: 'suave pequeno', text: 'Toque no paciente para ver as sessões em aberto, registrar o pagamento, corrigir uma cobrança errada ou mandar a mensagem de cobrança. Dívidas de antes do aplicativo (outubro e meses anteriores): use "Lançar dívida de meses anteriores".' })];
  } else if (abaMes === 'recibos') {
    // Versão 57: só os pacientes que pedem recibo, com o que pagaram no mês e se o comprovante já saiu.
    const de = ym + '-01', ate = ym + '-' + String(new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0).getDate()).padStart(2, '0');
    const linhas = cadastros.filter(pedeRecibo).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(c => {
      const gs = pagamentos.filter(g => g.pid === c.id && g.data.slice(0, 7) === ym);
      const pago = gs.reduce((t, g) => t + valorNum(g.valor), 0);
      const recibos = docsDe(c.id, 'emitido').filter(d => d.modelo === 'recibo' && (d.data || '').slice(0, 7) === ym);
      const notas = gs.filter(g => g.nf?.emitida);
      const feito = gs.length ? !gs.some(g => comprovantePendente(c, g)) : false;
      return { c, gs, pago, feito, recibos, notas };
    }).sort((a, b) => (b.gs.length && !b.feito) - (a.gs.length && !a.feito)); // quem tem recibo a emitir aparece primeiro
    const faltam = linhas.filter(x => x.gs.length && !x.feito).length;
    corpo = [
      el('div', { class: 'cartao destaque total-clinica' }, el('small', { text: 'Pacientes que pedem recibo' }), el('strong', { text: String(linhas.length) }),
        el('span', { text: faltam ? `${faltam} com recibo ou nota a emitir neste mês` : 'Nenhum comprovante pendente neste mês' })),
      // versão 97: no alto
      el('button', { type: 'button', class: linhas.length ? 'secundario com-icone centralizado' : 'primario com-icone centralizado', onclick: escolherPacientesRecibo }, icone('mais'),
        el('span', { text: linhas.length ? 'Marcar ou desmarcar pacientes' : 'Escolher os pacientes que pedem recibo' })),
      linhas.length ? linhas.map(x => {
        const doc = (x.c.cpfPagador || x.c.cpf || '').trim();
        return el('div', { class: 'cartao pilha' },
          // versão 98: nome abre a página do paciente; ao lado, WhatsApp (envia o comprovante) e lixeira (tira da lista)
          el('div', { class: 'linha-devedor' },
            el('button', { type: 'button', class: 'cartao paciente', onclick: () => ir({ tela: 'adm', id: x.c.id, aba: 'documentos' }) },
              avatar(x.c),
              el('span', { class: 'info' }, el('span', { class: 'nome', text: x.c.nome }),
                el('span', { class: 'meta' },
                  el('span', { class: 'selo ' + (x.c.nf ? 'nota' : 'parcial'), text: x.c.nf ? 'Nota fiscal' : 'Recibo' }),
                  el('span', { text: (x.c.pagador ? `Pago por ${x.c.pagador}` : '') + (doc ? `${x.c.pagador ? ' · ' : ''}CPF ${doc}` : `${x.c.pagador ? ' · ' : ''}falta CPF`) }))),
              x.pago ? el('strong', { class: 'valor-lista', text: 'R$ ' + reais(x.pago) }) : icone('seguinte')),
            el('div', { class: 'botoes-mini' },
              botaoIcone(`Enviar comprovante para ${x.c.nome} pelo WhatsApp`, 'mensagem', () => enviarComprovanteWhats(x.c, ym, x.gs)),
              botaoIcone(`Tirar ${x.c.nome} da lista de quem pede recibo`, 'lixeira', () => tirarDaListaRecibo(x.c)))),
          el('div', { class: 'linha-copiar' },
            el('span', { class: 'selo ' + (!x.gs.length ? '' : x.feito ? 'pago' : 'areceber'), text: !x.gs.length ? 'Sem pagamento no mês' : x.feito ? '✅ Emitido' : '⏳ A emitir' }),
            el('button', { type: 'button', class: 'secundario compacto', text: `${x.c.nf ? 'Nota fiscal' : 'Recibo'} ✏️`, onclick: () => escolherTipoRecibo(x.c) }),
            el('button', { type: 'button', class: x.gs.length && !x.feito ? 'primario compacto' : 'secundario compacto', text: 'Emitir', onclick: () => escolherRecibo(x.c, { soPagas: true, de, ate }) })));
      }) : el('div', { class: 'cartao vazio-cartao' }, el('p', { text: 'Nenhum paciente marcado ainda.' })),
      el('p', { class: 'suave pequeno', text: '"Emitir" oferece o recibo do aplicativo ou a nota fiscal no site. Também dá para marcar no cadastro de cada paciente: "Este paciente pede recibo".' })];
  } else if (abaMes === 'lista') {
    const gs = pagamentos.filter(g => g.data.slice(0, 7) === ym).sort((a, b) => a.data.localeCompare(b.data));
    const total = gs.reduce((t, g) => t + valorNum(g.valor), 0);
    const consulta = g => {
      const c = cadastroDe(g.pid);
      const ats = atendimentos.filter(a => (g.atendimentos || []).includes(a.id)).map(a => a.data).sort();
      if (c && (c.modoPagamento === 'mensal' || c.modoPagamento === 'quinzenal') && ats.length > 2) return nomeMes(ats[0].slice(0, 7)).split(' ')[0].toLowerCase();
      return ats.length ? ats.map(ddmm).join(', ') : '—';
    };
    corpo = [
      el('div', { class: 'cartao destaque total-clinica' }, el('small', { text: `TOTAL de ${nomeMes(ym).toLowerCase()}` }), el('strong', { text: 'R$ ' + reais(total) }), el('span', { text: `${gs.length} ${gs.length === 1 ? 'pagamento' : 'pagamentos'}` })),
      el('div', { class: 'tabela-rolagem' }, el('table', { class: 'tabela-pag' },
        el('thead', {}, el('tr', {}, ...['NOME', 'CONSULTA', 'VALOR', 'PAGAMENTO', 'NOTA'].map(t => el('th', { text: t })))),
        el('tbody', {}, gs.length ? gs.map(g => { const c = cadastroDe(g.pid);
          return el('tr', { onclick: () => c && dialogoPagamento(c, g) },
            el('td', { text: c ? (c.nomeLista || c.nome) : '—' }), el('td', { text: consulta(g) }), el('td', { class: 'num', text: reais(valorNum(g.valor)) }),
            el('td', { text: ddmm(g.data) }), el('td', { text: g.nf?.emitida ? (g.nf.numero ? 'nº ' + g.nf.numero : '✓') : (c?.nf ? 'pendente' : '—') }));
        }) : el('tr', {}, el('td', { colspan: '5', class: 'suave', text: 'Nenhum pagamento registrado neste mês.' }))))),
      el('p', { class: 'suave pequeno', text: 'É a "Lista de pagamentos" do mês, montada sozinha a partir dos pagamentos registrados. Toque numa linha para abrir o pagamento.' })];
  } else {
    const meses = Array.from({ length: 12 }, (_, i) => somarMeses(ym, -i));
    const mensais = cadastros.filter(c => !c.arquivado && (c.modoPagamento === 'mensal' || c.modoPagamento === 'quinzenal')).sort((a, b) => (Number(a.diaPagamento) || 99) - (Number(b.diaPagamento) || 99) || a.nome.localeCompare(b.nome, 'pt-BR'));
    // Olha as sessões de cada mês: todas pagas ✅, parte paga 🟡, nada pago 🔴 (no mês atual ainda ⏳).
    const marca = (c, m) => {
      const ats = atendimentosDe(c.id).filter(a => a.data.slice(0, 7) === m && dentroDoFinanceiro(a) && (a.pagamento === 'areceber' || a.pagamento === 'pago'));
      if (!ats.length) return pagamentos.some(g => g.pid === c.id && g.data.slice(0, 7) === m) ? '✅' : '❌';
      const pagas = ats.filter(a => a.pagamento === 'pago').length;
      if (pagas === ats.length) return '✅';
      if (m >= hojeISO().slice(0, 7)) return '⏳';
      return pagas ? '🟡' : '🔴';
    };
    corpo = [
      el('div', { class: 'tabela-rolagem' }, el('table', { class: 'tabela-pag mensais' },
        el('thead', {}, el('tr', {}, el('th', { text: 'NOME' }), el('th', { text: 'DT' }), ...meses.map(m => el('th', { text: MESES_CURTOS[Number(m.slice(5)) - 1] })))),
        el('tbody', {}, mensais.length ? mensais.map(c => el('tr', { onclick: () => ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }) },
          el('td', { text: c.nomeLista || c.nome }), el('td', { class: 'num', text: c.diaPagamento || '—' }), ...meses.map(m => el('td', { class: 'marca', text: marca(c, m) }))))
          : el('tr', {}, el('td', { colspan: String(meses.length + 2), class: 'suave', text: 'Nenhum paciente com pagamento mensal ou quinzenal.' }))))),
      el('div', { class: 'lista-legenda' }, ...[['✅', 'Pagou'], ['🟡', 'Pagou uma parte'], ['🔴', 'Em atraso'], ['⏳', 'Mês em andamento, ainda não pago'], ['❌', 'Sem sessões no mês']].map(([e, t]) => el('div', {}, el('span', { class: 'lista-emoji', text: e }), el('span', { text: t })))),
      el('p', { class: 'suave pequeno', text: 'É o quadro de "Pagamentos mensais", preenchido sozinho. DT é o dia combinado de pagamento (no cadastro do paciente).' })];
  }
  if (abaMes === 'recibos') return mostrar(cabecalho('Quem pede recibo', { voltar: true }), el('div', { class: 'conteudo pilha' }, nav, ...corpo));   // versão 88: sem abas e sem "Registrar pagamento"
  mostrar(cabecalho('Pagamentos', { voltar: true }),
    el('div', { class: 'conteudo pilha' }, segmentoAbasMes(ym), abaMes !== 'devendo' && abaMes !== 'fechamento' && nav, ...corpo),
    el('button', { type: 'button', class: 'fab estendido', onclick: () => { pagamentoRasc = null; ir({ tela: 'pagar' }); } }, icone('mais'), el('span', { text: 'Registrar pagamento' })));
}

// =====================================================================
// Versão 44: pagamento de cada sessão, direto onde a presença é marcada.
// Veio / faltou / desmarcou em cima da hora → a sessão fica "a receber" com o valor do cadastro;
// um toque em "Pagou" registra o pagamento daquela sessão (entra na Lista do mês e sai de "Quem deve").
// =====================================================================
function chipPagamentoSessao(c, a) {
  if (!a || !a.pagamento) return null;
  if (a.pagamento === 'pago') return el('span', { class: 'chip pago-chip', text: `✅ Pago R$ ${reais(valorDe(a))}` });
  if (a.pagamento === 'mensalidade') { const m = atendimentos.find(x => x.id === `mens-${c.id}-${a.data.slice(0, 7)}`);
    return el('button', { type: 'button', class: 'chip', text: m?.pagamento === 'pago' ? '✅ Mensalidade paga' : '📅 Na mensalidade', onclick: e => { e.stopPropagation(); ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }); } }); }
  if (a.pagamento === 'areceber') return el('button', { type: 'button', class: 'chip acao marcado', 'aria-label': `Pagamento da sessão de ${c.nome}`, text: valorDe(a) ? `⏳ A receber R$ ${reais(valorDe(a))}` : '⏳ A receber', onclick: e => { e.stopPropagation(); perguntarPagamento(c, a); } });
  return a.presenca ? el('span', { class: 'chip', text: a.abonada ? '🤝 Abonada' : 'Não cobra' }) : null;
}
// Versão 45: o toque pergunta primeiro se pagou; "Ainda não" deixa a sessão em "Quem deve" e guarda que foi conferida.
async function perguntarPagamento(c, a) {
  const r = await janela(`${c.nome}`, [el('p', { text: `Sessão de ${dataComDia(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}${valorDe(a) ? ' · R$ ' + reais(valorDe(a)) : ''}` }),
    el('p', { class: 'suave', text: a.conferidaEm ? `Conferido em ${dataCurta(a.conferidaEm)}: ainda não tinha pago.` : 'Está em "Quem deve" até o pagamento ser registrado.' })],
    [{ rotulo: 'Fechar', valor: null }, { rotulo: '✏️ Outro valor', valor: 'valor' }, { rotulo: '🚫 Não cobrar', valor: 'naocobrar' }, { rotulo: 'Ainda não pagou', valor: 'nao' }, { rotulo: '✅ Pagou', valor: 'sim', estilo: 'primario' }]);
  if (r === 'sim') return pagarSessao(c, a);
  if (r === 'naocobrar') return naoCobrarSessao(c, a);
  if (r === 'valor') return mudarValorSessao(c, a);
  if (r === 'nao') { a.conferidaEm = hojeISO(); salvarAt(a); indicarStatus('Continua em "Quem deve"'); render(history.state); }
}
// Versão 54: o valor da sessão não é fixo; muda só esta sessão, sem mexer no cadastro nem nas outras.
async function mudarValorSessao(c, a) {
  const r = await dialogo({ titulo: 'Valor desta sessão', texto: `${c.nome} · sessão de ${dataComDia(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}.`,
    campos: [{ rotulo: 'Valor (R$)', valor: valorDe(a) ? reais(valorDe(a)) : '' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const v = valorNum(r);
  if (!v) return aviso('Falta o valor', 'Digite o valor desta sessão.');
  a.valor = String(v); salvarAt(a);
  indicarStatus(`Valor da sessão: R$ ${reais(v)}`);
  render(history.state);
  return perguntarPagamento(c, a);
}
async function pagarSessao(c, a) {
  const r = await dialogo({ titulo: 'Pagamento desta sessão', texto: `${c.nome} · sessão de ${dataComDia(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}.`,
    // O valor pode variar: vem sugerido do cadastro (se houver) e o administrativo digita o que foi pago.
    campos: [{ rotulo: 'Valor pago (R$)', valor: valorDe(a) ? reais(valorDe(a)) : '' }, { rotulo: 'Data do pagamento', tipo: 'date', valor: hojeISO() }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Registrar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const [valor, data] = r;
  if (!valorNum(valor)) return aviso('Falta o valor', 'Digite quanto foi pago.');
  if (valorNum(valor) !== valorDe(a)) { a.valor = String(valorNum(valor)); salvarAt(a); } // a sessão passa a valer o que foi pago
  const g = await registrarPagamento(c, { valor, data: data || hojeISO(), ids: [a.id] });
  indicarStatus('Pagamento registrado');
  render(history.state);
  // Versão 49: logo depois do pagamento, os dois jeitos de comprovar: recibo com texto próprio ou nota fiscal no Emissor Nacional (gov.br).
  // Versão 92: "Agora não" deixa o pagamento nas pendências do administrativo (se o paciente pede recibo).
  const cxPede = el('input', { type: 'checkbox', checked: pedeRecibo(c) });
  const r2 = await janela('Pagamento registrado', [el('p', { text: `${c.nome} · R$ ${reais(valorNum(valor))}` }),
    el('label', { class: 'marcar' }, cxPede, el('span', { text: c.nf ? 'Este paciente pede nota fiscal' : 'Este paciente pede recibo ou nota' })),
    el('p', { class: 'suave pequeno', text: 'Emitir agora? Com "Agora não", fica nas pendências do administrativo (tela inicial dele) até o comprovante sair.' })],
    [{ rotulo: 'Agora não', valor: null }, { rotulo: '📄 Recibo', valor: 'recibo' }, { rotulo: '🏛️ Nota fiscal (gov.br)', valor: 'nota', estilo: c.nf ? 'primario' : undefined }]);
  if (cxPede.checked !== pedeRecibo(c)) { c.recibo = cxPede.checked; if (!cxPede.checked) c.nf = false; c.atualizadoEm = agoraISO(); salvarCadastro(c); await salvarAgora(); }
  if (r2 === 'recibo') novaDeclaracao(c, { modelo: 'recibo', soPagas: true, de: a.data.slice(0, 8) + '01', ate: a.data > hojeISO() ? a.data : hojeISO() });
  else if (r2 === 'nota' && g) abrirNotaFiscal(c, g);
  else if (pedeRecibo(c)) { indicarStatus('Ficou nas pendências de recibo/nota'); render(history.state); }
}


// =====================================================================
// Versão 58: lembretes para o administrativo.
// O Rodrigo escreve; o lembrete vai pela sincronização para a tela inicial do celular do assistente
// e, se ele quiser, também abre o WhatsApp do assistente com o texto pronto.
// Ficam fora da área clínica: o aviso pede para não escrever nada clínico.
// =====================================================================
// Versão 67: recados nos dois sentidos. l.para = 'adm' (do Rodrigo para o assistente) ou 'dono' (do assistente para o Rodrigo).
const paraMim = l => (l.para || 'adm') === (modo === 'adm' ? 'adm' : 'dono');
// versão 145: conversa em cada recado — respostas, "lido" de cada lado e apagar depois de lido
const euLado = () => modo === 'adm' ? 'adm' : 'dono';
const ladoOutro = () => modo === 'adm' ? 'dono' : 'adm';
const autorRecado = l => (l.para || 'adm') === 'adm' ? 'dono' : 'adm';
const respostasDe = l => recadoExtras.filter(x => x.tipoRegistro === 'resposta' && x.recado === l.id).sort((a, b) => (a.criadoEm || '').localeCompare(b.criadoEm || ''));
function ultimaDoRecado(l) {
  const rs = respostasDe(l), u = rs[rs.length - 1];
  return u ? { de: u.de, em: u.criadoEm } : { de: autorRecado(l), em: l.criadoEm || '' };
}
function lidoEm(l, lado) {
  const x = recadoExtras.find(x => x.tipoRegistro === 'leitura' && x.recado === l.id && x.lado === lado);
  const antigo = l.feito && (l.feitoPor || (l.para || 'adm')) === lado ? l.feitoEm : '';   // recados antigos: "Feito" valia como lido
  return [x?.em || '', antigo || ''].sort().pop();
}
const naoLidoPorMim = l => { const u = ultimaDoRecado(l); return u.de !== euLado() && (lidoEm(l, euLado()) || '') < u.em; };
const outroLeu = l => { const u = ultimaDoRecado(l); return u.de === euLado() && (lidoEm(l, ladoOutro()) || '') >= u.em; };
const lembretesAdmPendentes = () => lembretesAdm.filter(l => naoLidoPorMim(l) && (l.desde || '') <= hojeISO())
  .sort((a, b) => ultimaDoRecado(a).em.localeCompare(ultimaDoRecado(b).em));
const enviadosPendentes = () => lembretesAdm.filter(l => ultimaDoRecado(l).de === euLado() && !outroLeu(l));
function marcarRecadoLido(l, silencioso = false) {
  const id = `leitura-${l.id}-${euLado()}`;
  let x = recadoExtras.find(y => y.id === id);
  if (!x) { x = { id, tipoRegistro: 'leitura', recado: l.id, lado: euLado(), criadoEm: agoraISO() }; recadoExtras.push(x); }
  x.em = agoraISO(); salvarLem(x);
  if (!silencioso) { indicarStatus('Marcado como lido.'); try { if (typeof sincronizarSozinho === 'function') sincronizarSozinho(); } catch { } render(history.state); }
}
async function responderRecado(l) {
  const texto = el('textarea', { rows: '3', placeholder: 'Sua resposta' });
  const cx = el('input', { type: 'checkbox' });
  const r = await janela('Responder', [el('p', { class: 'recado-citado', text: l.texto }),
    el('label', { class: 'campo' }, el('span', { text: 'Resposta' }), texto),
    el('label', { class: 'marcar' }, cx, el('span', { text: `Mandar também pelo WhatsApp de ${nomeDestino()}` })),
    euLado() === 'dono' && el('p', { class: 'faixa', text: 'O assistente vai ler. Não escreva nada clínico.' })],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Enviar resposta', valor: true, estilo: 'primario' }]);
  if (!r || !texto.value.trim()) return;
  const agora = agoraISO();
  const x = { id: crypto.randomUUID(), tipoRegistro: 'resposta', recado: l.id, de: euLado(), texto: texto.value.trim(), criadoEm: agora };
  recadoExtras.push(x); salvarLem(x);
  marcarRecadoLido(l, true);   // quem responde já leu
  await salvarAgora();
  if (cx.checked) { const n = numeroDestino(); if (n) abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(`↩️ Resposta: ${x.texto}\n(sobre: ${l.texto.slice(0, 80)})`)}`); }
  indicarStatus('Resposta enviada.');
  try { if (typeof sincronizarSozinho === 'function') sincronizarSozinho(); } catch { }
  render(history.state);
}
const campoWhatsDestino = () => modo === 'adm' ? 'whatsDono' : 'whatsAdm';
const nomeDestino = () => modo === 'adm' ? 'o Rodrigo' : 'o assistente';
function numeroDestino() {
  const v = perfil[campoWhatsDestino()] || (modo === 'adm' ? perfil.telefone : '') || '';
  return numeroWhats(v) || null;
}
function textoLembreteAdm(l) {
  const c = l.pid ? cadastroDe(l.pid) : null;
  return `📌 ${(l.para || 'adm') === 'dono' ? 'Recado do administrativo' : 'Lembrete'}${c ? ' · ' + c.nome : ''}\n${l.texto}`;
}
async function enviarLembreteWhats(l) {
  const n = numeroDestino();
  if (!n) return aviso('Falta o número', `Coloque o WhatsApp de ${nomeDestino()} na janela do recado.`);
  abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(textoLembreteAdm(l))}`);
}
// Janela para escrever um recado ao outro lado (de um paciente ou geral).
async function novoLembreteAdm(pid = null, textoInicial = '', depois = null) {
  const c = pid ? cadastroDe(pid) : null;
  const doAdm = modo === 'adm';
  const texto = el('textarea', { rows: '3', placeholder: doAdm ? 'Ex.: a paciente pediu para trocar o horário de quinta' : c ? 'Ex.: confirmar o horário de quinta' : 'Ex.: comprar papel para a impressora' });
  texto.value = textoInicial || '';
  const cx = el('input', { type: 'checkbox', checked: true });
  const campoTel = campoWhatsDestino();
  const tel = el('input', { type: 'tel', inputmode: 'tel', value: perfil[campoTel] || (doAdm ? perfil.telefone || '' : ''), placeholder: '(21) 99999-9999' });
  const titulo = doAdm ? 'Recado para o Rodrigo' : 'Lembrete para o administrativo';
  const r = await janela(c ? `${titulo} · ${c.nome}` : titulo, [
    !doAdm && el('p', { class: 'faixa', text: 'O assistente vai ler este texto. Não escreva nada clínico.' }),
    el('label', { class: 'campo' }, el('span', { text: doAdm ? 'Recado' : 'Lembrete' }), texto),
    el('label', { class: 'marcar' }, cx, el('span', { text: `Enviar também pelo WhatsApp de ${nomeDestino()}` })),
    el('label', { class: 'campo' }, el('span', { text: `WhatsApp de ${nomeDestino()} (fica guardado)` }), tel),
    el('p', { class: 'suave pequeno', text: `Aparece na tela inicial de ${nomeDestino()} depois da sincronização (🔁), e lá ${doAdm ? 'ele' : 'ele'} marca "Feito".` })
  ], [{ rotulo: 'Cancelar', valor: null }, { rotulo: doAdm ? 'Enviar recado' : 'Enviar lembrete', valor: true, estilo: 'primario' }]);
  if (!r || !texto.value.trim()) return;
  if (tel.value.trim() !== (perfil[campoTel] || '') && numeroWhats(tel.value)) {
    perfil[campoTel] = tel.value.trim(); perfil.atualizadoEm = agoraISO(); await Cofre.salvar('x:perfil', perfil);
  }
  const agora = agoraISO();
  const l = { id: crypto.randomUUID(), tipoRegistro: 'lembrete', para: doAdm ? 'dono' : 'adm', pid: pid || null, texto: texto.value.trim(), desde: hojeISO(), feito: false, criadoEm: agora, atualizadoEm: agora };
  lembretesAdm.push(l); salvarLem(l);
  await salvarAgora();
  if (depois) depois();
  if (cx.checked) await enviarLembreteWhats(l);
  indicarStatus(doAdm ? 'Recado enviado ao Rodrigo.' : 'Lembrete enviado ao administrativo.');
  try { if (typeof sincronizarSozinho === 'function') sincronizarSozinho(); } catch { /* sincroniza na próxima vez */ }
  render(history.state);
}
function concluirLembreteAdm(l) { marcarRecadoLido(l); }
async function apagarLembreteAdm(l) {
  const ok = await dialogo({ titulo: 'Apagar este recado?', texto: `${l.texto}\n\nSome nos dois aparelhos, com as respostas.`, botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Apagar', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  l.excluido = true; salvarLem(l); lapides.set(chaveLem(l), l);
  lembretesAdm = lembretesAdm.filter(x => x !== l);
  for (const x of recadoExtras.filter(x => x.recado === l.id)) { x.excluido = true; salvarLem(x); lapides.set(chaveLem(x), x); }
  recadoExtras = recadoExtras.filter(x => x.recado !== l.id);
  await salvarAgora();
  try { if (typeof sincronizarSozinho === 'function') sincronizarSozinho(); } catch { }
  render(history.state);
}
// Cartão "Recados": cada recado é uma conversa curta. Mostra quem escreveu, as respostas, se o outro lado já leu,
// e os botões Marcar como lida / Responder / Apagar.
function cartaoLembretesAdm(naTelaClinica = false) {
  const todos = lembretesAdm.filter(l => (l.desde || '') <= hojeISO() || autorRecado(l) === euLado())
    .sort((a, b) => (naoLidoPorMim(b) - naoLidoPorMim(a)) || ultimaDoRecado(b).em.localeCompare(ultimaDoRecado(a).em));
  if (naTelaClinica && !todos.length) return null;
  const nomeLado = lado => lado === euLado() ? 'Você' : lado === 'adm' ? 'Assistente' : 'Rodrigo';
  const quando = iso => iso ? `${dataCurta(iso.slice(0, 10)).slice(0, 5)} ${new Date(iso).toTimeString().slice(0, 5)}` : '';
  const outroNome = modo === 'adm' ? 'Rodrigo' : 'assistente';
  const novos = todos.filter(naoLidoPorMim).length;
  const linha = l => {
    const c = l.pid ? cadastroDe(l.pid) : null, novo = naoLidoPorMim(l), u = ultimaDoRecado(l);
    const lidoOutro = lidoEm(l, ladoOutro());
    const status = u.de === euLado()
      ? (outroLeu(l) ? el('span', { class: 'rc-status lido', text: `✓✓ Lido pelo ${outroNome} · ${quando(lidoOutro)}` }) : el('span', { class: 'rc-status', text: `✓ Enviado · o ${outroNome} ainda não leu` }))
      : novo ? el('span', { class: 'rc-status novo', text: '● Novo · ainda não lido por você' })
        : el('span', { class: 'rc-status lido', text: `✓ Lido por você · ${quando(lidoEm(l, euLado()))}` });
    return el('div', { class: 'recado' + (novo ? ' novo' : '') + (autorRecado(l) === euLado() ? ' meu' : '') },
      el('div', { class: 'rc-cab' }, el('strong', { text: autorRecado(l) === euLado() ? `Você → ${outroNome}` : `${nomeLado(autorRecado(l))} → você` }),
        el('small', { class: 'suave', text: quando(l.criadoEm) })),
      c && el('span', { class: 'rc-pac', text: c.nome }),
      el('p', { class: 'rc-texto', text: l.texto }),
      ...respostasDe(l).map(x => el('div', { class: 'rc-resp' + (x.de === euLado() ? ' minha' : '') },
        el('small', { class: 'suave', text: `↩️ ${nomeLado(x.de)} · ${quando(x.criadoEm)}` }), el('p', { text: x.texto }))),
      status,
      el('div', { class: 'rc-botoes' },
        novo && el('button', { type: 'button', class: 'primario compacto', text: '✓ Marcar como lida', onclick: () => marcarRecadoLido(l) }),
        el('button', { type: 'button', class: 'secundario compacto', text: '↩️ Responder', onclick: () => responderRecado(l) }),
        botaoIcone('Mandar pelo WhatsApp', 'mensagem', () => enviarLembreteWhats(l)),
        botaoIcone('Apagar', 'lixeira', () => apagarLembreteAdm(l))));
  };
  return el('section', { class: 'cartao lembretes-adm' },
    el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('mensagem')),
      el('span', { text: `Recados ${modo === 'adm' ? 'com o Rodrigo' : 'com o administrativo'}${novos ? ` (${novos} ${novos === 1 ? 'novo' : 'novos'})` : ''}` })),
    el('button', { type: 'button', class: 'primario com-icone centralizado largo', onclick: () => novoLembreteAdm() }, icone('mais'),
      el('span', { text: modo === 'adm' ? 'Novo recado para o Rodrigo' : 'Novo recado para o administrativo' })),
    ...(todos.length ? todos.map(linha) : [el('p', { class: 'suave', text: 'Nenhum recado agora.' })]),
    el('p', { class: 'suave pequeno', text: `Quem recebe toca em "Marcar como lida". Quem mandou vê "✓✓ Lido" e pode apagar. Apagar some nos dois aparelhos.` }));
}

// =====================================================================
// Versão 60: avisos no celular (notificações) quando a sincronização traz novidade do outro aparelho.
// Funcionam com o app aberto ou minimizado (enquanto o Android não o congela). O aviso não mostra nomes nem conteúdo:
// diz só o que chegou; o detalhe fica dentro do app, atrás da senha. Com tudo fechado, o WhatsApp faz esse papel.
// =====================================================================
function fotoParaAvisos() {
  return { naoLidos: new Set(lembretesAdm.filter(naoLidoPorMim).map(l => l.id + ultimaDoRecado(l).em)), lidosOutro: new Set(lembretesAdm.filter(outroLeu).map(l => l.id + ultimaDoRecado(l).em)),
    pags: new Set(pagamentos.map(g => g.id)), ats: new Map(atendimentos.map(a => [a.id, a.presenca || ''])) };
}
function avisarNovidades(antes) {
  const partes = [];
  if (modo === 'adm') {
    const novos = lembretesAdm.filter(l => naoLidoPorMim(l) && !antes.naoLidos.has(l.id + ultimaDoRecado(l).em)).length;
    if (novos) partes.push(novos === 1 ? '1 recado novo do Rodrigo' : `${novos} recados novos do Rodrigo`);
    const feitosR = lembretesAdm.filter(l => outroLeu(l) && !antes.lidosOutro.has(l.id + ultimaDoRecado(l).em)).length;
    if (feitosR) partes.push(feitosR === 1 ? '1 recado lido pelo Rodrigo' : `${feitosR} recados lidos pelo Rodrigo`);
    const pres = atendimentos.filter(a => a.presenca && antes.ats.has(a.id) && antes.ats.get(a.id) !== a.presenca).length;
    if (pres) partes.push(pres === 1 ? '1 presença marcada' : `${pres} presenças marcadas`);
  } else {
    const recados = lembretesAdm.filter(l => naoLidoPorMim(l) && !antes.naoLidos.has(l.id + ultimaDoRecado(l).em)).length;
    if (recados) partes.push(recados === 1 ? '1 recado do assistente' : `${recados} recados do assistente`);
    const feitos = lembretesAdm.filter(l => outroLeu(l) && !antes.lidosOutro.has(l.id + ultimaDoRecado(l).em)).length;
    if (feitos) partes.push(feitos === 1 ? '1 recado lido pelo assistente' : `${feitos} recados lidos pelo assistente`);
    const pags = pagamentos.filter(g => !antes.pags.has(g.id)).length;
    if (pags) partes.push(pags === 1 ? '1 pagamento registrado' : `${pags} pagamentos registrados`);
  }
  if (!partes.length) return;
  const texto = partes.join(' · ');
  indicarStatus('Novidade: ' + texto);
  mostrarNotificacao('Consultório', texto);
}
const avisosLigados = () => !!config.avisos && 'Notification' in window && Notification.permission === 'granted';
async function mostrarNotificacao(titulo, corpo) {
  if (!avisosLigados()) return;
  try {
    const reg = await navigator.serviceWorker?.ready;
    const op = { body: corpo, tag: 'consultorio-novidade', renotify: true, icon: 'icone-192.png', badge: 'icone-192.png', vibrate: [200, 100, 200] };
    if (reg?.showNotification) await reg.showNotification(titulo, op); else new Notification(titulo, op);
  } catch { /* sem aviso: a novidade continua no app */ }
}
async function alternarAvisos() {
  if (avisosLigados()) { config.avisos = false; await Cofre.salvarConfig(config); return render(history.state); }
  if (!('Notification' in window)) return aviso('Sem avisos', 'Este navegador não permite avisos. Abra o Consultório pelo ícone instalado na tela inicial.');
  const p = await Notification.requestPermission();
  if (p !== 'granted') return aviso('Avisos bloqueados', 'O Android não deu permissão. Para liberar: Configurações do Android → Apps → Consultório (ou Chrome) → Notificações → Permitir. Depois toque em Ativar de novo.');
  config.avisos = true; await Cofre.salvarConfig(config);
  await mostrarNotificacao('Consultório', 'Avisos ativados. Você será avisado quando chegar novidade do outro aparelho.');
  render(history.state);
}
function linhaAvisos(linha) {
  return linha('sino', 'Avisos no celular',
    avisosLigados() ? 'Ativados: avisa com som e vibração quando chega lembrete, presença ou pagamento do outro aparelho (com o app aberto ou minimizado).'
      : 'Desativados. Ative para ser avisado quando chegar novidade do outro aparelho.',
    el('button', { type: 'button', class: avisosLigados() ? 'secundario compacto' : 'primario compacto', text: avisosLigados() ? 'Desativar' : 'Ativar', onclick: alternarAvisos }));
}


// Janela para mudar o valor da sessão de um paciente a partir de uma data.
async function alterarValorSessao(c, aoFim) {
  const atual = valorNum(valorNaData(c));
  const hist = (c.valores || []).slice().sort((a, b) => b.desde.localeCompare(a.desde));
  const r = await dialogo({ titulo: `Valor da sessão · ${c.nome}`,
    texto: (atual ? `Valor atual: R$ ${reais(atual)}. ` : '') + 'O novo valor vale a partir da data escolhida; as sessões anteriores continuam com o valor antigo.'
      + (hist.length ? '\n\nHistórico: ' + hist.filter(v => valorNum(v.valor)).map(v => `R$ ${reais(valorNum(v.valor))} ${v.desde.startsWith('0000') ? 'antes' : 'desde ' + dataCurta(v.desde)}`).join(' · ') : ''),
    campos: [{ rotulo: 'Novo valor (R$)', valor: '', inputmode: 'decimal', placeholder: atual ? reais(atual) : '200,00' }, { rotulo: 'A partir de', tipo: 'date', valor: hojeISO() }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const [txt, desde0] = r; const novo = valorNum(txt), desde = desde0 || hojeISO();
  if (!novo) return aviso('Falta o valor', 'Digite o novo valor da sessão.');
  // valor que cada sessão teria antes da mudança (para não mexer em sessões com "outro valor" combinado)
  const ats = atendimentosDe(c.id).filter(a => a.data >= desde && a.pagamento !== 'pago');
  const antes = new Map(ats.map(a => [a.id, valorNum(valorNaData(c, a.data))]));
  if (!c.valores?.length) c.valores = [{ desde: '0000-01-01', valor: c.valor || '' }];
  c.valores = c.valores.filter(v => v.desde !== desde);
  c.valores.push({ desde, valor: String(novo) });
  c.valores.sort((a, b) => a.desde.localeCompare(b.desde));
  c.valor = String(valorNum(valorNaData(c)) || novo);
  c.atualizadoEm = agoraISO(); salvarCadastro(c);
  let mudadas = 0;
  for (const a of ats) if (!valorNum(a.valor) || valorNum(a.valor) === antes.get(a.id)) { a.valor = String(novo); salvarAt(a); mudadas++; }
  // versão 104: sessões ainda não pagas com outro valor (ex.: antes da data escolhida, com o valor padrão) — pergunta se corrige
  const outras = atendimentosDe(c.id).filter(a => a.pagamento === 'areceber' && !a.divida && valorDe(a) && Math.abs(valorDe(a) - novo) > 0.005);
  if (outras.length) {
    const ok = await dialogo({ titulo: 'Sessões em aberto com outro valor', texto: `${outras.length === 1 ? 'Há 1 sessão ainda não paga' : `Há ${outras.length} sessões ainda não pagas`} com outro valor: ${outras.map(a => `${dataCurta(a.data).slice(0, 5)} (R$ ${reais(valorDe(a))})`).join(', ')}. Passar ${outras.length === 1 ? 'ela' : 'todas'} para R$ ${reais(novo)}?`,
      botoes: [{ rotulo: 'Manter como estão', valor: null }, { rotulo: `Passar para R$ ${reais(novo)}`, valor: true, estilo: 'primario' }] });
    if (ok) for (const a of outras) { a.valor = String(novo); a.atualizadoEm = agoraISO(); salvarAt(a); mudadas++; }
  }
  await salvarAgora();
  indicarStatus(`Valor de ${primeiroNome(c.nome)}: R$ ${reais(novo)} a partir de ${dataCurta(desde)}${mudadas ? ` (${mudadas} ${mudadas === 1 ? 'sessão atualizada' : 'sessões atualizadas'})` : ''}.`);
  if (aoFim) aoFim(); else render(history.state);
}


// =====================================================================
// Versão 66: importação automática do Google Forms ("Informações dos pacientes").
// A cada sincronização, se a planilha mudou: quem é novo vira cadastro (e ficha, no aparelho do Rodrigo);
// quem já existe (mesmo CPF ou mesmo nome) é atualizado com a resposta mais recente do formulário.
// O que foi editado no app só é trocado quando o paciente manda uma resposta nova no formulário.
// Os dois aparelhos podem importar: o paciente novo recebe sempre o mesmo código, então não duplica.
// =====================================================================
function codigoForms(rec) {
  const base = soDigitos(rec.cpf).length === 11 ? 'cpf' + soDigitos(rec.cpf) : 'nome' + norm(rec.nome);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (const ch of base) { h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0; h2 = Math.imul(h2 + ch.charCodeAt(0), 2246822519) >>> 0; }
  return 'forms-' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
const CAMPOS_FORMS = ['cpf', 'nascimento', 'email', 'telefone', 'telefone2', 'pix'];
async function autoImportarForms(token, agora0 = false) {
  const id = idDoLink(driveCfg().fontes?.pacientes);
  if (!id || !token) return null;
  let ultimo = {}; try { ultimo = JSON.parse(localStorage.getItem('consultorio-forms') || '{}'); } catch { }
  if (!agora0 && ultimo.em && Date.now() - ultimo.em < 5 * 60000) return null;   // sozinho: no máximo a cada 5 minutos; tocando no 🔁: sempre
  const meta = await (await driveApi(`https://www.googleapis.com/drive/v3/files/${id}?fields=modifiedTime&supportsAllDrives=true`, token)).json();
  const salvarUltimo = () => { try { localStorage.setItem('consultorio-forms', JSON.stringify({ em: Date.now(), mod: meta.modifiedTime })); } catch { } };
  if (meta.modifiedTime && meta.modifiedTime === ultimo.mod) { salvarUltimo(); return null; }
  const recs = await lerFonte('pacientes', await baixarDoDrive(id, token));
  const agora = agoraISO();
  let novos = 0, atualizados = 0; const nomes = [];
  for (const r of recs) {
    const assin = JSON.stringify([r.nome, ...CAMPOS_FORMS.map(k => r[k] || ''), r.valor || '', r.modo || '']);
    let c = cadastros.find(x => (soDigitos(r.cpf).length === 11 && soDigitos(x.cpf) === soDigitos(r.cpf)) || norm(x.nome) === norm(r.nome)) || cadastroDe(codigoForms(r));
    if (!c) {
      const prov = cadastros.filter(x => x.provisorio && !soDigitos(x.cpf) && sugerirCadastro(x.nomeLista || x.nome, [{ id: 'ficha', nome: r.nome, apelidos: r.apelidos }]) === 'ficha');
      if (prov.length === 1) c = prov[0];
    }
    if (!c) {
      c = novoCadastro({ id: codigoForms(r), nome: r.nome, criadoEm: agora, atualizadoEm: agora });
      for (const k of CAMPOS_FORMS) if (r[k]) c[k] = r[k];
      if (r.valor) c.valor = r.valor;
      if (r.valorMensal) c.valorMensal = r.valorMensal;
      if (r.modo) c.modoPagamento = r.modo;
      c.formsAssinatura = assin; c.origem = 'formulário';
      cadastros.push(c); salvarCadastro(c); novos++; nomes.push(r.nome);
      for (const ap of r.apelidos || []) apelidos()[norm(ap)] ||= c.id;
      continue;
    }
    if (c.formsAssinatura === assin) continue;
    const primeiraVez = !c.formsAssinatura;   // já existia antes da importação automática: só preenche o vazio
    let mudou = false;
    if (c.provisorio && r.nome) { if (!c.nomeLista) c.nomeLista = c.nome; c.nome = r.nome; c.provisorio = false; mudou = true; }
    for (const k of CAMPOS_FORMS) if (r[k] && (primeiraVez ? !c[k] : c[k] !== r[k])) { c[k] = r[k]; mudou = true; }
    if (r.valor && !valorNum(c.valor) && !c.valores?.length) { c.valor = r.valor; mudou = true; }
    if (r.valorMensal && !valorNum(c.valorMensal)) { c.valorMensal = r.valorMensal; mudou = true; }
    if (r.modo && !c.modoPagamento) { c.modoPagamento = r.modo; mudou = true; }
    if (c.arquivado && !primeiraVez) { c.arquivado = false; mudou = true; }   // mandou o formulário de novo: voltou
    c.formsAssinatura = assin; c.atualizadoEm = agora; salvarCadastro(c);
    if (mudou && !primeiraVez) { atualizados++; nomes.push(c.nome); }
  }
  salvarUltimo();
  if (novos || atualizados) { salvarPerfil(); await salvarAgora(); if (modo === 'dono') { await sincronizarCadastros(); await salvarAgora(); } }
  return { novos, atualizados, nomes };
}


// =====================================================================
// Versão 68: Fechamento — mensal e anual.
// Previsto = sessões cobráveis do período (veio, faltou, desmarcou em cima da hora; não conta "Não cobra").
// Recebido = dessas sessões, as que já foram pagas. Não recebido = as que continuam a receber.
// Entrou no caixa = pagamentos registrados no período (inclui o que pagaram de meses anteriores).
// =====================================================================
let fechamentoAno = false;
function calcularFechamento(prefixo) {   // prefixo 'aaaa-mm' (mês) ou 'aaaa' (ano)
  const ats = atendimentos.filter(a => a.data.startsWith(prefixo) && !cadastroDe(a.pid)?.excluido && dentroDoFinanceiro(a));
  const cobraveis = ats.filter(a => a.pagamento === 'areceber' || a.pagamento === 'pago');
  const soma = l => l.reduce((t, a) => t + valorDe(a), 0);
  const pagas = cobraveis.filter(a => a.pagamento === 'pago'), abertas = cobraveis.filter(a => a.pagamento === 'areceber');
  const naoCobradas = ats.filter(a => a.pagamento === 'naocobrar' && ['realizada', 'falta', 'tardia'].includes(a.presenca));
  const r = {
    previsto: soma(cobraveis), recebido: soma(pagas), naoRecebido: soma(abertas), qtdPrevisto: cobraveis.length, qtdAbertas: abertas.length,
    naoCobradas: soma(naoCobradas), qtdNaoCobradas: naoCobradas.length,
    desmarcadas: ats.filter(a => a.presenca === 'cancelada' || a.presenca === 'remarcada').length,
    realizadas: ats.filter(a => a.presenca === 'realizada').length, faltas: ats.filter(a => a.presenca === 'falta' || a.presenca === 'tardia').length,
    caixa: pagamentos.filter(g => g.data.startsWith(prefixo)).reduce((t, g) => t + valorNum(g.valor), 0)
  };
  const porPac = new Map();
  for (const a of abertas) { const x = porPac.get(a.pid) || { c: cadastroDe(a.pid), total: 0, n: 0 }; x.total += valorDe(a); x.n++; porPac.set(a.pid, x); }
  r.devedores = [...porPac.values()].filter(x => x.c).sort((a, b) => b.total - a.total);
  r.pct = r.previsto ? Math.round(r.recebido / r.previsto * 100) : 0;
  return r;
}
function corpoFechamento(ym) {
  const ano = ym.slice(0, 4), hojeYm = hojeISO().slice(0, 7);
  const prefixo = fechamentoAno ? ano : ym;
  const f = calcularFechamento(prefixo);
  const titulo = fechamentoAno ? `Ano de ${ano}` : nomeMes(ym);
  const passo = fechamentoAno ? 12 : 1;
  const nav = el('div', { class: 'navega' },
    el('button', { type: 'button', class: 'secundario compacto com-icone', onclick: () => ir({ tela: 'mes', ym: somarMeses(ym, -passo) }, false) }, icone('voltar'), el('span', { text: 'Anterior' })),
    el('strong', { text: titulo }),
    el('button', { type: 'button', class: 'secundario compacto com-icone', disabled: fechamentoAno ? ano >= hojeYm.slice(0, 4) : ym >= hojeYm, onclick: () => { const alvo = somarMeses(ym, passo); ir({ tela: 'mes', ym: alvo > hojeYm ? hojeYm : alvo }, false); } }, el('span', { text: 'Seguinte' }), icone('seguinte')));
  // versão 90: cada número abre a lista de quem compõe o valor
  const caixa = (rot, valor, extra, cls = '', tipo = null) => el('button', { type: 'button', class: 'cartao numero tocavel ' + cls, onclick: () => ir({ tela: 'detalheFin', tipo, periodo: prefixo }) }, el('small', { text: rot + ' ›' }), el('strong', { text: 'R$ ' + reais(valor) }), extra && el('span', { class: 'suave pequeno', text: extra }));
  const barra = (pct, cls) => { const b = el('span', { class: 'barra-preenchida ' + cls }); b.style.width = Math.max(0, Math.min(100, pct)) + '%'; return b; };
  const partes = [
    segmentoEscolha({ mes: 'Mensal', ano: 'Anual' }, fechamentoAno ? 'ano' : 'mes', k => { fechamentoAno = k === 'ano'; telaMes(ym); }, 'dois'),
    nav,
    el('div', { class: 'cartao destaque total-clinica' },
      el('small', { text: `Recebido das sessões de ${fechamentoAno ? ano : nomeMes(ym).split(' ')[0].toLowerCase()}` }),
      el('strong', { text: 'R$ ' + reais(f.recebido) }),
      el('span', { text: f.previsto ? `${f.pct}% do previsto (R$ ${reais(f.previsto)})` : 'Nenhuma sessão cobrável no período' }),
      f.previsto > 0 && el('span', { class: 'barra-fechamento' }, barra(f.pct, 'ok'), barra(100 - f.pct, 'alerta'))),
    el('div', { class: 'resumo-fin' },
      caixa('Previsto', f.previsto, `${f.qtdPrevisto} ${f.qtdPrevisto === 1 ? 'sessão cobrável' : 'sessões cobráveis'}`, '', 'previsto'),
      caixa('Não recebido', f.naoRecebido, f.qtdAbertas ? `${f.qtdAbertas} ${f.qtdAbertas === 1 ? 'sessão' : 'sessões'} · ${f.devedores.length} ${f.devedores.length === 1 ? 'paciente' : 'pacientes'}` : 'tudo pago', f.naoRecebido ? 'alerta' : 'ok', 'naoRecebido')),
    el('div', { class: 'resumo-fin' },
      caixa('Entrou no caixa', f.caixa, 'pagamentos feitos no período, inclusive de meses anteriores', '', 'caixa'),
      caixa('Não cobradas', f.naoCobradas, f.qtdNaoCobradas ? `${f.qtdNaoCobradas} ${f.qtdNaoCobradas === 1 ? 'sessão abonada' : 'sessões abonadas'}` : 'nenhuma', '', 'naoCobradas')),
    el('p', { class: 'suave pequeno', text: `Sessões: ${f.realizadas} ${f.realizadas === 1 ? 'realizada' : 'realizadas'} · ${f.faltas} ${f.faltas === 1 ? 'falta cobrável' : 'faltas cobráveis'} · ${f.desmarcadas} ${f.desmarcadas === 1 ? 'desmarcada com aviso ou remarcada' : 'desmarcadas com aviso ou remarcadas'} (não entram na conta).` })];
  if (fechamentoAno) {
    const linhasMes = [];
    for (let m = 1; m <= 12; m++) {
      const p = `${ano}-${String(m).padStart(2, '0')}`;
      if (p > hojeYm) break;
      const x = calcularFechamento(p);
      linhasMes.push(el('button', { type: 'button', class: 'linha-fechamento', onclick: () => { fechamentoAno = false; ir({ tela: 'mes', ym: p, aba: 'mes' }); } },
        el('strong', { text: MESES_CURTOS[m - 1] }),
        el('span', { class: 'barra-fechamento' }, x.previsto ? barra(x.pct, 'ok') : null, x.previsto ? barra(100 - x.pct, 'alerta') : null),
        el('span', { class: 'pequeno', text: x.previsto ? `R$ ${reais(x.recebido)} de R$ ${reais(x.previsto)}` : '—' }),
        el('span', { class: 'pequeno ' + (x.naoRecebido ? 'texto-alerta' : 'suave'), text: x.naoRecebido ? `falta R$ ${reais(x.naoRecebido)}` : x.previsto ? 'tudo pago' : '' })));
    }
    partes.push(cartao('Mês a mês', 'calendario', el('p', { class: 'suave pequeno', text: 'Verde: recebido. Vermelho: não recebido. Toque no mês para ver o fechamento dele.' }), ...linhasMes));
  }
  partes.push(cartao(fechamentoAno ? `Quem não pagou em ${ano}` : 'Quem não pagou neste mês', 'moeda',
    f.devedores.length ? f.devedores.map(x => el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => ir({ tela: 'adm', id: x.c.id, aba: 'pagamentos' }) },
      el('span', { class: 'pag-info' }, el('strong', { text: x.c.nome }), el('span', { class: 'suave', text: `${x.n} ${x.n === 1 ? 'sessão' : 'sessões'}` })),
      el('strong', { class: 'texto-alerta', text: x.total ? 'R$ ' + reais(x.total) : 'valor a definir' })))
      : el('p', { class: 'suave', text: 'Ninguém deve sessões deste período. 🎉' })));
  partes.push(el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => pdfFechamento(prefixo, f, titulo) }, icone('assinar'), el('span', { text: 'Gerar PDF do fechamento' })));
  return partes;
}
async function pdfFechamento(prefixo, f, titulo) {
  const linhas = [`Fechamento — ${titulo}`, perfil.clinica || perfil.nome || '', '',
    `Previsto (sessões cobráveis): R$ ${reais(f.previsto)} (${f.qtdPrevisto} sessões)`,
    `Recebido dessas sessões: R$ ${reais(f.recebido)} (${f.pct}%)`,
    `Não recebido: R$ ${reais(f.naoRecebido)} (${f.qtdAbertas} sessões)`,
    `Entrou no caixa no período: R$ ${reais(f.caixa)}`,
    `Não cobradas (abonadas): R$ ${reais(f.naoCobradas)} (${f.qtdNaoCobradas} sessões)`,
    `Sessões: ${f.realizadas} realizadas · ${f.faltas} faltas cobráveis · ${f.desmarcadas} desmarcadas/remarcadas`, ''];
  if (prefixo.length === 4) {
    linhas.push('Mês a mês:');
    for (let m = 1; m <= 12; m++) { const p = `${prefixo}-${String(m).padStart(2, '0')}`; if (p > hojeISO().slice(0, 7)) break; const x = calcularFechamento(p);
      linhas.push(`  ${MESES_CURTOS[m - 1]}: previsto R$ ${reais(x.previsto)} · recebido R$ ${reais(x.recebido)} · não recebido R$ ${reais(x.naoRecebido)}`); }
    linhas.push('');
  }
  linhas.push('Quem não pagou:');
  for (const x of f.devedores) linhas.push(`  ${x.c.nome}: R$ ${reais(x.total)} (${x.n} ${x.n === 1 ? 'sessão' : 'sessões'})`);
  if (!f.devedores.length) linhas.push('  ninguém');
  linhas.push('', `Gerado em ${dataCurta(hojeISO())}.`);
  linhas.shift(); linhas.shift();
  const bytes = gerarPdfDocumento({ titulo: `Fechamento — ${titulo}`, texto: linhas.join('\n'), emissao: hojeISO() });
  await compartilharDocumento({ nome: `fechamento-${prefixo}.pdf`, mime: 'application/pdf', descricao: `Fechamento — ${titulo}` }, bytes);
}


// =====================================================================
// Versão 70: encerrar o atendimento de quem parou de vir.
// Os horários ganham data final, as sessões futuras saem da agenda e o paciente sai de "Atendendo agora".
// Não é arquivado: continua em "Todos", e o que deve continua em "Quem deve" e no Fechamento, com data e valor.
// =====================================================================
async function encerrarAtendimento(c, aoFim) {
  const r = await dialogo({ titulo: `Encerrar o atendimento de ${c.nome}?`,
    texto: 'A partir da data escolhida: os horários fixos acabam, as sessões marcadas daqui para frente saem da agenda e o paciente sai de "Atendendo agora". Ele continua na lista de todos os pacientes, e o que estiver devendo continua em "Quem deve", com as datas e os valores. Dá para retomar depois.',
    campos: [{ rotulo: 'Encerrar a partir de', tipo: 'date', valor: hojeISO() }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Encerrar', valor: true, estilo: 'perigo' }] });
  if (!r) return;
  const desde = (Array.isArray(r) ? r[0] : r) || hojeISO();
  for (const h of horariosDe(c)) if (!h.fim || h.fim > desde) { h.fimAntes = h.fim || null; h.fim = desde; }
  c.avulsosEncerrados = (c.avulsos || []).filter(a => a.data >= desde);
  c.avulsos = (c.avulsos || []).filter(a => a.data < desde);
  // sessões futuras sem presença marcada e não pagas saem; as cobradas/pagas ficam (são dívida ou histórico)
  for (const a of atendimentosDe(c.id).filter(a => a.data >= desde && !a.presenca && a.pagamento !== 'pago' && a.pagamento !== 'areceber')) await excluirAtendimento(a);
  c.encerradoEm = desde; delete c.emAtendimento; c.atualizadoEm = agoraISO(); salvarCadastro(c);
  await salvarAgora();
  indicarStatus(`Atendimento de ${primeiroNome(c.nome)} encerrado a partir de ${dataCurta(desde)}.`);
  if (aoFim) aoFim(); else render(history.state);
}
async function retomarAtendimento(c, aoFim) {
  const ok = await dialogo({ titulo: `Retomar o atendimento de ${c.nome}?`, texto: 'Os horários fixos voltam a valer e o paciente volta para "Atendendo agora". As sessões avulsas que estavam marcadas voltam para a agenda.',
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Retomar', valor: true, estilo: 'primario' }] });
  if (!ok) return;
  for (const h of horariosDe(c)) if (h.fim === c.encerradoEm) { h.fim = h.fimAntes || undefined; if (!h.fim) delete h.fim; delete h.fimAntes; }
  if (c.avulsosEncerrados?.length) { c.avulsos = [...(c.avulsos || []), ...c.avulsosEncerrados.filter(a => a.data >= hojeISO())]; }
  delete c.avulsosEncerrados; delete c.encerradoEm;
  c.atualizadoEm = agoraISO(); salvarCadastro(c);
  await salvarAgora();
  indicarStatus(`Atendimento de ${primeiroNome(c.nome)} retomado.`);
  if (aoFim) aoFim(); else render(history.state);
}


// =====================================================================
// Versão 76: conexão permanente com o Google.
// Com a "chave secreta do cliente", o aparelho recebe do Google uma autorização de longa duração
// (guardada só neste aparelho, cifrada no cofre) e renova sozinho o acesso de 1 hora, sem janelas.
// A conversa continua só entre o aparelho e o Google: nenhum outro servidor no meio.
// =====================================================================
const CHAVE_PERMANENTE = 'x:conexaogoogle';   // fica só neste aparelho: não entra na troca nem no backup
const conexaoPermanente = { ativa: false, carregado: false };
async function lerConexaoPermanente() {
  if (conexaoPermanente.carregado || !Cofre.aberto()) return;
  try { const r = await Cofre.ler(CHAVE_PERMANENTE); conexaoPermanente.ativa = !!r?.token; conexaoPermanente.token = r?.token || null; } catch { }
  conexaoPermanente.carregado = true;
}
async function editarSegredoGoogle() {
  const r = await dialogo({ titulo: 'Chave secreta do cliente',
    texto: 'No Google Cloud: APIs e serviços → Credenciais → toque no nome da sua chave (a mesma do ID do cliente) → copie a "Chave secreta do cliente" (começa com GOCSPX-). Fica guardada cifrada, nunca vai para o GitHub.',
    campos: [{ rotulo: 'GOCSPX-…' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (r === null) return;
  driveCfg().clientSecret = r.trim(); salvarPerfil(); await salvarAgora(); render(history.state);
}
function ativarConexaoPermanente() {
  // chamado direto no toque, para o Android não bloquear a janela do Google
  const cfg = driveCfg();
  const iniciar = () => {
    const cliente = google.accounts.oauth2.initCodeClient({
      client_id: cfg.clientId.trim(), scope: ESCOPO_ESCRITA, ux_mode: 'popup', select_account: false,
      callback: async r => {
        if (r.error || !r.code) return aviso('Conexão não ativada', 'O Google não autorizou. Tente de novo e toque em "Permitir".');
        try {
          const j = await trocarNoGoogle({ code: r.code, redirect_uri: 'postmessage', grant_type: 'authorization_code' });
          if (!j.refresh_token) return aviso('Conexão não ativada', 'O Google não mandou a autorização permanente. Em myaccount.google.com → Segurança → Conexões de terceiros, remova o acesso deste app e toque em Ativar de novo.');
          await Cofre.salvar(CHAVE_PERMANENTE, { token: j.refresh_token, criadoEm: agoraISO() });
          conexaoPermanente.ativa = true; conexaoPermanente.token = j.refresh_token; conexaoPermanente.carregado = true;
          tokenGoogle = { valor: j.access_token, expira: Date.now() + (Number(j.expires_in) || 3600) * 1000, escopo: ESCOPO_ESCRITA };
          document.getElementById('faixa-sync')?.remove();
          await aviso('Conexão permanente ativada', 'Pronto. Neste aparelho a sincronização agora roda sozinha, sem pedir para reconectar. Faça o mesmo no outro aparelho.');
          render(history.state);
          sincronizarSozinho();
        } catch (e) { aviso('Conexão não ativada', 'Confira se a chave secreta foi copiada inteira (começa com GOCSPX-) e tente de novo.'); }
      },
      error_callback: () => aviso('Conexão não ativada', 'A janela do Google foi fechada antes de terminar.')
    });
    liberarSaidaTemporaria();
    cliente.requestCode();
  };
  if (window.google?.accounts?.oauth2) iniciar();
  else carregarGoogle().then(iniciar).catch(() => aviso('Sem internet', 'Verifique a internet e tente de novo.'));
}
async function trocarNoGoogle(campos) {
  const cfg = driveCfg();
  const corpo = new URLSearchParams({ client_id: cfg.clientId.trim(), client_secret: (cfg.clientSecret || '').trim(), ...campos });
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: corpo });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'falha'); throw e; }
  return j;
}
let renovando = null;
async function renovarTokenPermanente() {
  if (tokenSyncValido()) return true;
  await lerConexaoPermanente();
  const cfg = driveCfg();
  if (!conexaoPermanente.token || !cfg.clientId || !cfg.clientSecret || !navigator.onLine) return false;
  if (renovando) return renovando;
  renovando = (async () => {
    try {
      const j = await trocarNoGoogle({ refresh_token: conexaoPermanente.token, grant_type: 'refresh_token' });
      tokenGoogle = { valor: j.access_token, expira: Date.now() + (Number(j.expires_in) || 3600) * 1000, escopo: ESCOPO_ESCRITA };
      return true;
    } catch (e) {
      if (e.message === 'invalid_grant') { conexaoPermanente.ativa = false; conexaoPermanente.token = null; try { await Cofre.apagar(CHAVE_PERMANENTE); } catch { } }
      return false;
    } finally { renovando = null; }
  })();
  return renovando;
}


// =====================================================================
// Versão 78: dívidas de antes do aplicativo e correção de cobranças erradas.
// A dívida anterior vira um item "a receber" daquele mês (sem dia de sessão): entra em Quem deve,
// no total dos devedores, no Fechamento do mês dela e na tela do paciente, e sai com "Pagou", como uma sessão.
// =====================================================================
async function lancarDividaAnterior(c0 = null) {
  const nomes = cadastros.filter(c => !c.excluido).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const sel = el('select', { 'aria-label': 'Paciente' }, el('option', { value: '', text: 'Escolha o paciente' }), ...nomes.map(c => el('option', { value: c.id, text: c.nome })));
  if (c0) sel.value = c0.id;
  const ymPadrao = somarMeses(hojeISO().slice(0, 7), -1);
  const mes = el('input', { type: 'month', value: ymPadrao, max: hojeISO().slice(0, 7), 'aria-label': 'Mês da dívida' });
  const valor = el('input', { type: 'text', inputmode: 'decimal', placeholder: '250,00', 'aria-label': 'Valor' });
  const obs = el('input', { type: 'text', placeholder: 'Ex.: 2 sessões (06 e 13/10)', 'aria-label': 'Observação' });
  const r = await janela('Lançar dívida de meses anteriores', [
    el('p', { class: 'suave pequeno', text: 'Para o que o paciente ficou devendo antes de começar a usar o aplicativo. Se ele deve em mais de um mês, lance um mês de cada vez.' }),
    el('label', { class: 'campo' }, el('span', { text: 'Paciente' }), sel),
    el('label', { class: 'campo' }, el('span', { text: 'Mês da dívida' }), mes),
    el('label', { class: 'campo' }, el('span', { text: 'Valor devido (R$)' }), valor),
    el('label', { class: 'campo' }, el('span', { text: 'Observação (opcional)' }), obs)
  ], [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Lançar e lançar outro', valor: 'mais' }, { rotulo: 'Lançar', valor: 'ok', estilo: 'primario' }]);
  if (!r) return;
  const c = cadastroDe(sel.value), v = valorNum(valor.value), ym = (mes.value || '').slice(0, 7);
  if (!c) return aviso('Falta o paciente', 'Escolha o paciente na lista.');
  if (!v) return aviso('Falta o valor', 'Digite quanto ele está devendo nesse mês.');
  if (!/^\d{4}-\d{2}$/.test(ym)) return aviso('Falta o mês', 'Escolha o mês da dívida.');
  const agora = agoraISO();
  const a = { id: crypto.randomUUID(), pid: c.id, data: ym + '-01', hora: '', presenca: null, pagamento: 'areceber', valor: String(v), divida: true, obs: obs.value.trim(),
    origem: 'dívida anterior', criadoEm: agora, atualizadoEm: agora };
  atendimentos.push(a); salvarAt(a);
  await salvarAgora();
  indicarStatus(`Dívida de ${primeiroNome(c.nome)} lançada: R$ ${reais(v)} (${nomeMes(ym)}).`);
  if (r === 'mais') return lancarDividaAnterior();
  render(history.state);
}
async function corrigirCobranca(c, a) {
  const desc = a.divida ? rotuloDivida(a) : `Sessão de ${dataComDia(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}`;
  const r = await janela('Corrigir esta cobrança', [el('p', { text: `${c.nome} · ${desc} · R$ ${reais(valorDe(a))}` }),
    el('p', { class: 'suave pequeno', text: a.divida ? 'Excluir apaga este lançamento de dívida.' : '"Não cobrar" mantém a sessão no histórico, mas tira a cobrança. "Excluir" apaga a sessão (use quando ela foi marcada por engano).' })],
    [{ rotulo: 'Fechar', valor: null }, { rotulo: '✏️ Mudar o valor', valor: 'valor' }, !a.divida && { rotulo: 'Não cobrar', valor: 'naocobrar' }, { rotulo: 'Excluir', valor: 'excluir', estilo: 'perigo' }].filter(Boolean));
  if (!r) return;
  if (r === 'valor') return mudarValorSessao(c, a);
  if (r === 'naocobrar') { a.pagamento = 'naocobrar'; a.abonada = true; salvarAt(a); await salvarAgora(); return render(history.state); }
  if (r === 'excluir') {
    const ok = await dialogo({ titulo: 'Excluir?', texto: `${desc} será apagada${a.divida ? '' : ' da agenda e dos pagamentos'}.`, botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Excluir', valor: true, estilo: 'perigo' }] });
    if (!ok) return;
    await excluirAtendimento(a);
    await salvarAgora();
    render(history.state);
  }
}


// Versão 79: lançar à mão uma sessão feita e ainda não paga (fica "a receber").
async function lancarSessaoNaoPaga(c) {
  const r = await dialogo({ titulo: `Sessão não paga · ${c.nome}`,
    texto: 'A sessão entra como realizada e "a receber": aparece em Quem deve e some quando você tocar em "Pagou".',
    campos: [{ rotulo: 'Data da sessão', tipo: 'date', valor: hojeISO() }, { rotulo: 'Horário (opcional)', tipo: 'time', valor: '' },
      { rotulo: 'Valor (R$)', valor: valorNum(valorNaData(c)) ? reais(valorNum(valorNaData(c))) : '', inputmode: 'decimal' }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Lançar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const [data, hora, valorTxt] = r;
  if (!data) return aviso('Falta a data', 'Escolha a data da sessão.');
  const v = valorNum(valorTxt);
  let a = atendimentos.find(x => x.pid === c.id && x.data === data && !x.divida && (x.hora || '') === (hora || '')) || (!hora && atendimentos.find(x => x.pid === c.id && x.data === data && !x.divida && !x.presenca));
  if (a && a.pagamento === 'pago') return aviso('Já está paga', 'Essa sessão já tem pagamento registrado.');
  const agora = agoraISO();
  if (!a) { a = { id: crypto.randomUUID(), pid: c.id, data, hora: hora || '', criadoEm: agora, origem: 'lançada à mão' }; atendimentos.push(a); }
  a.presenca = a.presenca && a.presenca !== 'cancelada' ? a.presenca : 'realizada';
  a.pagamento = 'areceber'; a.abonada = false;
  if (v) a.valor = String(v); else if (!a.valor) a.valor = valorNaData(c, data) || '';
  a.atualizadoEm = agora; salvarAt(a);
  await salvarAgora();
  indicarStatus(`Sessão de ${dataCurta(data)} lançada como não paga${valorDe(a) ? ` (R$ ${reais(valorDe(a))})` : ''}.`);
  render(history.state);
}


// =====================================================================
// Versão 80: Pagamentos reorganizado em 3 abas — Mês, Quem deve (por mês) e Ano.
// "Falta receber" de um mês nunca inclui os outros meses; o total devido é a soma de todos.
// =====================================================================
let filtroDevendo = 'todos';   // versão 82: 'todos', 'mes' (só o mês atual) ou 'anteriores'
function telaPagamentos(ym) {
  const hojeYm = hojeISO().slice(0, 7);
  const mesNome = nomeMes(ym).split(' ')[0];
  const passo = abaMes === 'ano' ? 12 : 1;
  const nav = abaMes !== 'devendo' && el('div', { class: 'navega' },
    el('button', { type: 'button', class: 'secundario compacto com-icone', disabled: abaMes === 'ano' ? ym.slice(0, 4) <= INICIO_FINANCEIRO.slice(0, 4) : ym <= INICIO_TELA_PAG,
      'aria-label': 'Mês anterior', onclick: () => ir({ tela: 'mes', ym: somarMeses(ym, -passo), aba: abaMes }, false) }, icone('voltar'), el('span', { class: 'rot-nav', text: 'Anterior' })),
    el('strong', { text: abaMes === 'ano' ? `Ano de ${ym.slice(0, 4)}` : nomeMes(ym) }),
    el('button', { type: 'button', class: 'secundario compacto com-icone', disabled: abaMes === 'ano' ? ym.slice(0, 4) >= hojeYm.slice(0, 4) : ym >= hojeYm,
      'aria-label': 'Mês seguinte', onclick: () => { const alvo = somarMeses(ym, passo); ir({ tela: 'mes', ym: alvo > hojeYm ? hojeYm : alvo, aba: abaMes }, false); } }, el('span', { class: 'rot-nav', text: 'Seguinte' }), icone('seguinte')));
  const numero = (rot, valor, extra, cls = '', onclick = null) => el(onclick ? 'button' : 'div', { type: onclick ? 'button' : undefined, class: 'cartao numero ' + cls + (onclick ? ' tocavel' : ''), onclick },
    el('small', { text: rot }), el('strong', { text: 'R$ ' + reais(valor) }), extra && el('span', { class: 'suave pequeno', text: extra }));
  const barra = (pct, cls) => { const b = el('span', { class: 'barra-preenchida ' + cls }); b.style.width = Math.max(0, Math.min(100, pct)) + '%'; return b; };
  const linhaPac = (c, direita, sub, cls = '') => el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }) },
    avatar(c), el('span', { class: 'pag-info' }, el('strong', { text: c.nome }), sub && el('span', { class: 'suave pequeno', text: sub })),
    el('strong', { class: cls, text: direita }));
  const ds = devedores();
  const totalDevido = ds.reduce((t, x) => t + x.total, 0);
  let corpo = [];

  if (abaMes === 'mes') {
    const f = calcularFechamento(ym);
    let recebidoCaixa = 0; const pagos = [], abertos = [], notas = [];
    for (const c of cadastros) {
      const r = resumoMes(c, ym);
      recebidoCaixa += r.pago;
      if (r.aReceber > 0 || r.pendentesMes.length) abertos.push({ c, v: r.aReceber, n: r.pendentesMes.length });
      if (r.gs.length) pagos.push({ c, v: r.pago, datas: r.gs.map(g => ddmm(g.data)).join(', ') });
      if (pedeRecibo(c) && r.gs.length) {
        const pend = r.gs.filter(g => comprovantePendente(c, g));
        if (pend.length) notas.push({ c, v: pend.reduce((t, g) => t + valorNum(g.valor), 0), gs: pend });
      }
    }
    const anteriores = ds.reduce((t, x) => t + x.pend.filter(a => a.data.slice(0, 7) < ym).reduce((s2, a) => s2 + valorDe(a), 0), 0);
    const ordenar = l => l.sort((a, b) => a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
    // versão 107: os quatro grupos aprovados (mensal adiantado, mensal no fim do mês, por sessão/semanal, quinzenal)
    const grupos = gruposDoMes(ym), todosG = Object.values(grupos).flat();
    const prevT = todosG.reduce((t, x) => t + x.previsto, 0), faltaT = todosG.reduce((t, x) => t + x.falta, 0);
    corpo = [
      nav,
      el('div', { class: 'resumo-fin tres' },
        // versão 125: sem previsão. Pago | Falta receber deste mês | Dívidas de meses anteriores (abre outra tela)
        // versão 127: os mesmos números que aparecem ao tocar em cada cartão
        numero(`✅ Pago referente a ${mesNome.toLowerCase()}`, todosG.reduce((t, x) => t + x.pago, 0), `${todosG.filter(x => x.pago > 0.005).length} pacientes`, 'ok', () => verListaMes(todosG, ym, 'pago')),
        numero(`🕒 Falta receber de ${mesNome.toLowerCase()}`, faltaT, `${todosG.filter(x => x.falta > 0.005).length} pacientes`, faltaT ? 'alerta' : 'ok', () => verListaMes(todosG, ym, 'falta')),
        numero('📚 Dívidas anteriores', anteriores, anteriores ? 'toque para ver e lançar' : 'Sem pendências', anteriores ? 'alerta' : '', () => ir({ tela: 'devendo', filtro: 'anteriores' }))),
      el('div', { class: 'botoes-linha acoes-pag' },
        el('button', { type: 'button', class: 'primario com-icone', onclick: conferirExtrato }, el('span', { text: '🏦 Conferir Pix' })),
        el('button', { type: 'button', class: 'secundario com-icone', onclick: importarListaPagamentos }, el('span', { text: '📥 Importar' })),
        el('button', { type: 'button', class: 'secundario com-icone', onclick: () => ir({ tela: 'devendo', filtro: 'todos' }) }, el('span', { text: '👥 Quem deve' })),
        el('button', { type: 'button', class: 'secundario com-icone', onclick: () => ir({ tela: 'recibos', ym }) }, el('span', { text: '🧾 Recibos' })),
        el('button', { type: 'button', class: 'secundario com-icone', onclick: () => pdfFechamento(ym, f, nomeMes(ym)) }, el('span', { text: '📄 PDF' }))),
      cartaoPixExtrato(),
      // versão 126: os grupos viram abas; só a aba escolhida aparece
      (() => { const temG = GRUPOS_PAG.filter(([k]) => grupos[k].length);
        if (!temG.length) return null;
        if (!temG.some(([k]) => k === abaGrupoPag)) abaGrupoPag = temG[0][0];
        const nomes = { adiantado: 'Mensal adiantado', fim: 'Mensal no fim do mês', sessao: 'Por sessão e semanal', quinzenal: 'Quinzenal' };
        // versão 130: a soma das abas tem de bater com os pacientes em atendimento
        const soma = temG.reduce((t, [k]) => t + grupos[k].length, 0);
        const nasAbas = new Set(Object.values(grupos).flat().map(x => x.c.id));
        const base = ym === hojeISO().slice(0, 7) ? cadastros.filter(emAtendimentoAgora) : [];
        const fora = base.filter(c => !nasAbas.has(c.id)), extras = [...nasAbas].filter(id => !base.some(c => c.id === id));
        return [segmentoEscolha(Object.fromEntries(temG.map(([k]) => [k, `${nomes[k]} (${grupos[k].length})`])), abaGrupoPag, k => { abaGrupoPag = k; render(history.state); }, 'abas-grupos'),
          el('p', { class: 'conferencia-total ' + (fora.length ? 'texto-alerta' : 'suave'), text: `Soma das abas: ${soma} ${soma === 1 ? 'paciente' : 'pacientes'}`
            + (base.length ? ` · em atendimento agora: ${base.length}` : '')
            + (fora.length ? ` · ⚠️ fora das abas: ${fora.map(c => c.nome).join(', ')}` : base.length ? ' ✅' : '')
            + (extras.length ? ` · ${extras.length} com pagamento ou sessão no mês, mas fora de "Atendendo agora"` : '') })]; })(),
      ...GRUPOS_PAG.filter(([k]) => k === abaGrupoPag).map(([k, t]) => cartaoGrupo(k, t, grupos[k], ym)),
      !todosG.length && el('p', { class: 'suave centro', text: 'Nenhum paciente com sessão ou mensalidade neste mês.' }),
      el('p', { class: 'suave pequeno', text: `Falta receber = sessões já feitas e não pagas (faltas e desmarcações em cima da hora entram) + mensalidades do mês ainda não pagas. Mensal adiantado vence no dia ${DIA_LIMITE_ADIANTADO} (ou no dia combinado); mensal no fim do mês, até o dia ${DIA_LIMITE_FIM} do mês seguinte. Dívidas de meses anteriores ficam na tela própria.` })];
  } else if (abaMes === 'devendo') {
    // agrupa tudo que está em aberto pelo mês da sessão (ou da dívida lançada)
    const porMes = new Map();
    for (const x of ds) for (const a of x.pend) {
      const m = a.data.slice(0, 7);
      const g = porMes.get(m) || new Map(); const y = g.get(x.c.id) || { c: x.c, v: 0, n: 0, divida: false, ats: [] };
      y.v += valorDe(a); y.n++; y.divida ||= !!a.divida; y.ats.push(a); g.set(x.c.id, y); porMes.set(m, g);
    }
    const hoje7 = hojeISO().slice(0, 7);
    const todosMeses = [...porMes.keys()].sort().reverse();
    const meses = todosMeses.filter(m => filtroDevendo === 'mes' ? m >= hoje7 : filtroDevendo === 'anteriores' ? m < hoje7 : true);
    const somaMeses = l => l.reduce((t, m) => t + [...porMes.get(m).values()].reduce((x, y) => x + y.v, 0), 0);
    const pacientesEm = l => new Set(l.flatMap(m => [...porMes.get(m).keys()])).size;
    const totalFiltro = somaMeses(meses), nPac = pacientesEm(meses);
    // versão 93: o que cobrar de cada paciente segue o filtro escolhido (todos, este mês ou meses anteriores)
    const aCobrar = pid => meses.flatMap(m => porMes.get(m).get(pid)?.ats || []);
    const paraCobrar = [...new Set(meses.flatMap(m => [...porMes.get(m).keys()]))].map(pid => ({ c: cadastroDe(pid), ats: aCobrar(pid) }))
      .filter(x => x.c).sort((a, b) => a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
    const rotuloFiltro = filtroDevendo === 'mes' ? nomeMes(hoje7).split(' ')[0] : filtroDevendo === 'anteriores' ? 'meses anteriores' : 'todos os meses';
    const rotuloTotal = filtroDevendo === 'mes' ? `${nomeMes(hoje7).split(' ')[0]}: falta receber` : filtroDevendo === 'anteriores' ? 'Meses anteriores: falta receber' : 'Total devido (todos os meses)';
    corpo = [
      // versão 95: ordem do mais antigo para o atual, com o total de cada um no próprio botão
      segmentoEscolha({ todos: `Todos · R$ ${reaisCurto(somaMeses(todosMeses))}`, anteriores: `Meses anteriores · R$ ${reaisCurto(somaMeses(todosMeses.filter(m => m < hoje7)))}`,
        mes: `${nomeMes(hoje7).split(' ')[0]} · R$ ${reaisCurto(somaMeses(todosMeses.filter(m => m >= hoje7)))}` }, filtroDevendo, k => ir({ tela: 'devendo', filtro: k }, false)),
      el('div', { class: 'cartao destaque total-clinica' }, el('small', { text: rotuloTotal }), el('strong', { text: 'R$ ' + reais(totalFiltro) }),
        el('span', { text: `${nPac} ${nPac === 1 ? 'paciente' : 'pacientes'} · ${meses.length} ${meses.length === 1 ? 'mês' : 'meses'}${filtroDevendo !== 'todos' ? ` · total de todos os meses: R$ ${reais(totalDevido)}` : ''}` })),
      // versão 96: os dois botões no alto, lado a lado
      el('div', { class: 'botoes-linha' },
        el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: () => lancarDividaAnterior() }, icone('mais'), el('span', { text: 'Lançar dívida de meses anteriores' })),
        nPac > 0 && el('button', { type: 'button', class: 'primario com-icone centralizado', onclick: () => cobrarTodos(paraCobrar, rotuloFiltro) }, icone('mensagem'),
          el('span', { text: `Cobrar todos pelo WhatsApp (${nPac})` }))),
      ...meses.map((m, i) => {
        const lista = [...porMes.get(m).values()].sort((a, b) => a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
        const tot = lista.reduce((t, y) => t + y.v, 0);
        const det = el('details', { class: 'cartao mes-devendo' },
          el('summary', {}, el('strong', { text: nomeMes(m) }), el('span', { class: 'texto-alerta', text: ` R$ ${reais(tot)} · ${lista.length} ${lista.length === 1 ? 'paciente' : 'pacientes'}` })),
          ...lista.map(y => el('div', { class: 'linha-devedor' },
            linhaPac(y.c, y.v ? 'R$ ' + reais(y.v) : 'valor a definir', y.divida ? (y.n > 1 ? `dívida lançada + ${y.n - 1} ${y.n - 1 === 1 ? 'sessão' : 'sessões'}` : 'dívida lançada' + (y.ats[0].obs ? ' · ' + y.ats[0].obs : '')) : `${y.n} ${y.n === 1 ? 'sessão' : 'sessões'}` + (y.c.cobradoEm ? ` · cobrado em ${ddmm(y.c.cobradoEm)}` : ''), 'texto-alerta'),
            // versão 87: pagar ou apagar direto daqui; os totais se recalculam na hora
            el('div', { class: 'botoes-mini' },
              botaoIcone('Apagar ou não cobrar', 'lixeira', () => apagarDividaMes(y.c, y.ats, m)),
              botaoIcone(`Cobrar ${y.c.nome} pelo WhatsApp`, 'mensagem', () => cobrarPaciente(y.c, aCobrar(y.c.id))),
              el('button', { type: 'button', class: 'chip acao marcado', text: 'Pagou', onclick: () => pagarDividaMes(y.c, y.ats, m) })))));
        if (i < 2 || filtroDevendo !== 'todos') det.open = true;
        return det;
      }),
      !meses.length && el('div', { class: 'cartao vazio-cartao' }, el('span', { class: 'ic-bolha grande' }, icone('moeda')), el('p', { text: filtroDevendo === 'anteriores' ? 'Ninguém devendo de meses anteriores. 🎉' : 'Ninguém devendo. 🎉' })),
      el('p', { class: 'suave pequeno', text: 'Cada mês mostra o que ficou sem pagar daquele mês. "Pagou" registra o pagamento; a lixeira apaga ou deixa de cobrar; o balão abre a mensagem de cobrança no WhatsApp. Os totais se recalculam na hora. Toque no nome para ver item por item.' })];
  } else {
    fechamentoAno = true;
    corpo = corpoFechamento(ym).slice(1);   // sem o seletor Mensal/Anual: aqui é sempre o ano
  }
  const claro = document.documentElement.dataset.paleta === 'claro' && abaMes !== 'devendo';
  mostrar(
    claro ? el('header', { class: 'topo-pag' },
      el('div', { class: 'topo-pag-arte' }, el('img', { src: 'topo-entrelacos.jpg', alt: 'Entrelaços · Consultório' }),
        el('button', { type: 'button', class: 'topo-ent-menu', 'aria-label': 'Voltar', onclick: () => history.length > 1 ? history.back() : ir({ tela: 'lista' }) })),
      el('div', { class: 'topo-pag-linha' },
        el('span', { class: 'ic-titulo' }, icone('moeda')),
        el('div', { class: 'titulo' }, el('h1', { id: 'titulo-tela', text: 'Pagamentos' }), el('span', { class: 'sub', text: 'Controle, recebimentos e pendências' })),
        segmentoAbasMes(ym)))
    : cabecalho(abaMes === 'devendo' ? 'Quem deve' : 'Pagamentos', { voltar: true }),
    el('div', { class: 'conteudo pilha' }, abaMes !== 'devendo' && !claro && segmentoAbasMes(ym),
      abaMes === 'ano' && el('button', { type: 'button', class: 'cartao atalho-largo', onclick: () => ir({ tela: 'devendo', filtro: 'todos' }) },
        el('span', { class: 'ic-bolha' }, icone('moeda')),
        el('span', { class: 'info' }, el('strong', { text: `Quem deve: R$ ${reais(totalDevido)}` }), el('small', { class: 'suave', text: `${ds.length} ${ds.length === 1 ? 'paciente' : 'pacientes'} · todos os meses · toque para ver` })),
        icone('seguinte')),
      ...corpo),
    el('button', { type: 'button', class: 'fab estendido', onclick: () => { pagamentoRasc = null; ir({ tela: 'pagar' }); } }, icone('mais'), el('span', { text: 'Registrar pagamento' })));
}


// =====================================================================
// Versão 93: cobrança pelo WhatsApp a partir de "Quem deve".
// Uma mensagem por paciente, com as sessões em aberto, o total e a chave Pix. O WhatsApp não deixa
// um aplicativo mandar sozinho para vários contatos: "Cobrar todos" abre um de cada vez, com o texto pronto.
// =====================================================================
const reaisCurto = v => reais(v).replace(/,00$/, '');
const MODELO_COBRANCA = 'Olá, {nome}! Tudo bem? Passando para lembrar do pagamento em aberto:\n{sessoes}\nTotal: R$ {total}.\nPara pagar por Pix, a chave é: {pix}\nQualquer dúvida, estou à disposição.';
function linhasCobranca(ats) {
  const porMes = new Map();
  for (const a of [...ats].sort((x, y) => x.data.localeCompare(y.data))) { const m = a.data.slice(0, 7); porMes.set(m, [...(porMes.get(m) || []), a]); }
  return [...porMes].map(([m, l]) => {
    const tot = l.reduce((t, a) => t + valorDe(a), 0), mes = nomeMes(m).split(' ')[0];
    const sess = l.filter(a => !a.divida), div = l.filter(a => a.divida);
    const partes = [];
    if (sess.length) partes.push(sess.length === 1 ? `sessão de ${ddmm(sess[0].data)}` : `sessões de ${sess.map(a => ddmm(a.data)).join(', ').replace(/, ([^,]*)$/, ' e $1')}`);
    if (div.length) partes.push(div.some(a => a.mensalidade) ? 'mensalidade' : 'saldo do mês');
    return `• ${mes}: ${partes.join(' + ')} – R$ ${reais(tot)}`;
  }).join('\n');
}
function textoCobranca(c, ats, modelo = perfil.modeloCobranca || MODELO_COBRANCA) {
  const total = ats.reduce((t, a) => t + valorDe(a), 0);
  return modelo.replaceAll('{nome}', primeiroNome(c.nome)).replaceAll('{sessoes}', linhasCobranca(ats))
    .replaceAll('{total}', total ? reais(total) : '[valor]').replaceAll('{pix}', perfil.pixChave || '[chave Pix: coloque em Configurações → Dados profissionais]');
}
function marcarCobrado(c) { c.cobradoEm = hojeISO(); c.atualizadoEm = agoraISO(); salvarCadastro(c); }
async function cobrarPaciente(c, ats) {
  const n = numeroWhats(c.telefone);
  const caixa = el('textarea', { rows: '9', 'aria-label': 'Mensagem de cobrança' }); caixa.value = textoCobranca(c, ats);
  const r = await janela(`Cobrar ${c.nome}`, [
    !n && el('p', { class: 'faixa', text: 'Sem celular no cadastro: o WhatsApp vai abrir para você escolher o contato.' }),
    c.cobradoEm && el('p', { class: 'suave pequeno', text: `Última cobrança enviada em ${dataCurta(c.cobradoEm)}.` }),
    el('p', { class: 'suave pequeno', text: 'Dá para mudar o texto antes de enviar. A mudança vale só para esta mensagem.' }), caixa],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: '📲 Abrir no WhatsApp', valor: true, estilo: 'primario' }]);
  if (!r) return;
  abrirExterno(`https://wa.me/${n || ''}?text=${encodeURIComponent(caixa.value)}`);
  marcarCobrado(c); await salvarAgora(); render(history.state);
}
async function cobrarTodos(lista, rotulo) {
  if (!lista.length) return;
  const modelo = el('textarea', { rows: '7', 'aria-label': 'Mensagem para todos' }); modelo.value = perfil.modeloCobranca || MODELO_COBRANCA;
  const r1 = await janela(`Cobrar todos · ${rotulo}`, [
    el('p', { class: 'suave pequeno', text: 'Esta é a mensagem-modelo. Cada paciente recebe a sua, com o primeiro nome, as próprias sessões e o próprio total. Pode mudar o texto; as palavras entre chaves são preenchidas sozinhas: {nome}, {sessoes}, {total}, {pix}.' }),
    modelo, el('p', { class: 'suave pequeno', text: `${lista.length} ${lista.length === 1 ? 'paciente' : 'pacientes'}.` })],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Voltar ao texto original', valor: 'original' }, { rotulo: 'Continuar', valor: true, estilo: 'primario' }]);
  if (!r1) return;
  perfil.modeloCobranca = r1 === 'original' || modelo.value.trim() === MODELO_COBRANCA ? '' : modelo.value.trim();
  salvarPerfil(); await salvarAgora();
  const itens = lista.map(({ c, ats }) => {
    const n = numeroWhats(c.telefone), total = ats.reduce((t, a) => t + valorDe(a), 0);
    const b = el('button', { type: 'button', class: 'secundario com-icone' + (c.cobradoEm === hojeISO() ? ' marcado' : ''), disabled: !n }, icone('mensagem'),
      el('span', { text: n ? `${c.nome} · R$ ${reais(total)}${c.cobradoEm === hojeISO() ? ' · já enviado hoje' : ''}` : `${c.nome}: sem celular no cadastro` }));
    if (n) b.addEventListener('click', () => { b.classList.add('marcado'); b.lastChild.textContent = `Aberto: ${c.nome} · R$ ${reais(total)}`; abrirExterno(`https://wa.me/${n}?text=${encodeURIComponent(textoCobranca(c, ats))}`); marcarCobrado(c); });
    return b;
  });
  await janela(`Cobrar todos · ${rotulo}`,
    [el('p', { class: 'suave pequeno', text: 'Toque em cada nome: o WhatsApp abre com a mensagem pronta. Envie, volte para o app e toque no próximo.' }), el('div', { class: 'pilha-pequena' }, itens)],
    [{ rotulo: 'Fechar', valor: true, estilo: 'primario' }]);
  await salvarAgora(); render(history.state);
}

// =====================================================================
// Versão 83: Agenda do Google (só no aparelho do Rodrigo).
// O app cria uma agenda própria, "Consultório", na conta do Google, e mantém nela os horários das próximas
// 8 semanas. Por sigilo, cada evento leva só "Sessão" e as iniciais (ou só "Sessão") — nenhum nome completo,
// telefone ou dado clínico. Desmarcações, feriados e encerramentos somem da agenda na atualização seguinte.
// =====================================================================
const ESCOPO_AGENDA = 'https://www.googleapis.com/auth/calendar';
const CHAVE_AGENDA = 'x:conexaoagenda';
const agendaGoogle = { token: null, refresh: null, carregado: false, rodando: false };
async function lerConexaoAgenda() {
  if (agendaGoogle.carregado || !Cofre.aberto()) return;
  try { const r = await Cofre.ler(CHAVE_AGENDA); agendaGoogle.refresh = r?.token || null; agendaGoogle.calendarioId = r?.calendarioId || null; agendaGoogle.ultima = r?.ultima || null; } catch { }
  agendaGoogle.carregado = true;
}
async function guardarConexaoAgenda() {
  await Cofre.salvar(CHAVE_AGENDA, { token: agendaGoogle.refresh, calendarioId: agendaGoogle.calendarioId || null, ultima: agendaGoogle.ultima || null });
}
function cartaoAgendaGoogle(linha) {
  const cfg = driveCfg();
  if (!agendaGoogle.carregado) lerConexaoAgenda().then(() => { if (agendaGoogle.refresh) render(history.state); });
  const titulo = el('select', { 'aria-label': 'Título dos eventos' },
    el('option', { value: 'iniciais', text: 'Sessão – iniciais (ex.: Sessão – A.S.)' }), el('option', { value: 'nome', text: 'Sessão – nome completo' }), el('option', { value: 'sessao', text: 'Só "Sessão"' }));
  titulo.value = cfg.agendaTitulo || 'iniciais';
  titulo.addEventListener('change', async () => { cfg.agendaTitulo = titulo.value; salvarPerfil(); await salvarAgora(); atualizarAgendaGoogle(); });
  const duracao = el('select', { 'aria-label': 'Duração da sessão' }, ...[30, 40, 45, 50, 60].map(m => el('option', { value: String(m), text: m + ' minutos' })));
  duracao.value = String(cfg.agendaDuracao || 50);
  duracao.addEventListener('change', async () => { cfg.agendaDuracao = Number(duracao.value); salvarPerfil(); await salvarAgora(); atualizarAgendaGoogle(); });
  const ligada = !!agendaGoogle.refresh;
  return el('section', { class: 'cartao' }, el('h3', { class: 'secao-titulo', text: 'Agenda do Google' }),
    linha('calendario', 'Conectar à Agenda do Google', ligada ? `Conectada. Os horários das próximas 8 semanas ficam na agenda "Consultório"${agendaGoogle.ultima ? ` · última atualização: ${dataBR(agendaGoogle.ultima)}` : ''}.`
      : cfg.clientSecret ? 'Cria a agenda "Consultório" na sua conta do Google e mantém os horários atualizados sozinho.' : 'Precisa antes da "Chave secreta do cliente" (acima).',
      el('button', { type: 'button', class: ligada ? 'secundario compacto' : 'primario compacto', text: ligada ? 'Refazer' : 'Conectar', onclick: () => faltaChaveGoogle().then(ok => ok && conectarAgendaGoogle()) })),
    agendaGoogle.erro && el('p', { class: 'faixa', text: 'Última tentativa: ' + agendaGoogle.erro }),
    ligada && linha('repetir', 'Atualizar agora', 'Também acontece sozinho, junto com a sincronização.',
      el('button', { type: 'button', class: 'secundario compacto', text: 'Atualizar', onclick: () => atualizarAgendaGoogle() })),
    el('label', { class: 'campo' }, el('span', { text: 'Título dos eventos' }), titulo),
    el('label', { class: 'campo' }, el('span', { text: 'Duração de cada sessão na agenda' }), duracao),
    ligada && el('button', { type: 'button', class: 'link', text: 'Desconectar a Agenda do Google', onclick: desconectarAgendaGoogle }),
    el('p', { class: 'suave pequeno', text: 'Por sigilo, a Agenda do Google recebe só o horário e "Sessão" com as iniciais (ou só "Sessão"): nada de nome completo, telefone ou anotação. A agenda "Consultório" é separada da sua agenda pessoal e pode ser escondida ou mostrada no app Google Agenda.' }));
}
function conectarAgendaGoogle() {
  const cfg = driveCfg();
  const iniciar = () => {
    const cliente = google.accounts.oauth2.initCodeClient({
      client_id: cfg.clientId.trim(), scope: ESCOPO_AGENDA, ux_mode: 'popup', prompt: 'consent', include_granted_scopes: false,   // versão 85: força a autorização permanente
      callback: async r => {
        agendaGoogle.erro = null;
        if (r.error || !r.code) { agendaGoogle.erro = 'O Google não autorizou (' + (r.error || 'sem código') + ').'; render(history.state); return aviso('Agenda não conectada', 'O Google não autorizou. Tente de novo e, na tela do Google, marque a caixa da Agenda antes de tocar em "Continuar"/"Permitir".'); }
        if (r.scope && !String(r.scope).includes('calendar')) { agendaGoogle.erro = 'A permissão da Agenda não foi marcada.'; render(history.state); return aviso('Falta marcar a Agenda', 'Na tela do Google aparece uma caixinha para "ver, editar, compartilhar e excluir agendas". Ela precisa estar marcada. Toque em Conectar de novo e marque a caixinha antes de continuar.'); }
        try {
          const j = await trocarNoGoogle({ code: r.code, redirect_uri: 'postmessage', grant_type: 'authorization_code' });
          if (!j.refresh_token) return aviso('Agenda não conectada', 'O Google não mandou a autorização permanente. Em myaccount.google.com → Segurança → Conexões de terceiros, remova o acesso deste app e toque em Conectar de novo.');
          agendaGoogle.refresh = j.refresh_token; agendaGoogle.carregado = true;
          agendaGoogle.token = { valor: j.access_token, expira: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
          await guardarConexaoAgenda();
          await atualizarAgendaGoogle();
          await aviso('Agenda do Google conectada', 'Pronto. Abra o app Google Agenda: aparece a agenda "Consultório" com os horários das próximas 8 semanas. Ela se atualiza sozinha.');
          render(history.state);
        } catch (e) {
          agendaGoogle.erro = 'Erro: ' + e.message; render(history.state);
          aviso('Agenda não conectada', e.message === 'accessNotConfigured' || /disabled|not been used/i.test(e.message) ? 'Falta ligar a "Google Calendar API" no Google Cloud (APIs e serviços → Biblioteca → Google Calendar API → Ativar).' : 'Confira a internet e a chave secreta e tente de novo.');
        }
      },
      error_callback: e => { agendaGoogle.erro = 'A janela do Google fechou antes de terminar (' + (e?.type || '?') + ').'; render(history.state); aviso('Agenda não conectada', 'A janela do Google foi fechada antes de terminar. Toque em Conectar de novo e vá até o fim (Permitir/Continuar).'); }
    });
    liberarSaidaTemporaria();
    cliente.requestCode();
  };
  if (window.google?.accounts?.oauth2) iniciar(); else carregarGoogle().then(iniciar).catch(() => aviso('Sem internet', 'Verifique a internet e tente de novo.'));
}
async function desconectarAgendaGoogle() {
  const ok = await dialogo({ titulo: 'Desconectar a Agenda do Google?', texto: 'O app para de atualizar a agenda "Consultório". Os eventos que já estão lá continuam até você apagar a agenda no Google Agenda.',
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Desconectar', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  agendaGoogle.refresh = null; agendaGoogle.token = null; agendaGoogle.calendarioId = null;
  try { await Cofre.apagar(CHAVE_AGENDA); } catch { }
  render(history.state);
}
async function tokenAgenda() {
  await lerConexaoAgenda();
  if (agendaGoogle.token && agendaGoogle.token.expira > Date.now() + 60000) return agendaGoogle.token.valor;
  if (!agendaGoogle.refresh) return null;
  const j = await trocarNoGoogle({ refresh_token: agendaGoogle.refresh, grant_type: 'refresh_token' });
  agendaGoogle.token = { valor: j.access_token, expira: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return agendaGoogle.token.valor;
}
async function apiAgenda(token, caminho, metodo = 'GET', corpo) {
  const r = await fetch('https://www.googleapis.com/calendar/v3' + caminho, { method: metodo,
    headers: { Authorization: 'Bearer ' + token, ...(corpo ? { 'Content-Type': 'application/json' } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error?.errors?.[0]?.reason || j.error?.status || String(r.status)); e.status = r.status; throw e; }
  return j;
}
function idEventoAgenda(pid, data, hora) {   // id fixo por paciente+data+hora: a atualização não duplica
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (const ch of `${pid}|${data}|${hora}`) { h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0; h2 = Math.imul(h2 + ch.charCodeAt(0), 2246822519) >>> 0; }
  return 'cs' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + data.replace(/-/g, '');
}
function eventosDesejados() {
  const cfg = driveCfg(), dur = Number(cfg.agendaDuracao) || 50;
  const mapa = new Map();
  for (let i = 0; i < 56; i++) {
    const d = somarDias(hojeISO(), i);
    for (const it of agendaDoDia(d)) {
      if (!it.hora) continue;
      const c = it.c;
      const ini = new Date(`${d}T${it.hora.slice(0, 5)}:00-03:00`), fim = new Date(ini.getTime() + dur * 60000);
      const fmt = x => new Date(x.getTime() - 3 * 3600e3).toISOString().slice(0, 19);
      const ins = iniciais(c.nome).split('').join('.') + (iniciais(c.nome) ? '.' : '');
      const id = idEventoAgenda(c.id, d, it.hora);
      mapa.set(id, { id, summary: cfg.agendaTitulo === 'sessao' || !ins ? 'Sessão' : cfg.agendaTitulo === 'nome' ? `Sessão – ${(c.nome || '').trim()}` : `Sessão – ${ins}`,
        start: { dateTime: fmt(ini), timeZone: 'America/Sao_Paulo' }, end: { dateTime: fmt(fim), timeZone: 'America/Sao_Paulo' },
        extendedProperties: { private: { consultorio: '1' } }, reminders: { useDefault: true } });
    }
  }
  // versão 144: lembretes das Anotações viram aviso no celular pela Agenda do Google — sem o texto, por sigilo
  for (const n of notas) {
    if (n.feito) continue;
    for (const d of n.avisos || []) {
      if (d < hojeISO() || d > somarDias(hojeISO(), 55)) continue;
      const hora = n.horaAviso || '08:00';
      const ini = new Date(`${d}T${hora}:00-03:00`), fim = new Date(ini.getTime() + 15 * 60000);
      const fmt = x => new Date(x.getTime() - 3 * 3600e3).toISOString().slice(0, 19);
      const id = idEventoAgenda('nota-' + n.id, d, hora);
      mapa.set(id, { id, summary: '📝 Lembrete – abrir Anotações do Consultório', start: { dateTime: fmt(ini), timeZone: 'America/Sao_Paulo' }, end: { dateTime: fmt(fim), timeZone: 'America/Sao_Paulo' },
        extendedProperties: { private: { consultorio: '1' } }, reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] } });
    }
  }
  return mapa;
}
async function atualizarAgendaGoogle({ silencioso = false } = {}) {
  if (modo !== 'dono' || !Cofre.aberto() || agendaGoogle.rodando) return;
  await lerConexaoAgenda();
  if (!agendaGoogle.refresh) return;
  if (silencioso && agendaGoogle.ultima && Date.now() - new Date(agendaGoogle.ultima) < 15 * 60000) return;   // sozinho: no máximo a cada 15 minutos
  agendaGoogle.rodando = true;
  try {
    const token = await tokenAgenda();
    if (!token) return;
    // a agenda própria "Consultório"
    if (agendaGoogle.calendarioId) { try { await apiAgenda(token, `/calendars/${encodeURIComponent(agendaGoogle.calendarioId)}`); } catch (e) { if (e.status === 404) agendaGoogle.calendarioId = null; else throw e; } }
    if (!agendaGoogle.calendarioId) {
      const cal = await apiAgenda(token, '/calendars', 'POST', { summary: 'Consultório', timeZone: 'America/Sao_Paulo', description: 'Horários das sessões (criada pelo app Consultório). Só iniciais, por sigilo.' });
      agendaGoogle.calendarioId = cal.id;
    }
    const cal = encodeURIComponent(agendaGoogle.calendarioId);
    const desejados = eventosDesejados();
    const de = new Date(hojeISO() + 'T00:00:00-03:00').toISOString(), ate = new Date(somarDias(hojeISO(), 57) + 'T00:00:00-03:00').toISOString();
    const existentes = new Map(); let pagina = '';
    do {
      const j = await apiAgenda(token, `/calendars/${cal}/events?privateExtendedProperty=consultorio%3D1&timeMin=${encodeURIComponent(de)}&timeMax=${encodeURIComponent(ate)}&singleEvents=true&maxResults=2500&showDeleted=true${pagina ? '&pageToken=' + pagina : ''}`);
      for (const e of j.items || []) existentes.set(e.id, e);
      pagina = j.nextPageToken || '';
    } while (pagina);
    let novos = 0, mudados = 0, removidos = 0;
    for (const [id, ev] of desejados) {
      const atual = existentes.get(id);
      if (!atual) {
        try { await apiAgenda(token, `/calendars/${cal}/events`, 'POST', ev); novos++; }
        catch (e) { if (e.status === 409) { await apiAgenda(token, `/calendars/${cal}/events/${id}`, 'PUT', { ...ev, status: 'confirmed' }); mudados++; } else throw e; }
      } else if (atual.status === 'cancelled' || atual.summary !== ev.summary || (atual.start?.dateTime || '').slice(0, 16) !== ev.start.dateTime.slice(0, 16) || (atual.end?.dateTime || '').slice(0, 16) !== ev.end.dateTime.slice(0, 16)) {
        await apiAgenda(token, `/calendars/${cal}/events/${id}`, 'PUT', { ...ev, status: 'confirmed' }); mudados++;
      }
    }
    for (const [id, e] of existentes) if (!desejados.has(id) && e.status !== 'cancelled') { await apiAgenda(token, `/calendars/${cal}/events/${id}`, 'DELETE'); removidos++; }
    agendaGoogle.ultima = agoraISO();
    await guardarConexaoAgenda();
    if (!silencioso) indicarStatus(`Agenda do Google atualizada (${novos} novos, ${mudados} alterados, ${removidos} removidos).`);
  } catch (e) {
    agendaGoogle.erro = 'Erro ao atualizar: ' + e.message;
    if (e.message === 'invalid_grant') { agendaGoogle.refresh = null; try { await Cofre.apagar(CHAVE_AGENDA); } catch { } }
    if (!silencioso) aviso('Agenda do Google não atualizada', e.message === 'invalid_grant' ? 'A conexão com a Agenda foi cortada. Toque em Conectar de novo.'
      : /accessNotConfigured|disabled/i.test(e.message) ? 'Falta ligar a "Google Calendar API" no Google Cloud (APIs e serviços → Biblioteca → Google Calendar API → Ativar).' : 'Verifique a internet e tente de novo.');
  } finally { agendaGoogle.rodando = false; }
}


// Versão 84: os botões Conectar/Ativar não ficam mais apagados; se faltar a chave secreta, explicam e pedem aqui mesmo.
// Depois de colar a chave, é preciso tocar de novo em Conectar (o Android só abre a janela do Google direto num toque).
async function faltaChaveGoogle() {
  const cfg = driveCfg();
  if (!cfg.clientId) { await aviso('Falta a chave de conexão', 'Primeiro cole a "Chave de conexão do Google" (o ID do cliente), no quadro acima.'); return false; }
  if (cfg.clientSecret) return true;
  const r = await dialogo({ titulo: 'Falta a chave secreta do cliente',
    texto: 'No Google Cloud (console.cloud.google.com): menu ☰ → APIs e serviços → Credenciais → toque no nome da sua chave → copie a "Chave secreta do cliente" (começa com GOCSPX-). Se não aparecer, toque em "+ Adicionar chave secreta". Cole aqui:',
    campos: [{ rotulo: 'GOCSPX-…' }], botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }] });
  if (!r || !String(r).trim()) return false;
  cfg.clientSecret = String(r).trim(); salvarPerfil(); await salvarAgora();
  render(history.state);
  await aviso('Chave salva', 'Agora toque de novo em "Conectar" (ou "Ativar").');
  return false;
}


// =====================================================================
// Versão 86: não cobrar — uma sessão só, ou o paciente inteiro "por enquanto" (combinado).
// As sessões não cobradas não entram em "Quem deve" nem no previsto; aparecem no Fechamento como "Não cobradas".
// =====================================================================
async function naoCobrarSessao(c, a) {
  const r = await janela(`Não cobrar · ${c.nome}`, [el('p', { text: `Sessão de ${dataComDia(a.data)}${a.hora ? ', ' + horaCurta(a.hora) : ''}.` }),
    el('p', { class: 'suave pequeno', text: '"Só esta sessão": as próximas continuam sendo cobradas. "Daqui em diante": o paciente passa a ser atendido sem cobrança até você tocar em "Voltar a cobrar" no cadastro dele.' })],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Daqui em diante', valor: 'sempre' }, { rotulo: 'Só esta sessão', valor: 'uma', estilo: 'primario' }]);
  if (!r) return;
  if (r === 'sempre') return atenderSemCobrar(c, a.data);
  a.pagamento = 'naocobrar'; a.abonada = true; a.pagamentoManual = true; salvarAt(a);
  await salvarAgora();
  indicarStatus('Sessão sem cobrança.');
  render(history.state);
}
async function atenderSemCobrar(c, desde0 = null) {
  const r = await dialogo({ titulo: `Atender ${c.nome} sem cobrar?`,
    texto: 'A partir da data escolhida, as sessões dele entram como "Não cobra": não aparecem em "Quem deve" nem no previsto do mês. Sessões já pagas não mudam. Quando ele voltar a pagar, toque em "Voltar a cobrar" no cadastro.',
    campos: [{ rotulo: 'Sem cobrança a partir de', tipo: 'date', valor: desde0 || hojeISO() }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Não cobrar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const desde = (Array.isArray(r) ? r[0] : r) || hojeISO();
  c.semCobrancaDesde = desde; c.atualizadoEm = agoraISO(); salvarCadastro(c);
  let n = 0;
  for (const a of atendimentosDe(c.id)) if (!a.divida && a.data >= desde && a.pagamento === 'areceber') { a.pagamento = 'naocobrar'; a.abonada = true; salvarAt(a); n++; }
  await salvarAgora();
  indicarStatus(`${primeiroNome(c.nome)}: sem cobrança a partir de ${dataCurta(desde)}${n ? ` (${n} ${n === 1 ? 'sessão ajustada' : 'sessões ajustadas'})` : ''}.`);
  render(history.state);
}
async function voltarACobrar(c) {
  const r = await dialogo({ titulo: `Voltar a cobrar ${c.nome}?`, texto: 'As próximas sessões voltam a ser cobradas normalmente. As que ficaram sem cobrança continuam assim.',
    campos: [{ rotulo: 'Voltar a cobrar a partir de', tipo: 'date', valor: hojeISO() }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Voltar a cobrar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const desde = (Array.isArray(r) ? r[0] : r) || hojeISO();
  for (const a of atendimentosDe(c.id)) if (a.data >= desde && a.pagamento === 'naocobrar' && ['realizada', 'falta', 'tardia'].includes(a.presenca) && !a.pagamentoManual) { a.pagamento = 'areceber'; a.abonada = false; salvarAt(a); }
  delete c.semCobrancaDesde; c.atualizadoEm = agoraISO(); salvarCadastro(c);
  await salvarAgora();
  indicarStatus(`${primeiroNome(c.nome)} volta a ser cobrado a partir de ${dataCurta(desde)}.`);
  render(history.state);
}


// Versão 87: na aba Quem deve, pagar ou apagar o que um paciente deve num mês, sem sair da lista.
async function pagarDividaMes(c, ats, m) {
  if (ats.length === 1) return pagarSessao(c, ats[0]);
  const total = ats.reduce((t, a) => t + valorDe(a), 0);
  const r = await dialogo({ titulo: `Pagamento · ${c.nome}`, texto: `${nomeMes(m)}: ${ats.length} itens em aberto, total R$ ${reais(total)}. Se ele pagou um valor diferente, corrija abaixo.`,
    campos: [{ rotulo: 'Valor pago (R$)', valor: reais(total), inputmode: 'decimal' }, { rotulo: 'Data do pagamento', tipo: 'date', valor: hojeISO() }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Registrar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const [valor, data] = r;
  if (!valorNum(valor)) return aviso('Falta o valor', 'Digite quanto ele pagou.');
  await registrarPagamento(c, { valor, data: data || hojeISO(), ids: ats.map(a => a.id) });
  indicarStatus(`Pagamento de ${primeiroNome(c.nome)} registrado: R$ ${reais(valorNum(valor))}.`);
  render(history.state);
}
async function apagarDividaMes(c, ats, m) {
  if (ats.length === 1) return corrigirCobranca(c, ats[0]);
  const r = await janela(`Corrigir · ${c.nome}`, [el('p', { text: `${nomeMes(m)}: ${ats.length} itens em aberto.` }),
    el('p', { class: 'suave pequeno', text: '"Não cobrar" mantém as sessões no histórico, sem cobrança. "Excluir tudo" apaga as dívidas lançadas e as sessões em aberto deste mês. Para mexer em um item só, toque no nome do paciente.' })],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Não cobrar', valor: 'naocobrar' }, { rotulo: 'Excluir tudo', valor: 'excluir', estilo: 'perigo' }]);
  if (!r) return;
  if (r === 'excluir') {
    const ok = await dialogo({ titulo: 'Excluir tudo?', texto: `Os ${ats.length} itens de ${nomeMes(m)} de ${c.nome} serão apagados.`, botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Excluir', valor: true, estilo: 'perigo' }] });
    if (!ok) return;
    for (const a of ats) await excluirAtendimento(a);
  } else for (const a of ats) { if (a.divida) await excluirAtendimento(a); else { a.pagamento = 'naocobrar'; a.abonada = true; a.pagamentoManual = true; salvarAt(a); } }
  await salvarAgora();
  render(history.state);
}


// Versão 88: marcar de uma vez quem pede recibo (lista com caixinhas; quem está em atendimento aparece primeiro).
async function escolherPacientesRecibo() {
  const atual = c => { const p = pacientes.find(x => x.id === c.id); return p && typeof atendendoAgora === 'function' ? atendendoAgora(p) : !c.arquivado; };
  const lista = cadastros.filter(c => !c.excluido && !c.arquivado).sort((a, b) => (atual(b) - atual(a)) || a.nome.localeCompare(b.nome, 'pt-BR'));
  const caixas = lista.map(c => ({ c, cx: el('input', { type: 'checkbox', checked: !!(c.recibo || c.nf) }) }));
  const r = await janela('Quem pede recibo?', [
    el('p', { class: 'suave pequeno', text: 'Marque os pacientes que pedem recibo ou nota fiscal. Quem está em atendimento aparece primeiro.' }),
    el('div', { class: 'lista-marcar' }, ...caixas.map(({ c, cx }) => el('label', { class: 'marcar' }, cx, el('span', { text: c.nome + (c.nf ? ' (nota fiscal)' : '') }))))
  ], [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]);
  if (!r) return;
  let n = 0;
  for (const { c, cx } of caixas) {
    const antes = !!(c.recibo || c.nf);
    if (cx.checked !== antes) { c.recibo = cx.checked; if (!cx.checked) c.nf = false; c.atualizadoEm = agoraISO(); salvarCadastro(c); n++; }
  }
  await salvarAgora();
  if (n) indicarStatus(`${cadastros.filter(pedeRecibo).length} pacientes pedem recibo.`);
  render(history.state);
}


// Versão 90: detalhe de um número do Fechamento — quem são os pacientes, quais sessões, quanto.
const TIPOS_FIN = { previsto: 'Previsto', recebido: 'Recebido das sessões', naoRecebido: 'Não recebido', caixa: 'Entrou no caixa', naoCobradas: 'Não cobradas' };
function telaDetalheFin(tipo, periodo) {
  const titulo = (TIPOS_FIN[tipo] || 'Detalhe') + ' · ' + (periodo.length === 4 ? `ano de ${periodo}` : nomeMes(periodo));
  let grupos = new Map(), total = 0, explica = '';
  const add = (pid, valor, linha) => { const c = cadastroDe(pid); if (!c) return; const g = grupos.get(pid) || { c, v: 0, linhas: [] }; g.v += valor; g.linhas.push(linha); grupos.set(pid, g); total += valor; };
  const ats = atendimentos.filter(a => a.data.startsWith(periodo) && dentroDoFinanceiro(a));
  const desc = a => a.divida ? `dívida lançada (${nomeMes(a.data.slice(0, 7)).split(' ')[0].toLowerCase()})` : `${ddmm(a.data)}${a.hora ? ' ' + horaCurta(a.hora) : ''}${a.presenca === 'falta' ? ' (faltou)' : a.presenca === 'tardia' ? ' (desmarcou em cima)' : ''}`;
  if (tipo === 'caixa') {
    explica = 'Pagamentos registrados nestas datas, de qualquer mês de sessão.';
    for (const g of pagamentos.filter(x => x.data.startsWith(periodo))) add(g.pid, valorNum(g.valor), `pago em ${ddmm(g.data)} · R$ ${reais(valorNum(g.valor))}`);
  } else {
    const filtro = { previsto: a => a.pagamento === 'areceber' || a.pagamento === 'pago', recebido: a => a.pagamento === 'pago', naoRecebido: a => a.pagamento === 'areceber',
      naoCobradas: a => a.pagamento === 'naocobrar' && ['realizada', 'falta', 'tardia'].includes(a.presenca) }[tipo] || (() => false);
    explica = { previsto: 'Sessões cobráveis do período: realizadas, faltas e desmarcações em cima da hora.', recebido: 'Sessões do período que já foram pagas.',
      naoRecebido: 'Sessões do período que ainda não foram pagas.', naoCobradas: 'Sessões do período que você decidiu não cobrar.' }[tipo] || '';
    for (const a of ats.filter(filtro).sort((x, y) => x.data.localeCompare(y.data))) add(a.pid, valorDe(a), `${desc(a)} · R$ ${reais(valorDe(a))}${tipo === 'previsto' ? (a.pagamento === 'pago' ? ' ✅' : ' ⏳') : ''}`);
  }
  const lista = [...grupos.values()].sort((a, b) => a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
  mostrar(cabecalho(TIPOS_FIN[tipo] || 'Detalhe', { voltar: true }),
    el('div', { class: 'conteudo pilha' },
      el('div', { class: 'cartao destaque total-clinica' }, el('small', { text: titulo }), el('strong', { text: 'R$ ' + reais(total) }),
        el('span', { text: `${lista.length} ${lista.length === 1 ? 'paciente' : 'pacientes'}` })),
      explica && el('p', { class: 'suave pequeno', text: explica }),
      lista.length ? el('div', { class: 'cartao pilha' }, ...lista.map(g => el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => ir({ tela: 'adm', id: g.c.id, aba: 'pagamentos' }) },
        avatar(g.c), el('span', { class: 'pag-info' }, el('strong', { text: g.c.nome }), ...g.linhas.map(t => el('span', { class: 'suave pequeno', text: t }))),
        el('strong', { text: 'R$ ' + reais(g.v) }))))
        : el('div', { class: 'cartao vazio-cartao' }, el('p', { text: 'Nada neste período.' })),
      el('p', { class: 'suave pequeno', text: 'Toque no paciente para ver os pagamentos dele. A setinha ‹ volta para o Fechamento.' })));
}

// =====================================================================
// Versão 107: Pagamentos organizado em quatro grupos (aprovado pelo Rodrigo em 15/11/2026)
//   1. Mensal adiantado — paga o mês cheio até o dia combinado (padrão: dia 10). Pago / aguardando / atrasado.
//   2. Mensal no fim do mês — paga depois das sessões, até o dia 5 do mês seguinte.
//   3. Por sessão e semanal — previsto = sessões do mês na agenda × valor; lista só quem fez sessão e não pagou.
//   4. Quinzenal — igual ao 3, separado.
// Mês de início: só as sessões a partir da primeira. Cancelamento com 24h ou mais: não muda a mensalidade (repõe no mês).
// E a conferência dos Pix pelo extrato do banco (OFX ou CSV), lido só dentro do aparelho.
// =====================================================================
const DIA_LIMITE_ADIANTADO = 10, DIA_LIMITE_FIM = 5;
let abaGrupoPag = 'adiantado';
const fimDoMes = ym => somarDias(somarMeses(ym, 1) + '-01', -1);
const GRUPOS_PAG = [
  ['adiantado', '1 · Mensal adiantado'], ['fim', '2 · Mensal no fim do mês'], ['sessao', '3 · Por sessão e semanal'], ['quinzenal', '4 · Quinzenal']];
function grupoPagamento(c) {
  if (c.modoPagamento === 'mensal') return c.pagaAdiantado ? 'adiantado' : 'fim';
  return c.modoPagamento === 'quinzenal' ? 'quinzenal' : 'sessao';
}
function ocorrenciasDoMes(c, ym, desde = ym + '-01') {
  try { return ocorrenciasNoPeriodo(c, desde, fimDoMes(ym)).filter(o => !o.cancelada); } catch { return []; }
}
const cobravel = a => ['areceber', 'pago'].includes(a.pagamento);
function primeiraSessao(c) {
  return atendimentosDe(c.id).find(a => !a.divida && ['realizada', 'falta', 'tardia'].includes(a.presenca))?.data || '';
}
function contaPagamentoMes(c, ym) {
  if (c.excluido || c.arquivado) return null;
  if (fimDoMes(ym) < INICIO_FINANCEIRO) {
    // versão 123: meses antes de novembro/2026 mostram só os pagamentos registrados "referentes" àquele mês (sem previsão pela agenda)
    const gsRef = pagamentos.filter(g => g.pid === c.id && refDe(g) === ym);
    if (!gsRef.length || c.excluido) return null;
    const v = gsRef.reduce((t, g) => t + valorNum(g.valor), 0);
    return { c, grupo: grupoPagamento(c), previsto: v, pago: v, falta: 0, status: 'pago', dias: 0, pend: [], sessoes: 0, soPagamentos: gsRef };
  }
  if (c.encerradoEm && c.encerradoEm.slice(0, 7) < ym) return null;
  if (c.semCobrancaDesde && c.semCobrancaDesde <= fimDoMes(ym)) {   // versão 130: aparece (para a soma das abas bater), sem cobrança
    if (!(ym === hojeISO().slice(0, 7) && emAtendimentoAgora(c))) return null;
    return { c, grupo: grupoPagamento(c), previsto: 0, pago: 0, falta: 0, status: 'semcobranca', dias: 0, pend: [], sessoes: 0 };
  }
  const hoje = hojeISO(), hojeYm = hoje.slice(0, 7), ini = ym + '-01', fim = fimDoMes(ym);
  const grupo = grupoPagamento(c);
  const ats = atendimentosDe(c.id).filter(a => !a.divida && a.data >= ini && a.data <= fim);
  const ocs = ocorrenciasDoMes(c, ym);
  const pend = atendimentosDe(c.id).filter(a => emAberto(a) && a.data >= ini && a.data <= fim);
  // versão 115: lista-base = todos que estão "Atendendo agora" (mesmo sem sessão na agenda) + quem teve movimento no mês
  const naBase = ym === hojeYm && typeof emAtendimentoAgora === 'function' && emAtendimentoAgora(c);
  const pagosRef = pagamentos.filter(g => g.pid === c.id && refDe(g) === ym);
  if (grupo === 'adiantado' || grupo === 'fim') {
    if (!ocs.length && !ats.length && !pend.length && !naBase && !pagosRef.length) return null;
    // versão 108: "mês de início" só quando marcado no cadastro (inicioEm); o histórico do app é curto e confundia
    const p1 = c.inicioEm || '';
    const mesDeInicio = !!p1 && p1.slice(0, 7) === ym;
    // versão 109: valor atual da sessão (o valor "desde" uma data no meio do mês não pode cair no valor padrão do dia 1º)
    const valorSessao = valorNum(valorPadrao(c)) || valorNum(perfil?.valorSessao);
    const temMensal = temMensalidadeFixa(c);   // versão 128: só quando o Rodrigo escolheu "Mensalidade fixa"; um valor mensal anotado não vira cobrança
    let previsto;
    if (mesDeInicio) previsto = ocorrenciasDoMes(c, ym, p1).length * valorSessao || ats.filter(cobravel).reduce((t, a) => t + valorDe(a), 0);
    else if (temMensal) previsto = valorNum(c.valorMensal);
    else previsto = ats.filter(cobravel).reduce((t, a) => t + valorDe(a), 0);   // versão 125: sem previsão — só as sessões já feitas
    // fim do mês: vale o que pagar do dia 6 deste mês até o dia 5 do seguinte (o que pagar no dia 1-5 é do mês anterior)
    // versão 116: no fim do mês, vale o dia combinado com o paciente (se houver); senão, dia 5 do mês seguinte
    const diaFim = Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_FIM);
    const dLim = String(diaFim).padStart(2, '0'), dIni = String(diaFim + 1).padStart(2, '0');
    const limite = grupo === 'fim' ? somarMeses(ym, 1) + '-' + dLim : fim;
    const desde = grupo === 'fim' ? ym + '-' + dIni : ini;
    let pago = pagamentos.filter(g => g.pid === c.id && (g.ref ? g.ref === ym : g.data >= desde && g.data <= limite)).reduce((t, g) => t + valorNum(g.valor), 0);
    const mens = atendimentos.find(a => a.id === `mens-${c.id}-${ym}`);
    if (mens?.pagamento === 'pago') pago = Math.max(pago, valorDe(mens));
    const falta = Math.max(0, previsto - pago);
    let status = previsto <= 0.005 && pago <= 0.005 ? 'semvalor' : 'pago', dias = 0;
    if (falta > 0.005) {
      const venc = grupo === 'adiantado' ? ym + '-' + String(Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_ADIANTADO)).padStart(2, '0') : limite;
      if (hoje <= venc) status = grupo === 'adiantado' ? 'aguardando' : 'areceber';
      else { status = 'atrasado'; dias = Math.round((paraData(hoje) - paraData(venc)) / 864e5); }
      if (ym > hojeYm) status = grupo === 'adiantado' ? 'aguardando' : 'areceber';
    }
    return { c, grupo, previsto, pago, falta, status, dias, mesDeInicio, semMensal: !temMensal && !mesDeInicio, pend, sessoes: ats.filter(cobravel).length };
  }
  // por sessão, semanal e quinzenal
  const feitas = ats.filter(cobravel);
  const futuras = [];   // versão 125: sem previsão pela agenda
  const previsto = feitas.reduce((t, a) => t + valorDe(a), 0) + futuras.reduce((t, o) => t + valorNum(valorPadrao(c, o.data)), 0);
  // versão 127: pago = o que foi pago referente a este mês (valor real dos pagamentos), igual em todo o app
  const recebido = pagosRef.reduce((t, g) => t + valorNum(g.valor), 0) || feitas.filter(a => a.pagamento === 'pago').reduce((t, a) => t + valorDe(a), 0);
  const devendo = pend.reduce((t, a) => t + valorDe(a), 0);
  if (!previsto && !devendo && !naBase) return null;
  return { c, grupo, previsto, pago: recebido, falta: devendo, status: devendo > 0.005 ? 'devendo' : 'emdia', pend, sessoes: feitas.length + futuras.length, semAgenda: !ocs.length && !ats.length };
}
function gruposDoMes(ym) {
  const g = Object.fromEntries(GRUPOS_PAG.map(([k]) => [k, []]));
  for (const c of cadastros) { const x = contaPagamentoMes(c, ym); if (x) g[x.grupo].push(x); }
  const ordem = { atrasado: 0, devendo: 0, aguardando: 1, areceber: 1, semvalor: 2, semcobranca: 2, pago: 3, emdia: 3 };
  for (const k in g) g[k].sort((a, b) => ordem[a.status] - ordem[b.status] || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
  return g;
}
// "Pagou" de um mensal: registra o valor e quita o que estiver em aberto do mês; o que sobrar vira crédito.
async function pagouMensal(c, x, ym) {
  // versão 119: mostra de onde sai o valor sugerido (previsto − o que já foi registrado para este mês)
  const jaPagos = pagamentos.filter(g => g.pid === c.id && refDe(g) === ym);
  const conta = x.pago > 0.005
    ? `${nomeMes(ym)}: previsto R$ ${reais(x.previsto)} − já registrado R$ ${reais(x.pago)}${jaPagos.length ? ` (pago em ${jaPagos.map(g => dataCurta(g.data).slice(0, 5)).join(', ')})` : ''} = falta R$ ${reais(x.falta)}. Se o que já foi registrado era de outro mês, cancele e use o ✏️ para mudar o "referente ao mês".`
    : `${nomeMes(ym)}: falta R$ ${reais(x.falta)}. Se pagou outro valor, corrija.`;
  const r = await dialogo({ titulo: `Pagamento · ${c.nome}`, texto: conta,
    campos: [{ rotulo: 'Valor pago (R$)', valor: reais(x.falta || x.previsto), inputmode: 'decimal' }, { rotulo: 'Data do pagamento', tipo: 'date', valor: hojeISO() },
      { rotulo: 'Referente ao mês', tipo: 'month', valor: ym }],
    botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Registrar', valor: true, estilo: 'primario' }] });
  if (!r) return;
  const [valor, data, ref] = r;
  if (!valorNum(valor)) return aviso('Falta o valor', 'Digite quanto pagou.');
  await registrarComQuitacao(c, valorNum(valor), data || hojeISO(), fimDoMes(ref || ym), ref || ym);
  indicarStatus(`Pagamento de ${primeiroNome(c.nome)} registrado: R$ ${reais(valorNum(valor))}.`);
  render(history.state);
}
// Quita do mais antigo para o mais novo até onde o valor alcança; a sobra fica de crédito.
async function registrarComQuitacao(c, valor, data, ate = '9999-12-31', ref) {
  const pend = atendimentosDe(c.id).filter(a => emAberto(a) && a.data <= ate).sort((a, b) => a.data.localeCompare(b.data));
  const ids = []; let resta = valor;
  for (const a of pend) { const v = valorDe(a); if (v && v <= resta + 0.005) { ids.push(a.id); resta -= v; } }
  return registrarPagamento(c, { valor, data, ids, ref });
}
const refDe = g => g.ref || (g.data || '').slice(0, 7);
const nomeMesCurto = ym => nomeMes(ym).split(' ')[0].toLowerCase();
async function avisoMensalidade(c, x, ym, atrasado) {
  const n = numeroWhats(c.telefone);
  const caixa = el('textarea', { rows: '6', 'aria-label': 'Mensagem' });
  caixa.value = `Olá, ${primeiroNome(c.nome)}! Tudo bem? ${atrasado ? 'Ainda não identifiquei o pagamento' : 'Passando para lembrar do pagamento'} de ${nomeMes(ym).split(' ')[0].toLowerCase()}: R$ ${reais(x.falta)}.\nPara pagar por Pix, a chave é: ${perfil.pixChave || '[chave Pix]'}\nSe já pagou, por favor me desconsidere. Obrigado!`;
  const r = await janela(`${atrasado ? 'Cobrar' : 'Lembrar'} ${c.nome}`, [el('p', { class: 'suave pequeno', text: 'Dá para mudar o texto antes de enviar.' }), caixa],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: '📲 Abrir no WhatsApp', valor: true, estilo: 'primario' }]);
  if (!r) return;
  abrirExterno(`https://wa.me/${n || ''}?text=${encodeURIComponent(caixa.value)}`);
  marcarCobrado(c); await salvarAgora(); render(history.state);
}
const SELO_STATUS = { semcobranca: ['Sem cobrança', 'aguarda'], semvalor: ['Sem sessão ainda', 'aguarda'], pago: ['✅ Pago', 'ok'], aguardando: ['⏳ Aguardando', 'aguarda'], areceber: ['⏳ A receber', 'aguarda'], atrasado: ['🔴 Atrasado', 'atraso'], devendo: ['Devendo', 'atraso'], emdia: ['✅ Em dia', 'ok'] };
// Versão 117: cada paciente aparece uma vez só. Na mesma linha: situação, pagamento, recibo a emitir e ações.
function linhaGrupo(x, ym) {
  const c = x.c, [rot, cls] = SELO_STATUS[x.status];
  const mensal = x.grupo === 'adiantado' || x.grupo === 'fim';
  const sub = x.soPagamentos ? x.soPagamentos.map(g => `pagou R$ ${reais(valorNum(g.valor))} em ${dataCurta(g.data).slice(0, 5)}`).join(' · ')
    : mensal
    ? (x.mesDeInicio ? `Mês de início · R$ ${reais(x.previsto)}` : x.semMensal ? (x.sessoes ? `${x.sessoes} ${x.sessoes === 1 ? 'sessão feita' : 'sessões feitas'} · R$ ${reais(x.previsto)}` : 'Nenhuma sessão feita ainda') : `R$ ${reais(x.previsto)} por mês`)
      + (x.pago > 0.005 && x.falta > 0.005 ? ` · pagou R$ ${reais(x.pago)}` : '')
      + (x.status === 'aguardando' ? ` · vence dia ${Number(c.diaPagamento) || DIA_LIMITE_ADIANTADO}` : x.status === 'areceber' ? ` · paga até dia ${Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_FIM)} do mês seguinte` : '')
    : x.pend.length ? `${x.pend.length} ${x.pend.length === 1 ? 'sessão' : 'sessões'} sem pagar: ${x.pend.map(a => ddmm(a.data)).join(', ')}`
      : x.sessoes ? `${x.sessoes} ${x.sessoes === 1 ? 'sessão feita' : 'sessões feitas'} · pagas` : 'Nenhuma sessão feita ainda';
  const selo = el('span', { class: 'selo-status ' + cls, text: x.status === 'atrasado' ? `${rot} ${x.dias} ${x.dias === 1 ? 'dia' : 'dias'}` : x.status === 'devendo' ? `Devendo R$ ${reais(x.falta)}` : rot });
  const acoes = [];
  // recibo/nota pendente deste mês: um selo que abre "Emitir" ou "Já foi feito"
  const gsRecibo = pedeRecibo(c) ? pagamentos.filter(g => g.pid === c.id && refDe(g) === ym && comprovantePendente(c, g)) : [];
  if (gsRecibo.length) acoes.push(el('button', { type: 'button', class: 'chip acao', text: `🧾 ${c.nf ? 'Nota' : 'Recibo'} a emitir`, onclick: async () => {
    const r = await janela(`${c.nf ? 'Nota fiscal' : 'Recibo'} · ${c.nome}`, [el('p', { text: gsRecibo.map(g => `Pago em ${dataCurta(g.data).slice(0, 5)} · R$ ${reais(valorNum(g.valor))}`).join('\n') })],
      [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Já foi feito', valor: 'feito' }, { rotulo: 'Emitir', valor: 'emitir', estilo: 'primario' }]);
    if (r === 'feito') for (const g of gsRecibo) await marcarComprovanteFeito(c, g);
    if (r === 'emitir') gsRecibo.length === 1 ? emitirPendencia(c, gsRecibo[0]) : escolherRecibo(c, { soPagas: true, de: ym + '-01', ate: ym + '-31' });
  } }));
  if (x.falta > 0.005) {
    acoes.push(el('button', { type: 'button', class: 'chip acao', text: '💬', title: x.status === 'atrasado' || x.status === 'devendo' ? 'Cobrar pelo WhatsApp' : 'Lembrar pelo WhatsApp', 'aria-label': 'Mensagem pelo WhatsApp',
      onclick: () => mensal ? avisoMensalidade(c, x, ym, x.status === 'atrasado') : cobrarPaciente(c, x.pend) }));
    acoes.push(el('button', { type: 'button', class: 'chip acao marcado', text: 'Pagou', onclick: () => mensal ? pagouMensal(c, x, ym) : pagarDividaMes(c, x.pend, ym) }));
  }
  if (x.pago > 0.005) acoes.push(el('button', { type: 'button', class: 'chip acao', text: '✏️', title: 'Corrigir ou desfazer o pagamento', 'aria-label': 'Corrigir ou desfazer o pagamento',
    onclick: async () => {
      const r = await janela(`Pagamento · ${c.nome}`, [el('p', { class: 'suave pequeno', text: 'Corrigir muda o valor, a data ou o mês de referência. Desfazer apaga o pagamento (quando o "Pagou" foi tocado por engano).' })],
        [{ rotulo: 'Cancelar', valor: null }, { rotulo: '↩️ Desfazer', valor: 'desfazer' }, { rotulo: '✏️ Corrigir', valor: 'corrigir', estilo: 'primario' }]);
      if (r === 'corrigir') corrigirPagamentoMes(c, ym);
      if (r === 'desfazer') desfazerPagamentoMes(c, ym);
    } }));
  // versão 129: linha em colunas — Paciente | Valor | Vencimento | Situação e ações
  const diaV = x.grupo === 'adiantado' ? `${String(Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_ADIANTADO)).padStart(2, '0')}/${ym.slice(5, 7)}`
    : x.grupo === 'fim' ? `${String(Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_FIM)).padStart(2, '0')}/${somarMeses(ym, 1).slice(5, 7)}`
    : x.pend?.length ? ddmm(x.pend[0].data) : '—';
  const valorCol = x.falta > 0.005 ? x.falta : (x.pago || x.previsto);
  return el('div', { class: 'linha-grupo linha-tabela' },
    el('button', { type: 'button', class: 'pag-linha linha-botao col-paciente', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'pagamentos' }) },
      avatar(c), el('span', { class: 'pag-info' }, el('strong', { text: c.nome }), el('span', { class: 'suave pequeno', text: sub + (x.falta > 0.005 && diaV !== '—' ? ` · vence ${diaV}` : '') }))),
    el('span', { class: 'col-valor', text: valorCol ? 'R$ ' + reais(valorCol) : '—' }),
    el('div', { class: 'linha-grupo-acoes col-status' }, selo, ...acoes));
}
// Versão 108: marcar de uma vez quem já pagou o mês (com o valor de cada um, que pode ser corrigido)
async function marcarPagosMes(lista, ym) {
  const abertos = lista.filter(x => x.falta > 0.005);
  if (!abertos.length) return;
  const hoje = hojeISO(), sug = ym + '-05' <= hoje ? ym + '-05' : hoje;
  const data = el('input', { type: 'date', value: sug, 'aria-label': 'Data do pagamento' });
  const guardar = el('input', { type: 'checkbox', checked: false });
  const linhas = abertos.map(x => {
    const marca = el('input', { type: 'checkbox', checked: true, 'aria-label': `Pagou: ${x.c.nome}` });
    const valor = el('input', { type: 'text', inputmode: 'decimal', value: reais(temMensalidadeFixa(x.c) ? valorNum(x.c.valorMensal) : x.falta), 'aria-label': `Valor de ${x.c.nome}` });
    valor.style.maxWidth = '8.5rem';
    return { x, marca, valor, el: el('label', { class: 'linha-marcar-pago' }, marca, el('span', { class: 'nome', text: x.c.nome }), el('span', { class: 'suave pequeno', text: 'R$' }), valor) };
  });
  const ok = await janela(`Marcar pagos · ${nomeMes(ym)}`, [
    el('p', { class: 'suave pequeno', text: 'Desmarque quem ainda não pagou e corrija o valor de quem pagou outro valor. Cada um fica com o pagamento registrado; o que passar das sessões vira crédito.' }),
    el('label', { class: 'campo' }, el('span', { text: 'Data do pagamento' }), data),
    el('div', { class: 'pilha-pequena' }, linhas.map(l => l.el)),
    el('label', { class: 'marcar' }, guardar, el('span', { text: 'Guardar o valor como mensalidade fixa de quem paga pela soma das sessões (só marque se o valor do mês for sempre o mesmo)' }))],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Registrar pagamentos', valor: true, estilo: 'primario' }]);
  if (!ok) return;
  let n = 0, total = 0;
  for (const l of linhas) {
    const v = valorNum(l.valor.value);
    if (!l.marca.checked || !v) continue;
    if (guardar.checked && !valorNum(l.x.c.valorMensal)) { l.x.c.valorMensal = reais(v); l.x.c.mensalidadeFixa = true; l.x.c.mensalidadeDesde ||= somarMeses(ym, 1) + '-01'; l.x.c.atualizadoEm = agoraISO(); salvarCadastro(l.x.c); }
    await registrarComQuitacao(l.x.c, v, data.value || sug, fimDoMes(ym), ym);
    n++; total += v;
  }
  await salvarAgora();
  indicarStatus(`${n} ${n === 1 ? 'pagamento registrado' : 'pagamentos registrados'} · R$ ${reais(total)}`);
  render(history.state);
}
// versão 127: lista que forma o número de cada cartão (soma igual ao cartão)
function verListaMes(lista, ym, tipo) {
  const itens = lista.filter(x => x[tipo] > 0.005).sort((a, b) => b[tipo] - a[tipo]);
  const total = itens.reduce((t, x) => t + x[tipo], 0);
  const motivo = x => tipo === 'pago'
    ? pagamentos.filter(g => g.pid === x.c.id && refDe(g) === ym).map(g => `R$ ${reais(valorNum(g.valor))} em ${dataCurta(g.data).slice(0, 5)}`).join(' · ') || 'sessões pagas'
    : x.pend?.length && !(x.grupo === 'adiantado' || x.grupo === 'fim') ? `sessões sem pagar: ${x.pend.map(a => ddmm(a.data)).join(', ')}` : temMensalidadeFixa(x.c) ? 'mensalidade fixa do mês' : `${x.sessoes} ${x.sessoes === 1 ? 'sessão feita' : 'sessões feitas'}`;
  return janela(`${tipo === 'pago' ? 'Pago' : 'Falta receber'} · ${nomeMes(ym)} · R$ ${reais(total)}`, [
    el('p', { class: 'suave pequeno', text: `${itens.length} ${itens.length === 1 ? 'paciente' : 'pacientes'}. Toque no nome para abrir a página do paciente.` }),
    el('div', { class: 'pilha-pequena lista-importar' }, itens.map(x => el('button', { type: 'button', class: 'linha-importar linha-botao', onclick: () => { fecharDialogos(); ir({ tela: 'adm', id: x.c.id, aba: 'pagamentos' }); } },
      el('span', { class: 'pag-info' }, el('strong', { text: x.c.nome }), el('span', { class: 'suave pequeno', text: motivo(x) })),
      el('strong', { text: 'R$ ' + reais(x[tipo]) }))))],
    [{ rotulo: 'Fechar', valor: null, estilo: 'primario' }]);
}
// versão 123: de onde sai o "Previsto no mês", paciente por paciente
function verContaPrevisto(lista, ym) {
  const ord = [...lista].sort((a, b) => b.previsto - a.previsto);
  return janela(`Previsto · ${nomeMes(ym)}`, [
    el('p', { class: 'suave pequeno', text: 'Mensalidade fixa: o valor do mês. Soma das sessões: sessões do mês na agenda × valor da sessão. Se algum número estiver errado, corrija a forma de pagamento ou o horário do paciente na lista de pacientes.' }),
    el('div', { class: 'pilha-pequena lista-importar' }, ord.map(x => el('div', { class: 'linha-importar' },
      el('span', { class: 'pag-info' }, el('strong', { text: x.c.nome }), el('span', { class: 'suave pequeno', text:
        x.soPagamentos ? 'pagamentos registrados' : temMensalidadeFixa(x.c) || (x.grupo !== 'sessao' && x.grupo !== 'quinzenal' && !x.semMensal) ? 'mensalidade' : `${x.sessoes} ${x.sessoes === 1 ? 'sessão' : 'sessões'} × R$ ${reais(valorNum(valorPadrao(x.c)))}` })),
      el('strong', { text: 'R$ ' + reais(x.previsto) }))))],
    [{ rotulo: 'Fechar', valor: null, estilo: 'primario' }]);
}
function cartaoGrupo(chave, titulo, lista, ym) {
  if (!lista.length) return null;
  const prev = lista.reduce((t, x) => t + x.previsto, 0), rec = lista.reduce((t, x) => t + x.pago, 0), falta = lista.reduce((t, x) => t + x.falta, 0);
  const porSessao = chave === 'sessao' || chave === 'quinzenal';
  const mostrar = lista;   // versão 115: todos aparecem (quem deve primeiro)
  const pct = rec + falta > 0.005 ? Math.round(rec / (rec + falta) * 100) : 100;   // versão 130: % pago = recebido ÷ (recebido + falta)
  const barra = el('span', { class: 'barra-fechamento' }); const b1 = el('span', { class: 'barra-preenchida ok' }), b2 = el('span', { class: 'barra-preenchida alerta' });
  b1.style.width = Math.min(100, pct) + '%'; b2.style.width = Math.max(0, 100 - pct) + '%'; barra.append(b1, b2);
  return el('section', { class: 'cartao grupo-pag' },
    el('div', { class: 'grupo-pag-topo' }, el('h3', { class: 'cartao-titulo', text: `${titulo} (${lista.length})` }),
      el('span', { class: 'grupo-pag-nums' }, `recebido `, el('b', { text: 'R$ ' + reais(rec) }), ` · ${porSessao ? 'devendo' : 'falta'} `, el('b', { class: falta > 0.005 ? 'texto-alerta' : '', text: 'R$ ' + reais(falta) }))),
    el('span', { class: 'pct-grupo', text: `${pct}% pago` }),
    barra,
    !porSessao && falta > 0.005 && el('button', { type: 'button', class: 'secundario compacto', text: '✅ Marcar quem já pagou (de uma vez)', onclick: () => marcarPagosMes(lista, ym) }),
    // versão 117: quem falta pagar fica aberto; quem já pagou ou está em dia fica guardado num "ver" para a página não repetir nomes à toa
    ...(() => { const abertos = mostrar.filter(x => x.falta > 0.005), resolvidos = mostrar.filter(x => x.falta <= 0.005);
      const d = !resolvidos.length ? null : el('details', { class: 'resolvidos' }, el('summary', {}, el('span', { text: `✅ Pagos ou em dia (${resolvidos.length})` })), resolvidos.map(x => linhaGrupo(x, ym)));
      if (d && !abertos.length) d.open = true;   // versão 123: sem ninguém em aberto (ex.: outubro), a lista já vem aberta
      return [d, ...(abertos.length ? abertos.map(x => linhaGrupo(x, ym)) : [])]; })(),   // versão 126: pagos em cima
);
}

// ---------- Conferência dos Pix pelo extrato do banco ----------
let pixSugestoes = [];   // só na memória: o arquivo do extrato nunca é guardado
const normNome = t => (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const PALAVRAS_BANCO = new Set(['PIX', 'RECEBIDO', 'RECEBIDA', 'TRANSF', 'TRANSFERENCIA', 'TED', 'DOC', 'CREDITO', 'DE', 'DA', 'DO', 'DOS', 'DAS', 'E', 'REM', 'CPF', 'CNPJ', 'QR', 'CODE', 'ENVIADO', 'CONTA', 'BANCO', 'LTDA', 'SA', 'ME', 'IP', 'PAGAMENTO']);
function hashPix(t) { let h = 0; const s = `${t.data}|${t.valor}|${t.descricao}`; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return 'p' + (h >>> 0).toString(36); }
function lerExtrato(texto) {
  const lista = [];
  if (/<STMTTRN>/i.test(texto)) {
    for (const bloco of texto.split(/<STMTTRN>/i).slice(1)) {
      const campo = n => (bloco.match(new RegExp(`<${n}>([^<\\r\\n]*)`, 'i')) || [])[1]?.trim() || '';
      const valor = Number(campo('TRNAMT').replace(',', '.'));
      const d = campo('DTPOSTED');
      if (valor > 0 && /^\d{8}/.test(d)) lista.push({ data: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, valor, descricao: [campo('NAME'), campo('MEMO')].filter(Boolean).join(' · ') });
    }
    return lista;
  }
  const linhas = texto.split(/\r?\n/).filter(l => l.trim());
  const sep = (linhas[0] || '').split(';').length > (linhas[0] || '').split(',').length ? ';' : ',';
  const partir = l => { const r = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { r.push(cur.trim()); cur = ''; } else cur += ch; } r.push(cur.trim()); return r; };
  const cab = partir(linhas[0]).map(normNome);
  const iValor = cab.findIndex(h => /VALOR|QUANTIA|AMOUNT|CREDITO/.test(h)), iDesc = cab.findIndex(h => /DESCRI|HISTOR|LANCAMENTO|DETALH|NOME|IDENTIFICA/.test(h)), iData = cab.findIndex(h => /DATA|DATE/.test(h));
  const num = t => { t = (t || '').replace(/[R$\s]/g, ''); if (!t) return NaN; if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.'); else t = t.replace(/,/g, ''); return Number(t); };
  const dataDe = t => { const m = (t || '').match(/(\d{2})\/(\d{2})\/(\d{4})/) || (t || '').match(/(\d{4})-(\d{2})-(\d{2})/); if (!m) return ''; return m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`; };
  for (const l of linhas.slice(iValor >= 0 ? 1 : 0)) {
    const cols = partir(l);
    const data = iData >= 0 ? dataDe(cols[iData]) : dataDe(cols.find(x => dataDe(x)) || '');
    const valor = iValor >= 0 ? num(cols[iValor]) : num([...cols].reverse().find(x => /\d+[.,]\d{2}$/.test(x)) || '');
    const descricao = iDesc >= 0 ? cols[iDesc] : cols.filter(x => /[A-Za-z]{3}/.test(x)).sort((a, b) => b.length - a.length)[0] || '';
    if (data && valor > 0) lista.push({ data, valor, descricao });
  }
  return lista;
}
function acharPaciente(descricao, valor) {
  const tokens = new Set(normNome(descricao).split(' ').filter(t => t.length > 1 && !PALAVRAS_BANCO.has(t)));
  let melhor = null;
  for (const c of cadastros.filter(c => !c.excluido)) {
    for (const [nome, ehPagador] of [[c.nome, false], [c.pagador, true]]) {
      const partes = normNome(nome).split(' ').filter(t => t.length > 1 && !PALAVRAS_BANCO.has(t));
      if (!partes.length || !tokens.has(partes[0])) continue;
      const outros = partes.slice(1).filter(t => tokens.has(t)).length;
      let pontos = 2 + outros;
      if (partes.length === 1) pontos += 1;
      if (pontos < 3) continue;
      const x = contaPagamentoMes(c, hojeISO().slice(0, 7));
      if (x && Math.abs((x.falta || x.previsto) - valor) < 0.01) pontos += 2;
      if (!melhor || pontos > melhor.pontos) melhor = { c, pontos, ehPagador };
    }
  }
  return melhor;
}
async function conferirExtrato() {
  const entrada = el('input', { type: 'file', accept: '.ofx,.qfx,.csv,.txt,text/csv,application/x-ofx' });
  entrada.addEventListener('change', async () => {
    const f = entrada.files?.[0]; if (!f) return;
    const buf = await f.arrayBuffer();
    let texto = new TextDecoder('utf-8').decode(buf);
    if (texto.includes('�')) texto = new TextDecoder('windows-1252').decode(buf);
    const creditos = lerExtrato(texto);
    if (!creditos.length) return aviso('Nada encontrado', 'Não achei entradas de dinheiro nesse arquivo. Baixe o extrato no aplicativo do banco em formato OFX (ou CSV) e tente de novo.');
    const vistos = new Set((await Cofre.ler('x:pixvistos'))?.lista || []);
    pixSugestoes = [];
    for (const t of creditos) {
      const h = hashPix(t);
      if (vistos.has(h)) continue;
      const m = acharPaciente(t.descricao, t.valor);
      // já registrado? mesmo paciente, mesmo valor, mesma data
      if (m && pagamentos.some(g => g.pid === m.c.id && Math.abs(valorNum(g.valor) - t.valor) < 0.01 && g.data === t.data)) continue;
      pixSugestoes.push({ ...t, h, c: m?.c || null, ehPagador: m?.ehPagador || false });
    }
    const achados = pixSugestoes.filter(s => s.c).length;
    await aviso('Extrato lido', `${creditos.length} ${creditos.length === 1 ? 'entrada' : 'entradas'} no arquivo. ${achados} ${achados === 1 ? 'parece' : 'parecem'} de pacientes; ${pixSugestoes.length - achados} sem dono reconhecido. Confira e confirme cada uma na tela Pagamentos. O arquivo não foi guardado.`);
    render(history.state);
  });
  entrada.click();
}
async function marcarPixVisto(s) {
  const atual = (await Cofre.ler('x:pixvistos'))?.lista || [];
  await Cofre.salvar('x:pixvistos', { lista: [...atual.slice(-2000), s.h], atualizadoEm: agoraISO() });
  pixSugestoes = pixSugestoes.filter(x => x !== s);
}
async function confirmarPix(s) {
  if (!s.c) return escolherDonoPix(s);
  await registrarComQuitacao(s.c, s.valor, s.data);
  await marcarPixVisto(s); await salvarAgora();
  indicarStatus(`Pix de R$ ${reais(s.valor)} registrado para ${primeiroNome(s.c.nome)}`);
  render(history.state);
}
async function escolherDonoPix(s) {
  const sel = el('select', { 'aria-label': 'Paciente' }, el('option', { value: '', text: 'Escolha o paciente' }),
    [...cadastros].filter(c => !c.excluido && !c.arquivado).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(c => el('option', { value: c.id, text: c.nome })));
  const lembrar = el('input', { type: 'checkbox' });
  const ok = await janela(`Pix de R$ ${reais(s.valor)} · ${dataCurta(s.data).slice(0, 5)}`, [el('p', { class: 'suave pequeno', text: s.descricao }), sel,
    el('label', { class: 'marcar' }, lembrar, el('span', { text: 'Guardar este nome como "quem paga" por este paciente' }))],
    [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Registrar', valor: true, estilo: 'primario' }]);
  if (!ok || !sel.value) return;
  const c = cadastroDe(sel.value);
  if (lembrar.checked) { const nome = normNome(s.descricao).split(' ').filter(t => t.length > 1 && !PALAVRAS_BANCO.has(t)).slice(0, 4).join(' '); if (nome) { c.pagador = nome.toLowerCase().replace(/\b\w/g, l => l.toUpperCase()); c.atualizadoEm = agoraISO(); salvarCadastro(c); } }
  s.c = c; return confirmarPix(s);
}
async function naoEhPaciente(s) { await marcarPixVisto(s); render(history.state); }
function cartaoPixExtrato() {
  if (!pixSugestoes.length) return null;
  return el('section', { class: 'cartao pix-extrato' },
    el('h3', { class: 'cartao-titulo', text: `🏦 Pix do extrato para confirmar (${pixSugestoes.length})` }),
    el('p', { class: 'suave pequeno', text: 'Lido só neste aparelho; o arquivo não foi guardado. Confirme cada um com um toque.' }),
    pixSugestoes.map(s => el('div', { class: 'linha-grupo' },
      el('span', { class: 'pag-info' }, el('strong', { text: `${s.descricao || 'Sem descrição'} · R$ ${reais(s.valor)} · ${dataCurta(s.data).slice(0, 5)}` }),
        el('span', { class: 'suave pequeno', text: s.c ? `Parece ser de ${s.c.nome}${s.ehPagador ? ` (quem paga: ${s.c.pagador})` : ''}` : 'Não reconheci. Escolha o paciente ou marque "Não é de paciente".' })),
      el('div', { class: 'linha-grupo-acoes' },
        s.c ? el('button', { type: 'button', class: 'chip acao', text: 'Outro paciente', onclick: () => escolherDonoPix(s) })
          : el('button', { type: 'button', class: 'chip acao', text: 'Não é de paciente', onclick: () => naoEhPaciente(s) }),
        s.c && el('button', { type: 'button', class: 'chip acao', text: 'Não é de paciente', onclick: () => naoEhPaciente(s) }),
        el('button', { type: 'button', class: 'chip acao marcado', text: s.c ? '✓ Confirmar' : 'Escolher', onclick: () => confirmarPix(s) })))));
}

// =====================================================================
// Versão 122: importar uma lista de pagamentos (CSV: paciente; valor; data; referente a; forma).
// Lida só neste aparelho. Cada linha é ligada a um paciente (sugestão pelo nome, que pode ser trocada) e vira
// um pagamento "referente a" o mês indicado. O que já estiver registrado (mesmo paciente, dia e valor) não é repetido.
// Pagamento importado nunca vira crédito para sessões de outros meses.
// =====================================================================
function lerCsvPagamentos(texto) {
  const linhas = texto.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  const sep = (linhas[0] || '').split(';').length >= (linhas[0] || '').split(',').length ? ';' : ',';
  const meses = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
  const out = [];
  for (const l of linhas) {
    const [nome, valor, data, ref, forma] = l.split(sep).map(x => (x || '').trim().replace(/^"|"$/g, ''));
    const m = (data || '').match(/(\d{2})\/(\d{2})\/(\d{4})/) || (data || '').match(/(\d{4})-(\d{2})-(\d{2})/);
    const v = Number((valor || '').replace(/[R$\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!m || !(v > 0) || !nome) continue;
    const iso = m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`;
    let r = (ref || '').match(/^(\d{4})-(\d{2})/)?.[0];
    if (!r) { const n = normNome(ref).toLowerCase().split(' '); const mm = meses[n.find(x => meses[x])]; const aa = (ref || '').match(/\d{4}/)?.[0] || iso.slice(0, 4); if (mm) r = `${aa}-${String(mm).padStart(2, '0')}`; }
    out.push({ nome, valor: v, data: iso, ref: r || iso.slice(0, 7), forma: forma || '' });
  }
  return out;
}
function sugerirPaciente(nome) {
  const t = normNome(nome).split(' ').filter(x => x.length > 1 && !/^\d+$/.test(x));
  if (!t.length) return null;
  let melhor = null;
  for (const c of cadastros.filter(c => !c.excluido)) {
    const p = normNome(c.nome).split(' ');
    if (!p.includes(t[0]) && !p.some(x => x.startsWith(t[0].slice(0, 5)) && t[0].length >= 5)) continue;
    let pts = p[0] === t[0] ? 3 : 1;
    const perto = (a, b) => { if (a === b) return true; if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1); };
    for (const x of t.slice(1)) if (p.some(y => perto(x, y) || (x.length >= 4 && y.startsWith(x.slice(0, 4))))) pts += 2;
    if (emAtendimentoAgora(c)) pts += 1;
    if (!melhor || pts > melhor.pts) melhor = { c, pts, empate: false }; else if (pts === melhor.pts) melhor.empate = true;
  }
  return melhor && !melhor.empate ? melhor.c : null;
}
async function importarListaPagamentos() {
  const entrada = el('input', { type: 'file', accept: '.csv,.txt,text/csv' });
  entrada.addEventListener('change', async () => {
    const f = entrada.files?.[0]; if (!f) return;
    const buf = await f.arrayBuffer();
    let texto = new TextDecoder('utf-8').decode(buf); if (texto.includes('�')) texto = new TextDecoder('windows-1252').decode(buf);
    const itens = lerCsvPagamentos(texto);
    if (!itens.length) return aviso('Nada encontrado', 'O arquivo precisa ter, em cada linha: paciente; valor; data do pagamento; referente a (mês).');
    const opcoes = [...cadastros].filter(c => !c.excluido).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const linhas = itens.map(it => {
      const sug = sugerirPaciente(it.nome);
      const sel = el('select', { 'aria-label': `Paciente para ${it.nome}` }, el('option', { value: '', text: '— escolha o paciente —' }), opcoes.map(c => el('option', { value: c.id, text: c.nome })));
      sel.value = sug?.id || '';
      const marca = el('input', { type: 'checkbox', checked: true, 'aria-label': `Importar ${it.nome}` });
      const info = el('span', { class: 'suave pequeno' });
      const atual = () => {
        const dup = sel.value && pagamentos.find(g => g.pid === sel.value && g.data === it.data && Math.abs(valorNum(g.valor) - it.valor) < 0.01);
        info.textContent = !sel.value ? '⚠️ escolha o paciente' : dup ? (refDe(dup) === it.ref ? '✅ já registrado' : `já registrado · muda para referente a ${nomeMesCurto(it.ref)}`) : '';
        marca.checked = !!sel.value && !(dup && refDe(dup) === it.ref);
      };
      sel.addEventListener('change', atual); atual();
      return { it, sel, marca, el: el('div', { class: 'linha-importar' }, marca,
        el('span', { class: 'pag-info' }, el('strong', { text: `${it.nome} · R$ ${reais(it.valor)}` }),
          el('span', { class: 'suave pequeno', text: `pago em ${dataCurta(it.data)} · referente a ${nomeMesCurto(it.ref)}${it.forma ? ' · ' + it.forma : ''}` }), info), sel) };
    });
    const total = itens.reduce((t, x) => t + x.valor, 0);
    const ok = await janela(`Importar pagamentos (${itens.length})`, [
      el('p', { class: 'suave pequeno', text: `Total da lista: R$ ${reais(total)}. Confira o paciente de cada linha (o app sugere pelo nome). Linhas já registradas ficam desmarcadas. Nada é apagado.` }),
      el('div', { class: 'pilha-pequena lista-importar' }, linhas.map(l => l.el))],
      [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Importar marcados', valor: true, estilo: 'primario' }]);
    if (!ok) return;
    let n = 0, ajust = 0, soma = 0;
    for (const l of linhas) {
      if (!l.marca.checked || !l.sel.value) continue;
      const c = cadastroDe(l.sel.value), it = l.it;
      const dup = pagamentos.find(g => g.pid === c.id && g.data === it.data && Math.abs(valorNum(g.valor) - it.valor) < 0.01);
      if (dup) { dup.ref = it.ref; dup.semCredito = true; dup.atualizadoEm = agoraISO(); salvarPag(dup); ajust++; continue; }
      const pend = atendimentosDe(c.id).filter(a => emAberto(a) && a.data.slice(0, 7) === it.ref).sort((a, b) => a.data.localeCompare(b.data));
      const ids = []; let resta = it.valor;
      for (const a of pend) { const v = valorDe(a); if (v && v <= resta + 0.005) { ids.push(a.id); resta -= v; } }
      const g = await registrarPagamento(c, { valor: it.valor, data: it.data, ids, ref: it.ref, semPerguntar: true });
      g.semCredito = true; g.origem = 'lista importada'; salvarPag(g);
      n++; soma += it.valor;
    }
    await salvarAgora();
    await aviso('Pagamentos importados', `${n} ${n === 1 ? 'pagamento novo' : 'pagamentos novos'} (R$ ${reais(soma)})${ajust ? ` e ${ajust} já existentes ajustados para o mês certo` : ''}. Cada um aparece na página do paciente, com a data e o mês a que se refere.`);
    render(history.state);
  });
  entrada.click();
}

// =====================================================================
// Versão 124: apagar tudo o que é de dinheiro referente a outubro de 2026 (pedido do Rodrigo em 15/11/2026).
// Apaga: pagamentos referentes a outubro ou feitos em outubro, e dívidas/mensalidades lançadas para outubro.
// Não apaga sessões, presenças nem anotações. Pergunta uma vez; a marca "feito" vai para os outros aparelhos.
// =====================================================================
let limpandoOutubro = false;
async function limparOutubroUmaVez() {
  if (limpandoOutubro || !Cofre.aberto()) return;
  if ((await Cofre.ler('x:limpezaoutubro'))?.feito) return;
  const ehOut = d => (d || '').slice(0, 7) === '2026-10';
  const gs = pagamentos.filter(g => ehOut(refDe(g)) || ehOut(g.data));
  const divs = atendimentos.filter(a => a.divida && ehOut(a.data));
  if (!gs.length && !divs.length) { await Cofre.salvar('x:limpezaoutubro', { feito: true, n: 0, atualizadoEm: agoraISO() }); return; }
  limpandoOutubro = true;
  try {
    const soma = gs.reduce((t, g) => t + valorNum(g.valor), 0) + divs.reduce((t, a) => t + valorDe(a), 0);
    const ok = await dialogo({ titulo: 'Apagar tudo de outubro?', texto: `Como você pediu: ${gs.length} ${gs.length === 1 ? 'pagamento' : 'pagamentos'} referentes a outubro${divs.length ? ` e ${divs.length} ${divs.length === 1 ? 'dívida lançada' : 'dívidas lançadas'} em outubro` : ''} (R$ ${reais(soma)}) serão apagados de todos os lugares. Sessões e anotações não são apagadas. A partir de agora, tudo começa em novembro.`,
      botoes: [{ rotulo: 'Agora não', valor: null }, { rotulo: 'Apagar outubro', valor: true, estilo: 'perigo' }] });
    if (!ok) return;
    for (const g of gs) await excluirPagamento(g);
    for (const a of divs) await excluirAtendimento(a);
    await Cofre.salvar('x:limpezaoutubro', { feito: true, n: gs.length + divs.length, atualizadoEm: agoraISO() });
    await salvarAgora();
    indicarStatus(`Outubro apagado: ${gs.length + divs.length} lançamentos`);
    render(history.state);
  } finally { limpandoOutubro = false; }
}

// =====================================================================
// Versão 132: "Recibos e notas a emitir" — tabela com Pendentes / Emitidos / Todos e busca
// =====================================================================
function telaEmitir(filtro = 'pendentes') {
  const busca = el('input', { type: 'search', placeholder: 'Buscar paciente', 'aria-label': 'Buscar paciente' });
  const corpo = el('div', { class: 'tabela-emitir' });
  const limite = somarMeses(hojeISO().slice(0, 7), -3) + '-01';
  const todosItens = [];
  for (const c of cadastros) if (pedeRecibo(c) && !c.excluido) for (const g of pagamentosDe(c.id)) if (g.data >= limite) todosItens.push({ c, g, pend: comprovantePendente(c, g) });
  todosItens.sort((a, b) => b.pend - a.pend || a.g.data.localeCompare(b.g.data));
  const desenhar = () => {
    const q = semAcento(busca.value.trim());
    const itens = todosItens.filter(x => (filtro === 'todos' || (filtro === 'pendentes') === x.pend) && (!q || semAcento(x.c.nome).includes(q)));
    corpo.replaceChildren(
      el('div', { class: 'linha-emitir cabeca' }, ...['Paciente', 'Data', 'Valor', 'Documento', 'Situação', 'Ação'].map(t => el('span', { text: t }))),
      ...itens.map(x => el('div', { class: 'linha-emitir' },
        el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => ir({ tela: 'adm', id: x.c.id, aba: 'documentos' }) }, avatar(x.c), el('strong', { text: x.c.nome })),
        el('span', { text: ddmm(x.g.data) }), el('span', { text: 'R$ ' + reais(valorNum(x.g.valor)) }), el('span', { text: x.c.nf ? 'Nota fiscal' : 'Recibo' }),
        el('span', { class: 'selo-status ' + (x.pend ? 'aguarda' : 'ok'), text: x.pend ? 'Pendente' : 'Emitido' }),
        x.pend ? el('span', { class: 'acoes-emitir' }, el('button', { type: 'button', class: 'primario compacto', text: 'Emitir', onclick: () => emitirPendencia(x.c, x.g) }),
            el('button', { type: 'button', class: 'link pequeno', text: 'Já foi feito', onclick: () => marcarComprovanteFeito(x.c, x.g) }))
          : el('button', { type: 'button', class: 'secundario compacto', text: 'Ver', onclick: () => ir({ tela: 'adm', id: x.c.id, aba: 'documentos' }) }))),
      ...(itens.length ? [] : [el('p', { class: 'suave centro', text: filtro === 'pendentes' ? 'Nenhum recibo ou nota pendente. 🎉' : 'Nada encontrado.' })]));
  };
  busca.addEventListener('input', desenhar);
  const nPend = todosItens.filter(x => x.pend).length;
  mostrar(topoVerde('Recibos e notas a emitir', `Documentos pendentes (${nPend})`),
    el('div', { class: 'conteudo pilha' },
      el('div', { class: 'filtros-emitir' },
        segmentoEscolha({ pendentes: `Pendentes (${nPend})`, emitidos: 'Emitidos', todos: 'Todos' }, filtro, k => ir({ tela: 'emitir', filtro: k }, false)),
        el('label', { class: 'campo-busca' }, icone('busca'), busca)),
      el('section', { class: 'cartao' }, corpo),
      // versão 135: a lista de quem pede recibo ou nota continua aqui, sempre visível
      (() => { const pedem = cadastros.filter(c => pedeRecibo(c) && !c.excluido && !c.arquivado).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
        return el('section', { class: 'cartao' },
          el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('arquivo')), el('span', { text: `Pacientes que pedem recibo ou nota (${pedem.length})` })),
          pedem.length ? pedem.map(c => { const ult = pagamentosDe(c.id).slice(-1)[0];
            return el('div', { class: 'linha-grupo' },
              el('button', { type: 'button', class: 'pag-linha linha-botao', onclick: () => ir({ tela: 'adm', id: c.id, aba: 'documentos' }) }, avatar(c),
                el('span', { class: 'pag-info' }, el('strong', { text: c.nome }), el('span', { class: 'suave pequeno', text: (c.nf ? 'Nota fiscal' : 'Recibo') + (ult ? ` · último pagamento ${dataCurta(ult.data).slice(0, 5)}, R$ ${reais(valorNum(ult.valor))}` : ' · sem pagamento registrado') }))),
              el('div', { class: 'linha-grupo-acoes' },
                el('button', { type: 'button', class: 'chip acao', text: (c.nf ? 'Nota fiscal' : 'Recibo') + ' ✏️', onclick: () => escolherTipoRecibo(c) }),
                el('button', { type: 'button', class: 'chip acao marcado', text: 'Emitir', onclick: () => escolherRecibo(c, { soPagas: true }) }))); })
            : el('p', { class: 'suave', text: 'Ninguém marcado ainda.' }),
          el('button', { type: 'button', class: 'secundario com-icone centralizado', onclick: escolherPacientesRecibo }, icone('mais'), el('span', { text: 'Marcar ou desmarcar pacientes' }))); })()));
  desenhar();
}

// =====================================================================
// Versão 133: uma situação só por paciente, usada na lista de pacientes, na página do paciente e em Pagamentos.
// Vem da mesma conta da tela Pagamentos (mês atual) + o que ficou em aberto de meses anteriores.
// =====================================================================
function situacaoPaciente(c) {
  if (!c) return null;
  const ym = hojeISO().slice(0, 7);
  if (c.semCobrancaDesde && c.semCobrancaDesde <= hojeISO()) return { texto: '🚫 Sem cobrança', cls: 'neutro' };
  const x = contaPagamentoMes(c, ym);
  const antes = atendimentosDe(c.id).filter(a => emAberto(a) && a.data.slice(0, 7) < ym).reduce((t, a) => t + valorDe(a), 0);
  const falta = x ? x.falta : 0;
  if (antes > 0.005 || (x && ['atrasado', 'devendo'].includes(x.status))) return { texto: `⚠️ Deve R$ ${reais(falta + antes)}`, cls: 'deve' };
  if (falta > 0.005) {
    const ate = x.grupo === 'fim' ? `${String(Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_FIM)).padStart(2, '0')}/${somarMeses(ym, 1).slice(5, 7)}`
      : `${String(Math.min(28, Number(c.diaPagamento) || DIA_LIMITE_ADIANTADO)).padStart(2, '0')}/${ym.slice(5, 7)}`;
    return { texto: `⏳ A receber R$ ${reais(falta)} · até ${ate}`, cls: 'areceber' };
  }
  if (x && x.pago > 0.005) return { texto: `✓ Pago ${nomeMes(ym).split(' ')[0].toLowerCase()}`, cls: 'ok' };
  return { texto: '✓ Em dia', cls: 'ok' };
}


// =====================================================================
// Versão 144: Anotações (bloco de notas com lista de afazeres) e Avisos.
// Na tela inicial ficam só dois retângulos lado a lado: "Anotações" e "Avisos".
// Ficam vermelhos quando há algo a lembrar (anotação no dia do aviso) ou aviso novo.
// As anotações vão para os dois aparelhos (Rodrigo e administrativo) pela sincronização. Nada clínico.
// O lembrete chega como notificação do app (aberto ou minimizado) e, se a Agenda do Google estiver
// conectada no tablet, como evento "Lembrete" sem o texto — assim avisa mesmo com o app fechado.
// =====================================================================
const OPCOES_AVISO = [
  { k: 'dia', rot: 'No próprio dia', f: d => d },
  { k: '1d', rot: '1 dia antes', f: d => somarDias(d, -1) },
  { k: '2d', rot: '2 dias antes', f: d => somarDias(d, -2) },
  { k: '3d', rot: '3 dias antes', f: d => somarDias(d, -3) },
  { k: 'semana', rot: 'No início da semana (segunda)', f: d => segundaDaSemana(d) },
  { k: '7d', rot: '1 semana antes', f: d => somarDias(d, -7) },
];
const REPETIR_NOTA = { nao: 'Só uma vez', semanal: 'Toda semana', quinzenal: 'A cada 15 dias', mensal: 'Todo mês' };
function proximaDataNota(d, r) {
  if (r === 'semanal') return somarDias(d, 7);
  if (r === 'quinzenal') return somarDias(d, 14);
  if (r === 'mensal') { const [y, m, dd] = d.split('-').map(Number); const ult = new Date(y, m + 1, 0).getDate(); return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-${String(Math.min(dd, ult)).padStart(2, '0')}`; }
  return null;
}
const avisosDaNota = x => [...new Set([...(x.data ? OPCOES_AVISO.filter(o => (x.opcoesAviso || []).includes(o.k)).map(o => o.f(x.data)) : []), ...(x.avisoExtra ? [x.avisoExtra] : [])])].sort();
const salvarNota = n => { n.atualizadoEm = agoraISO(); agendarSalvar(chaveLem(n), n); };
const notaAvisando = n => !n.feito && ((n.avisos || []).some(d => d <= hojeISO()) || (!!n.data && n.data <= hojeISO() && !(n.avisos || []).length));
const notasALembrar = () => notas.filter(notaAvisando);
const avisosAgendaQtd = () => { try { return feriadosProximos().length + seriesTerminando().length + combinarPendentes().length; } catch { return 0; } };
function caixasNotasAvisos() {
  const nLem = notasALembrar().length, abertas = notas.filter(n => !n.feito).length;
  const nRec = lembretesAdmPendentes().length, nAg = avisosAgendaQtd(), nAv = nRec + nAg;
  const caixa = (ic, titulo, sub, alerta, qtd, destino) => el('button', { type: 'button', class: 'caixa-na' + (alerta ? ' alerta' : ''), onclick: () => ir(destino) },
    el('span', { class: 'caixa-na-topo' }, el('span', { class: 'ic-bolha' }, icone(ic)), qtd ? el('span', { class: 'caixa-na-qtd', text: String(qtd) }) : null),
    el('strong', { text: titulo }), el('span', { class: 'caixa-na-sub', text: sub }));
  return el('div', { class: 'caixas-na' },
    caixa('nota', 'Anotações', nLem ? `${nLem} para lembrar hoje` : abertas ? `${abertas} ${abertas === 1 ? 'pendente' : 'pendentes'}` : 'Nada pendente', nLem > 0, nLem || 0, { tela: 'notas' }),
    caixa('sino', 'Avisos', nAv ? [nRec && `${nRec} ${nRec === 1 ? 'recado não lido' : 'recados não lidos'}`, nAg && `${nAg} da agenda`].filter(Boolean).join(' · ') : 'Nenhum aviso novo', nAv > 0, nAv || 0, { tela: 'avisos' }));
}
function telaAvisos() {
  const rec = cartaoLembretesAdm(false), ag = cartaoAvisosAgenda();
  mostrar(topoVerde('Avisos', modo === 'adm' ? 'Recados com o Rodrigo e avisos da agenda' : 'Recados com o administrativo e avisos da agenda'),
    el('div', { class: 'conteudo pilha' }, rec,
      ag ? el('section', { class: 'cartao' }, el('h3', { class: 'cartao-titulo' }, el('span', { class: 'ic-bolha' }, icone('calendario')), el('span', { text: 'Avisos da agenda' })), ag)
        : el('p', { class: 'suave', text: 'Nenhum aviso da agenda (feriados, séries terminando).' })));
}
function textoQuandoNota(n) {
  const p = [];
  if (n.data) p.push(`📅 ${dataComDia(n.data)}`);
  if (n.repetir && n.repetir !== 'nao') p.push(`🔁 ${REPETIR_NOTA[n.repetir]}`);
  const prox = (n.avisos || []).filter(d => d >= hojeISO()).sort()[0];
  if (!n.feito && notaAvisando(n)) p.push('🔔 lembrar hoje');
  else if (prox) p.push(`🔔 aviso ${dataComDia(prox)}`);
  return p.join(' · ');
}
function telaNotas(filtro = 'abertas') {
  const autor = n => n.autor === 'adm' ? 'assistente' : 'Rodrigo';
  const ordenar = l => l.slice().sort((a, b) => (notaAvisando(b) - notaAvisando(a)) || (a.data || '9999').localeCompare(b.data || '9999') || (b.criadoEm || '').localeCompare(a.criadoEm || ''));
  const lista = ordenar(notas.filter(n => filtro === 'feitas' ? n.feito : !n.feito));
  const linha = n => {
    const cx = el('input', { type: 'checkbox', 'aria-label': 'Marcar como feito' }); cx.checked = !!n.feito;
    cx.addEventListener('change', async () => {
      // versão 146: anotação que se repete — ao marcar feita, passa para a próxima data e continua na lista
      if (cx.checked && n.repetir && n.repetir !== 'nao' && n.data) {
        let prox = proximaDataNota(n.data, n.repetir);
        while (prox < hojeISO()) prox = proximaDataNota(prox, n.repetir);
        n.ultimaFeitaEm = agoraISO(); n.data = prox; n.avisoExtra = null; n.avisos = avisosDaNota(n); n.avisados = [];
        salvarNota(n); await salvarAgora(); indicarStatus(`Feito. Próxima: ${dataComDia(prox)}`); try { atualizarAgendaGoogle({ silencioso: true }); } catch { } return render(history.state);
      }
      n.feito = cx.checked; n.feitoEm = cx.checked ? agoraISO() : null; salvarNota(n); await salvarAgora(); render(history.state); });
    return el('div', { class: 'nota-linha' + (notaAvisando(n) ? ' alerta' : '') + (n.feito ? ' feita' : '') }, cx,
      el('button', { type: 'button', class: 'nota-corpo', onclick: () => editarNota(n) },
        el('strong', { text: n.texto }), n.obs && el('span', { class: 'nota-obs', text: n.obs }),
        el('small', { class: 'suave', text: [textoQuandoNota(n), `por ${autor(n)}`].filter(Boolean).join(' · ') })),
      botaoIcone('Apagar', 'lixeira', () => apagarNota(n)));
  };
  mostrar(topoVerde('Anotações', 'Afazeres e lembretes · o Rodrigo e o administrativo veem'),
    el('div', { class: 'conteudo pilha' },
      segmentoEscolha({ abertas: `A fazer (${notas.filter(n => !n.feito).length})`, feitas: `Feitas (${notas.filter(n => n.feito).length})` }, filtro, k => ir({ tela: 'notas', filtro: k }, false)),
      el('button', { type: 'button', class: 'primario com-icone centralizado largo', onclick: () => editarNota(null) }, icone('mais'), el('span', { text: 'Nova anotação' })),
      el('section', { class: 'cartao' }, ...(lista.length ? lista.map(linha) : [el('p', { class: 'suave', text: filtro === 'feitas' ? 'Nada feito ainda.' : 'Nenhuma anotação. Toque em "Nova anotação".' })])),
      el('p', { class: 'suave pequeno', text: 'Não escreva nada clínico: o administrativo também vê. O aviso aparece no aparelho quando o app está aberto ou minimizado' + (modo === 'dono' ? ' e, com a Agenda do Google conectada, chega como lembrete no celular mesmo com o app fechado (sem o texto da anotação).' : '.') })));
}
async function editarNota(n) {
  const nova = !n;
  const texto = el('input', { type: 'text', value: n?.texto || '', placeholder: 'Ex.: Fulano avisou que não vem dia 20' });
  const obs = el('textarea', { rows: '3', placeholder: 'Observações (opcional)' }); obs.value = n?.obs || '';
  const comData = el('input', { type: 'checkbox' }); comData.checked = !!n?.data;
  const data = el('input', { type: 'date', value: n?.data || '' });
  const hora = el('input', { type: 'time', value: n?.horaAviso || '08:00' });
  const marcas = OPCOES_AVISO.map(o => { const c = el('input', { type: 'checkbox' }); c.checked = (n?.opcoesAviso || (nova ? ['1d'] : [])).includes(o.k); return { o, c }; });
  const outro = el('input', { type: 'date', value: n?.avisoExtra || '' });
  const repetir = el('select', { 'aria-label': 'Repetir' }, ...Object.entries(REPETIR_NOTA).map(([k, t]) => el('option', { value: k, text: t })));
  repetir.value = n?.repetir || 'nao';
  const blocoData = el('div', { class: 'pilha-pequena' },
    el('label', { class: 'campo' }, el('span', { text: 'Data' }), data),
    el('label', { class: 'campo' }, el('span', { text: 'Repetir' }), repetir),
    el('p', { class: 'suave pequeno', text: 'Ao marcar como feita, uma anotação que se repete passa sozinha para a próxima data.' }),
    el('p', { class: 'suave pequeno', text: 'Me avisar:' }),
    ...marcas.map(({ o, c }) => el('label', { class: 'marcar' }, c, el('span', { text: o.rot }))));
  const atualizar = () => { blocoData.hidden = !comData.checked; if (comData.checked && !data.value) data.value = hojeISO(); };
  comData.addEventListener('change', atualizar); atualizar();
  const r = await janela(nova ? 'Nova anotação' : 'Editar anotação', [
    el('label', { class: 'campo' }, el('span', { text: 'O que é' }), texto),
    el('label', { class: 'campo' }, el('span', { text: 'Observações' }), obs),
    el('label', { class: 'marcar' }, comData, el('span', { text: 'Tem data' })),
    blocoData,
    el('label', { class: 'campo' }, el('span', { text: 'Avisar também em outro dia (opcional)' }), outro),
    el('label', { class: 'campo' }, el('span', { text: 'Hora do aviso' }), hora),
    el('p', { class: 'faixa', text: 'O administrativo também vê. Não escreva nada clínico.' })
  ], [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Salvar', valor: true, estilo: 'primario' }]);
  if (!r || !texto.value.trim()) return;
  const agora = agoraISO();
  const x = n || { id: crypto.randomUUID(), tipoRegistro: 'nota', criadoEm: agora, autor: modo === 'dono' || papelAparelho === 'celular' ? 'dono' : 'adm', feito: false };
  x.texto = texto.value.trim(); x.obs = obs.value.trim();
  x.data = comData.checked && data.value ? data.value : null;
  x.repetir = x.data ? repetir.value : 'nao';
  x.opcoesAviso = x.data ? marcas.filter(m => m.c.checked).map(m => m.o.k) : [];
  x.avisoExtra = outro.value || null;
  x.horaAviso = hora.value || '08:00';
  x.avisos = avisosDaNota(x);
  x.avisados = (x.avisados || []).filter(d => x.avisos.includes(d));
  if (nova) notas.push(x);
  salvarNota(x); await salvarAgora();
  indicarStatus(nova ? 'Anotação salva.' : 'Anotação alterada.');
  try { if (typeof sincronizarSozinho === 'function') sincronizarSozinho(); } catch { }
  try { if (modo === 'dono') atualizarAgendaGoogle({ silencioso: false }); } catch { }
  render(history.state);
}
async function apagarNota(n) {
  const ok = await dialogo({ titulo: 'Apagar anotação?', texto: n.texto, botoes: [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Apagar', valor: true, estilo: 'perigo' }] });
  if (!ok) return;
  n.excluido = true; salvarNota(n); lapides.set(chaveLem(n), n);
  notas = notas.filter(x => x !== n);
  await salvarAgora(); render(history.state);
}
// notificação do aparelho no dia do aviso (a partir da hora escolhida), uma vez por aviso e por aparelho
function verificarAvisosNotas() {
  if (!Cofre.aberto?.()) return;
  let vistos = {};
  try { vistos = JSON.parse(localStorage.getItem('consultorio-notas-avisadas') || '{}'); } catch { }
  const agora = new Date(), hhmm = agora.toTimeString().slice(0, 5), hoje = hojeISO();
  let qtd = 0;
  for (const n of notas) {
    if (n.feito) continue;
    const d = (n.avisos || []).find(d => d < hoje || (d === hoje && hhmm >= (n.horaAviso || '08:00')));
    if (!d || vistos[n.id + d]) continue;
    vistos[n.id + d] = 1; qtd++;
  }
  if (!qtd) return;
  try { localStorage.setItem('consultorio-notas-avisadas', JSON.stringify(vistos)); } catch { }
  mostrarNotificacao('Consultório', qtd === 1 ? '1 lembrete nas Anotações' : `${qtd} lembretes nas Anotações`);
  indicarStatus(qtd === 1 ? '🔔 1 lembrete nas Anotações' : `🔔 ${qtd} lembretes nas Anotações`);
}
setInterval(() => { try { verificarAvisosNotas(); } catch { } }, 5 * 60000);


// =====================================================================
// Versão 148: Histórico de presença — mês a mês, de todos os pacientes ou de um só,
// com resumo (veio, faltou, desmarcou, sem marcação) e toque para corrigir.
// =====================================================================
function linhasPresenca(ym, pid) {
  const ini = ym + '-01', fim0 = fimDoMes(ym), fim = fim0 < hojeISO() ? fim0 : hojeISO();
  if (ini > fim) return [];
  const lista = [], vistos = new Set();
  const cads = pid ? [cadastroDe(pid)].filter(Boolean) : cadastros.filter(c => !c.excluido);
  for (const c of cads) {
    for (const o of ocorrenciasNoPeriodo(c, ini, fim)) {
      if (o.feriado) continue;
      const at = atDaOcorrencia(c, o.data, o.hora);
      const pres = at?.presenca || (o.cancelada ? 'saiu' : '');
      if (o.cancelada && !at?.presenca && (c.avulsos || []).some(a => a.remarcadaDe === o.data)) continue;   // remarcada: conta no dia novo
      if (at) vistos.add(at.id);
      lista.push({ c, o, data: o.data, hora: o.hora, pres });
    }
    for (const a of atendimentosDe(c.id)) {   // sessões registradas fora da agenda
      if (vistos.has(a.id) || a.divida || a.data < ini || a.data > fim || !a.presenca) continue;
      lista.push({ c, o: null, data: a.data, hora: a.hora || '', pres: a.presenca });
    }
  }
  return lista.sort((a, b) => b.data.localeCompare(a.data) || (a.hora || '').localeCompare(b.hora || ''));
}
function telaPresencas(st) {
  const ym = st.ym || hojeISO().slice(0, 7), pid = st.pid || '', filtro = st.filtro || 'todos';
  const todas = linhasPresenca(ym, pid);
  const grupo = l => l.pres === 'realizada' ? 'veio' : ['falta', 'tardia'].includes(l.pres) ? 'faltou' : ['cancelada', 'remarcada', 'saiu'].includes(l.pres) ? 'desmarcou' : 'sem';
  const n = { veio: 0, faltou: 0, desmarcou: 0, sem: 0 };
  todas.forEach(l => n[grupo(l)]++);
  const base = n.veio + n.faltou;
  const lista = filtro === 'todos' ? todas : todas.filter(l => grupo(l) === filtro);
  const ir2 = mud => ir({ tela: 'presencas', ym, pid, filtro, ...mud }, false);
  const nomes = cadastros.filter(c => !c.excluido).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const sel = el('select', { 'aria-label': 'Paciente' }, el('option', { value: '', text: 'Todos os pacientes' }), ...nomes.map(c => el('option', { value: c.id, text: c.nome })));
  sel.value = pid; sel.addEventListener('change', () => ir2({ pid: sel.value }));
  const mesNome = new Date(ym + '-15T12:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const caixa = (k, rot, cls) => el('button', { type: 'button', class: 'hp-caixa ' + cls + (filtro === k ? ' ativo' : ''), onclick: () => ir2({ filtro: filtro === k ? 'todos' : k }) },
    el('strong', { text: String(n[k]) }), el('small', { text: rot }));
  const porDia = new Map();
  for (const l of lista) { if (!porDia.has(l.data)) porDia.set(l.data, []); porDia.get(l.data).push(l); }
  const ROT = { ...CHIP_PRESENCA, saiu: '↩️ Saiu do dia' };
  const blocos = [...porDia].map(([d, ls]) => el('section', { class: 'cartao hp-dia' },
    el('h3', { class: 'hp-data', text: `${DIAS[diaDaSemana(d)]}, ${dataCurta(d)}` }),
    ...ls.map(l => el('button', { type: 'button', class: 'hp-linha g-' + grupo(l), onclick: () => l.o && !l.o.cancelada ? acoesListaPaciente(l.o) : ir({ tela: 'adm', id: l.c.id, aba: 'atendimentos' }) },
      el('span', { class: 'ag-hora', text: l.hora ? horaCurta(l.hora) : '—' }),
      el('span', { class: 'hp-nome', text: pid ? (l.o?.avulsa ? 'Sessão avulsa' : 'Sessão') : l.c.nome }),
      el('span', { class: 'ag-pres-chip pres-' + (l.pres || 'sem'), text: ROT[l.pres] || '⚪ Sem marcação' })))));
  mostrar(topoVerde('Histórico de presença', pid ? cadastroDe(pid)?.nome || '' : 'Todos os pacientes'),
    el('div', { class: 'conteudo pilha' },
      el('div', { class: 'hp-mes' },
        botaoIcone('Mês anterior', 'voltar', () => ir2({ ym: somarMeses(ym, -1) })),
        el('strong', { text: mesNome.charAt(0).toUpperCase() + mesNome.slice(1) }),
        botaoIcone('Próximo mês', 'seguinte', () => ir2({ ym: somarMeses(ym, 1) }))),
      el('label', { class: 'campo' }, el('span', { text: 'Paciente' }), sel),
      el('div', { class: 'hp-resumo' },
        caixa('veio', 'veio', 'c-veio'), caixa('faltou', 'faltou', 'c-faltou'), caixa('desmarcou', 'desmarcou', 'c-desm'), caixa('sem', 'sem marcação', 'c-sem')),
      base ? el('p', { class: 'suave pequeno', text: `Presença: ${Math.round(100 * n.veio / base)}% (veio ÷ veio + faltou). Toque num número para ver só aquele tipo.` }) : null,
      ...(blocos.length ? blocos : [el('p', { class: 'suave', text: 'Nenhuma sessão neste mês.' })]),
      el('p', { class: 'suave pequeno', text: 'Toque numa sessão para marcar ou corrigir a presença. Feriados não entram; sessão remarcada aparece no dia novo.' })));
}

// =====================================================================
// Versão 148: atualizar os pacientes pelo Google Forms quando quiser, vendo antes o que muda.
// (A importação automática só preenchia campos vazios de quem já existia antes do formulário.)
// =====================================================================
const ROTULO_FORMS = { nome: 'Nome', cpf: 'CPF', nascimento: 'Nascimento', email: 'E-mail', telefone: 'Telefone', telefone2: 'Telefone 2', pix: 'Pix' };
function acharPeloForms(r) {
  let c = cadastros.find(x => !x.excluido && ((soDigitos(r.cpf).length === 11 && soDigitos(x.cpf) === soDigitos(r.cpf)) || norm(x.nome) === norm(r.nome))) || cadastroDe(codigoForms(r));
  if (!c) { const v = cadastros.filter(x => !x.excluido && sugerirCadastro(x.nome, [{ id: 'f', nome: r.nome, apelidos: r.apelidos }]) === 'f'); if (v.length === 1) c = v[0]; }
  return c || null;
}
async function atualizarPeloForms() {
  const id = idDoLink(driveCfg().fontes?.pacientes);
  if (!id) return aviso('Formulário não ligado', 'Em Configurações → Google Drive, cole o link da planilha de respostas do Google Forms (Informações dos pacientes).');
  let token;
  try {
    if (!tokenSyncValido()) await renovarTokenPermanente();
    token = tokenSyncValido() ? tokenGoogle.valor : await pedirTokenGoogle();
  } catch { return aviso('Sem conexão com o Google', 'Verifique a internet e tente de novo.'); }
  indicarStatus('Lendo o formulário…');
  let recs;
  try { recs = await lerFonte('pacientes', await baixarDoDrive(id, token)); }
  catch (e) { indicarStatus(''); return aviso('Não foi possível ler o formulário', e.message === 'sem-permissao' ? 'A conta Google não tem acesso à planilha.' : 'Confira o link da planilha em Configurações → Google Drive.'); }
  indicarStatus('');
  const mudancas = [], novos = [], iguais = [];
  for (const r of recs) {
    if (!r.nome) continue;
    const c = acharPeloForms(r);
    if (!c) { novos.push(r); continue; }
    const dif = [];
    if (c.provisorio && r.nome && r.nome !== c.nome) dif.push(['nome', c.nome, r.nome]);
    for (const k of CAMPOS_FORMS) if (r[k] && String(r[k]).trim() !== String(c[k] || '').trim()) dif.push([k, c[k] || '', r[k]]);
    if (dif.length) mudancas.push({ c, r, dif }); else iguais.push(c);
  }
  if (!mudancas.length && !novos.length) return aviso('Tudo atualizado', `Os ${iguais.length} pacientes do formulário já estão com os mesmos dados no aplicativo.`);
  const marcas = new Map();
  const linhaMud = m => {
    const cx = el('input', { type: 'checkbox' }); cx.checked = true; marcas.set(m, cx);
    return el('label', { class: 'fm-linha' }, cx, el('span', {}, el('strong', { text: m.c.nome }),
      ...m.dif.map(([k, a, b]) => el('small', { class: 'fm-dif', text: `${ROTULO_FORMS[k]}: ${a || '(vazio)'} → ${b}` }))));
  };
  const linhaNovo = r => { const cx = el('input', { type: 'checkbox' }); cx.checked = true; marcas.set(r, cx);
    return el('label', { class: 'fm-linha' }, cx, el('span', {}, el('strong', { text: r.nome }), el('small', { class: 'suave', text: 'Novo — ainda não está no aplicativo' }))); };
  const ok = await janela('Atualizar pelo formulário', [
    el('p', { class: 'suave pequeno', text: `${recs.length} respostas no formulário · ${iguais.length} já iguais. Desmarque o que não deve mudar.` }),
    mudancas.length ? el('h4', { text: `Dados diferentes (${mudancas.length})` }) : null, ...mudancas.map(linhaMud),
    novos.length ? el('h4', { text: `Pacientes novos (${novos.length})` }) : null, ...novos.map(linhaNovo)
  ], [{ rotulo: 'Cancelar', valor: null }, { rotulo: 'Atualizar', valor: true, estilo: 'primario' }]);
  if (!ok) return;
  const agora = agoraISO(); let nA = 0, nN = 0;
  for (const m of mudancas) {
    if (!marcas.get(m)?.checked) continue;
    for (const [k, , b] of m.dif) { if (k === 'nome') { if (!m.c.nomeLista) m.c.nomeLista = m.c.nome; m.c.provisorio = false; } m.c[k] = b; }
    m.c.formsAssinatura = JSON.stringify([m.r.nome, ...CAMPOS_FORMS.map(k => m.r[k] || ''), m.r.valor || '', m.r.modo || '']);
    m.c.atualizadoEm = agora; salvarCadastro(m.c); nA++;
  }
  for (const r of novos) {
    if (!marcas.get(r)?.checked) continue;
    const c = novoCadastro({ id: codigoForms(r), nome: r.nome, criadoEm: agora, atualizadoEm: agora });
    for (const k of CAMPOS_FORMS) if (r[k]) c[k] = r[k];
    if (r.valor) c.valor = r.valor; if (r.valorMensal) c.valorMensal = r.valorMensal; if (r.modo) c.modoPagamento = r.modo;
    c.formsAssinatura = JSON.stringify([r.nome, ...CAMPOS_FORMS.map(k => r[k] || ''), r.valor || '', r.modo || '']); c.origem = 'formulário';
    cadastros.push(c); salvarCadastro(c); nN++;
    for (const ap of r.apelidos || []) apelidos()[norm(ap)] ||= c.id;
  }
  salvarPerfil(); await salvarAgora();
  if (modo === 'dono') { await sincronizarCadastros(); await salvarAgora(); }
  await aviso('Pacientes atualizados', [nA && `${nA} ${nA === 1 ? 'paciente atualizado' : 'pacientes atualizados'}`, nN && `${nN} ${nN === 1 ? 'paciente novo' : 'pacientes novos'}`].filter(Boolean).join(' · ') || 'Nada mudou.');
  render(history.state);
}
