import { Fragment, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../services/api';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import { formatCurrency, formatDate } from '../utils/format';
import { useAuth } from '../context/AuthContext';
import * as XLSX from 'xlsx';

const EMPTY = { tipo: 'pagar', descricao: '', valor: '', vencimento: '', categoria: '', observacoes: '', recorrente: false, parcelas: 1, intervalo_dias: 30, recorrencia_tipo: 'dias' };
const STATUS_BADGE = { pendente: 'badge-yellow', pago: 'badge-green', cancelado: 'badge-gray', vencido: 'badge-red' };

export default function Financeiro() {
  const { usuario } = useAuth();
  const podeGerenciar = ['admin', 'gerente'].includes(usuario?.perfil);
  const [searchParams, setSearchParams] = useSearchParams();
  const [contas, setContas] = useState([]);
  const [resumo, setResumo] = useState(null);
  const [tipo, setTipo] = useState(searchParams.get('tipo') || '');
  const [status, setStatus] = useState(searchParams.get('status') || '');
  const [dataInicio, setDataInicio] = useState(searchParams.get('data_inicio') || '');
  const [dataFim, setDataFim] = useState(searchParams.get('data_fim') || '');
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [contaPagamento, setContaPagamento] = useState(null);
  const [busca, setBusca] = useState('');
  const [vencimento, setVencimento] = useState('');
  const [ordem, setOrdem] = useState('');
  const [pagina, setPagina] = useState(1);
  const [editando, setEditando] = useState(null);
  const [reagendar, setReagendar] = useState(null);
  const [fluxo, setFluxo] = useState([]);
  const [relatorio, setRelatorio] = useState({ previsto: [], realizado: [] });
  const [erroCarregamento, setErroCarregamento] = useState('');
  const [historicoAberto, setHistoricoAberto] = useState(null);
  const porPagina = 12;

  async function load() {
    const params = new URLSearchParams();
    if (tipo) params.append('tipo', tipo);
    if (status) params.append('status', status);
    if (dataInicio) params.append('data_inicio', dataInicio);
    if (dataFim) params.append('data_fim', dataFim);
    if (busca) params.append('busca', busca);
    if (vencimento) params.append('vencimento', vencimento);
    if (ordem) params.append('ordem', ordem);
    const query = params.toString();
    try {
      const [contasResult, resumoResult, fluxoResult, relatorioResult] = await Promise.all([
        api.get(`/financeiro${query ? `?${query}` : ''}`),
        api.get('/financeiro/resumo'),
        api.get(`/financeiro/fluxo${dataInicio || dataFim ? `?${new URLSearchParams({ ...(dataInicio ? { data_inicio: dataInicio } : {}), ...(dataFim ? { data_fim: dataFim } : {}) })}` : ''}`),
        api.get(`/financeiro/relatorio${dataInicio || dataFim ? `?${new URLSearchParams({ ...(dataInicio ? { data_inicio: dataInicio } : {}), ...(dataFim ? { data_fim: dataFim } : {}) })}` : ''}`),
      ]);
      setContas(contasResult.data);
      setResumo(resumoResult.data);
      setFluxo(fluxoResult.data);
      setRelatorio(relatorioResult.data);
      setErroCarregamento('');
    } catch (err) {
      const message = err.response?.data?.error || 'Não foi possível carregar os dados financeiros';
      setErroCarregamento(message);
      toast.error(message);
    }
  }

  useEffect(() => { load(); }, [tipo, status, dataInicio, dataFim, busca, vencimento, ordem]);
  useEffect(() => { setPagina(1); }, [tipo, status, dataInicio, dataFim, busca, vencimento, ordem]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (tipo) params.set('tipo', tipo);
    if (status) params.set('status', status);
    if (dataInicio) params.set('data_inicio', dataInicio);
    if (dataFim) params.set('data_fim', dataFim);
    setSearchParams(params, { replace: true });
  }, [tipo, status, dataInicio, dataFim, setSearchParams]);

  const resumoLista = useMemo(() => {
    return contas.reduce((acc, conta) => {
      acc.total += 1;
      if (conta.status === 'pendente') acc.pendentes += 1;
      if (conta.status === 'vencido') acc.vencidas += 1;
      if (conta.status === 'cancelado') acc.canceladas += 1;
      return acc;
    }, { total: 0, pendentes: 0, vencidas: 0, canceladas: 0 });
  }, [contas]);

  const totalPaginas = Math.max(1, Math.ceil(contas.length / porPagina));
  const contasPaginadas = contas.slice((pagina - 1) * porPagina, pagina * porPagina);
  const linhasRelatorio = useMemo(() => {
    const mapa = new Map();
    for (const [campo, registros] of [['previsto', relatorio.previsto], ['realizado', relatorio.realizado]]) {
      for (const registro of registros) {
        const chave = `${registro.mes}-${registro.tipo}`;
        const linha = mapa.get(chave) || { mes: registro.mes, tipo: registro.tipo, previsto: 0, realizado: 0 };
        linha[campo] = Number(registro.valor || 0);
        mapa.set(chave, linha);
      }
    }
    return [...mapa.values()].sort((a, b) => a.mes.localeCompare(b.mes) || a.tipo.localeCompare(b.tipo));
  }, [relatorio]);

  async function handleSalvar(e) {
    e.preventDefault();
    setLoading(true);
    try {
      await api.post('/financeiro', form);
      toast.success('Conta registrada!');
      setModal(false);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao salvar');
    } finally {
      setLoading(false);
    }
  }

  function pagar(conta) {
    setContaPagamento({
      ...conta,
      valorPagamento: Number(conta.valor) - Number(conta.valor_pago || 0),
      idempotencyKey: crypto.randomUUID(),
    });
  }

  async function confirmarPagamento(e) {
    e.preventDefault();
    const valorPagamento = Number(contaPagamento.valorPagamento);
    const saldo = Number(contaPagamento.valor) - Number(contaPagamento.valor_pago || 0);
    if (!Number.isFinite(valorPagamento) || valorPagamento <= 0) {
      toast.error('Informe um valor de pagamento maior que zero');
      return;
    }
    if (valorPagamento > saldo) {
      toast.error(`O valor não pode ser maior que o saldo de ${formatCurrency(saldo)}`);
      return;
    }
    setActionLoadingId(contaPagamento.id);
    try {
      await api.patch(`/financeiro/${contaPagamento.id}/pagar`, {
        valor: contaPagamento.valorPagamento,
        forma_pagamento: contaPagamento.forma_pagamento,
        data_pagamento: contaPagamento.data_pagamento,
      }, { headers: { 'Idempotency-Key': contaPagamento.idempotencyKey } });
      toast.success('Pagamento registrado!');
      setContaPagamento(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao registrar pagamento');
    } finally {
      setActionLoadingId(null);
    }
  }

  async function cancelar(id) {
    if (!confirm('Cancelar esta conta?')) return;
    setActionLoadingId(id);
    try {
      await api.patch(`/financeiro/${id}/cancelar`);
      toast.success('Conta cancelada!');
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao cancelar conta');
    } finally {
      setActionLoadingId(null);
    }
  }

  async function salvarEdicao(e) {
    e.preventDefault();
    try {
      await api.put(`/financeiro/${editando.id}`, editando);
      toast.success('Conta atualizada!');
      setEditando(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao atualizar conta');
    }
  }

  async function confirmarReagendamento(e) {
    e.preventDefault();
    try {
      await api.patch(`/financeiro/${reagendar.id}/reagendar`, { vencimento: reagendar.vencimento });
      toast.success('Vencimento reagendado!');
      setReagendar(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao reagendar');
    }
  }

  async function estornar(id, pagamentoId) {
    if (!confirm('Estornar este lançamento de pagamento?')) return;
    try {
      await api.patch(`/financeiro/${id}/pagamentos/${pagamentoId}/estornar`);
      toast.success('Pagamento estornado!');
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao estornar pagamento');
    }
  }

  function exportarExcel() {
    const linhas = contas.map((conta) => ({
      Tipo: conta.tipo,
      Descricao: conta.descricao,
      Categoria: conta.categoria || '',
      Cliente: conta.cliente_nome || '',
      Valor: Number(conta.valor || 0),
      Pago: Number(conta.valor_pago || 0),
      Saldo: Number(conta.valor || 0) - Number(conta.valor_pago || 0),
      Vencimento: formatDate(conta.vencimento),
      Pagamento: formatDate(conta.pagamento),
      Status: conta.status,
      FormaPagamento: conta.forma_pagamento || '',
    }));
    const planilha = XLSX.utils.json_to_sheet(linhas);
    const pasta = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pasta, planilha, 'Financeiro');
    XLSX.writeFile(pasta, `financeiro-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  function exportarRelatorio() {
    const planilha = XLSX.utils.json_to_sheet(linhasRelatorio.map((linha) => ({
      Mês: linha.mes,
      Tipo: linha.tipo === 'receber' ? 'A receber' : 'A pagar',
      Previsto: linha.previsto,
      Realizado: linha.realizado,
      Diferença: linha.realizado - linha.previsto,
    })));
    const pasta = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pasta, planilha, 'Previsto x realizado');
    XLSX.writeFile(pasta, `relatorio-financeiro-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const f = (field) => ({ value: form[field] || '', onChange: (e) => setForm((p) => ({ ...p, [field]: e.target.value })) });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-800">Financeiro</h1>
        <div className="flex flex-wrap gap-2">
          <button onClick={exportarExcel} className="btn-secondary">Exportar Excel</button>
          <button onClick={() => { setForm(EMPTY); setModal(true); }} className="btn-primary">+ Nova Conta</button>
        </div>
      </div>

      {erroCarregamento && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {erroCarregamento}
          <button type="button" onClick={load} className="ml-3 font-semibold underline">Tentar novamente</button>
        </div>
      )}

      {resumo && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="card border border-green-100 bg-green-50">
            <p className="text-xs text-green-600 font-medium">A Receber</p>
            <p className="text-xl font-bold text-green-700 mt-1">{formatCurrency(resumo.total_receber)}</p>
          </div>
          <div className="card border border-red-100 bg-red-50">
            <p className="text-xs text-red-600 font-medium">A Pagar</p>
            <p className="text-xl font-bold text-red-700 mt-1">{formatCurrency(resumo.total_pagar)}</p>
          </div>
          <div className="card border border-blue-100 bg-blue-50">
            <p className="text-xs text-blue-600 font-medium">Recebido no Mês</p>
            <p className="text-xl font-bold text-blue-700 mt-1">{formatCurrency(resumo.recebido_mes)}</p>
          </div>
          <div className="card border border-yellow-100 bg-yellow-50">
            <p className="text-xs text-yellow-600 font-medium">Pago no Mês</p>
            <p className="text-xl font-bold text-yellow-700 mt-1">{formatCurrency(resumo.pago_mes)}</p>
          </div>
          <div className="card border border-red-100 bg-red-50">
            <p className="text-xs text-red-600 font-medium">Vencidas</p>
            <p className="text-xl font-bold text-red-700 mt-1">{formatCurrency(Number(resumo.receber_vencido || 0) + Number(resumo.pagar_vencido || 0))}</p>
          </div>
          <div className="card border border-amber-100 bg-amber-50">
            <p className="text-xs text-amber-600 font-medium">Vencem hoje</p>
            <p className="text-xl font-bold text-amber-700 mt-1">{resumo.vencem_hoje}</p>
          </div>
          <div className="card border border-blue-100 bg-blue-50">
            <p className="text-xs text-blue-600 font-medium">Próximos 7 dias</p>
            <p className="text-xl font-bold text-blue-700 mt-1">{resumo.vencem_7_dias}</p>
          </div>
        </div>
      )}

      {fluxo.length > 0 && (
        <div className="card">
          <h2 className="font-semibold text-gray-700">Fluxo de caixa realizado</h2>
          <div className="mt-4 grid gap-2 md:grid-cols-2">
            {fluxo.slice(-8).map((item) => (
              <div key={`${item.data}-${item.tipo}`} className="flex items-center justify-between rounded-lg bg-gray-50 px-4 py-3 text-sm">
                <span className="text-gray-500">{formatDate(item.data)}</span>
                <span className={Number(item.valor) * (item.tipo === 'receber' ? 1 : -1) >= 0 ? 'font-semibold text-green-600' : 'font-semibold text-red-600'}>
                  {Number(item.valor) * (item.tipo === 'receber' ? 1 : -1) >= 0 ? '+' : '-'} {formatCurrency(Math.abs(Number(item.valor)))}
                  {Number(item.estornos) > 0 && <span className="ml-2 text-xs text-gray-500">({item.estornos} estorno(s))</span>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-gray-700">Previsto x realizado</h2>
            <p className="text-xs text-gray-500">Previsto usa vencimentos em aberto; realizado considera cada pagamento e estorno pela data lançada.</p>
          </div>
          <button type="button" onClick={exportarRelatorio} disabled={!linhasRelatorio.length} className="btn-secondary btn-sm">Exportar relatório</button>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-gray-50">
              <tr><th className="table-header">Mês</th><th className="table-header">Tipo</th><th className="table-header">Previsto</th><th className="table-header">Realizado</th><th className="table-header">Diferença</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {linhasRelatorio.map((linha) => (
                <tr key={`${linha.mes}-${linha.tipo}`}>
                  <td className="table-cell">{linha.mes}</td>
                  <td className="table-cell">{linha.tipo === 'receber' ? 'A receber' : 'A pagar'}</td>
                  <td className="table-cell">{formatCurrency(linha.previsto)}</td>
                  <td className="table-cell">{formatCurrency(linha.realizado)}</td>
                  <td className="table-cell">{formatCurrency(linha.realizado - linha.previsto)}</td>
                </tr>
              ))}
              {!linhasRelatorio.length && <tr><td colSpan={5} className="table-cell text-center text-gray-400 py-6">Sem dados para o período</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="flex flex-wrap gap-3 mb-4 items-end">
          <div className="flex flex-col gap-1 flex-1 min-w-52">
            <label className="text-xs font-medium text-gray-500">Buscar</label>
            <input className="input" placeholder="Descrição, categoria ou cliente..." value={busca} onChange={(e) => setBusca(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-500">Vencimento</label>
            <select className="input w-40" value={vencimento} onChange={(e) => setVencimento(e.target.value)}>
              <option value="">Todos</option>
              <option value="hoje">Vence hoje</option>
              <option value="proximos">Próximos 7 dias</option>
              <option value="atrasadas">Atrasadas</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-500">Ordenar</label>
            <select className="input w-40" value={ordem} onChange={(e) => setOrdem(e.target.value)}>
              <option value="">Vencimento</option>
              <option value="valor">Maior valor</option>
              <option value="descricao">Descrição</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-500">Data inicial</label>
            <input className="input w-40" type="date" value={dataInicio} onChange={(e) => setDataInicio(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-500">Data final</label>
            <input className="input w-40" type="date" value={dataFim} onChange={(e) => setDataFim(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            {['', 'pagar', 'receber'].map((t) => (
              <button key={t} onClick={() => setTipo(t)} className={`btn btn-sm ${tipo === t ? 'btn-primary' : 'btn-secondary'}`}>
                {t === '' ? 'Todos' : t === 'pagar' ? 'A Pagar' : 'A Receber'}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            {['', 'pendente', 'pago', 'vencido', 'cancelado'].map((s) => (
              <button key={s} onClick={() => setStatus(s)} className={`btn btn-sm ${status === s ? 'btn-primary' : 'btn-secondary'}`}>
                {s || 'Todos'}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => { setTipo(''); setStatus(''); setDataInicio(''); setDataFim(''); setBusca(''); setVencimento(''); setOrdem(''); }}
            className="btn-secondary btn-sm"
          >
            Limpar filtros
          </button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <div className="rounded-lg border border-gray-100 bg-gray-50 p-3">
            <p className="text-xs font-medium text-gray-500">Contas exibidas</p>
            <p className="mt-1 text-lg font-bold text-gray-800">{resumoLista.total}</p>
          </div>
          <div className="rounded-lg border border-yellow-100 bg-yellow-50 p-3">
            <p className="text-xs font-medium text-yellow-600">Pendentes</p>
            <p className="mt-1 text-lg font-bold text-yellow-700">{resumoLista.pendentes}</p>
          </div>
          <div className="rounded-lg border border-red-100 bg-red-50 p-3">
            <p className="text-xs font-medium text-red-600">Vencidas</p>
            <p className="mt-1 text-lg font-bold text-red-700">{resumoLista.vencidas}</p>
          </div>
          <div className="rounded-lg border border-gray-100 bg-gray-50 p-3">
            <p className="text-xs font-medium text-gray-500">Canceladas</p>
            <p className="mt-1 text-lg font-bold text-gray-700">{resumoLista.canceladas}</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="bg-gray-50">
              <tr>
                <th className="table-header">Tipo</th>
                <th className="table-header">Descrição</th>
                <th className="table-header">Valor</th>
                <th className="table-header">Vencimento</th>
                <th className="table-header">Pagamento</th>
                <th className="table-header">Status</th>
                <th className="table-header">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {contasPaginadas.map((c) => (
                <Fragment key={c.id}>
                <tr className="hover:bg-gray-50">
                  <td className="table-cell"><span className={`badge ${c.tipo === 'receber' ? 'badge-green' : 'badge-red'}`}>{c.tipo}</span></td>
                  <td className="table-cell font-medium">{c.descricao}</td>
                  <td className="table-cell">
                    <div className="font-semibold">{formatCurrency(c.valor)}</div>
                    {Number(c.valor_pago || 0) > 0 && Number(c.valor_pago || 0) < Number(c.valor) && (
                      <div className="text-xs text-amber-600">Pago: {formatCurrency(c.valor_pago)} · Saldo: {formatCurrency(Number(c.valor) - Number(c.valor_pago))}</div>
                    )}
                  </td>
                  <td className="table-cell">{formatDate(c.vencimento)}</td>
                  <td className="table-cell">{formatDate(c.pagamento)}</td>
                  <td className="table-cell"><span className={`badge ${STATUS_BADGE[c.status]}`}>{c.status}</span></td>
                  <td className="table-cell">
                    <div className="flex gap-2">
                      {(c.status === 'pendente' || c.status === 'vencido') && (
                        <button onClick={() => pagar(c)} disabled={actionLoadingId === c.id} className="btn-success btn-sm">
                          {actionLoadingId === c.id ? 'Processando...' : 'Pagar'}
                        </button>
                      )}
                      {!!c.pagamentos?.length && (
                        <button onClick={() => setHistoricoAberto(historicoAberto === c.id ? null : c.id)} className="btn-secondary btn-sm">
                          Histórico ({c.pagamentos.length})
                        </button>
                      )}
                      {podeGerenciar && c.status !== 'pago' && c.status !== 'cancelado' && Number(c.valor_pago || 0) === 0 && (
                        <>
                          <button onClick={() => setEditando({ ...c })} className="btn-secondary btn-sm">Editar</button>
                          <button onClick={() => setReagendar({ id: c.id, vencimento: c.vencimento?.slice(0, 10) || '' })} className="btn-secondary btn-sm">Reagendar</button>
                        </>
                      )}
                      {podeGerenciar && c.status !== 'cancelado' && (
                        <button onClick={() => cancelar(c.id)} disabled={actionLoadingId === c.id} className="btn-secondary btn-sm">
                          {actionLoadingId === c.id ? 'Processando...' : 'Cancelar'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                {historicoAberto === c.id && (
                  <tr>
                    <td colSpan={7} className="bg-gray-50 p-3">
                      <div className="space-y-2">
                        {c.pagamentos.map((pagamento) => {
                          const jaEstornado = c.pagamentos.some((evento) => String(evento.reverte_pagamento_id) === String(pagamento.id));
                          const ativo = Number(pagamento.valor) > 0 && !jaEstornado;
                          return (
                            <div key={pagamento.id} className="flex flex-wrap items-center justify-between gap-2 rounded border bg-white p-2 text-sm">
                              <span>{formatDate(pagamento.data_pagamento)} · {pagamento.forma_pagamento || 'Forma não informada'} · {pagamento.observacoes || (Number(pagamento.valor) < 0 ? 'Estorno' : 'Pagamento')}</span>
                              <span className={Number(pagamento.valor) < 0 ? 'font-semibold text-red-600' : 'font-semibold text-green-700'}>{formatCurrency(pagamento.valor)}</span>
                              {podeGerenciar && ativo && (
                                <button type="button" onClick={() => estornar(c.id, pagamento.id)} className="btn-danger btn-sm">Estornar lançamento</button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
              {!contas.length && <tr><td colSpan={7} className="table-cell text-center text-gray-400 py-8">Nenhuma conta encontrada</td></tr>}
            </tbody>
          </table>
        </div>
        {contas.length > porPagina && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-gray-500">Página {pagina} de {totalPaginas}</p>
            <div className="flex gap-2">
              <button disabled={pagina <= 1} onClick={() => setPagina((p) => p - 1)} className="btn-secondary btn-sm">Anterior</button>
              <button disabled={pagina >= totalPaginas} onClick={() => setPagina((p) => p + 1)} className="btn-secondary btn-sm">Próxima</button>
            </div>
          </div>
        )}
      </div>

      {modal && (
        <Modal title="Nova Conta" onClose={() => setModal(false)}>
          <form onSubmit={handleSalvar} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Tipo *</label>
                <select className="input" {...f('tipo')} required>
                  <option value="pagar">A Pagar</option>
                  <option value="receber">A Receber</option>
                </select>
              </div>
              <div>
                <label className="label">Categoria</label>
                <input className="input" {...f('categoria')} placeholder="Ex: Fornecedores, Salários..." />
              </div>
              <div className="col-span-2">
                <label className="label">Descrição *</label>
                <input className="input" {...f('descricao')} required />
              </div>
              <div>
                <label className="label">Valor *</label>
                <input className="input" type="number" step="0.01" min="0.01" {...f('valor')} required />
              </div>
              <div>
                <label className="label">Vencimento *</label>
                <input className="input" type="date" {...f('vencimento')} required />
              </div>
              <div>
                <label className="label">
                  <input type="checkbox" className="mr-2" checked={form.recorrente} onChange={(e) => setForm((prev) => ({ ...prev, recorrente: e.target.checked }))} />
                  Conta recorrente
                </label>
              </div>
              {form.recorrente && (
                <>
                  <div>
                    <label className="label">Parcelas / repetições</label>
                    <input className="input" type="number" min="1" max="60" value={form.parcelas} onChange={(e) => setForm((prev) => ({ ...prev, parcelas: e.target.value }))} />
                  </div>
                  <div>
                    <label className="label">Frequência</label>
                    <select className="input" value={form.recorrencia_tipo} onChange={(e) => setForm((prev) => ({ ...prev, recorrencia_tipo: e.target.value }))}>
                      <option value="meses">Mensal (mês-calendário)</option>
                      <option value="dias">Intervalo em dias</option>
                    </select>
                  </div>
                  {form.recorrencia_tipo === 'dias' && (
                    <div>
                      <label className="label">Intervalo em dias</label>
                      <input className="input" type="number" min="1" max="365" value={form.intervalo_dias} onChange={(e) => setForm((prev) => ({ ...prev, intervalo_dias: e.target.value }))} />
                    </div>
                  )}
                </>
              )}
              <div className="col-span-2">
                <label className="label">Observações</label>
                <textarea className="input" rows={2} {...f('observacoes')} />
              </div>
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setModal(false)} className="btn-secondary">Cancelar</button>
              <button type="submit" disabled={loading} className="btn-primary">{loading ? 'Salvando...' : 'Salvar'}</button>
            </div>
          </form>
        </Modal>
      )}
      {contaPagamento && (
        <Modal title="Registrar pagamento" onClose={() => setContaPagamento(null)} size="sm">
          <form onSubmit={confirmarPagamento} className="space-y-4">
            <p className="text-sm text-gray-700">
              {contaPagamento.descricao} — Saldo: <strong>{formatCurrency(Number(contaPagamento.valor) - Number(contaPagamento.valor_pago || 0))}</strong>
            </p>
            <div>
              <label className="label">Valor recebido/pago</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                max={Number(contaPagamento.valor) - Number(contaPagamento.valor_pago || 0)}
                className="input"
                value={contaPagamento.valorPagamento}
                onChange={(e) => setContaPagamento((prev) => ({ ...prev, valorPagamento: e.target.value }))}
                required
              />
            </div>
            <div>
              <label className="label">Forma de pagamento</label>
              <select className="input" value={contaPagamento.forma_pagamento || ''} onChange={(e) => setContaPagamento((prev) => ({ ...prev, forma_pagamento: e.target.value }))}>
                <option value="">Não informado</option>
                {['Dinheiro', 'PIX', 'Cartão de Crédito', 'Cartão de Débito', 'Boleto', 'Transferência', 'Cheque'].map((forma) => <option key={forma}>{forma}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Data do pagamento</label>
              <input type="date" className="input" value={contaPagamento.data_pagamento || new Date().toISOString().slice(0, 10)} onChange={(e) => setContaPagamento((prev) => ({ ...prev, data_pagamento: e.target.value }))} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setContaPagamento(null)} className="btn-secondary">Voltar</button>
              <button type="submit" disabled={actionLoadingId === contaPagamento.id} className="btn-primary">
                {actionLoadingId === contaPagamento.id ? 'Processando...' : 'Confirmar'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {reagendar && (
        <Modal title="Reagendar vencimento" onClose={() => setReagendar(null)} size="sm">
          <form onSubmit={confirmarReagendamento} className="space-y-4">
            <div>
              <label className="label">Novo vencimento</label>
              <input type="date" className="input" value={reagendar.vencimento} onChange={(e) => setReagendar((prev) => ({ ...prev, vencimento: e.target.value }))} required />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReagendar(null)} className="btn-secondary">Cancelar</button>
              <button type="submit" className="btn-primary">Reagendar</button>
            </div>
          </form>
        </Modal>
      )}
      {editando && (
        <Modal title="Editar conta" onClose={() => setEditando(null)} size="md">
          <form onSubmit={salvarEdicao} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="md:col-span-2">
                <label className="label">Descrição</label>
                <input className="input" value={editando.descricao || ''} onChange={(e) => setEditando((prev) => ({ ...prev, descricao: e.target.value }))} required />
              </div>
              <div>
                <label className="label">Valor</label>
                <input type="number" min="0.01" step="0.01" className="input" value={editando.valor || ''} onChange={(e) => setEditando((prev) => ({ ...prev, valor: e.target.value }))} required />
              </div>
              <div>
                <label className="label">Vencimento</label>
                <input type="date" className="input" value={editando.vencimento?.slice(0, 10) || ''} onChange={(e) => setEditando((prev) => ({ ...prev, vencimento: e.target.value }))} required />
              </div>
              <div>
                <label className="label">Categoria</label>
                <input className="input" value={editando.categoria || ''} onChange={(e) => setEditando((prev) => ({ ...prev, categoria: e.target.value }))} />
              </div>
              <div className="md:col-span-2">
                <label className="label">Observações</label>
                <textarea className="input" rows={2} value={editando.observacoes || ''} onChange={(e) => setEditando((prev) => ({ ...prev, observacoes: e.target.value }))} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditando(null)} className="btn-secondary">Cancelar</button>
              <button type="submit" className="btn-primary">Salvar alterações</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
