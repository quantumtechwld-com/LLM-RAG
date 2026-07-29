'use strict'

/**
 * PM2 ecosystem config — produção (HostGator VPS)
 * Iniciar: pm2 start deploy/ecosystem.config.cjs --env production
 * Monitorar: pm2 monit
 * Logs:  pm2 logs demo-engine
 */
module.exports = {
  apps: [
    {
      name: 'demo-engine',
      script: './server/dist/server/src/server.js',
      cwd: '/home/deploy/demo-engine',

      // Processo único — escala horizontal futura via nginx upstream
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      ignore_watch: ['node_modules', 'logs', '*.log'],

      env_production: {
        NODE_ENV: 'production',
        PORT: 3001,
        HOST: '127.0.0.1',
      },

      // Logs
      error_file: '/var/log/demo-engine/error.log',
      out_file:   '/var/log/demo-engine/access.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,

      // Resiliência e graceful shutdown
      max_memory_restart: '400M',
      kill_timeout: 5000,          // 5s para fechar ligações abertas antes de SIGKILL
      wait_ready: true,            // aguarda sinal 'ready' do processo antes de considerar online
      listen_timeout: 15000,       // timeout para o processo enviar 'ready'
      restart_delay: 4000,
      max_restarts: 10,
      min_uptime: '15s',           // restart conta como crash se morrer antes de 15s
      exp_backoff_restart_delay: 100,

      // Auto-restart diário às 4h (limpa memória, roda com fresh state)
      cron_restart: '0 4 * * *',
    },
    {
      // ── Cron job: lembretes de consulta (18h UTC diariamente) ───────────────
      name: 'demo-engine-reminders',
      script: './server/dist/server/src/scripts/cron-scheduler.js',
      cwd: '/home/deploy/demo-engine',

      // Cron mode — PM2 inicia o processo segundo o schedule, não fica em background
      cron_restart: '0 18 * * *',
      autorestart: false,
      watch: false,
      instances: 1,
      exec_mode: 'fork',

      env_production: {
        NODE_ENV: 'production',
        PORT: 3001,
        HOST: '127.0.0.1',
      },

      error_file: '/var/log/demo-engine/reminders-error.log',
      out_file:   '/var/log/demo-engine/reminders.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
    },
    {
      // ── Cron job: expiração de pagamentos pendentes (a cada 5 min) ──────────
      name: 'demo-engine-payment-expiry',
      script: './server/dist/server/src/scripts/expire-payments.js',
      cwd: '/home/deploy/demo-engine',

      cron_restart: '*/5 * * * *',
      autorestart: false,
      watch: false,
      instances: 1,
      exec_mode: 'fork',

      env_production: {
        NODE_ENV: 'production',
        PORT: 3001,
        HOST: '127.0.0.1',
      },

      error_file: '/var/log/demo-engine/payment-expiry-error.log',
      out_file:   '/var/log/demo-engine/payment-expiry.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
    },
  ],
}
