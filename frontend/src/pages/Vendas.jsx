import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import { formatCurrency, formatDate } from '../utils/format';
import { useAuth } from '../context/AuthContext';
import * as XLSX from 'xlsx';

const STATUS_BADGE = { aberta: 'badge-blue', fechada: 'badge-green', cancelada: 'badge-red' };
const MERCADO_PAGO_STATUS = {
  creating: 'Preparando checkout',
  pending: 'Aguardando pagamento',
  approved: 'Pago pelo Mercado Pago',
  approved_review: 'Pagamento aprovado — revisar',
  rejected: 'Pagamento recusado',
  cancelled: 'Checkout cancelado',
  expired: 'Checkout expirado',
  refunded: 'Pagamento estornado',
  charged_back: 'Pagamento contestado',
  failed: 'Falha ao criar checkout',
};

function formatDateTime(value) {
  if (!value) return '-';
  return new Date(value).toLocaleString('pt-BR');
}

function toNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function quantityUnits(value) {
  return Math.round(toNumber(value) * 1000);
}

function buildAuditSummary(venda) {
  const itens = venda?.itens || [];
  const movimentacoes = venda?.movimentacoes || [];
  const itemMap = new Map();
  const movMap = new Map();

  for (const item of itens) {
    const key = String(item.produto_id);
    itemMap.set(key, (itemMap.get(key) || 0) + quantityUnits(item.quantidade));
  }

  for (const mov of movimentacoes) {
    const key = String(mov.produto_id);
    const current = movMap.get(key) || { saida: 0, entrada: 0, produto_nome: mov.produto_nome || `Produto ${mov.produto_id}` };
    if (mov.tipo === 'saida') {
      current.saida += quantityUnits(mov.quantidade);
    }
    if (mov.tipo === 'entrada') {
      current.entrada += quantityUnits(mov.quantidade);
    }
    movMap.set(key, current);
  }

  const inconsistencias = [];
  const allKeys = new Set([...itemMap.keys(), ...movMap.keys()]);

  for (const key of allKeys) {
    const itemQtde = itemMap.get(key) || 0;
    const mov = movMap.get(key) || { saida: 0, entrada: 0, produto_nome: `Produto ${key}` };
    const esperado = venda?.status === 'cancelada' ? 0 : itemQtde;
    const saldoMovimentado = mov.saida - mov.entrada;
    if (saldoMovimentado !== esperado) {
      inconsistencias.push(`${mov.produto_nome}: saldo das movimentações (${(saldoMovimentado / 1000).toFixed(3)}) difere do esperado (${(esperado / 1000).toFixed(3)}).`);
    }
  }

  return {
    ok: inconsistencias.length === 0,
    inconsistencias,
  };
}

