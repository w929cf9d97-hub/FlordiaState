const { REST, Routes } = require('discord.js');
const config = require('./config');
const modules = [
  require('./commands/admin'),
  require('./commands/staff'),
  require('./commands/community'),
  require('./commands/automod'),
  require('./commands/events'),
  require('./commands/levels')
];

const body = modules.flatMap(module => module.commands.map(command => command.toJSON()));

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(config.token);
  const route = config.guildId
    ? Routes.applicationGuildCommands(config.clientId, config.guildId)
    : Routes.applicationCommands(config.clientId);
  const result = await rest.put(route, { body });
  console.log(`Registered ${result.length} FSRP Bot slash commands${config.guildId ? ` in guild ${config.guildId}` : ' globally'}.`);
  return result;
}

module.exports = { registerCommands };
