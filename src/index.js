const {
  Client, GatewayIntentBits, Partials, Events, PermissionFlagsBits,
  ChannelType
} = require('discord.js');
const config = require('./config');
const { db, getConfig } = require('./db');
const { embed, logEmbed } = require('./lib/embeds');
const adminCommands = require('./commands/admin');
const staffCommands = require('./commands/staff');
const communityCommands = require('./commands/community');
const automodCommands = require('./commands/automod');
const eventCommands = require('./commands/events');
const levelCommands = require('./commands/levels');
const { registerCommands } = require('./register-commands');
const voice = require('./lib/voice');

const modules = [adminCommands, staffCommands, communityCommands, automodCommands, eventCommands, levelCommands];
const commands = new Map(modules.flatMap(module => module.commands.map(command => [command.name, module])));
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildVoiceStates
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.User]
});

const processedInteractions = new Map();
const interactionCleanup = setInterval(() => {
  const expiry = Date.now() - 10 * 60_000;
  for (const [id, timestamp] of processedInteractions) {
    if (timestamp < expiry) processedInteractions.delete(id);
  }
}, 60_000);
interactionCleanup.unref();

async function sendLog(guild, title, description) {
  const channelId = getConfig(guild.id, 'log_channel');
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(error => {
    console.error(`Could not fetch configured log channel ${channelId}:`, error);
    return null;
  });
  if (!channel?.isTextBased() || !channel.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
    console.error(`Configured log channel ${channelId} is unavailable or not writable in guild ${guild.id}.`);
    return;
  }
  await channel.send({ embeds: [logEmbed(title, description)] }).catch(error => {
    console.error(`Could not write to log channel ${channelId}:`, error);
  });
}

async function handleInteraction(interaction) {
  if (processedInteractions.has(interaction.id)) return;
  processedInteractions.set(interaction.id, Date.now());
  try {
    if (interaction.isChatInputCommand()) {
      const module = commands.get(interaction.commandName);
      if (!module) throw new Error('That command is not available.');
      await module.execute(interaction);
      return;
    }
    if (interaction.isStringSelectMenu() || interaction.isChannelSelectMenu() || interaction.isRoleSelectMenu()) {
      if (interaction.customId.startsWith('setup:')) await adminCommands.handleSetupComponent(interaction);
      return;
    }
    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'verify:answer') await communityCommands.handleModal(interaction);
      else if (interaction.customId === 'staff-application:submit') await staffCommands.handleModal(interaction);
      return;
    }
    if (interaction.isButton()) {
      await communityCommands.handleComponent(interaction);
    }
  } catch (error) {
    console.error(`Interaction ${interaction.id} (${interaction.commandName || interaction.customId}) failed:`, error);
    const response = { embeds: [embed('Unable to complete that action', error.message || 'An unexpected error occurred.')], ephemeral: true };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(response).catch(replyError => console.error('Could not send interaction error:', replyError));
    } else if (interaction.isMessageComponent() && interaction.customId.startsWith('setup:')) {
      await interaction.reply(response).catch(replyError => console.error('Could not send setup error:', replyError));
    } else {
      await interaction.reply(response).catch(replyError => console.error('Could not send interaction error:', replyError));
    }
  }
}

client.on(Events.InteractionCreate, interaction => {
  handleInteraction(interaction).catch(error => console.error('Interaction dispatcher failed:', error));
});

client.once(Events.ClientReady, readyClient => {
  console.log(`FSRP Bot logged in as ${readyClient.user.tag}`);
  registerCommands().catch(error => {
    console.error('Could not register slash commands on startup:', error);
  });
  communityCommands.scheduleOpenItems(readyClient);
  eventCommands.scheduleOpenEvents(readyClient);
});

