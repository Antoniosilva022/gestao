# Sistema de Gestão para Loja de Bijuterias

Sistema completo de gestão para loja de bijuterias e semijoias, com React + Node.js + PostgreSQL.

## Módulos
- Dashboard com gráficos e KPIs
- Clientes
- Peças e Categorias (brincos, colares, anéis, pulseiras, etc.)
- Vendas e PDV
- Controle de Estoque
- Financeiro (contas a pagar/receber)
- Funcionários / RH
- Usuários e controle de acesso (admin/gerente/operador)

Cada peça possui atributos próprios do segmento: material, banho/cor, tamanho/medida e peso em gramas.

No cadastro de peças, use **Cadastrar com leitor** para bipar o código com um leitor USB ou Bluetooth configurado como teclado. O sistema busca o código na empresa: se o produto já existir, abre seus dados para edição; se ainda não estiver cadastrado, inicia um novo cadastro com o código preenchido. O cadastro manual continua disponível em **+ Nova Peça**.

## Como rodar

### 1. Banco de dados (com Docker)
```bash
docker compose --env-file backend/.env up -d --build
```
Ou configure um PostgreSQL local e ajuste o `.env`.

O frontend da stack Docker fica em `http://localhost:8080`. Para evitar conflito com serviços locais, defina `BACKEND_PORT` e `FRONTEND_PORT` antes de executar o comando.

### 2. Backend
```bash
cd backend
npm install
cp .env.example .env
# Edite o .env com suas configurações de banco, defina um JWT_SECRET forte
npm run migrate
npm run dev
```

Para executar o frontend em outro endereço, ajuste `CORS_ORIGIN` no `.env` do backend. Separe várias origens por vírgulas.

### Usar no localhost o mesmo banco remoto

O frontend local chama a API local (`http://localhost:3001/api`), e o backend pode conectar essa API ao PostgreSQL do servidor. No `backend/.env` desta máquina, mantenha `NODE_ENV=development` e configure **uma** das opções:

- Defina `DATABASE_URL` com a URL externa de conexão do PostgreSQL remoto; ou
- Configure `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` e `DB_PASSWORD` com os dados do banco remoto.

Se o provedor exigir TLS/SSL, defina `DB_SSL=true`. Depois, reinicie o backend (`npm run dev`). Não compartilhe nem publique a URL ou a senha do banco. Com essa configuração, alterações feitas no localhost serão gravadas no banco remoto compartilhado; confirme que deseja isso antes de usar.

### Banco PostgreSQL no Render
Configure `DATABASE_URL` nas variáveis de ambiente do serviço do backend usando a URL fornecida pelo Render. Para criar/atualizar as tabelas e inserir o usuário administrador inicial quando ele ainda não existir, execute `npm run migrate` no diretório `backend` com essa variável configurada. O comando não cria bancos no Render: o banco deve existir previamente.

Após a migração, o acesso inicial é `admin@empresa.com` / `admin123`, somente se esse usuário ainda não tiver sido cadastrado. A migração não redefine a senha de uma conta já existente. Altere a senha inicial após entrar.

### Backup e restauração do PostgreSQL

Com `pg_dump` e `pg_restore` instalados e o banco configurado no `.env`, execute `npm run backup` dentro de `backend`. Os arquivos customizados são gravados em `backend/backups/` (ignorado pelo Git); configure `BACKUP_DIR` para um volume persistente ou destino protegido, pois o disco de serviços hospedados pode ser temporário.

Restauração substitui objetos do banco de destino. Teste primeiro em um banco separado, confira o arquivo e configure o mesmo destino em `DATABASE_URL`/`DB_*`. A confirmação precisa corresponder exatamente ao host e nome do banco:

```powershell
$env:RESTORE_CONFIRM = "RESTAURAR db.exemplo.com/minha_base"
npm run restore -- "D:\backups\minha_base.dump"
```

O comando recusa a execução sem a confirmação explícita. Não execute restauração em produção sem validar o destino e preservar um backup atual.

### Publicar o frontend no Render
O arquivo `render.yaml` configura um Static Site para a pasta `frontend`, com build `npm ci && npm run build`, publicação de `dist` e rewrite para suportar as rotas do React. No Render, crie um Blueprint a partir deste repositório e aplique a configuração. O frontend usará a API definida em `VITE_API_URL`.

Depois que o Static Site for criado, copie a URL pública dele e defina essa URL, sem barra no final, como `CORS_ORIGIN` nas variáveis do serviço backend já existente. O backend precisa permitir a origem do frontend para que o navegador consiga chamar a API.

### Pagamentos online pelo Mercado Pago

