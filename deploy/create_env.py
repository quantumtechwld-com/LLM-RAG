#!/usr/bin/env python3
import secrets, os

app_pass = open('/root/.demo_engine_creds').read().split('APP=')[1].strip()
jwt_a = secrets.token_hex(32)
jwt_r = secrets.token_hex(32)

env_content = f"""NODE_ENV=production
PORT=3001
MONGODB_URI=mongodb://demoengine:{app_pass}@127.0.0.1:27017/demo-engine?authSource=demo-engine
OPENAI_API_KEY=SUBSTITUIR
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
OPENAI_CHAT_MODEL=gpt-4o-mini
CORS_ORIGIN=https://demo.quantumtechwld.com
CONFIGS_DIR=/home/deploy/demo-engine/configs
JWT_ACCESS_SECRET={jwt_a}
JWT_REFRESH_SECRET={jwt_r}
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d
MONGODB_VECTOR_INDEX=
NOTIFICATIONS_ENABLED=false
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_WHATSAPP_FROM=whatsapp:+14155238886
"""

env_path = '/home/deploy/demo-engine/.env'
with open(env_path, 'w') as f:
    f.write(env_content)
os.chmod(env_path, 0o600)
print(f'.env criado OK - pass={app_pass[:4]}... jwt={jwt_a[:6]}...')
