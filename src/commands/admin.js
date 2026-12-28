const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType,
  ActionRowBuilder, StringSelectMenuBuilder, ChannelSelectMenuBuilder, RoleSelectMenuBuilder
} = require('discord.js');
const { db, statements, setConfig, getConfig, audit } = require('../db');
const { embed, success, error } = require('../lib/embeds');
const {
  assertManageGuild, assertStaffManager, assertRoleManageable, assertTargetBelowActor, requireGuild
} = require('../lib/security');
const config = require('../config');

const channelKeys = [
  ['log_channel', 'Audit log channel'], ['welcome_channel', 'Welcome channel'],
  ['verification_channel', 'Verification panel channel'], ['ticket_category', 'Ticket category'],
  ['suggestion_channel', 'Suggestion channel'], ['report_channel', 'Report channel']
];
const roleKeys = [
  ['verified_role', 'Verified member role'], ['unverified_role', 'Unverified member role'],
  ['staff_manager_role', 'Staff manager role']
];

const setup = new SlashCommandBuilder()
  .setName('setup').setDescription('Configure FSRP Bot channels, roles, and staff ranks')
  .addSubcommand(s => s.setName('wizard').setDescription('Open the interactive channel and role setup'))
  .addSubcommand(s => s.setName('verify').setDescription('Set the verified role and verification challenge')
    .addRoleOption(o => o.setName('role').setDescription('Role members receive after verification').setRequired(true))
    .addStringOption(o => o.setName('method').setDescription('How members verify')
      .addChoices(
        { name: 'One-click button', value: 'button' },
        { name: 'Enter a private number code', value: 'number' },
        { name: 'Solve a math question', value: 'math' }
      ).setRequired(true)))
  .addSubcommand(s => s.setName('rank-add').setDescription('Add or update a staff rank in the promotion ladder')
    .addRoleOption(o => o.setName('role').setDescription('Rank role').setRequired(true))
    .addIntegerOption(o => o.setName('level').setDescription('Unique positive rank level').setMinValue(1).setMaxValue(10000).setRequired(true)))
  .addSubcommand(s => s.setName('rank-remove').setDescription('Remove a role from the staff promotion ladder')
    .addRoleOption(o => o.setName('role').setDescription('Rank role').setRequired(true)))
  .addSubcommand(s => s.setName('welcome-message').setDescription('Set the new-member welcome message')
    .addStringOption(o => o.setName('message').setDescription('Use {user}, {server}, and {memberCount}').setMaxLength(1500).setRequired(true)))
  .addSubcommand(s => s.setName('view').setDescription('Show configured channels, roles, and rank ladder'));

