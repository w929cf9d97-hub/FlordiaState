const { REST, Routes } = require('discord.js');
const config = require('./config');
const modules = [
  require('./commands/admin'),
  require('./commands/staff'),
  require('./commands/community')
];
const body = modules.flatMap(module => module.commands.map(command => command.toJSON()));
const rest = new REST({ version: '10' }).setToken(config.token);
const route = config.guildId
  ? Routes.applicationGuildCommands(config.clientId, config.guildId)
  : Routes.applicationCommands(config.clientId);

rest.put(route, { body })
  .then(result => console.log(`Registered ${result.length} FSRP Bot slash commands${config.guildId ? ` in guild ${config.guildId}` : ' globally'}.`))
  .catch(error => {
    console.error('Could not register slash commands:', error);
    process.exitCode = 1;
  });
