import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, LineChart, Line,
} from 'recharts';
import api from '../services/api';
import { formatCurrency } from '../utils/format';
import { demoDashboard } from '../utils/demoData';

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

function StatCard({ label, value, icon, color = 'blue', sub, to }) {
  const colors = {
    blue: 'bg-blue-50 text-blue-700 border-blue-100',
    green: 'bg-green-50 text-green-700 border-green-100',
    red: 'bg-red-50 text-red-700 border-red-100',
    yellow: 'bg-yellow-50 text-yellow-700 border-yellow-100',
    purple: 'bg-purple-50 text-purple-700 border-purple-100',
  };
  const content = (
    <div className={`card border ${colors[color]}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium opacity-75">{label}</p>
          <p className="mt-1 text-2xl font-bold">{value}</p>
          {sub && <p className="mt-1 text-xs opacity-60">{sub}</p>}
        </div>
        <span className="text-3xl">{icon}</span>
      </div>
    </div>
  );
  return to ? <Link to={to}>{content}</Link> : content;
}

export default function Dashboard() {
  const [dados, setDados] = useState(null);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState('');
  const [metaMensal, setMetaMensal] = useState(() => Number(localStorage.getItem('meta_mensal') || 0));

  function carregar() {
    setLoading(true);
    setErro('');
    api.get('/dashboard')
      .then((r) => setDados(r.data))
      .catch((error) => {
        if (import.meta.env.VITE_DEMO_MODE === 'true') {
          setDados(demoDashboard);
          return;
        }
        setDados(null);
        setErro(error.response?.data?.error || 'Não foi possível carregar o painel. Verifique a conexão e tente novamente.');
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => { carregar(); }, []);

  const metas = useMemo(() => {
    if (!dados) return null;
    const atual = Number(dados.resumo?.receita_mes || dados.vendas_periodo?.faturamento_mes || 0);
    const anterior = Number(dados.receita_mes_anterior?.receita_mes_anterior || 0);
    const variacao = anterior > 0 ? ((atual - anterior) / anterior) * 100 : 0;
    const alcance = metaMensal > 0 ? (atual / metaMensal) * 100 : 0;
    return { atual, anterior, variacao, alcance };
  }, [dados, metaMensal]);

  if (loading) return <div className="flex h-64 items-center justify-center text-gray-400">Carregando...</div>;
  if (!dados) {
    return (
      <div role="alert" className="m-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        <p>{erro || 'Os dados do painel não estão disponíveis.'}</p>
        <button type="button" onClick={carregar} className="mt-2 font-semibold underline">Tentar novamente</button>
      </div>
    );
  }

  const periodo = dados.vendas_periodo || {};
  const financeiro = dados.financeiro || {};
  const estoqueValor = dados.estoque_valor || {};
  const lucro = dados.lucro_estimado?.lucro_estimado || 0;

  function salvarMeta(valor) {
    const numero = Number(valor || 0);
    setMetaMensal(numero);
    localStorage.setItem('meta_mensal', String(numero));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">Dashboard</h1>
          <p className="text-sm text-gray-500">Visão geral da loja e desempenho comercial.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/vendas/nova" className="btn-primary">+ Nova Venda</Link>
          <Link to="/produtos" className="btn-secondary">+ Nova Peça</Link>
          <Link to="/financeiro" className="btn-secondary">Nova Conta</Link>
          <Link to="/estoque" className="btn-secondary">Movimentar Estoque</Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Faturamento do Dia" value={formatCurrency(periodo.faturamento_dia)} icon="☀️" color="green" sub={`${periodo.vendas_dia || 0} venda(s)`} to="/vendas" />
        <StatCard label="Faturamento da Semana" value={formatCurrency(periodo.faturamento_semana)} icon="📅" color="blue" to="/resumo-negocios" />
        <StatCard label="Faturamento do Mês" value={formatCurrency(periodo.faturamento_mes)} icon="💵" color="purple" sub={metas?.variacao ? `${metas.variacao >= 0 ? '+' : ''}${metas.variacao.toFixed(1)}% vs mês anterior` : undefined} to="/resumo-negocios" />
        <StatCard label="Lucro Estimado" value={formatCurrency(lucro)} icon="📈" color="green" sub="mês atual" />
        <StatCard label="Ticket Médio" value={formatCurrency(Number(dados.resumo?.receita_mes || 0) / Math.max(1, Number(dados.resumo?.total_vendas || 1)))} icon="🧾" color="blue" />
        <StatCard label="A Receber" value={formatCurrency(financeiro.total_receber)} icon="💰" color="yellow" to="/financeiro" />
        <StatCard label="A Pagar" value={formatCurrency(financeiro.total_pagar)} icon="💳" color="red" to="/financeiro" />
        <StatCard label="Estoque Crítico" value={dados.estoque_alerta || 0} icon="⚠️" color="red" sub="produto(s) abaixo do mínimo" to="/estoque" />
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="card">
          <p className="text-sm text-gray-500">Valor do estoque pelo custo</p>
          <p className="mt-2 text-2xl font-bold text-gray-800">{formatCurrency(estoqueValor.custo_estoque)}</p>
        </div>
        <div className="card">
          <p className="text-sm text-gray-500">Valor potencial de venda</p>
          <p className="mt-2 text-2xl font-bold text-green-600">{formatCurrency(estoqueValor.venda_estoque)}</p>
        </div>
        <div className="card">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm text-gray-500">Meta mensal</p>
              <p className="mt-1 text-xl font-bold text-blue-600">{metas ? `${metas.alcance.toFixed(1)}%` : '0%'}</p>
            </div>
            <input
              type="number"
              min="0"
              step="100"
              className="input w-32"
              value={metaMensal}
              onChange={(e) => salvarMeta(e.target.value)}
              aria-label="Meta mensal"
            />
          </div>
          {metaMensal > 0 && (
            <div className="mt-3 h-2 rounded-full bg-gray-100">
              <div className="h-2 rounded-full bg-blue-600" style={{ width: `${Math.min(100, metas?.alcance || 0)}%` }} />
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Faturamento dos Últimos 6 Meses</h2>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={dados.vendas_por_mes || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="mes" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} tickFormatter={(v) => `R$ ${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={(v) => formatCurrency(v)} />
              <Line type="monotone" dataKey="total" stroke="#3b82f6" strokeWidth={3} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Faturamento por Categoria</h2>
          {dados.vendas_categoria?.length ? (
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={dados.vendas_categoria} dataKey="receita" nameKey="categoria" innerRadius={55} outerRadius={85} paddingAngle={2}>
                  {dados.vendas_categoria.map((_, index) => <Cell key={index} fill={COLORS[index % COLORS.length]} />)}
                </Pie>
                <Tooltip formatter={(v) => formatCurrency(v)} />
              </PieChart>
            </ResponsiveContainer>
          ) : <p className="py-12 text-center text-sm text-gray-400">Nenhuma venda registrada</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Top 5 Produtos</h2>
          <div className="space-y-3">
            {(dados.top_produtos || []).map((p, i) => (
              <div key={p.nome} className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-700">{i + 1}</span>
                  <span className="text-sm font-medium text-gray-700">{p.nome}</span>
                </div>
                <span className="text-sm font-semibold text-green-600">{formatCurrency(p.receita)}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Top Clientes</h2>
          <div className="space-y-3">
            {(dados.top_clientes || []).slice(0, 5).map((cliente, i) => (
              <div key={cliente.nome} className="flex items-center justify-between">
                <span className="text-sm text-gray-700">{i + 1}. {cliente.nome}</span>
                <span className="text-sm font-semibold text-green-600">{formatCurrency(cliente.receita)}</span>
              </div>
            ))}
            {!dados.top_clientes?.length && <p className="text-sm text-gray-400">Nenhum cliente encontrado</p>}
          </div>
        </div>

        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Despesas por Categoria</h2>
          <div className="space-y-3">
            {(dados.despesas_categoria || []).slice(0, 5).map((item) => (
              <div key={item.categoria} className="flex justify-between text-sm">
                <span className="text-gray-600">{item.categoria}</span>
                <span className="font-semibold text-red-600">{formatCurrency(item.valor)}</span>
              </div>
            ))}
            {!dados.despesas_categoria?.length && <p className="text-sm text-gray-400">Nenhuma despesa registrada</p>}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Alertas e Pendências</h2>
          <div className="space-y-3 text-sm">
            <Link to="/estoque" className="flex justify-between rounded-lg bg-red-50 px-4 py-3 text-red-700">
              <span>Estoque crítico</span><strong>{dados.estoque_alerta || 0}</strong>
            </Link>
            <Link to="/financeiro" className="flex justify-between rounded-lg bg-amber-50 px-4 py-3 text-amber-700">
              <span>Contas vencidas</span><strong>{financeiro.contas_vencidas || 0}</strong>
            </Link>
            <Link to="/vendas" className="flex justify-between rounded-lg bg-blue-50 px-4 py-3 text-blue-700">
              <span>Vendas abertas</span><strong>{periodo.vendas_abertas || dados.resumo?.vendas_abertas || 0}</strong>
            </Link>
            <Link to="/estoque" className="flex justify-between rounded-lg bg-gray-50 px-4 py-3 text-gray-700">
              <span>Peças sem movimento há 30 dias</span><strong>{dados.sem_movimento?.count || 0}</strong>
            </Link>
          </div>
        </div>

        <div className="card">
          <h2 className="mb-4 text-lg font-semibold text-gray-700">Melhor Dia da Semana</h2>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={dados.vendas_por_dia || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="dia" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} tickFormatter={(v) => `R$ ${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={(v) => formatCurrency(v)} />
              <Bar dataKey="receita" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
