const { registerCommands } = require('./register-commands');

registerCommands()
  .catch(error => {
    console.error('Could not register slash commands:', error);
    process.exitCode = 1;
  });
