const bcrypt = require('bcryptjs')
const crypto = require('crypto')
const fs = require('fs')

const pass = crypto.randomBytes(16).toString('hex')
bcrypt.hash(pass, 12).then(hash => {
  console.log('=== GUARDAR (admin demo-engine) ===')
  console.log('ADMIN_PASS=' + pass)
  console.log('===================================')

  // Adicionar ao config.json do tenant cmp
  const configPath = '/home/deploy/demo-engine/configs/cmp/config.json'
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  if (!config.roleSecretHashes) config.roleSecretHashes = {}
  config.roleSecretHashes.knowledge_manager = hash
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n')
  console.log('Hash guardado em config.json (roleSecretHashes.knowledge_manager)')
})
