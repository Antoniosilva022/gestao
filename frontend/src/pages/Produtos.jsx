import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../services/api';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import { formatCurrency } from '../utils/format';
import { demoCategorias, demoProdutos } from '../utils/demoData';
import * as XLSX from 'xlsx';

const EMPTY = { nome: '', descricao: '', preco: '', custo: '', unidade: 'UN', categoria_id: '', codigo: '', estoque_atual: '', quantidade_minima: '', material: '', banho: '', tamanho: '', peso_gramas: '', foto_url: '', marca: '', fornecedor: '', codigo_barras: '' };

const UNIDADES = ['UN', 'PAR', 'KIT', 'CX', 'PC', 'M'];
const MATERIAIS = ['Latão', 'Aço Inoxidável', 'Prata 925', 'Zamá', 'Resina', 'Couro', 'Pedra Natural', 'Pérola', 'Cristal'];
const BANHOS = ['Sem banho', 'Ouro 18k', 'Ouro Rose', 'Ródio', 'Ródio Negro', 'Prata Velha', 'Níquel Free'];
const MAX_IMAGE_BYTES = 1_000_000;

async function compressProductImage(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Escolha uma imagem JPG, PNG ou WebP');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('A imagem original deve ter no máximo 8 MB');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    if (image.naturalWidth * image.naturalHeight > 25_000_000) {
      throw new Error('A resolução da imagem é muito grande');
    }

    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Não foi possível processar a imagem');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const compressed = canvas.toDataURL('image/webp', 0.8);
    if (!compressed.startsWith('data:image/webp;base64,')) {
      throw new Error('Este navegador não conseguiu converter a imagem');
    }
    if (Math.ceil((compressed.length - compressed.indexOf(',') - 1) * 0.75) > MAX_IMAGE_BYTES) {
      throw new Error('A imagem comprimida ultrapassa 1 MB');
    }
    return compressed;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function ProductPhoto({ produto }) {
  const [source, setSource] = useState(produto.foto_url || '');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl = null;
    setFailed(false);

    if (!produto.tem_imagem) {
      setSource(produto.foto_url || '');
      return () => { active = false; };
    }

    setSource('');
    api.get(`/produtos/${produto.id}/imagem`, { responseType: 'blob' })
      .then(({ data }) => {
        objectUrl = URL.createObjectURL(data);
        if (active) setSource(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [produto.id, produto.tem_imagem, produto.foto_url]);

  if (failed) {
    return <div className="mb-3 flex h-32 items-center justify-center rounded-lg bg-gray-100 text-sm text-gray-500">Imagem indisponível</div>;
  }
  if (!source) return null;
  return <img src={source} alt={produto.nome} className="mb-3 h-32 w-full rounded-lg object-cover" />;
}

function classifyStock(quantidade, minimo) {
  if (quantidade <= 0) return 'baixo';
  if (quantidade <= minimo) return 'atencao';
  return 'normal';
}

export default function Produtos() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [produtos, setProdutos] = useState([]);
  const [categorias, setCategorias] = useState([]);
  const [search, setSearch] = useState(searchParams.get('search') || '');
  const [filtroAtivo, setFiltroAtivo] = useState(searchParams.get('ativo') || 'true');
  const [modal, setModal] = useState(false);
  const [showCategoriaInline, setShowCategoriaInline] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [imagemProduto, setImagemProduto] = useState(null);
  const [imagemPreview, setImagemPreview] = useState('');
  const [removerFoto, setRemoverFoto] = useState(false);
  const [processandoImagem, setProcessandoImagem] = useState(false);
  const imagemInputRef = useRef(null);
  const [categoriaForm, setCategoriaForm] = useState({ nome: '', descricao: '' });
  const [editId, setEditId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerLoading, setScannerLoading] = useState(false);
  const [barcode, setBarcode] = useState('');
  const barcodeInputRef = useRef(null);
  const [categoriaLoading, setCategoriaLoading] = useState(false);
  const [quickModal, setQuickModal] = useState(false);
  const [quickProduto, setQuickProduto] = useState(null);
  const [quickTipo, setQuickTipo] = useState('estoque');
  const [quickValor, setQuickValor] = useState('');
  const [quickLoading, setQuickLoading] = useState(false);
  const [categoriaFiltro, setCategoriaFiltro] = useState('');
  const [fornecedorFiltro, setFornecedorFiltro] = useState('');
  const [estoqueFiltro, setEstoqueFiltro] = useState('');
  const [ordem, setOrdem] = useState('');
  const [visualizacao, setVisualizacao] = useState('lista');
  const [selecionados, setSelecionados] = useState([]);

  function load() {
    const params = new URLSearchParams();
    params.set('search', search);
    params.set('ativo', filtroAtivo);
    if (categoriaFiltro) params.set('categoria_id', categoriaFiltro);
    if (fornecedorFiltro) params.set('fornecedor', fornecedorFiltro);
    if (estoqueFiltro) params.set('estoque', estoqueFiltro);
    if (ordem) params.set('ordem', ordem);
    api.get(`/produtos?${params}`)
      .then((r) => setProdutos(r.data))
      .catch((err) => {
        if (import.meta.env.VITE_DEMO_MODE === 'true') {
          setProdutos(demoProdutos.filter((p) => {
            const matchesSearch = !search || p.nome.toLowerCase().includes(search.toLowerCase()) || String(p.codigo || '').toLowerCase().includes(search.toLowerCase());
            const matchesAtivo = filtroAtivo === 'true' ? p.ativo !== false : p.ativo === false;
            return matchesSearch && matchesAtivo;
          }));
          return;
        }
        setProdutos([]);
        toast.error(err.response?.data?.error || 'Não foi possível carregar os produtos');
      });
  }

  function loadCategorias() {
    api.get('/produtos/categorias')
      .then((r) => setCategorias(r.data))
      .catch((err) => {
        if (import.meta.env.VITE_DEMO_MODE === 'true') {
          setCategorias(demoCategorias);
          return;
        }
        setCategorias([]);
        toast.error(err.response?.data?.error || 'Não foi possível carregar as categorias');
      });
  }

  useEffect(() => {
    load();
    loadCategorias();
  }, []);
  useEffect(() => { load(); }, [search, filtroAtivo, categoriaFiltro, fornecedorFiltro, estoqueFiltro, ordem]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (filtroAtivo && filtroAtivo !== 'true') params.set('ativo', filtroAtivo);
    setSearchParams(params, { replace: true });
  }, [search, filtroAtivo, setSearchParams]);

  useEffect(() => {
    function handleFocus() {
      load();
    }

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [search, filtroAtivo]);

  useEffect(() => {
    if (scannerOpen) barcodeInputRef.current?.focus();
  }, [scannerOpen]);

  function openNovo() {
    setForm(EMPTY);
    setImagemProduto(null);
    setImagemPreview('');
    setRemoverFoto(false);
    if (imagemInputRef.current) imagemInputRef.current.value = '';
    setEditId(null);
    setModal(true);
  }

  async function handleSelecionarImagem(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setProcessandoImagem(true);
    try {
      const imagem = await compressProductImage(file);
      setImagemProduto(imagem);
      setImagemPreview(imagem);
      setRemoverFoto(false);
      setForm((previous) => ({ ...previous, foto_url: '' }));
    } catch (error) {
      toast.error(error.message || 'Não foi possível carregar a imagem');
    } finally {
      setProcessandoImagem(false);
      event.target.value = '';
    }
  }

  function handleFotoUrlChange(event) {
    const fotoUrl = event.target.value;
    setForm((previous) => ({ ...previous, foto_url: fotoUrl }));
    setImagemProduto(null);
    setImagemPreview(fotoUrl);
    setRemoverFoto(fotoUrl.trim() === '');
  }

  function limparFoto() {
    setImagemProduto(null);
    setImagemPreview('');
    setForm((previous) => ({ ...previous, foto_url: '' }));
    setRemoverFoto(true);
    if (imagemInputRef.current) imagemInputRef.current.value = '';
  }

  async function handleBarcodeScan(event) {
    event.preventDefault();
    const codigo = barcode.trim();
    if (!codigo) {
      toast.error('Leia um código de barras antes de continuar');
      return;
    }

    setScannerLoading(true);
    try {
      const { data: produto } = await api.get(`/produtos/codigo/${encodeURIComponent(codigo)}`);
      const imagemIncorporada = produto.foto_url?.startsWith('data:image/webp;base64,') ? produto.foto_url : null;
      setForm({
        ...produto,
        foto_url: imagemIncorporada ? '' : produto.foto_url || '',
        estoque_atual: produto.estoque_atual ?? '',
        quantidade_minima: produto.quantidade_minima ?? '',
      });
      setImagemProduto(imagemIncorporada);
      setImagemPreview(produto.foto_url || '');
      setRemoverFoto(false);
      setEditId(produto.id);
      setModal(true);
      setScannerOpen(false);
      setBarcode('');
      toast.success(`Produto identificado: ${produto.nome}`);
    } catch (err) {
      if (err.response?.status !== 404) {
        toast.error(err.response?.data?.error || 'Não foi possível consultar o código');
        return;
      }

      const produtoExistente = produtos.find(
        (produto) => String(produto.codigo || '').trim().toUpperCase() === codigo.toUpperCase()
      );
      if (produtoExistente) {
        openEditar(produtoExistente);
        setScannerOpen(false);
        setBarcode('');
        toast.success(`Produto identificado: ${produtoExistente.nome}`);
        return;
      }

      setForm({ ...EMPTY, codigo });
      setImagemProduto(null);
      setImagemPreview('');
      setRemoverFoto(false);
      if (imagemInputRef.current) imagemInputRef.current.value = '';
      setEditId(null);
      setModal(true);
      setScannerOpen(false);
      setBarcode('');
      toast.success('Código não cadastrado. Complete os dados do novo produto.');
    } finally {
      setScannerLoading(false);
    }
  }

  async function openEditar(p) {
    try {
      const { data: produto } = p.tem_imagem ? await api.get(`/produtos/${p.id}`) : { data: p };
      const imagemIncorporada = produto.foto_url?.startsWith('data:image/webp;base64,') ? produto.foto_url : null;
      setForm({
        ...produto,
        foto_url: imagemIncorporada ? '' : produto.foto_url || '',
        estoque_atual: produto.estoque_atual ?? '',
        quantidade_minima: produto.quantidade_minima ?? '',
      });
      setImagemProduto(imagemIncorporada);
      setImagemPreview(produto.foto_url || '');
      setRemoverFoto(false);
      setEditId(produto.id);
      setModal(true);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Não foi possível carregar os dados da peça');
    }
  }
  function openNovaCategoria() {
    setCategoriaForm({ nome: '', descricao: '' });
    setShowCategoriaInline((current) => !current);
  }

  function openAjusteRapido(produto, tipo) {
    setQuickProduto(produto);
    setQuickTipo(tipo);
    setQuickValor(tipo === 'estoque' ? String(produto.estoque_atual ?? 0) : String(produto.quantidade_minima ?? 0));
    setQuickModal(true);
  }

  async function handleSalvar(e) {
    e.preventDefault();
    setLoading(true);
    try {
      const payload = {
        ...form,
        foto_url: imagemProduto || form.foto_url || null,
        remover_foto: removerFoto,
        categoria_id: form.categoria_id || null,
        peso_gramas: form.peso_gramas === '' ? null : Number(form.peso_gramas),
        estoque_atual: form.estoque_atual === '' ? 0 : Number(form.estoque_atual),
        quantidade_minima: form.quantidade_minima === '' ? 0 : Number(form.quantidade_minima),
      };

      if (editId) {
        await api.put(`/produtos/${editId}`, payload);
        toast.success('Peça atualizada!');
      } else {
        await api.post('/produtos', payload);
        toast.success('Peça cadastrada!');
      }
      setModal(false);
      setImagemProduto(null);
      setImagemPreview('');
      setRemoverFoto(false);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao salvar');
    } finally {
      setLoading(false);
    }
  }

  async function handleSalvarCategoria(e) {
    e?.preventDefault?.();
    setCategoriaLoading(true);
    try {
      const { data } = await api.post('/produtos/categorias', categoriaForm);
      toast.success('Categoria criada!');
      loadCategorias();
      setForm((prev) => ({ ...prev, categoria_id: String(data.id) }));
      setCategoriaForm({ nome: '', descricao: '' });
      setShowCategoriaInline(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao salvar categoria');
    } finally {
      setCategoriaLoading(false);
    }
  }

  async function handleSalvarAjusteRapido(e) {
    e.preventDefault();
    if (!quickProduto) return;

    setQuickLoading(true);
    try {
      const payload = {
        ...quickProduto,
        estoque_atual: quickTipo === 'estoque' ? Number(quickValor) : Number(quickProduto.estoque_atual ?? 0),
        quantidade_minima: quickTipo === 'minimo' ? Number(quickValor) : Number(quickProduto.quantidade_minima ?? 0),
      };

      await api.put(`/produtos/${quickProduto.id}`, payload);
      toast.success(quickTipo === 'estoque' ? 'Estoque ajustado!' : 'Mínimo ajustado!');
      setQuickModal(false);
      setQuickProduto(null);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao atualizar peça');
    } finally {
      setQuickLoading(false);
    }
  }

  async function handleAlterarStatus(produto) {
    const reativar = produto.ativo === false;

    if (!confirm(reativar ? 'Reativar peça?' : 'Desativar peça?')) return;

    if (reativar) {
      await api.put(`/produtos/${produto.id}`, { ...produto, ativo: true });
      toast.success('Peça reativada');
    } else {
      await api.delete(`/produtos/${produto.id}`);
      toast.success('Peça desativada');
    }

    await load();
  }

  async function duplicarProduto(produto) {
    try {
      const { data: original } = produto.tem_imagem ? await api.get(`/produtos/${produto.id}`) : { data: produto };
      const imagemIncorporada = original.foto_url?.startsWith('data:image/webp;base64,') ? original.foto_url : null;
      setForm({
        ...original,
        nome: `${original.nome} - Cópia`,
        codigo: '',
        codigo_barras: '',
        foto_url: imagemIncorporada ? '' : original.foto_url || '',
        estoque_atual: 0,
        quantidade_minima: original.quantidade_minima ?? 0,
      });
      setImagemProduto(imagemIncorporada);
      setImagemPreview(original.foto_url || '');
      setRemoverFoto(false);
      setEditId(null);
      setModal(true);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Não foi possível duplicar a peça');
    }
  }

  function exportarPecas() {
    const linhas = produtos.map((p) => ({
      Nome: p.nome,
      Codigo: p.codigo || '',
      CodigoBarras: p.codigo_barras || '',
      Categoria: p.categoria_nome || '',
      Marca: p.marca || '',
      Fornecedor: p.fornecedor || '',
      Material: p.material || '',
      Banho: p.banho || '',
      Tamanho: p.tamanho || '',
      Peso: p.peso_gramas || '',
      Unidade: p.unidade || 'UN',
      Preco: Number(p.preco || 0),
      Custo: Number(p.custo || 0),
      Margem: Number(p.preco || 0) - Number(p.custo || 0),
      Estoque: Number(p.estoque_atual || 0),
      Minimo: Number(p.quantidade_minima || 0),
    }));
    const planilha = XLSX.utils.json_to_sheet(linhas);
    const pasta = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pasta, planilha, 'Peças');
    XLSX.writeFile(pasta, `pecas-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  async function importarPecas(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dados = await file.arrayBuffer();
      const pasta = XLSX.read(dados);
      const linhas = XLSX.utils.sheet_to_json(pasta.Sheets[pasta.SheetNames[0]], { defval: '' });
      let importadas = 0;
      for (const linha of linhas) {
        const payload = {
          nome: linha.Nome || linha.nome,
          codigo: linha.Codigo || linha.codigo || '',
          codigo_barras: linha.CodigoBarras || linha.codigo_barras || '',
          categoria_id: null,
          marca: linha.Marca || linha.marca || '',
          fornecedor: linha.Fornecedor || linha.fornecedor || '',
          material: linha.Material || linha.material || '',
          banho: linha.Banho || linha.banho || '',
          tamanho: linha.Tamanho || linha.tamanho || '',
          peso_gramas: Number(linha.Peso || linha.peso || 0),
          unidade: linha.Unidade || linha.unidade || 'UN',
          preco: Number(linha.Preco || linha.preco || 0),
          custo: Number(linha.Custo || linha.custo || 0),
          estoque_atual: Number(linha.Estoque || linha.estoque || 0),
          quantidade_minima: Number(linha.Minimo || linha.minimo || 0),
          descricao: '',
        };
        if (!payload.nome) continue;
        await api.post('/produtos', payload);
        importadas += 1;
      }
      toast.success(`${importadas} peça(s) importada(s)!`);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao importar planilha');
    } finally {
      event.target.value = '';
    }
  }

  async function alterarSelecionados(ativo) {
    if (!selecionados.length) return;
    if (!confirm(`${ativo ? 'Reativar' : 'Desativar'} ${selecionados.length} peça(s)?`)) return;
    try {
      await Promise.all(selecionados.map((id) => ativo
        ? api.put(`/produtos/${id}`, { ...produtos.find((p) => p.id === id), ativo: true })
        : api.delete(`/produtos/${id}`)));
      toast.success('Peças atualizadas!');
      setSelecionados([]);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erro ao atualizar peças');
    }
  }

  function imprimirEtiquetas() {
    const selecionadas = produtos.filter((p) => selecionados.includes(p.id));
    if (!selecionadas.length) {
      toast.error('Selecione pelo menos uma peça');
      return;
    }
    const html = selecionadas.map((p) => `<div style="border:1px dashed #999;padding:12px;width:220px;text-align:center"><strong>${p.nome}</strong><br><small>${p.codigo_barras || p.codigo || ''}</small><br><strong style="font-size:18px">${formatCurrency(p.preco)}</strong></div>`).join('');
    const janela = window.open('', '_blank');
    janela.document.write(`<html><body style="display:flex;flex-wrap:wrap;gap:10px;font-family:sans-serif">${html}</body></html>`);
    janela.document.close();
    janela.print();
  }

  const f = (field) => ({ value: form[field] || '', onChange: (e) => setForm((p) => ({ ...p, [field]: e.target.value })) });
  const fc = (field) => ({ value: categoriaForm[field] || '', onChange: (e) => setCategoriaForm((p) => ({ ...p, [field]: e.target.value })) });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-800">Peças</h1>
        <div className="flex flex-wrap justify-end gap-2">
          <input type="file" accept=".xlsx,.xls" onChange={importarPecas} className="hidden" id="importar-pecas" />
          <label htmlFor="importar-pecas" className="btn-secondary cursor-pointer">Importar Excel</label>
          <button type="button" onClick={exportarPecas} className="btn-secondary">Exportar Excel</button>
          {selecionados.length > 0 && (
            <>
              <button type="button" onClick={() => alterarSelecionados(false)} className="btn-danger">Desativar selecionadas</button>
              <button type="button" onClick={imprimirEtiquetas} className="btn-secondary">Imprimir etiquetas</button>
            </>
          )}
          <button type="button" onClick={() => setScannerOpen((open) => !open)} className="btn-secondary">
            {scannerOpen ? 'Cancelar leitura' : 'Cadastrar com leitor'}
          </button>
          <button type="button" onClick={openNovo} className="btn-primary">+ Nova Peça</button>
        </div>
      </div>

      {scannerOpen && (
        <form onSubmit={handleBarcodeScan} className="card space-y-2">
          <label htmlFor="barcode-reader" className="label">Código de barras</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              ref={barcodeInputRef}
              id="barcode-reader"
              className="input"
              value={barcode}
              onChange={(event) => setBarcode(event.target.value)}
              placeholder="Bipe o código de barras e pressione Enter"
              maxLength={50}
              autoComplete="off"
              disabled={scannerLoading}
            />
            <button type="submit" disabled={scannerLoading} className="btn-primary shrink-0">
              {scannerLoading ? 'Consultando...' : 'Usar código'}
            </button>
          </div>
          <p className="text-sm text-gray-500">
            O leitor deve funcionar como teclado. Depois da leitura, complete os demais dados do produto.
          </p>
        </form>
      )}

      <div className="card">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-6">
          <input className="input" placeholder="Buscar nome, código ou marca..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="input" value={categoriaFiltro} onChange={(e) => setCategoriaFiltro(e.target.value)}>
            <option value="">Todas categorias</option>
            {categorias.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
          <input className="input" placeholder="Fornecedor" value={fornecedorFiltro} onChange={(e) => setFornecedorFiltro(e.target.value)} />
          <select className="input" value={estoqueFiltro} onChange={(e) => setEstoqueFiltro(e.target.value)}>
            <option value="">Todo estoque</option>
            <option value="baixo">Estoque baixo</option>
            <option value="normal">Estoque normal</option>
          </select>
          <select className="input" value={ordem} onChange={(e) => setOrdem(e.target.value)}>
            <option value="">Ordenar</option>
            <option value="nome">Nome</option>
            <option value="estoque">Menor estoque</option>
            <option value="preco">Maior preço</option>
            <option value="margem">Maior margem</option>
          </select>
          <div className="flex gap-2">
            <button type="button" onClick={() => setFiltroAtivo('true')} className={filtroAtivo === 'true' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>
              Ativos
            </button>
            <button type="button" onClick={() => setFiltroAtivo('false')} className={filtroAtivo === 'false' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>
              Inativos
            </button>
            <button type="button" onClick={() => setVisualizacao(visualizacao === 'lista' ? 'cartoes' : 'lista')} className="btn-secondary btn-sm">
              {visualizacao === 'lista' ? 'Cartões' : 'Lista'}
            </button>
          </div>
        </div>
        {visualizacao === 'cartoes' ? (
          <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {produtos.map((p) => (
              <div key={p.id} className="rounded-xl border border-gray-200 p-4">
                {(p.foto_url || p.tem_imagem) && <ProductPhoto produto={p} />}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-gray-800">{p.nome}</h3>
                    <p className="text-xs text-gray-500">{p.codigo || p.codigo_barras || 'Sem código'} · {p.categoria_nome || '-'}</p>
                  </div>
                  <input type="checkbox" checked={selecionados.includes(p.id)} onChange={(e) => setSelecionados((prev) => e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id))} />
                </div>
                <div className="mt-3 flex justify-between text-sm">
                  <span className="font-semibold text-green-600">{formatCurrency(p.preco)}</span>
                  <span className="text-gray-500">Margem: {formatCurrency(Number(p.preco || 0) - Number(p.custo || 0))}</span>
                </div>
                <div className="mt-3 flex justify-between text-xs text-gray-500">
                  <span>Estoque: {p.estoque_atual}</span>
                  <span>Mínimo: {p.quantidade_minima}</span>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button onClick={() => openEditar(p)} className="btn-secondary btn-sm">Editar</button>
                  <button onClick={() => duplicarProduto(p)} className="btn-secondary btn-sm">Duplicar</button>
                  <button onClick={() => duplicarProduto(p)} className="btn-secondary btn-sm">Duplicar</button>
                  <button onClick={() => handleAlterarStatus(p)} className={p.ativo === false ? 'btn-primary btn-sm' : 'btn-danger btn-sm'}>
                    {p.ativo === false ? 'Reativar' : 'Desativar'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50">
              <tr>
                <th className="table-header"><input type="checkbox" checked={produtos.length > 0 && produtos.every((p) => selecionados.includes(p.id))} onChange={(e) => setSelecionados(e.target.checked ? produtos.map((p) => p.id) : [])} /></th>
                <th className="table-header">Código</th>
                <th className="table-header">Nome</th>
                <th className="table-header">Categoria</th>
                <th className="table-header">Material / Banho</th>
                <th className="table-header">Preço</th>
                <th className="table-header">Custo</th>
                <th className="table-header">Margem</th>
                <th className="table-header">Estoque</th>
                <th className="table-header">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {produtos.map((p) => (
                <tr key={p.id} className="hover:bg-gray-50">
                  <td className="table-cell"><input type="checkbox" checked={selecionados.includes(p.id)} onChange={(e) => setSelecionados((prev) => e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id))} /></td>
                  <td className="table-cell text-gray-400">{p.codigo || '-'}</td>
                  <td className="table-cell font-medium">{p.nome}</td>
                  <td className="table-cell">{p.categoria_nome || '-'}</td>
                  <td className="table-cell text-gray-500">
                    {p.material || '-'}{p.banho ? ` · ${p.banho}` : ''}
                    {(p.tamanho || p.peso_gramas) && (
                      <div className="text-xs text-gray-400">
                        {p.tamanho ? `Tam: ${p.tamanho}` : ''}{p.tamanho && p.peso_gramas ? ' · ' : ''}{p.peso_gramas ? `${p.peso_gramas} g` : ''}
                      </div>
                    )}
                  </td>
                  <td className="table-cell text-green-600 font-medium">{formatCurrency(p.preco)}</td>
                  <td className="table-cell text-gray-500">{formatCurrency(p.custo)}</td>
                  <td className="table-cell font-medium text-blue-600">{formatCurrency(Number(p.preco || 0) - Number(p.custo || 0))}</td>
                  <td className="table-cell">
                    <span className={`badge ${classifyStock(Number(p.estoque_atual || 0), Number(p.quantidade_minima || 0)) === 'baixo' ? 'badge-red' : classifyStock(Number(p.estoque_atual || 0), Number(p.quantidade_minima || 0)) === 'atencao' ? 'badge-yellow' : 'badge-green'}`}>
                      {p.estoque_atual} {p.unidade}
                    </span>
                    <div className="mt-1 text-xs text-gray-400">Mínimo: {p.quantidade_minima ?? 0}</div>
                  </td>
                  <td className="table-cell">
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => openEditar(p)} className="btn-secondary btn-sm">Editar</button>
                      <button onClick={() => openAjusteRapido(p, 'estoque')} className="btn-secondary btn-sm">Estoque</button>
                      <button onClick={() => openAjusteRapido(p, 'minimo')} className="btn-secondary btn-sm">Mínimo</button>
                      <button onClick={() => handleAlterarStatus(p)} className={p.ativo === false ? 'btn-primary btn-sm' : 'btn-danger btn-sm'}>
                        {p.ativo === false ? 'Reativar' : 'Desativar'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!produtos.length && <tr><td colSpan={10} className="table-cell text-center text-gray-400 py-8">Nenhuma peça encontrada</td></tr>}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {modal && (
        <Modal title={editId ? 'Editar Peça' : 'Nova Peça'} onClose={() => setModal(false)}>
          <form onSubmit={handleSalvar} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <label className="label">Nome *</label>
                <input className="input" {...f('nome')} required />
              </div>
              <div>
                <label className="label">Código</label>
                <input className="input" maxLength={50} {...f('codigo')} />
              </div>
              <div>
                <label className="label">Unidade</label>
                <select className="input" {...f('unidade')}>
                  {UNIDADES.map((u) => <option key={u}>{u}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Código de barras</label>
                <input className="input" maxLength={80} {...f('codigo_barras')} />
              </div>
              <div>
                <label className="label">Marca</label>
                <input className="input" {...f('marca')} />
              </div>
              <div>
                <label className="label">Fornecedor</label>
                <input className="input" {...f('fornecedor')} />
              </div>
              <div className="col-span-2">
                <label className="label">Foto da peça (URL)</label>
                <input
                  className="input"
                  type="url"
                  placeholder="https://..."
                  value={form.foto_url || ''}
                  onChange={handleFotoUrlChange}
                />
              </div>
              <div className="col-span-2">
                <label className="label">Ou envie uma imagem</label>
                <input
                  ref={imagemInputRef}
                  className="input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleSelecionarImagem}
                  disabled={processandoImagem}
                />
                <p className="mt-1 text-xs text-gray-500">JPG, PNG ou WebP. A imagem será ajustada e salva no cadastro da peça (até 1 MB).</p>
                {processandoImagem && <p className="mt-2 text-sm text-blue-700">Preparando imagem...</p>}
                {imagemPreview && (
                  <div className="mt-3 flex flex-wrap items-start gap-3">
                    <img src={imagemPreview} alt="Pré-visualização da peça" className="h-28 w-28 rounded-lg border object-cover" />
                    <button type="button" className="btn-secondary btn-sm" onClick={limparFoto} disabled={processandoImagem}>Remover imagem</button>
                  </div>
                )}
              </div>
              <div>
                <label className="label">Preço de Venda *</label>
                <input className="input" type="number" step="0.01" min="0" {...f('preco')} required />
              </div>
              <div>
                <label className="label">Custo</label>
                <input className="input" type="number" step="0.01" min="0" {...f('custo')} />
              </div>
              <div className="col-span-2 rounded-lg bg-blue-50 px-4 py-3 text-sm text-blue-700">
                Margem estimada: <strong>{formatCurrency(Number(form.preco || 0) - Number(form.custo || 0))}</strong>
              </div>
              <div>
                <label className="label">Material</label>
                <input className="input" list="materiais-bijuteria" placeholder="Ex: Prata 925" {...f('material')} />
                <datalist id="materiais-bijuteria">
                  {MATERIAIS.map((m) => <option key={m} value={m} />)}
                </datalist>
              </div>
              <div>
                <label className="label">Banho / Cor</label>
                <input className="input" list="banhos-bijuteria" placeholder="Ex: Ouro 18k" {...f('banho')} />
                <datalist id="banhos-bijuteria">
                  {BANHOS.map((b) => <option key={b} value={b} />)}
                </datalist>
              </div>
              <div>
                <label className="label">Tamanho / Medida</label>
                <input className="input" placeholder="Ex: aro 16, 45 cm" {...f('tamanho')} />
              </div>
              <div>
                <label className="label">Peso (g)</label>
                <input className="input" type="number" step="0.01" min="0" {...f('peso_gramas')} />
              </div>
              <div>
                <label className="label">Estoque atual</label>
                <input className="input" type="number" step="0.01" min="0" {...f('estoque_atual')} />
              </div>
              <div>
                <label className="label">Estoque mínimo</label>
                <input className="input" type="number" step="0.01" min="0" {...f('quantidade_minima')} />
              </div>
              <div className="col-span-2">
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label className="label mb-0">Categoria</label>
                  <button type="button" onClick={openNovaCategoria} className="text-sm font-medium text-blue-600 hover:text-blue-700">
                    {showCategoriaInline ? 'Fechar criação rápida' : '+ Nova categoria'}
                  </button>
                </div>
                <select className="input" {...f('categoria_id')}>
                  <option value="">Selecione...</option>
                  {categorias.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
                {showCategoriaInline && (
                  <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50 p-4 space-y-3">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <label className="label">Nome da categoria *</label>
                        <input className="input" {...fc('nome')} required />
                      </div>
                      <div>
                        <label className="label">Descrição</label>
                        <input className="input" {...fc('descricao')} />
                      </div>
                    </div>
                    <div className="flex justify-end gap-3">
                      <button type="button" onClick={() => setShowCategoriaInline(false)} className="btn-secondary btn-sm">Cancelar</button>
                      <button type="button" onClick={handleSalvarCategoria} disabled={categoriaLoading} className="btn-primary btn-sm">
                        {categoriaLoading ? 'Salvando...' : 'Salvar categoria'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div className="col-span-2">
                <label className="label">Descrição</label>
                <textarea className="input" rows={2} {...f('descricao')} />
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" onClick={() => setModal(false)} className="btn-secondary">Cancelar</button>
              <button type="submit" disabled={loading || processandoImagem} className="btn-primary">{loading ? 'Salvando...' : 'Salvar'}</button>
            </div>
          </form>
        </Modal>
      )}

      {quickModal && quickProduto && (
        <Modal
          title={quickTipo === 'estoque' ? `Ajustar estoque - ${quickProduto.nome}` : `Ajustar mínimo - ${quickProduto.nome}`}
          onClose={() => setQuickModal(false)}
          size="sm"
        >
          <form onSubmit={handleSalvarAjusteRapido} className="space-y-4">
            <div>
              <label className="label">{quickTipo === 'estoque' ? 'Novo estoque' : 'Novo mínimo'}</label>
              <input
                className="input"
                type="number"
                min="0"
                step="0.01"
                value={quickValor}
                onChange={(e) => setQuickValor(e.target.value)}
                required
              />
            </div>
            <div className="rounded-lg bg-gray-50 p-4 text-sm text-gray-600 space-y-1">
              <div>Estoque atual: {quickProduto.estoque_atual ?? 0}</div>
              <div>Mínimo atual: {quickProduto.quantidade_minima ?? 0}</div>
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setQuickModal(false)} className="btn-secondary">Cancelar</button>
              <button type="submit" disabled={quickLoading} className="btn-primary">
                {quickLoading ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