O checkout hospedado do Mercado Pago pode ser iniciado na tela **Nova Venda** selecionando **Mercado Pago**. A tela do provedor oferece os meios habilitados para a conta, incluindo Pix, cartão e boleto quando disponíveis. Configure `MERCADO_PAGO_SANDBOX=true` para usar o checkout de teste ou `false` para produção; o prefixo do Access Token não determina o ambiente. A confirmação da venda e do financeiro depende do webhook, não do retorno do navegador.

#### Testar localmente com Cloudflare Quick Tunnel (Windows)

Use quatro terminais PowerShell separados. Inicie primeiro o backend e o frontend:

```powershell
# Terminal 1: backend
Set-Location .\backend
npm run dev
```

```powershell
# Terminal 2: frontend
Set-Location .\frontend
npm run dev
```

Em mais dois terminais, crie um túnel para cada serviço:

```powershell
# Terminal 3: webhook/backend
cloudflared tunnel --url http://localhost:3001
```

```powershell
# Terminal 4: retorno/frontend
cloudflared tunnel --url http://localhost:5173
```

Copie a URL HTTPS exibida em cada terminal. No `backend/.env`, configure:

```env
MERCADO_PAGO_SANDBOX=true
MERCADO_PAGO_NOTIFICATION_URL=https://<URL-do-tunel-3001>/api/mercado-pago/webhook
FRONTEND_URL=https://<URL-do-tunel-5173>
```

No painel do Mercado Pago, em **Teste > Configuração de webhooks**, use a URL do backend terminada em `/api/mercado-pago/webhook` e habilite o evento **Payments**. Copie a assinatura secreta para `MERCADO_PAGO_WEBHOOK_SECRET` no backend. Não use a URL do frontend como webhook.

Os Quick Tunnels são temporários e destinados a testes. Mantenha os quatro terminais abertos; se um túnel for reiniciado, atualize a variável correspondente e, se mudou o túnel do backend, atualize também a URL no painel do Mercado Pago. Reinicie o backend depois de alterar o `.env`. Não use credenciais de produção com esses túneis.

1. Crie uma aplicação em [Suas integrações do Mercado Pago](https://www.mercadopago.com.br/developers/panel/app) e copie o Access Token de teste para validar a integração. Para produção, use as credenciais de produção.
2. Configure no ambiente do backend: `MERCADO_PAGO_ACCESS_TOKEN`, `MERCADO_PAGO_WEBHOOK_SECRET`, `MERCADO_PAGO_NOTIFICATION_URL` (URL pública HTTPS terminada em `/api/mercado-pago/webhook`), `FRONTEND_URL` (URL do frontend, sem barra final) e `MERCADO_PAGO_SANDBOX=true` para teste ou `false` para produção. Credenciais de teste também podem começar com `APP_USR`; confirme o ambiente selecionado no painel antes de configurar.
3. Na aplicação do Mercado Pago, configure Webhooks para o evento **Payments** e use a mesma URL definida em `MERCADO_PAGO_NOTIFICATION_URL`. Copie a assinatura secreta gerada para `MERCADO_PAGO_WEBHOOK_SECRET`. Não coloque Access Token ou assinatura no frontend, no Git ou em mensagens.
4. Execute `npm run migrate` no backend apontando para o banco correto para criar a tabela de tentativas online. Faça backup e confirme o destino antes de executar a migração em banco compartilhado ou produção.

O checkout expira após 24 horas. Enquanto estiver ativo, a venda não pode ser editada/cancelada e o pagamento manual da conta fica bloqueado para evitar duplicidade. Eventos aprovados são registrados no histórico financeiro; estornos integrais e chargebacks recebidos pelo webhook geram lançamentos compensatórios. Se um pagamento aprovado não corresponder ao saldo da conta, ele fica marcado para revisão, sem alterar o saldo automaticamente.

### 3. Frontend
```bash
cd frontend
npm install
npm run dev
```

Acesse: **http://localhost:5173**

Painel e produtos exibem uma mensagem clara quando a API falha. Dados demonstrativos só são usados se `VITE_DEMO_MODE=true` estiver explicitamente configurado no ambiente do frontend.

## Login padrão
- **Email:** admin@empresa.com
- **Senha:** admin123

## Estrutura
```
sass/
├── backend/          # Node.js + Express + PostgreSQL
│   └── src/
│       ├── config/
│       ├── controllers/
│       ├── database/
│       ├── middleware/
│       └── routes/
├── frontend/         # React + Vite + Tailwind CSS
│   └── src/
│       ├── components/
│       ├── context/
│       ├── pages/
│       ├── services/
│       └── utils/
└── docker-compose.yml
```