client.on(Events.GuildMemberAdd, async member => {
  const blacklist = db.prepare('SELECT reason FROM blacklists WHERE guild_id=? AND user_id=?').get(member.guild.id, member.id);
  if (blacklist) {
    if (!member.guild.members.me.permissions.has(PermissionFlagsBits.BanMembers)) {
      console.error(`Cannot enforce blacklist for ${member.user.tag}: missing Ban Members permission.`);
    } else {
      await member.ban({ reason: `FSRP blacklist: ${blacklist.reason}` }).catch(error => console.error('Could not enforce a blacklist entry:', error));
    }
    await sendLog(member.guild, '⛔ Blacklisted member blocked', `**User:** ${member.user.tag} (\`${member.id}\`)\n**Reason:** ${blacklist.reason}`);
    return;
  }
  const unverifiedId = getConfig(member.guild.id, 'unverified_role');
  if (unverifiedId) {
    const role = await member.guild.roles.fetch(unverifiedId).catch(() => null);
    if (role && role.position < member.guild.members.me.roles.highest.position) {
      await member.roles.add(role, 'New member verification gate').catch(error => console.error('Could not assign the unverified role:', error));
    } else if (!role) {
      console.error(`Configured unverified role ${unverifiedId} is missing in guild ${member.guild.id}.`);
    }
  }
  const welcomeChannelId = getConfig(member.guild.id, 'welcome_channel');
  if (welcomeChannelId) {
    const channel = await member.guild.channels.fetch(welcomeChannelId).catch(() => null);
    if (!channel?.isTextBased()) {
      console.error(`Configured welcome channel ${welcomeChannelId} is unavailable.`);
    } else {
      const messageTemplate = getConfig(member.guild.id, 'welcome_message') ||
        'Welcome {user} to **{server}**! You are member **#{memberCount}**. Please read the server rules and complete verification.';
      const message = messageTemplate
        .replaceAll('{user}', `<@${member.id}>`)
        .replaceAll('{server}', member.guild.name)
        .replaceAll('{memberCount}', String(member.guild.memberCount));
      await channel.send({ embeds: [embed('Welcome to Florida State Roleplay', message)] })
        .catch(error => console.error('Could not send welcome message:', error));
    }
  }
  await sendLog(member.guild, '📥 Member joined', `**User:** ${member.user.tag} (\`${member.id}\`)\n**Account created:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`);
});

client.on(Events.GuildMemberRemove, member => {
  sendLog(member.guild, '📤 Member left', `**User:** ${member.user.tag} (\`${member.id}\`)`).catch(console.error);
});

client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  const changes = [];
  if (oldMember.nickname !== newMember.nickname) changes.push(`**Nickname:** ${oldMember.nickname || oldMember.user.username} → ${newMember.nickname || newMember.user.username}`);
  const added = newMember.roles.cache.filter(role => !oldMember.roles.cache.has(role.id));
  const removed = oldMember.roles.cache.filter(role => !newMember.roles.cache.has(role.id));
  if (added.size) changes.push(`**Roles added:** ${added.map(role => role.name).join(', ')}`);
  if (removed.size) changes.push(`**Roles removed:** ${removed.map(role => role.name).join(', ')}`);
  if (oldMember.communicationDisabledUntilTimestamp !== newMember.communicationDisabledUntilTimestamp) {
    changes.push(`**Timeout:** ${newMember.communicationDisabledUntil ? `until <t:${Math.floor(newMember.communicationDisabledUntilTimestamp / 1000)}:F>` : 'removed'}`);
  }
  if (changes.length) sendLog(newMember.guild, '👤 Member updated', `**User:** ${newMember.user.tag} (\`${newMember.id}\`)\n${changes.join('\n')}`).catch(console.error);
});

client.on(Events.GuildBanAdd, ban => {
  sendLog(ban.guild, '🔨 Member banned', `**User:** ${ban.user.tag} (\`${ban.user.id}\`)\n**Reason:** ${ban.reason || 'No reason provided'}`).catch(console.error);
});
client.on(Events.GuildBanRemove, ban => {
  sendLog(ban.guild, '🔓 Member unbanned', `**User:** ${ban.user.tag} (\`${ban.user.id}\`)`).catch(console.error);
});

client.on(Events.MessageDelete, async message => {
  if (message.partial) message = await message.fetch().catch(() => null);
  if (!message?.guild || message.author?.bot) return;
  await sendLog(message.guild, '🗑️ Message deleted', `**Author:** ${message.author?.tag || 'Unknown'}\n**Channel:** ${message.channel}\n**Content:** ${(message.content || '[No text content]').slice(0, 1500)}`);
});

client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
  if (oldMessage.partial) oldMessage = await oldMessage.fetch().catch(() => null);
  if (newMessage.partial) newMessage = await newMessage.fetch().catch(() => null);
  if (!oldMessage?.guild || !newMessage || oldMessage.author?.bot || oldMessage.content === newMessage.content) return;
  await sendLog(newMessage.guild, '✏️ Message edited', `**Author:** ${newMessage.author?.tag || 'Unknown'}\n**Channel:** ${newMessage.channel}\n**Before:** ${(oldMessage.content || '[No text content]').slice(0, 700)}\n**After:** ${(newMessage.content || '[No text content]').slice(0, 700)}\n[Jump to message](${newMessage.url})`);
});

