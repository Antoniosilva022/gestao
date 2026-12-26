require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { Client } = require('pg');
const { pool } = require('../config/database');

async function ensureDatabaseExists() {
  if (process.env.DATABASE_URL) {
    return;
  }

  const databaseName = process.env.DB_NAME;

  if (!databaseName) {
    throw new Error('DB_NAME não definido no arquivo .env');
  }

  const client = new Client({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: 'postgres',
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });

  await client.connect();

  try {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);

    if (result.rowCount === 0) {
      await client.query(`CREATE DATABASE "${databaseName.replace(/"/g, '""')}"`);
      console.log(`Banco de dados "${databaseName}" criado com sucesso`);
    }
  } finally {
    await client.end();
  }
}

const migrations = `
CREATE TABLE IF NOT EXISTS empresas (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(150) NOT NULL,
  slug VARCHAR(120) UNIQUE,
  ativo BOOLEAN DEFAULT true,
  criado_em TIMESTAMP DEFAULT NOW()
);

INSERT INTO empresas (id, nome, slug, ativo)
VALUES (1, 'Bijuteria Demo', 'bijuteria-demo', true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS usuarios (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(150) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  senha VARCHAR(255) NOT NULL,
  perfil VARCHAR(20) DEFAULT 'operador' CHECK (perfil IN ('admin', 'gerente', 'operador')),
  ativo BOOLEAN DEFAULT true,
  criado_em TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clientes (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(150) NOT NULL,
  email VARCHAR(150),
  telefone VARCHAR(20),
  cpf_cnpj VARCHAR(20),
  endereco TEXT,
  cidade VARCHAR(100),
  estado VARCHAR(2),
  cep VARCHAR(10),
  ativo BOOLEAN DEFAULT true,
  criado_em TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categorias (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(100) NOT NULL,
  descricao TEXT,
  criado_em TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS produtos (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(150) NOT NULL,
  descricao TEXT,
  preco NUMERIC(10,2) NOT NULL DEFAULT 0,
  custo NUMERIC(10,2) DEFAULT 0,
  unidade VARCHAR(20) DEFAULT 'UN',
  categoria_id INTEGER REFERENCES categorias(id),
  codigo VARCHAR(50) UNIQUE,
  material VARCHAR(80),
  banho VARCHAR(80),
  tamanho VARCHAR(40),
  peso_gramas NUMERIC(10,2),
  ativo BOOLEAN DEFAULT true,
  criado_em TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS estoque (
  id SERIAL PRIMARY KEY,
  produto_id INTEGER UNIQUE REFERENCES produtos(id) ON DELETE CASCADE,
  quantidade NUMERIC(10,3) DEFAULT 0,
  quantidade_minima NUMERIC(10,3) DEFAULT 0,
  atualizado_em TIMESTAMP DEFAULT NOW()
);

ALTER TABLE estoque
  ALTER COLUMN quantidade TYPE NUMERIC(10,3) USING quantidade::NUMERIC(10,3),
  ALTER COLUMN quantidade_minima TYPE NUMERIC(10,3) USING quantidade_minima::NUMERIC(10,3);

CREATE TABLE IF NOT EXISTS movimentacoes_estoque (
  id SERIAL PRIMARY KEY,
  produto_id INTEGER REFERENCES produtos(id),
  tipo VARCHAR(10) CHECK (tipo IN ('entrada', 'saida')),
  quantidade NUMERIC(10,3) NOT NULL,
  motivo VARCHAR(100),
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TIMESTAMP DEFAULT NOW()
);

ALTER TABLE movimentacoes_estoque ADD COLUMN IF NOT EXISTS estornado BOOLEAN DEFAULT false;

CREATE TABLE IF NOT EXISTS vendas (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER REFERENCES clientes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  status VARCHAR(20) DEFAULT 'aberta' CHECK (status IN ('aberta', 'fechada', 'cancelada')),
  subtotal NUMERIC(10,2) DEFAULT 0,
  desconto NUMERIC(10,2) DEFAULT 0,
  total NUMERIC(10,2) DEFAULT 0,
  forma_pagamento VARCHAR(30),
  observacoes TEXT,
  criado_em TIMESTAMP DEFAULT NOW()
);

ALTER TABLE vendas ADD COLUMN IF NOT EXISTS numero VARCHAR(30);
ALTER TABLE vendas ADD COLUMN IF NOT EXISTS atualizado_em TIMESTAMP DEFAULT NOW();
ALTER TABLE vendas ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(100);

DO $$
DECLARE venda_row RECORD;
BEGIN
  FOR venda_row IN
    SELECT id, empresa_id, criado_em
    FROM vendas
    WHERE numero IS NULL
    ORDER BY id
  LOOP
    UPDATE vendas
    SET numero = 'VND-' || EXTRACT(YEAR FROM venda_row.criado_em)::int || '-' ||
                 LPAD(venda_row.id::text, 6, '0')
    WHERE id = venda_row.id AND empresa_id = venda_row.empresa_id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS ux_vendas_empresa_numero
ON vendas (empresa_id, numero);

CREATE TABLE IF NOT EXISTS itens_venda (
  id SERIAL PRIMARY KEY,
  venda_id INTEGER REFERENCES vendas(id) ON DELETE CASCADE,
  produto_id INTEGER REFERENCES produtos(id),
  quantidade NUMERIC(10,3) NOT NULL,
  preco_unitario NUMERIC(10,2) NOT NULL,
  desconto NUMERIC(10,2) DEFAULT 0,
  total NUMERIC(10,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS funcionarios (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(150) NOT NULL,
  email VARCHAR(150),
  cpf VARCHAR(14),
  telefone VARCHAR(20),
  cargo VARCHAR(100),
  departamento VARCHAR(100),
  salario NUMERIC(10,2),
  data_admissao DATE,
  data_demissao DATE,
  status VARCHAR(20) DEFAULT 'ativo' CHECK (status IN ('ativo', 'inativo', 'ferias', 'afastado')),
  criado_em TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contas (
  id SERIAL PRIMARY KEY,
  tipo VARCHAR(10) CHECK (tipo IN ('pagar', 'receber')),
  descricao VARCHAR(200) NOT NULL,
  valor NUMERIC(10,2) NOT NULL,
  vencimento DATE NOT NULL,
  pagamento DATE,
  status VARCHAR(15) DEFAULT 'pendente' CHECK (status IN ('pendente', 'pago', 'cancelado', 'vencido')),
  categoria VARCHAR(100),
  cliente_id INTEGER REFERENCES clientes(id),
  funcionario_id INTEGER REFERENCES funcionarios(id),
  venda_id INTEGER REFERENCES vendas(id),
  observacoes TEXT,
  criado_em TIMESTAMP DEFAULT NOW()
);

ALTER TABLE contas ADD COLUMN IF NOT EXISTS valor_pago NUMERIC(10,2) DEFAULT 0;
ALTER TABLE contas ADD COLUMN IF NOT EXISTS forma_pagamento VARCHAR(30);
ALTER TABLE contas ADD COLUMN IF NOT EXISTS recorrente BOOLEAN DEFAULT false;
ALTER TABLE contas ADD COLUMN IF NOT EXISTS intervalo_dias INTEGER;
ALTER TABLE contas ADD COLUMN IF NOT EXISTS recorrencia_tipo VARCHAR(15) DEFAULT 'dias';
ALTER TABLE contas ADD COLUMN IF NOT EXISTS conta_origem_id INTEGER REFERENCES contas(id);

-- Pilar 1: multiempresa (tenant)
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE categorias ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE estoque ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE movimentacoes_estoque ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE vendas ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE itens_venda ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE funcionarios ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE contas ADD COLUMN IF NOT EXISTS empresa_id INTEGER;

-- Atributos de bijuteria
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS material VARCHAR(80);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS banho VARCHAR(80);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS tamanho VARCHAR(40);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS peso_gramas NUMERIC(10,2);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS foto_url TEXT;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS marca VARCHAR(120);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS fornecedor VARCHAR(150);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS codigo_barras VARCHAR(80);

UPDATE usuarios SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE clientes SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE categorias SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE produtos SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE estoque SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE movimentacoes_estoque SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE vendas SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE itens_venda SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE funcionarios SET empresa_id = 1 WHERE empresa_id IS NULL;
UPDATE contas SET empresa_id = 1 WHERE empresa_id IS NULL;

ALTER TABLE usuarios ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE clientes ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE categorias ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE produtos ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE estoque ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE movimentacoes_estoque ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE vendas ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE itens_venda ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE funcionarios ALTER COLUMN empresa_id SET DEFAULT 1;
ALTER TABLE contas ALTER COLUMN empresa_id SET DEFAULT 1;

ALTER TABLE usuarios ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE clientes ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE categorias ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE produtos ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE estoque ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE movimentacoes_estoque ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE vendas ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE itens_venda ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE funcionarios ALTER COLUMN empresa_id SET NOT NULL;
ALTER TABLE contas ALTER COLUMN empresa_id SET NOT NULL;

DO $$
BEGIN
  INSERT INTO categorias (empresa_id, nome, descricao)
  SELECT 1, cat.nome, cat.descricao
  FROM (
    VALUES
      ('Brincos', 'Brincos de argola, ear cuff, pressão e furo'),
      ('Colares', 'Colares, gargantilhas e chokers'),
      ('Correntes', 'Correntes avulsas e cordões'),
      ('Pingentes', 'Pingentes e berloques'),
      ('Anéis', 'Anéis lisos, solitários e falanges'),
      ('Pulseiras', 'Pulseiras rígidas, elos e de couro'),
      ('Braceletes', 'Braceletes e algemas'),
      ('Tornozeleiras', 'Tornozeleiras e pulseiras de pé'),
      ('Piercings', 'Piercings de orelha, nariz e corpo'),
      ('Conjuntos', 'Kits e conjuntos combinados'),
      ('Relógios', 'Relógios femininos e masculinos'),
      ('Acessórios de Cabelo', 'Presilhas, tiaras, xuxinhas e bicos de pato'),
      ('Bolsas e Carteiras', 'Bolsas, clutches e carteiras'),
      ('Óculos', 'Óculos de sol e armações'),
      ('Semijoias', 'Peças folheadas com garantia estendida'),
      ('Prata 925', 'Peças em prata de lei'),
      ('Aço Inoxidável', 'Peças em aço antialérgico'),
      ('Pedras Naturais', 'Peças com quartzo, ágata e cristais'),
      ('Infantil', 'Bijuterias infantis e antialérgicas'),
      ('Masculino', 'Linha masculina de acessórios'),
      ('Embalagens', 'Caixinhas, saquinhos e sacolas'),
      ('Expositores', 'Displays, mostruários e organizadores'),
      ('Insumos e Reparos', 'Fechos, argolas, fios e itens de conserto'),
      ('Limpeza e Conservação', 'Flanelas, banhos e produtos de limpeza')
  ) AS cat(nome, descricao)
  WHERE NOT EXISTS (
    SELECT 1 FROM categorias c
    WHERE c.empresa_id = 1 AND c.nome = cat.nome
  );
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'usuarios_empresa_id_fkey') THEN
    ALTER TABLE usuarios ADD CONSTRAINT usuarios_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clientes_empresa_id_fkey') THEN
    ALTER TABLE clientes ADD CONSTRAINT clientes_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'categorias_empresa_id_fkey') THEN
    ALTER TABLE categorias ADD CONSTRAINT categorias_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'produtos_empresa_id_fkey') THEN
    ALTER TABLE produtos ADD CONSTRAINT produtos_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'estoque_empresa_id_fkey') THEN
    ALTER TABLE estoque ADD CONSTRAINT estoque_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'movimentacoes_estoque_empresa_id_fkey') THEN
    ALTER TABLE movimentacoes_estoque ADD CONSTRAINT movimentacoes_estoque_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vendas_empresa_id_fkey') THEN
    ALTER TABLE vendas ADD CONSTRAINT vendas_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'itens_venda_empresa_id_fkey') THEN
    ALTER TABLE itens_venda ADD CONSTRAINT itens_venda_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'funcionarios_empresa_id_fkey') THEN
    ALTER TABLE funcionarios ADD CONSTRAINT funcionarios_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contas_empresa_id_fkey') THEN
    ALTER TABLE contas ADD CONSTRAINT contas_empresa_id_fkey FOREIGN KEY (empresa_id) REFERENCES empresas(id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS itens_venda_historico (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  venda_id INTEGER NOT NULL REFERENCES vendas(id),
  produto_id INTEGER NOT NULL REFERENCES produtos(id),
  quantidade NUMERIC(10,3) NOT NULL,
  preco_unitario NUMERIC(10,2) NOT NULL,
  desconto NUMERIC(10,2) DEFAULT 0,
  total NUMERIC(10,2) NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  acao VARCHAR(30) NOT NULL,
  alterado_em TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_itens_venda_historico_empresa_venda
  ON itens_venda_historico (empresa_id, venda_id, alterado_em DESC);

-- Pilar 2: unicidade por empresa
ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_email_key;
ALTER TABLE produtos DROP CONSTRAINT IF EXISTS produtos_codigo_key;

CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_empresa_email ON usuarios (empresa_id, email);
CREATE UNIQUE INDEX IF NOT EXISTS ux_produtos_empresa_codigo ON produtos (empresa_id, codigo) WHERE codigo IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_vendas_empresa_idempotency
  ON vendas (empresa_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS pagamentos_contas (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  conta_id INTEGER NOT NULL REFERENCES contas(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  valor NUMERIC(10,2) NOT NULL CHECK (valor <> 0),
  data_pagamento DATE NOT NULL,
  forma_pagamento VARCHAR(30),
  observacoes TEXT,
  idempotency_key VARCHAR(100),
  reverte_pagamento_id BIGINT REFERENCES pagamentos_contas(id),
  criado_em TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_pagamentos_empresa_idempotency
  ON pagamentos_contas (empresa_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_pagamentos_reversao
  ON pagamentos_contas (reverte_pagamento_id) WHERE reverte_pagamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pagamentos_empresa_conta_data
  ON pagamentos_contas (empresa_id, conta_id, data_pagamento DESC);

CREATE TABLE IF NOT EXISTS pagamentos_online (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  venda_id INTEGER NOT NULL REFERENCES vendas(id),
  conta_id INTEGER NOT NULL REFERENCES contas(id),
  provider VARCHAR(30) NOT NULL,
  external_reference VARCHAR(150) NOT NULL UNIQUE,
  preference_id VARCHAR(100),
  payment_id VARCHAR(100),
  status VARCHAR(40) NOT NULL,
  valor NUMERIC(10,2) NOT NULL CHECK (valor > 0),
  checkout_url TEXT,
  expira_em TIMESTAMPTZ NOT NULL,
  observacoes TEXT,
  criado_em TIMESTAMP NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_pagamentos_online_provider_payment
  ON pagamentos_online (provider, payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pagamentos_online_empresa_venda
  ON pagamentos_online (empresa_id, venda_id, criado_em DESC);

CREATE OR REPLACE FUNCTION impedir_alteracao_pagamento_conta()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Lançamentos financeiros são imutáveis; registre um estorno';
END;
$$;
DROP TRIGGER IF EXISTS trg_pagamentos_contas_imutaveis ON pagamentos_contas;
CREATE TRIGGER trg_pagamentos_contas_imutaveis
  BEFORE UPDATE OR DELETE ON pagamentos_contas
  FOR EACH ROW EXECUTE FUNCTION impedir_alteracao_pagamento_conta();

INSERT INTO pagamentos_contas (empresa_id, conta_id, valor, data_pagamento, forma_pagamento, observacoes)
SELECT c.empresa_id, c.id, c.valor_pago,
       COALESCE(c.pagamento::date, CURRENT_DATE),
       c.forma_pagamento, 'Saldo pago anterior à implantação do histórico'
FROM contas c
WHERE COALESCE(c.valor_pago, 0) > 0
  AND NOT EXISTS (
    SELECT 1 FROM pagamentos_contas p
    WHERE p.empresa_id = c.empresa_id AND p.conta_id = c.id
  );

-- Pilar 3: índices de performance
CREATE INDEX IF NOT EXISTS idx_clientes_empresa_id ON clientes (empresa_id);
CREATE INDEX IF NOT EXISTS idx_produtos_empresa_id ON produtos (empresa_id);
CREATE INDEX IF NOT EXISTS idx_vendas_empresa_data ON vendas (empresa_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_contas_empresa_status_vencimento ON contas (empresa_id, status, vencimento);

-- Pilar 4: trilha de auditoria base
CREATE TABLE IF NOT EXISTS auditoria_eventos (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  entidade VARCHAR(80) NOT NULL,
  entidade_id VARCHAR(80),
  acao VARCHAR(30) NOT NULL,
  dados_antes JSONB,
  dados_depois JSONB,
  criado_em TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auditoria_empresa_data ON auditoria_eventos (empresa_id, criado_em DESC);

-- Seed: usuário admin padrão (senha: admin123)
INSERT INTO usuarios (empresa_id, nome, email, senha, perfil)
VALUES (1, 'Administrador', 'admin@empresa.com', '$2a$10$MYhWkSU/7E8KWjP88MkuuO5rGC2L.Y0CnO1t9EbVHxGANrejU4UpC', 'admin')
ON CONFLICT DO NOTHING;
`;

async function migrate() {
  try {
    await ensureDatabaseExists();
    await pool.query(migrations);
    console.log('Migrações executadas com sucesso!');
  } catch (err) {
    console.error('Erro ao executar migrações:', err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

migrate();