export default function Vendas() {
  const { usuario } = useAuth();
  const podeGerenciar = ['admin', 'gerente'].includes(usuario?.perfil);
  const [searchParams, setSearchParams] = useSearchParams();
  const [vendas, setVendas] = useState([]);
  const [status, setStatus] = useState(searchParams.get('status') || '');
  const [dataInicio, setDataInicio] = useState(searchParams.get('data_inicio') || '');
  const [dataFim, setDataFim] = useState(searchParams.get('data_fim') || '');
  const [somenteInconsistencias, setSomenteInconsistencias] = useState(searchParams.get('somente_inconsistencias') === 'true');
  const [detalheVenda, setDetalheVenda] = useState(null);
  const [loadingDetalhe, setLoadingDetalhe] = useState(false);
  const [busca, setBusca] = useState('');
  const [ordem, setOrdem] = useState('recente');
  const [pagina, setPagina] = useState(1);
  const [resumo, setResumo] = useState(null);
  const [cancelarAlvo, setCancelarAlvo] = useState(null);
  const [editando, setEditando] = useState(null);
  const [editLoading, setEditLoading] = useState(false);
  const [checkoutLoadingId, setCheckoutLoadingId] = useState(null);
  const porPagina = 10;

  function load() {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (dataInicio) params.set('data_inicio', dataInicio);
    if (dataFim) params.set('data_fim', dataFim);
    if (somenteInconsistencias) params.set('somente_inconsistencias', 'true');
    const query = params.toString();
    if (busca) params.set('busca', busca);
    if (ordem !== 'recente') params.set('ordem', ordem);
    api.get(`/vendas${params.toString() ? `?${params.toString()}` : ''}`).then((r) => setVendas(r.data));
    api.get(`/vendas/resumo${query ? `?${query}` : ''}`).then((r) => setResumo(r.data));
  }

  useEffect(() => { load(); }, [status, dataInicio, dataFim, somenteInconsistencias, busca, ordem]);
  useEffect(() => { setPagina(1); }, [status, dataInicio, dataFim, somenteInconsistencias, busca, ordem]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (dataInicio) params.set('data_inicio', dataInicio);
    if (dataFim) params.set('data_fim', dataFim);
    if (somenteInconsistencias) params.set('somente_inconsistencias', 'true');
    setSearchParams(params, { replace: true });
  }, [status, dataInicio, dataFim, somenteInconsistencias, setSearchParams]);

  useEffect(() => {
    const checkout = searchParams.get('checkout');
    if (!checkout) return;
    if (checkout === 'success') {
      toast.success('Retorno recebido. A confirmação do pagamento será atualizada pelo Mercado Pago.');
    } else if (checkout === 'pending') {
      toast('Pagamento aguardando confirmação do Mercado Pago.');
    } else {
      toast.error('Pagamento não concluído. Você pode tentar novamente pela venda.');
    }
    const params = new URLSearchParams(searchParams);
    params.delete('checkout');
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams]);

  async function iniciarCheckout(id) {
    setCheckoutLoadingId(id);
    try {
      const { data } = await api.post(`/mercado-pago/vendas/${id}/checkout`);
      window.location.assign(data.checkout_url);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Não foi possível iniciar o checkout do Mercado Pago');
    } finally {
      setCheckoutLoadingId(null);
    }
  }

  async function fecharVenda(id) {
    try {
      await api.patch(`/vendas/${id}/status`, { status: 'fechada' });
      toast.success('Venda fechada com sucesso');
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao fechar venda');
    }
  }

  async function cancelarVenda(id) {
    try {
      await api.patch(`/vendas/${id}/status`, { status: 'cancelada' });
      toast.success('Venda cancelada com devolução de estoque');
      setCancelarAlvo(null);
      setDetalheVenda(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao cancelar venda');
    }
  }

  async function verDetalhes(id) {
    setLoadingDetalhe(true);
    try {
      const { data } = await api.get(`/vendas/${id}`);
      setDetalheVenda(data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao buscar detalhes da venda');
    } finally {
      setLoadingDetalhe(false);
    }
  }

  function abrirEdicao(venda) {
    setEditando({
      id: venda.id,
      cliente_id: venda.cliente_id || '',
      forma_pagamento: venda.forma_pagamento || '',
      desconto: Number(venda.desconto || 0),
      observacoes: venda.observacoes || '',
      itens: (venda.itens || []).map((item) => ({
        produto_id: item.produto_id,
        nome: item.produto_nome,
        quantidade: Number(item.quantidade),
        preco_unitario: Number(item.preco_unitario),
        desconto: Number(item.desconto || 0),
      })),
    });
  }

  async function salvarEdicao(e) {
    e.preventDefault();
    setEditLoading(true);
    try {
      await api.put(`/vendas/${editando.id}`, editando);
      toast.success('Venda atualizada!');
      setEditando(null);
      setDetalheVenda(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao editar venda');
    } finally {
      setEditLoading(false);
    }
  }

  async function editarVenda(id) {
    try {
      const { data } = await api.get(`/vendas/${id}`);
      if (data.status !== 'aberta') {
        toast.error('Somente vendas abertas podem ser editadas');
        return;
      }
      abrirEdicao(data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao carregar venda');
    }
  }

  function exportarExcel() {
    const linhas = vendas.map((venda) => ({
      Venda: venda.numero || `#${venda.id}`,
      Cliente: venda.cliente_nome || 'Consumidor final',
      Data: formatDate(venda.criado_em),
      Total: Number(venda.total || 0),
      Pagamento: venda.forma_pagamento || '',
      Status: venda.status,
    }));
    const planilha = XLSX.utils.json_to_sheet(linhas);
    const pasta = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pasta, planilha, 'Vendas');
    XLSX.writeFile(pasta, `vendas-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const vendasPaginadas = useMemo(() => {
    const inicio = (pagina - 1) * porPagina;
    return vendas.slice(inicio, inicio + porPagina);
  }, [vendas, pagina]);
  const totalPaginas = Math.max(1, Math.ceil(vendas.length / porPagina));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-800">Vendas</h1>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={exportarExcel} disabled={!vendas.length} className="btn-secondary">Exportar Excel</button>
          <button type="button" onClick={() => window.print()} className="btn-secondary">Imprimir</button>
          <Link to="/vendas/nova" className="btn-primary">+ Nova Venda</Link>
        </div>
      </div>

      {resumo && (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="card p-4"><p className="text-xs text-gray-500">Total</p><p className="mt-1 text-lg font-bold">{resumo.total_vendas}</p></div>
          <div className="card p-4"><p className="text-xs text-blue-600">Abertas</p><p className="mt-1 text-lg font-bold text-blue-700">{resumo.abertas}</p></div>
          <div className="card p-4"><p className="text-xs text-green-600">Fechadas</p><p className="mt-1 text-lg font-bold text-green-700">{resumo.fechadas}</p></div>
          <div className="card p-4"><p className="text-xs text-red-600">Canceladas</p><p className="mt-1 text-lg font-bold text-red-700">{resumo.canceladas}</p></div>
          <div className="card p-4"><p className="text-xs text-gray-500">Faturamento</p><p className="mt-1 text-lg font-bold text-green-700">{formatCurrency(resumo.faturamento)}</p></div>
          <div className="card p-4"><p className="text-xs text-gray-500">Ticket médio</p><p className="mt-1 text-lg font-bold text-blue-700">{formatCurrency(resumo.ticket_medio)}</p></div>
        </div>
      )}

      <div className="card">
        <div className="flex flex-wrap items-end gap-3 mb-4">
          <div className="flex flex-col gap-1 flex-1 min-w-52">
            <label className="text-xs font-medium text-gray-500">Pesquisar venda</label>
            <input
              className="input"
              placeholder="Número, cliente ou pagamento..."
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-500">Ordenar por</label>
            <select className="input w-44" value={ordem} onChange={(e) => setOrdem(e.target.value)}>
              <option value="recente">Mais recentes</option>
              <option value="antigo">Mais antigas</option>
              <option value="maior">Maior valor</option>
              <option value="menor">Menor valor</option>
              <option value="status">Status</option>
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
          {['', 'aberta', 'fechada', 'cancelada'].map((s) => (
            <button key={s} onClick={() => setStatus(s)}
              className={`btn btn-sm ${status === s ? 'btn-primary' : 'btn-secondary'}`}>
              {s || 'Todas'}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setSomenteInconsistencias((prev) => !prev)}
            className={`btn btn-sm ${somenteInconsistencias ? 'btn-danger' : 'btn-secondary'}`}
          >
            {somenteInconsistencias ? 'Mostrando inconsistências' : 'Somente com inconsistência'}
          </button>
          <button
            type="button"
            onClick={() => { setStatus(''); setDataInicio(''); setDataFim(''); setSomenteInconsistencias(false); setBusca(''); setOrdem('recente'); }}
            className="btn btn-sm btn-secondary"
          >
            Limpar filtros
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px]">
            <thead className="bg-gray-50">
              <tr>
                <th className="table-header">#</th>
                <th className="table-header">Cliente</th>
                <th className="table-header">Data</th>
                <th className="table-header">Total</th>
                <th className="table-header">Pagamento</th>
                <th className="table-header">Status</th>
                <th className="table-header">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {vendasPaginadas.map((v) => (
                <tr key={v.id} className="hover:bg-gray-50">
                  <td className="table-cell font-mono text-gray-500">{v.numero || `#${v.id}`}</td>
                  <td className="table-cell font-medium">{v.cliente_nome || 'Consumidor'}</td>
                  <td className="table-cell">{formatDate(v.criado_em)}</td>
                  <td className="table-cell font-semibold text-green-600">{formatCurrency(v.total)}</td>
                  <td className="table-cell">{v.forma_pagamento || '-'}</td>
                  <td className="table-cell">
                    <div className="flex items-center gap-2">
                      <span className={`badge ${STATUS_BADGE[v.status]}`}>{v.status}</span>
                      {v.status_pagamento_online && (
                        <span className={`badge ${v.status_pagamento_online === 'approved' ? 'badge-green' : v.status_pagamento_online === 'approved_review' || v.status_pagamento_online === 'charged_back' ? 'badge-red' : 'badge-yellow'}`}>
                          {MERCADO_PAGO_STATUS[v.status_pagamento_online] || 'Status Mercado Pago'}
                        </span>
                      )}
                      {v.tem_inconsistencia && <span className="badge badge-red">inconsistente</span>}
                    </div>
                  </td>
                  <td className="table-cell">
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => verDetalhes(v.id)} className="btn-secondary btn-sm">
                        {loadingDetalhe && detalheVenda?.id === v.id ? 'Carregando...' : 'Detalhes'}
                      </button>
                      {v.status === 'aberta' && v.forma_pagamento === 'Mercado Pago' && !['approved', 'approved_review'].includes(v.status_pagamento_online) && (
                        <button
                          onClick={() => iniciarCheckout(v.id)}
                          disabled={checkoutLoadingId === v.id}
                          className="btn-primary btn-sm"
                        >
                          {checkoutLoadingId === v.id ? 'Abrindo...' : v.status_pagamento_online === 'pending' ? 'Abrir pagamento' : 'Gerar pagamento'}
                        </button>
                      )}
                      {v.status_pagamento_online === 'approved_review' && (
                        <span className="badge badge-yellow">Pagamento aprovado — revisar financeiro</span>
                      )}
                      {v.status === 'aberta' && !['creating', 'pending'].includes(v.status_pagamento_online) && (
                        <button onClick={() => fecharVenda(v.id)} className="btn-success btn-sm">Fechar</button>
                      )}
                      {podeGerenciar && v.status === 'aberta' && !['creating', 'pending'].includes(v.status_pagamento_online) && (
                        <button onClick={() => editarVenda(v.id)} className="btn-secondary btn-sm">Editar</button>
                      )}
                      {podeGerenciar && v.status !== 'cancelada' && !['creating', 'pending'].includes(v.status_pagamento_online) && (
                        <button onClick={() => setCancelarAlvo(v)} className="btn-danger btn-sm">Cancelar</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!vendas.length && <tr><td colSpan={7} className="table-cell text-center text-gray-400 py-8">Nenhuma venda encontrada</td></tr>}
            </tbody>
          </table>
        </div>
        {vendas.length > porPagina && (
          <div className="mt-4 flex items-center justify-between">
            <p className="text-sm text-gray-500">
              Página {pagina} de {totalPaginas}
            </p>
            <div className="flex gap-2">
              <button type="button" disabled={pagina <= 1} onClick={() => setPagina((p) => p - 1)} className="btn-secondary btn-sm">Anterior</button>
              <button type="button" disabled={pagina >= totalPaginas} onClick={() => setPagina((p) => p + 1)} className="btn-secondary btn-sm">Próxima</button>
            </div>
          </div>
        )}
      </div>

      {detalheVenda && (
        <Modal title={`Venda #${detalheVenda.id}`} onClose={() => setDetalheVenda(null)} size="lg">
          <div className="space-y-4">
            {(() => {
              const audit = buildAuditSummary(detalheVenda);
              return (
                <div className={`rounded-lg border p-3 ${audit.ok ? 'border-green-200 bg-green-50' : 'border-amber-200 bg-amber-50'}`}>
                  <div className="font-medium text-sm mb-1">
                    {audit.ok ? 'Consistência de estoque: OK' : 'Atenção: inconsistências encontradas'}
                  </div>
                  {!audit.ok && (
                    <ul className="text-sm text-amber-800 list-disc pl-5 space-y-1">
                      {audit.inconsistencias.map((msg, idx) => <li key={idx}>{msg}</li>)}
                    </ul>
                  )}
                </div>
              );
            })()}

            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-gray-500">Cliente:</span>{' '}
                <span className="font-medium">{detalheVenda.cliente_nome || 'Consumidor final'}</span>
              </div>
              <div>
                <span className="text-gray-500">Data:</span>{' '}
                <span className="font-medium">{formatDate(detalheVenda.criado_em)}</span>
              </div>
              <div>
                <span className="text-gray-500">Pagamento:</span>{' '}
                <span className="font-medium">{detalheVenda.forma_pagamento || '-'}</span>
              </div>
              <div>
                <span className="text-gray-500">Status:</span>{' '}
                <span className={`badge ${STATUS_BADGE[detalheVenda.status]}`}>{detalheVenda.status}</span>
              </div>
              {detalheVenda.status_pagamento_online && (
                <div>
                  <span className="text-gray-500">Mercado Pago:</span>{' '}
                  <span>{MERCADO_PAGO_STATUS[detalheVenda.status_pagamento_online] || 'Status Mercado Pago'}</span>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="table-header">Produto</th>
                    <th className="table-header">Qtde</th>
                    <th className="table-header">Unitário</th>
                    <th className="table-header">Desconto</th>
                    <th className="table-header">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {detalheVenda.itens?.map((item) => (
                    <tr key={item.id}>
                      <td className="table-cell">{item.produto_nome}</td>
                      <td className="table-cell">{item.quantidade}</td>
                      <td className="table-cell">{formatCurrency(item.preco_unitario)}</td>
                      <td className="table-cell">{formatCurrency(item.desconto || 0)}</td>
                      <td className="table-cell font-semibold">{formatCurrency(item.total)}</td>
                    </tr>
                  ))}
                  {!detalheVenda.itens?.length && (
                    <tr>
                      <td colSpan={5} className="table-cell text-center text-gray-400 py-6">Sem itens registrados</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="border-t pt-3 space-y-1 text-right">
              <div className="text-sm text-gray-600">Subtotal: <span className="font-medium">{formatCurrency(detalheVenda.subtotal)}</span></div>
              <div className="text-sm text-gray-600">Desconto: <span className="font-medium">{formatCurrency(detalheVenda.desconto)}</span></div>
              <div className="text-lg font-semibold text-green-600">Total: {formatCurrency(detalheVenda.total)}</div>
            </div>

            {!!detalheVenda.historico_itens?.length && (
              <div className="border-t pt-4">
                <h3 className="font-semibold text-gray-700 mb-2">Histórico de itens editados</h3>
                <div className="space-y-2">
                  {detalheVenda.historico_itens.map((item) => (
                    <div key={item.id} className="flex flex-wrap justify-between gap-2 rounded bg-gray-50 p-2 text-sm">
                      <span>{item.produto_nome} · {item.quantidade} un. · {formatDateTime(item.alterado_em)} · {item.usuario_nome || 'Usuário'}</span>
                      <span>{formatCurrency(item.total)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t pt-4">
              <h3 className="font-semibold text-gray-700 mb-3">Movimentações de Estoque</h3>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="table-header">Data/Hora</th>
                      <th className="table-header">Produto</th>
                      <th className="table-header">Tipo</th>
                      <th className="table-header">Quantidade</th>
                      <th className="table-header">Motivo</th>
                      <th className="table-header">Usuário</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {detalheVenda.movimentacoes?.map((mov) => (
                      <tr key={mov.id}>
                        <td className="table-cell">{formatDateTime(mov.criado_em)}</td>
                        <td className="table-cell">{mov.produto_nome}</td>
                        <td className="table-cell">
                          <span className={`badge ${mov.tipo === 'entrada' ? 'badge-green' : 'badge-blue'}`}>{mov.tipo}</span>
                        </td>
                        <td className="table-cell">{mov.quantidade}</td>
                        <td className="table-cell">{mov.motivo}</td>
                        <td className="table-cell">{mov.usuario_nome || '-'}</td>
                      </tr>
                    ))}
                    {!detalheVenda.movimentacoes?.length && (
                      <tr>
                        <td colSpan={6} className="table-cell text-center text-gray-400 py-6">Sem movimentações vinculadas</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            {detalheVenda.observacoes && (
              <div className="border-t pt-4">
                <h3 className="font-semibold text-gray-700 mb-1">Observações</h3>
                <p className="text-sm text-gray-600 whitespace-pre-wrap">{detalheVenda.observacoes}</p>
              </div>
            )}
            <div className="flex justify-end gap-2 border-t pt-4">
              {podeGerenciar && detalheVenda.status === 'aberta' && !['creating', 'pending'].includes(detalheVenda.status_pagamento_online) && (
                <>
                  <button type="button" onClick={() => abrirEdicao(detalheVenda)} className="btn-secondary btn-sm">Editar</button>
                  <button type="button" onClick={() => fecharVenda(detalheVenda.id)} className="btn-success btn-sm">Fechar</button>
                </>
              )}
              {podeGerenciar && detalheVenda.status !== 'cancelada' && !['creating', 'pending'].includes(detalheVenda.status_pagamento_online) && (
                <button type="button" onClick={() => setCancelarAlvo(detalheVenda)} className="btn-danger btn-sm">Cancelar</button>
              )}
              <button type="button" onClick={() => window.print()} className="btn-secondary btn-sm">Imprimir</button>
            </div>
          </div>
        </Modal>
      )}
      {cancelarAlvo && (
        <Modal title="Confirmar cancelamento" onClose={() => setCancelarAlvo(null)} size="sm">
          <div className="space-y-4">
            <p className="text-sm text-gray-700">
              Cancelar a venda <strong>{cancelarAlvo.numero || `#${cancelarAlvo.id}`}</strong> no valor de <strong>{formatCurrency(cancelarAlvo.total)}</strong>?
            </p>
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
              O estoque dos produtos será devolvido automaticamente e a conta a receber será cancelada.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelarAlvo(null)} className="btn-secondary">Voltar</button>
              <button type="button" onClick={() => cancelarVenda(cancelarAlvo.id)} className="btn-danger">Confirmar cancelamento</button>
            </div>
          </div>
        </Modal>
      )}
      {editando && (
        <Modal title={`Editar ${editando.id ? `venda #${editando.id}` : 'venda'}`} onClose={() => setEditando(null)} size="xl">
          <form onSubmit={salvarEdicao} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="label">Forma de pagamento</label>
                <select className="input" value={editando.forma_pagamento} onChange={(e) => setEditando((prev) => ({ ...prev, forma_pagamento: e.target.value }))}>
                  <option value="">Selecione...</option>
                  {['Dinheiro', 'Cartão de Crédito', 'Cartão de Débito', 'PIX', 'Boleto', 'Cheque', 'Mercado Pago'].map((forma) => <option key={forma}>{forma}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Desconto geral (R$)</label>
                <input type="number" min="0" step="0.01" className="input" value={editando.desconto} onChange={(e) => setEditando((prev) => ({ ...prev, desconto: e.target.value }))} />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="table-header">Produto</th>
                    <th className="table-header">Quantidade</th>
                    <th className="table-header">Desconto</th>
                    <th className="table-header">Unitário</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {editando.itens.map((item, idx) => (
                    <tr key={item.produto_id}>
                      <td className="table-cell">{item.nome}</td>
                      <td className="table-cell">
                        <input type="number" min="1" step="1" className="input w-24" value={item.quantidade} onChange={(e) => setEditando((prev) => ({
                          ...prev,
                          itens: prev.itens.map((row, rowIndex) => rowIndex === idx ? { ...row, quantidade: e.target.value } : row),
                        }))} />
                      </td>
                      <td className="table-cell">
                        <input type="number" min="0" step="0.01" className="input w-28" value={item.desconto} onChange={(e) => setEditando((prev) => ({
                          ...prev,
                          itens: prev.itens.map((row, rowIndex) => rowIndex === idx ? { ...row, desconto: e.target.value } : row),
                        }))} />
                      </td>
                      <td className="table-cell">{formatCurrency(item.preco_unitario)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <label className="label">Observações</label>
              <textarea className="input" rows={3} value={editando.observacoes} onChange={(e) => setEditando((prev) => ({ ...prev, observacoes: e.target.value }))} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditando(null)} className="btn-secondary">Cancelar</button>
              <button type="submit" disabled={editLoading} className="btn-primary">{editLoading ? 'Salvando...' : 'Salvar alterações'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