client.on(Events.ChannelCreate, channel => {
  if (channel.guild) sendLog(channel.guild, '📝 Channel created', `**Channel:** ${channel} (\`${channel.name}\`)\n**Type:** ${ChannelType[channel.type] || channel.type}`).catch(console.error);
});
client.on(Events.ChannelDelete, channel => {
  if (channel.guild) sendLog(channel.guild, '🗑️ Channel deleted', `**Channel:** #${channel.name} (\`${channel.id}\`)`).catch(console.error);
});
client.on(Events.ChannelUpdate, (oldChannel, newChannel) => {
  if (!newChannel.guild || oldChannel.name === newChannel.name) return;
  sendLog(newChannel.guild, '✏️ Channel renamed', `**Channel ID:** \`${newChannel.id}\`\n**Before:** ${oldChannel.name}\n**After:** ${newChannel.name}`).catch(console.error);
});
client.on(Events.GuildRoleCreate, role => sendLog(role.guild, '🛡️ Role created', `**Role:** ${role} (\`${role.name}\`)`).catch(console.error));
client.on(Events.GuildRoleDelete, role => sendLog(role.guild, '🗑️ Role deleted', `**Role:** ${role.name} (\`${role.id}\`)`).catch(console.error));
client.on(Events.GuildRoleUpdate, (oldRole, newRole) => {
  const changes = [];
  if (oldRole.name !== newRole.name) changes.push(`**Name:** ${oldRole.name} → ${newRole.name}`);
  if (oldRole.permissions.bitfield !== newRole.permissions.bitfield) changes.push('**Permissions changed**');
  if (oldRole.position !== newRole.position) changes.push(`**Position:** ${oldRole.position} → ${newRole.position}`);
  if (changes.length) sendLog(newRole.guild, '🛡️ Role updated', `**Role:** ${newRole} (\`${newRole.id}\`)\n${changes.join('\n')}`).catch(console.error);
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const member = newState.member || oldState.member;
  if (!member || oldState.channelId === newState.channelId) return;
  const action = !oldState.channelId ? 'joined' : !newState.channelId ? 'left' : 'moved';
  const destination = newState.channel ? ` **→** ${newState.channel}` : '';
  sendLog(member.guild, '🔊 Voice activity', `**Member:** ${member.user.tag}\n${action} ${newState.channel || oldState.channel}${destination}`).catch(console.error);
});

client.on(Events.MessageCreate, async message => {
  if (message.author.bot || !message.guild) return;
  await automodCommands.handleMessage(message, sendLog).catch(error => {
    console.error(`AutoMod processing failed for message ${message.id}:`, error);
  });
  await levelCommands.handleMessage(message).catch(error => {
    console.error(`XP processing failed for message ${message.id}:`, error);
  });
  if (!message.content.startsWith('!')) return;
  const [command, ...args] = message.content.slice(1).trim().split(/\s+/);
  try {
    if (command === 'help') {
      await message.reply({ embeds: [embed('FSRP Bot • Voice help', '`!join` join your voice channel\n`!leave` disconnect\n`!tts <text>` speak text aloud\n`!stop` stop speech\n`!pause` pause playback\n`!resume` continue playback\n\nUse `/help` to see all slash commands.')] });
    } else if (command === 'join') {
      const channel = await voice.join(message);
      await message.reply(`Connected to **${channel.name}**.`);
    } else if (command === 'leave') {
      voice.assertSameVoiceChannel(message);
      voice.leave(message.guild.id);
      await message.reply('Disconnected from voice.');
    } else if (command === 'tts') {
      voice.assertSameVoiceChannel(message);
      await voice.speak(message.guild.id, args.join(' '));
      await message.react('🔊').catch(() => {});
    } else if (command === 'stop') {
      voice.assertSameVoiceChannel(message);
      voice.stop(message.guild.id);
      await message.reply('Speech stopped and the queue was cleared.');
    } else if (command === 'pause') {
      voice.assertSameVoiceChannel(message);
      voice.pause(message.guild.id);
      await message.reply('Playback paused.');
    } else if (command === 'resume') {
      voice.assertSameVoiceChannel(message);
      voice.resume(message.guild.id);
      await message.reply('Playback resumed.');
    }
  } catch (error) {
    await message.reply({ embeds: [embed('Voice command error', error.message)] }).catch(replyError => console.error('Could not send voice command error:', replyError));
  }
});

client.on(Events.Error, error => console.error('Discord client error:', error));
process.on('unhandledRejection', error => console.error('Unhandled promise rejection:', error));

client.login(config.token).catch(error => {
  console.error('Discord login failed:', error);
  process.exitCode = 1;
});
