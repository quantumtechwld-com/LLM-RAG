#!/usr/bin/env node
/**
 * Pre-commit guard — impede que `secretHash` / `roleSecretHashes` de
 * configs/<slug>/config.json sejam commitados para o git.
 *
 * Estes campos só devem existir em produção (VPS) e, opcionalmente, em cópias
 * locais usadas para testes/dev — nunca no histórico do repositório.
 * Ver AGENTS.md → secção "REGRA CRÍTICA: config.json em produção".
 *
 * Verifica o conteúdo STAGED (git show :path), não o ficheiro em disco —
 * assim funciona mesmo que o campo exista localmente mas não tenha sido
 * adicionado ao commit.
 */
const { execFileSync } = require('node:child_process')

function stagedConfigFiles() {
  // execFileSync (sem shell) — argumentos passados como array, sem interpolação
  // de string em comando de shell, elimina qualquer risco de injecção mesmo
  // que um nome de ficheiro staged contenha caracteres especiais.
  // NOSONAR(S4036) — 'git' resolvido via PATH é aceitável aqui: script só corre
  // localmente dentro do git hook do próprio developer (que já confia no seu
  // PATH para o git, npm, node, husky, etc.), sem shell:true e sem input de
  // rede/utilizador externo — não há superfície de ataque de PATH hijacking
  // adicional além da que já existe em qualquer `npm install`/`git commit`.
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], { encoding: 'utf8' }) // NOSONAR(S4036)
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^configs\/[^/]+\/config\.json$/.test(l))
}

function main() {
  const files = stagedConfigFiles()
  if (files.length === 0) {
    process.exit(0)
  }

  let blocked = false

  for (const file of files) {
    let staged
    try {
      staged = execFileSync('git', ['show', `:${file}`], { encoding: 'utf8' }) // NOSONAR(S4036)
    } catch {
      // Ficheiro novo sem conteúdo staged legível (não deve acontecer) — ignora.
      continue
    }

    let parsed
    try {
      parsed = JSON.parse(staged)
    } catch {
      // Não é JSON válido — deixa o resto do pipeline (lint/tsc) apanhar isso.
      continue
    }

    const offenders = []
    if (parsed.secretHash) offenders.push('secretHash')
    if (parsed.roleSecretHashes) offenders.push('roleSecretHashes')

    if (offenders.length > 0) {
      blocked = true
      console.error(
        `\n❌ COMMIT BLOQUEADO — ${file} tem ${offenders.join(' e ')} staged.\n` +
          `   Estes campos são exclusivos do VPS de produção e nunca devem ir para o git.\n` +
          `   Remove-os antes de commitar (git restore --staged / editar o ficheiro):\n` +
          `     node -e "const fs=require('fs');const p='${file}';const c=JSON.parse(fs.readFileSync(p,'utf8'));delete c.secretHash;delete c.roleSecretHashes;fs.writeFileSync(p,JSON.stringify(c,null,2)+'\\n');"\n` +
          `   Ver AGENTS.md → 'REGRA CRÍTICA: config.json em produção' para mais contexto.\n`
      )
    }
  }

  process.exit(blocked ? 1 : 0)
}

main()