const mod = new SlashCommandBuilder()
  .setName('mod').setDescription('Moderation tools')
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand(s => s.setName('warn').setDescription('Issue a recorded warning')
    .addUserOption(o => o.setName('member').setDescription('Member to warn').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('timeout').setDescription('Timeout a member')
    .addUserOption(o => o.setName('member').setDescription('Member to timeout').setRequired(true))
    .addIntegerOption(o => o.setName('minutes').setDescription(`Duration (1 minute to ${config.maxTimeoutHours} hours)`).setMinValue(1).setMaxValue(config.maxTimeoutHours * 60).setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('untimeout').setDescription('Remove a member timeout')
    .addUserOption(o => o.setName('member').setDescription('Member to untimeout').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500)))
  .addSubcommand(s => s.setName('kick').setDescription('Kick a member')
    .addUserOption(o => o.setName('member').setDescription('Member to kick').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('ban').setDescription('Ban a member')
    .addUserOption(o => o.setName('member').setDescription('Member to ban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500).setRequired(true))
    .addIntegerOption(o => o.setName('delete_days').setDescription('Delete message history (0-7 days)').setMinValue(0).setMaxValue(7)))
  .addSubcommand(s => s.setName('unban').setDescription('Unban a user by ID')
    .addStringOption(o => o.setName('user_id').setDescription('Discord user ID').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500)))
  .addSubcommand(s => s.setName('purge').setDescription('Bulk-delete recent messages')
    .addIntegerOption(o => o.setName('amount').setDescription('Number of messages (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)));

const blacklist = new SlashCommandBuilder()
  .setName('blacklist').setDescription('Manage the FSRP server blacklist')
  .addSubcommand(s => s.setName('add').setDescription('Blacklist a user from the server')
    .addUserOption(o => o.setName('user').setDescription('User to blacklist').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('remove').setDescription('Remove a user from the blacklist')
    .addUserOption(o => o.setName('user').setDescription('User to unblacklist').setRequired(true)))
  .addSubcommand(s => s.setName('check').setDescription('Check a user blacklist entry')
    .addUserOption(o => o.setName('user').setDescription('User to check').setRequired(true)))
  .addSubcommand(s => s.setName('list').setDescription('List the latest blacklist entries'));

const announce = new SlashCommandBuilder().setName('announce').setDescription('Publish a server announcement')
  .addStringOption(o => o.setName('title').setDescription('Announcement title').setMaxLength(200).setRequired(true))
  .addStringOption(o => o.setName('message').setDescription('Announcement text').setMaxLength(4000).setRequired(true))
  .addChannelOption(o => o.setName('channel').setDescription('Destination (defaults to this channel)')
    .addChannelTypes(ChannelType.GuildText));

const report = new SlashCommandBuilder().setName('report').setDescription('Privately report a member to staff')
  .addUserOption(o => o.setName('member').setDescription('Reported member').setRequired(true))
  .addStringOption(o => o.setName('details').setDescription('What happened?').setMaxLength(1500).setRequired(true));

const help = new SlashCommandBuilder().setName('help').setDescription('Show FSRP Bot commands and setup guidance');

const configDescriptions = new Map([...channelKeys, ...roleKeys]);

function setupWizard(guildId) {
  const channelMenu = new StringSelectMenuBuilder().setCustomId('setup:channel-key')
    .setPlaceholder('Choose a channel setting').setMinValues(1).setMaxValues(1)
    .addOptions(channelKeys.map(([key, label]) => ({
      label, value: key, description: getConfig(guildId, key) ? 'Currently configured' : 'Not configured'
    })));
  const roleMenu = new StringSelectMenuBuilder().setCustomId('setup:role-key')
    .setPlaceholder('Choose a role setting').setMinValues(1).setMaxValues(1)
    .addOptions(roleKeys.map(([key, label]) => ({
      label, value: key, description: getConfig(guildId, key) ? 'Currently configured' : 'Not configured'
    })));
  return [
    new ActionRowBuilder().addComponents(channelMenu),
    new ActionRowBuilder().addComponents(roleMenu)
  ];
}

async function executeSetup(interaction) {
  requireGuild(interaction);
  assertManageGuild(interaction);
  const action = interaction.options.getSubcommand();
  if (action === 'wizard') {
    return interaction.reply({
      embeds: [embed('FSRP setup wizard', 'Choose a channel or role setting below. Then select the resource to save it. Staff rank ladders can be configured with `/setup rank-add`.')],
      components: setupWizard(interaction.guildId), ephemeral: true
    });
  }
  if (action === 'verify') {
    const role = interaction.options.getRole('role');
    const method = interaction.options.getString('method');
    assertRoleManageable(interaction.guild, role);
    setConfig(interaction.guildId, 'verified_role', role.id);
    setConfig(interaction.guildId, 'verification_method', method);
    audit(interaction.guildId, role.id, interaction.user.id, 'verification_configured', `Set verification method to ${method}`, { roleId: role.id, method });
    const labels = { button: 'one-click button', number: 'private number code', math: 'math question' };
    return interaction.reply({
      embeds: [success('Verification configured', `Verified role: ${role}\nMethod: **${labels[method]}**\nUse \`/verify panel\` in the channel where you want the panel.`)],
      ephemeral: true
    });
  }
  if (action === 'rank-add') {
    const role = interaction.options.getRole('role');
    const level = interaction.options.getInteger('level');
    assertRoleManageable(interaction.guild, role);
    const collision = db.prepare('SELECT role_id FROM rank_roles WHERE guild_id=? AND level=? AND role_id<>?').get(interaction.guildId, level, role.id);
    if (collision) throw new Error(`Rank level ${level} is already assigned. Choose a unique level.`);
    statements.setRank.run(interaction.guildId, role.id, level);
    audit(interaction.guildId, role.id, interaction.user.id, 'rank_configured', `Set staff rank level to ${level}`, { level });
    return interaction.reply({ embeds: [success('Rank configured', `${role} is now staff rank level **${level}**.`)], ephemeral: true });
  }
  if (action === 'rank-remove') {
    const role = interaction.options.getRole('role');
    statements.removeRank.run(interaction.guildId, role.id);
    audit(interaction.guildId, role.id, interaction.user.id, 'rank_removed', 'Removed role from staff rank ladder');
    return interaction.reply({ embeds: [success('Rank removed', `${role} was removed from the staff promotion ladder.`)], ephemeral: true });
  }
  if (action === 'welcome-message') {
    const message = interaction.options.getString('message');
    setConfig(interaction.guildId, 'welcome_message', message);
    audit(interaction.guildId, interaction.guildId, interaction.user.id, 'welcome_message_updated', 'Updated welcome message');
    return interaction.reply({ embeds: [success('Welcome message updated', 'New members will receive the updated welcome embed. Supported tokens: `{user}`, `{server}`, `{memberCount}`.')], ephemeral: true });
  }
  const settings = [...channelKeys, ...roleKeys].map(([key, label]) => {
    const id = getConfig(interaction.guildId, key);
    const mention = id ? (key.endsWith('role') ? `<@&${id}>` : `<#${id}>`) : 'Not configured';
    return `**${label}:** ${mention}`;
  });
  const ranks = statements.getRanks.all(interaction.guildId);
  settings.push(`**Rank ladder:** ${ranks.length ? ranks.map(r => `<@&${r.role_id}> (level ${r.level})`).join(', ') : 'No ranks configured'}`);
  settings.push(`**Verification method:** ${getConfig(interaction.guildId, 'verification_method') || 'button'}`);
  return interaction.reply({ embeds: [embed('FSRP configuration', settings.join('\n'))], ephemeral: true });
}

async function executeMod(interaction) {
  requireGuild(interaction);
  const action = interaction.options.getSubcommand();
  const me = interaction.guild.members.me;
  if (action === 'purge') {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageMessages)) throw new Error('You need **Manage Messages** to purge messages.');
    if (!me.permissions.has(PermissionFlagsBits.ManageMessages)) throw new Error('I need **Manage Messages** to purge messages.');
    const channel = interaction.channel;
    if (!channel?.isTextBased() || typeof channel.bulkDelete !== 'function') {
      throw new Error('Purging is only available in a guild text channel.');
    }
    const deleted = await channel.bulkDelete(interaction.options.getInteger('amount'), true);
    audit(interaction.guildId, interaction.user.id, interaction.user.id, 'purge', `Purged ${deleted.size} messages`, { channelId: channel.id, count: deleted.size });
    const response = { embeds: [success('Messages purged', `Deleted **${deleted.size}** recent messages. Messages older than 14 days cannot be bulk-deleted.`)], ephemeral: true };
    return interaction.reply(response);
  }
  const reason = interaction.options.getString('reason') || 'No reason provided';
  if (action === 'unban') {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.BanMembers)) throw new Error('You need **Ban Members** to unban users.');
    if (!me.permissions.has(PermissionFlagsBits.BanMembers)) throw new Error('I need **Ban Members** to unban users.');
    const userId = interaction.options.getString('user_id');
    if (!/^\d{17,20}$/.test(userId)) throw new Error('Enter a valid Discord user ID.');
    await interaction.guild.members.unban(userId, reason);
    statements.addModerationCase.run(interaction.guildId, userId, interaction.user.id, 'unban', reason, null);
    audit(interaction.guildId, userId, interaction.user.id, 'unban', reason);
    return interaction.reply({ embeds: [success('User unbanned', `User ID \`${userId}\` was unbanned. Reason: ${reason}`)], ephemeral: true });
  }
  const user = interaction.options.getUser('member');
  const target = await interaction.guild.members.fetch(user.id).catch(() => null);
  if (!target) throw new Error('That user is not a member of this server.');
  if (target.id === interaction.user.id || target.id === interaction.guild.ownerId) throw new Error('You cannot moderate yourself or the server owner.');
  if (target.roles.highest.position >= interaction.member.roles.highest.position && interaction.user.id !== interaction.guild.ownerId) {
    throw new Error('You cannot moderate a member whose highest role is equal to or higher than yours.');
  }
  if (target.roles.highest.position >= me.roles.highest.position) throw new Error('That member is above or equal to my highest role.');
  let expiresAt = null;
  if (action === 'warn') {
    statements.addModerationCase.run(interaction.guildId, user.id, interaction.user.id, action, reason, null);
  } else if (action === 'timeout' || action === 'untimeout') {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.ModerateMembers) || !me.permissions.has(PermissionFlagsBits.ModerateMembers)) throw new Error('Both you and I need **Moderate Members** permission.');
    if (action === 'timeout') {
      const minutes = interaction.options.getInteger('minutes');
      expiresAt = Date.now() + minutes * 60_000;
      await target.timeout(minutes * 60_000, reason);
    } else {
      await target.timeout(null, reason);
    }
    statements.addModerationCase.run(interaction.guildId, user.id, interaction.user.id, action, reason, expiresAt);
  } else if (action === 'kick') {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.KickMembers) || !me.permissions.has(PermissionFlagsBits.KickMembers)) throw new Error('Both you and I need **Kick Members** permission.');
    await target.kick(reason);
    statements.addModerationCase.run(interaction.guildId, user.id, interaction.user.id, action, reason, null);
  } else if (action === 'ban') {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.BanMembers) || !me.permissions.has(PermissionFlagsBits.BanMembers)) throw new Error('Both you and I need **Ban Members** permission.');
    const deleteDays = interaction.options.getInteger('delete_days') || 0;
    await target.ban({ reason, deleteMessageSeconds: deleteDays * 86400 });
    statements.addModerationCase.run(interaction.guildId, user.id, interaction.user.id, action, reason, null);
  }
  audit(interaction.guildId, user.id, interaction.user.id, `moderation_${action}`, reason, { expiresAt });
  return interaction.reply({ embeds: [success(`Member ${action}`, `${user.tag} — ${reason}`)], ephemeral: true });
}

