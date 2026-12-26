const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { databaseEnvironment } = require('./backup');

function runRestore() {
  const backupFile = process.argv[2];
  if (!backupFile) throw new Error('Informe o caminho do arquivo .dump');
  const absoluteFile = require('node:path').resolve(backupFile);
  if (!fs.statSync(absoluteFile).isFile()) throw new Error('O backup informado não é um arquivo');

  const env = databaseEnvironment();
  const target = `${env.PGHOST}/${env.PGDATABASE}`;
  const confirmation = `RESTAURAR ${target}`;
  if (process.env.RESTORE_CONFIRM !== confirmation) {
    throw new Error(`Restauração cancelada. Para confirmar, defina RESTORE_CONFIRM="${confirmation}"`);
  }

  const binary = process.env.PG_RESTORE_BIN || 'pg_restore';
  const result = spawnSync(binary, [
    '--exit-on-error',
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-acl',
    '--dbname',
    env.PGDATABASE,
    absoluteFile,
  ], { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`pg_restore terminou com código ${result.status}`);
  console.log(`Restauração concluída em ${target}`);
}

if (require.main === module) {
  try {
    runRestore();
  } catch (error) {
    console.error(`Falha na restauração: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { runRestore };
