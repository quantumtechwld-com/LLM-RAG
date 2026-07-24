const fs = require('fs');
const p = '/home/deploy/demo-engine/configs/cmp/config.json';
const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
fs.copyFileSync(p, p + '.bak');
const O = 'Responde sempre em português europeu, de forma cordial, clara e profissional.';
const N = 'Responde sempre na língua em que o utilizador escrever. Se o utilizador escrever em inglês, responde em inglês. Se escrever em português, responde em português europeu. Mantém sempre um tom cordial, claro e profissional.';
if (!cfg.persona.systemPrompt.includes(O)) {
  console.log('Config ja actualizado ou string diverge — sem alteracoes');
  process.exit(0);
}
cfg.persona.systemPrompt = cfg.persona.systemPrompt.replace(O, N);
fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
const v = JSON.parse(fs.readFileSync(p, 'utf8'));
if (!v.secretHash) {
  fs.copyFileSync(p + '.bak', p);
  console.error('ERRO: secretHash perdido - revertido');
  process.exit(1);
}
console.log('OK: config bilingual aplicado, secretHash presente');