async function executeBlacklist(interaction) {
  requireGuild(interaction);
  assertStaffManager(interaction);
  const action = interaction.options.getSubcommand();
  if (action === 'list') {
    const rows = statements.listBlacklist.all(interaction.guildId);
    const text = rows.length ? rows.map((r, i) => `**${i + 1}.** <@${r.user_id}> — ${r.reason.slice(0, 100)}`).join('\n') : 'No users are blacklisted.';
    return interaction.reply({ embeds: [embed('FSRP blacklist', text)], ephemeral: true });
  }
  const user = interaction.options.getUser('user');
  if (action === 'check') {
    const row = statements.getBlacklist.get(interaction.guildId, user.id);
    const body = row ? `**Status:** Blacklisted\n**Reason:** ${row.reason}\n**Added by:** <@${row.actor_id}>\n**Date:** <t:${Math.floor(Date.parse(row.created_at) / 1000)}:F>` : '**Status:** Not blacklisted';
    return interaction.reply({ embeds: [embed(`Blacklist check: ${user.tag}`, body)], ephemeral: true });
  }
  if (action === 'add') {
    if (user.id === interaction.guild.ownerId || user.id === interaction.user.id) throw new Error('You cannot blacklist yourself or the server owner.');
    const reason = interaction.options.getString('reason');
    const target = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (target) {
      assertTargetBelowActor(interaction, target, { strict: true });
      if (target.roles.highest.position >= interaction.guild.members.me.roles.highest.position) throw new Error('That member is above or equal to my highest role.');
      if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.BanMembers)) throw new Error('I need **Ban Members** permission to blacklist a current server member.');
      await target.ban({ reason: `FSRP blacklist: ${reason}` });
    }
    statements.addBlacklist.run(interaction.guildId, user.id, interaction.user.id, reason);
    audit(interaction.guildId, user.id, interaction.user.id, 'blacklist_add', reason);
    return interaction.reply({ embeds: [success('Added to blacklist', `**${user.tag}** was added to the FSRP blacklist.\n**Reason:** ${reason}${target ? '\nThe member was also banned.' : '\nThe user will be banned automatically if they join.'}`)] });
  }
  const row = statements.getBlacklist.get(interaction.guildId, user.id);
  if (!row) throw new Error(`${user.tag} is not on the blacklist.`);
  statements.removeBlacklist.run(interaction.guildId, user.id);
  audit(interaction.guildId, user.id, interaction.user.id, 'blacklist_remove', 'Removed from blacklist');
  return interaction.reply({ embeds: [success('Removed from blacklist', `${user.tag} was removed from the FSRP blacklist.`)] });
}

