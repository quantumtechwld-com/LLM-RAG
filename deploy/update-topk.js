const fs = require('fs');
const p = '/home/deploy/demo-engine/configs/cmp/config.json';
const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
fs.copyFileSync(p, p + '.bak');
cfg.rag.topK = 5;
fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
const v = JSON.parse(fs.readFileSync(p, 'utf8'));
if (!v.secretHash) {
  fs.copyFileSync(p + '.bak', p);
  console.error('ERRO: secretHash perdido — revertido');
  process.exit(1);
}
console.log('OK topK:', v.rag.topK, '| secretHash presente | roleSecretHashes:', Object.keys(v.roleSecretHashes || {}).join(',') || 'ausente');
