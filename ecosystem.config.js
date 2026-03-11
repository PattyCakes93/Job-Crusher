module.exports = {
  apps: [
    {
      name: 'launchpad-brain',
      script: 'server/webhook-server.js',
      max_memory_restart: '512M',
      error_file: 'logs/brain-error.log',
      out_file: 'logs/brain-out.log',
      env: {
        NODE_ENV: 'production'
      },
      node_args: [],
      watch: false
    },
    {
      name: 'launchpad-bot',
      script: 'telegram-bot/bot.js',
      max_memory_restart: '512M',
      error_file: 'logs/bot-error.log',
      out_file: 'logs/bot-out.log',
      env: {
        NODE_ENV: 'production'
      },
      node_args: [],
      watch: false
    }
  ]
};