async function executeAnnounce(interaction) {
  requireGuild(interaction);
  if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new Error('You need **Manage Server** permission to announce.');
  const channel = interaction.options.getChannel('channel') || interaction.channel;
  const me = interaction.guild.members.me;
  if (!channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) throw new Error('I cannot send messages in that channel.');
  const message = interaction.options.getString('message');
  await channel.send({ embeds: [embed(interaction.options.getString('title'), message)] });
  audit(interaction.guildId, interaction.user.id, interaction.user.id, 'announcement', interaction.options.getString('title'), { channelId: channel.id });
  return interaction.reply({ embeds: [success('Announcement published', `Posted in ${channel}.`)], ephemeral: true });
}

async function executeReport(interaction) {
  requireGuild(interaction);
  const user = interaction.options.getUser('member');
  if (user.id === interaction.user.id || user.id === interaction.guild.ownerId) throw new Error('You cannot report yourself or the server owner.');
  const channelId = getConfig(interaction.guildId, 'report_channel') || getConfig(interaction.guildId, 'log_channel');
  const channel = channelId ? await interaction.guild.channels.fetch(channelId).catch(() => null) : null;
  if (!channel?.isTextBased() || !channel.permissionsFor(interaction.guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
    throw new Error('The report channel is not configured or I cannot send there. Ask a server manager to run `/setup wizard`.');
  }
  const details = interaction.options.getString('details');
  await channel.send({ embeds: [embed('🚨 Member report', `**Reported member:** ${user} (\`${user.id}\`)\n**Reported by:** ${interaction.user} (\`${interaction.user.id}\`)\n**Details:** ${details}`)] });
  return interaction.reply({ embeds: [success('Report submitted', 'Your report has been sent privately to the staff team.')], ephemeral: true });
}

async function executeHelp(interaction) {
  const e = embed('FSRP Bot • Help', 'Florida State Roleplay management, staff, community, and voice tools.');
  e.addFields(
    { name: 'Setup & information', value: '`/setup wizard`, `/setup verify`, `/setup rank-add`, `/setup rank-remove`, `/setup welcome-message`, `/setup view`, `/help`' },
    { name: 'Moderation', value: '`/mod warn`, `timeout`, `untimeout`, `kick`, `ban`, `unban`, `purge`' },
    { name: 'Staff', value: '`/staff apply`, `applications`, `application-view`, `application-review`, `promote`, `demote`, `strike`, `loa-request`, `loa-review`, `history`' },
    { name: 'Blacklist (authorized ranks)', value: '`/blacklist add`, `remove`, `check`, `list`' },
    { name: 'Community', value: '`/announce`, `/report`, `/suggest`, `/poll`, `/giveaway`, `/ticket panel`, `/verify panel`, `/event create/list/cancel`' },
    { name: 'Levels & AutoMod', value: '`/levels rank`, `leaderboard`, `banner-set`, `banner-remove`; `/automod enable`, `disable`, `settings`, `configure`' },
    { name: 'Voice prefix commands', value: '`!join`, `!leave`, `!tts <text>`, `!stop`, `!pause`, `!resume`' },
    { name: 'Configuration', value: 'Server managers: use `/setup verify` to select the verified role and challenge, then `/verify panel` in the target channel. Use `/setup rank-add` for staff ranks. AutoMod is opt-in. See the README for deployment and permissions.' }
  );
  return interaction.reply({ embeds: [e], ephemeral: true });
}

async function handleSetupComponent(interaction) {
  assertManageGuild(interaction);
  const [, type, key] = interaction.customId.split(':');
  if (type === 'channel-key') {
    const label = configDescriptions.get(key);
    if (!label || !channelKeys.some(([k]) => k === key)) throw new Error('Unknown channel setting.');
    const selector = new ChannelSelectMenuBuilder()
      .setCustomId(`setup:save-channel:${key}`).setPlaceholder(`Select ${label.toLowerCase()}`)
      .setChannelTypes(key === 'ticket_category' ? [ChannelType.GuildCategory] : [ChannelType.GuildText]);
    return interaction.update({ content: `Select the **${label}** to save:`, embeds: [], components: [new ActionRowBuilder().addComponents(selector)] });
  }
  if (type === 'role-key') {
    const label = configDescriptions.get(key);
    if (!label || !roleKeys.some(([k]) => k === key)) throw new Error('Unknown role setting.');
    const selector = new RoleSelectMenuBuilder().setCustomId(`setup:save-role:${key}`).setPlaceholder(`Select ${label.toLowerCase()}`);
    return interaction.update({ content: `Select the **${label}** to save:`, embeds: [], components: [new ActionRowBuilder().addComponents(selector)] });
  }
  if (type === 'save-channel' || type === 'save-role') {
    const selectedId = interaction.values[0];
    if (type === 'save-role' && ['verified_role', 'unverified_role'].includes(key)) {
      assertRoleManageable(interaction.guild, await interaction.guild.roles.fetch(selectedId));
    }
    setConfig(interaction.guildId, key, selectedId);
    audit(interaction.guildId, selectedId, interaction.user.id, 'configuration_changed', `Configured ${key}`, { key });
    return interaction.update({ content: `✅ **${configDescriptions.get(key)}** saved as ${type === 'save-role' ? `<@&${selectedId}>` : `<#${selectedId}>`}. Use \`/setup wizard\` to configure another setting.`, embeds: [], components: [] });
  }
}

module.exports = {
  commands: [setup, mod, blacklist, announce, report, help],
  async execute(interaction) {
    const handlers = { setup: executeSetup, mod: executeMod, blacklist: executeBlacklist, announce: executeAnnounce, report: executeReport, help: executeHelp };
    return handlers[interaction.commandName](interaction);
  },
  handleSetupComponent
};
