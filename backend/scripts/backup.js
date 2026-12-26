const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function databaseEnvironment(env = process.env) {
  const result = { ...env };
  if (env.DATABASE_URL) {
    const url = new URL(env.DATABASE_URL);
    result.PGHOST = decodeURIComponent(url.hostname);
    result.PGPORT = url.port || '5432';
    result.PGDATABASE = decodeURIComponent(url.pathname.replace(/^\//, ''));
    result.PGUSER = decodeURIComponent(url.username);
    result.PGPASSWORD = decodeURIComponent(url.password);
    const sslmode = url.searchParams.get('sslmode');
    if (sslmode) result.PGSSLMODE = sslmode;
    else if (env.DB_SSL === 'true') result.PGSSLMODE = 'require';
  } else {
    result.PGHOST = env.DB_HOST;
    result.PGPORT = env.DB_PORT || '5432';
    result.PGDATABASE = env.DB_NAME;
    result.PGUSER = env.DB_USER;
    result.PGPASSWORD = env.DB_PASSWORD;
    if (env.DB_SSL === 'true') result.PGSSLMODE = 'require';
  }
  if (!result.PGHOST || !result.PGDATABASE || !result.PGUSER) {
    throw new Error('Configure DATABASE_URL ou DB_HOST, DB_NAME e DB_USER');
  }
  return result;
}

function runBackup() {
  const env = databaseEnvironment();
  const binary = process.env.PG_DUMP_BIN || 'pg_dump';
  const outputDirectory = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups'));
  fs.mkdirSync(outputDirectory, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const databaseName = env.PGDATABASE.replace(/[^A-Za-z0-9._-]/g, '_');
  const outputFile = path.join(outputDirectory, `${databaseName}-${timestamp}.dump`);
  const result = spawnSync(binary, ['--format=custom', '--no-owner', '--file', outputFile], {
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`pg_dump terminou com código ${result.status}`);
  console.log(`Backup criado: ${outputFile}`);
}

if (require.main === module) {
  try {
    runBackup();
  } catch (error) {
    console.error(`Falha no backup: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { databaseEnvironment, runBackup };
