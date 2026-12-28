const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { setConfig, getConfig, audit } = require('../db');
const { embed, success } = require('../lib/embeds');
const { requireGuild } = require('../lib/security');

const DEFAULTS = {
  message_limit: 5,
  window_seconds: 5,
  duplicate_limit: 3,
  mention_limit: 5
};
const recentMessages = new Map();

const automod = new SlashCommandBuilder().setName('automod').setDescription('Configure opt-in spam detection')
  .addSubcommand(s => s.setName('enable').setDescription('Enable spam detection for this server'))
  .addSubcommand(s => s.setName('disable').setDescription('Disable spam detection for this server'))
  .addSubcommand(s => s.setName('settings').setDescription('View this server’s spam detection settings'))
  .addSubcommand(s => s.setName('configure').setDescription('Set spam detection thresholds')
    .addIntegerOption(o => o.setName('message_limit').setDescription('Messages per time window (3-20)').setMinValue(3).setMaxValue(20))
    .addIntegerOption(o => o.setName('window_seconds').setDescription('Time window in seconds (3-30)').setMinValue(3).setMaxValue(30))
    .addIntegerOption(o => o.setName('duplicate_limit').setDescription('Repeated messages before logging (2-10)').setMinValue(2).setMaxValue(10))
    .addIntegerOption(o => o.setName('mention_limit').setDescription('Mentions in one message before logging (3-20)').setMinValue(3).setMaxValue(20)));

function currentSettings(guildId) {
  return Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => [
    key,
    Number.parseInt(getConfig(guildId, `automod_${key}`) || String(fallback), 10)
  ]));
}

async function execute(interaction) {
  requireGuild(interaction);
  if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
    throw new Error('You need **Manage Server** permission to configure AutoMod.');
  }
  const action = interaction.options.getSubcommand();
  if (action === 'enable' || action === 'disable') {
    const enabled = action === 'enable';
    if (enabled && !getConfig(interaction.guildId, 'log_channel')) {
      throw new Error('Configure an audit log channel with `/setup wizard` before enabling AutoMod.');
    }
    setConfig(interaction.guildId, 'automod_enabled', enabled ? 'true' : 'false');
    audit(interaction.guildId, interaction.guildId, interaction.user.id, `automod_${action}`, `${action}d spam detection`);
    return interaction.reply({
      embeds: [success(`AutoMod ${enabled ? 'enabled' : 'disabled'}`, enabled
        ? 'Flood, repeated-message, and mention-spam detection is active. Violations are logged; messages are not deleted and members are not punished automatically.'
        : 'Spam detection is off.')],
      ephemeral: true
    });
  }
  if (action === 'configure') {
    const changes = Object.keys(DEFAULTS).flatMap(key => {
      const value = interaction.options.getInteger(key);
      return value === null ? [] : [[key, value]];
    });
    if (!changes.length) throw new Error('Set at least one threshold to configure.');
    for (const [key, value] of changes) setConfig(interaction.guildId, `automod_${key}`, value);
    audit(interaction.guildId, interaction.guildId, interaction.user.id, 'automod_configured', 'Updated spam detection thresholds', Object.fromEntries(changes));
  }
  const enabled = getConfig(interaction.guildId, 'automod_enabled') === 'true';
  const settings = currentSettings(interaction.guildId);
  return interaction.reply({
    embeds: [embed('AutoMod settings',
      `**Status:** ${enabled ? 'Enabled' : 'Disabled'}\n` +
      `**Flood:** ${settings.message_limit} messages per ${settings.window_seconds} seconds\n` +
      `**Repeated messages:** ${settings.duplicate_limit} in a row\n` +
      `**Mentions:** ${settings.mention_limit} or more per message\n\n` +
      'AutoMod logs suspected spam only. It does not delete messages or apply punishments.')],
    ephemeral: true
  });
}

async function handleMessage(message, sendLog) {
  if (!message.guild || message.author.bot || message.webhookId ||
      getConfig(message.guild.id, 'automod_enabled') !== 'true') return;
  const permissions = message.member?.permissions;
  if (permissions && [
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.Administrator
  ].some(permission => permissions.has(permission))) return;

  const settings = currentSettings(message.guild.id);
  const now = Date.now();
  const key = `${message.guild.id}:${message.author.id}`;
  const normalized = message.content.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  let state = recentMessages.get(key);
  if (!state) state = { timestamps: [], lastText: '', repeats: 0, lastAlert: 0 };
  state.timestamps = state.timestamps.filter(timestamp => now - timestamp < settings.window_seconds * 1000);
  state.timestamps.push(now);
  state.repeats = normalized && normalized === state.lastText ? state.repeats + 1 : 1;
  state.lastText = normalized;

  const triggers = [];
  if (state.timestamps.length >= settings.message_limit) triggers.push('message flood');
  if (normalized && state.repeats >= settings.duplicate_limit) triggers.push('repeated message');
  const mentions = message.mentions.users.size + message.mentions.roles.size + Number(message.mentions.everyone);
  if (mentions >= settings.mention_limit) triggers.push(`${mentions} mentions`);
  if (triggers.length && now - state.lastAlert >= 10_000) {
    state.lastAlert = now;
    recentMessages.set(key, state);
    await sendLog(message.guild, '🛡️ AutoMod activity',
      `**Member:** ${message.author} (\`${message.author.id}\`)\n` +
      `**Channel:** ${message.channel}\n**Detection:** ${triggers.join(', ')}\n` +
      `**Message:** ${(message.content || '[No text content]').slice(0, 500)}`);
  }
  recentMessages.set(key, state);
  if (recentMessages.size > 5000) {
    for (const [oldKey, oldState] of recentMessages) {
      if (!oldState.timestamps.length || now - oldState.timestamps.at(-1) > 60_000) recentMessages.delete(oldKey);
    }
  }
}

module.exports = { commands: [automod], execute, handleMessage, currentSettings };
