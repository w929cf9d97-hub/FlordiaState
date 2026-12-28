const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, ButtonBuilder, ButtonStyle,
  ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { randomInt } = require('node:crypto');
const config = require('../config');
const { db, getConfig, setConfig, audit } = require('../db');
const { embed, success } = require('../lib/embeds');
const { assertManageGuild, assertRoleManageable, requireGuild } = require('../lib/security');

const verify = new SlashCommandBuilder().setName('verify').setDescription('Post the button-based member verification panel')
  .addSubcommand(s => s.setName('panel').setDescription('Post a verification panel in this channel'));
const ticket = new SlashCommandBuilder().setName('ticket').setDescription('Set up private support tickets')
  .addSubcommand(s => s.setName('panel').setDescription('Post a ticket panel in this channel'));
const suggest = new SlashCommandBuilder().setName('suggest').setDescription('Submit a server suggestion')
  .addStringOption(o => o.setName('idea').setDescription('Your suggestion').setMaxLength(1500).setRequired(true));
const poll = new SlashCommandBuilder().setName('poll').setDescription('Create an interactive poll')
  .addStringOption(o => o.setName('question').setDescription('Poll question').setMaxLength(200).setRequired(true))
  .addStringOption(o => o.setName('option_1').setDescription('First option').setMaxLength(80).setRequired(true))
  .addStringOption(o => o.setName('option_2').setDescription('Second option').setMaxLength(80).setRequired(true))
  .addStringOption(o => o.setName('option_3').setDescription('Optional third option').setMaxLength(80))
  .addStringOption(o => o.setName('option_4').setDescription('Optional fourth option').setMaxLength(80))
  .addStringOption(o => o.setName('option_5').setDescription('Optional fifth option').setMaxLength(80))
  .addIntegerOption(o => o.setName('duration_minutes').setDescription('Optional duration (1-10080 minutes)').setMinValue(1).setMaxValue(10080));
const giveaway = new SlashCommandBuilder().setName('giveaway').setDescription('Create or close a persistent giveaway')
  .addSubcommand(s => s.setName('create').setDescription('Start a giveaway in a text channel')
    .addStringOption(o => o.setName('prize').setDescription('Prize description').setMaxLength(200).setRequired(true))
    .addIntegerOption(o => o.setName('duration_minutes').setDescription('Duration (1-10080 minutes)').setMinValue(1).setMaxValue(10080).setRequired(true))
    .addChannelOption(o => o.setName('channel').setDescription('Giveaway channel').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand(s => s.setName('close').setDescription('End a giveaway and select a winner')
    .addIntegerOption(o => o.setName('giveaway_id').setDescription('Giveaway ID shown in the giveaway').setMinValue(1).setRequired(true)));

function ticketPanelComponents() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:open').setLabel('Open a ticket').setStyle(ButtonStyle.Primary)
  )];
}

function verificationComponents() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('verify:click').setLabel('Verify').setStyle(ButtonStyle.Success)
  )];
}

function challengeComponents() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('verify:challenge').setLabel('Enter answer').setStyle(ButtonStyle.Primary)
  )];
}

function challengeDescription(challenge) {
  return challenge.method === 'code'
    ? `Your private verification code is **${challenge.answer}**. Press the button and enter it exactly.`
    : `Solve this question: **${challenge.prompt}**. Press the button to enter your answer.`;
}

function answerModal() {
  return new ModalBuilder().setCustomId('verify:answer').setTitle('Complete verification')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('answer').setLabel('Your answer')
        .setStyle(TextInputStyle.Short).setMaxLength(10).setRequired(true)
    ));
}

async function grantVerifiedRole(interaction) {
  const roleId = getConfig(interaction.guildId, 'verified_role');
  const role = roleId ? await interaction.guild.roles.fetch(roleId).catch(() => null) : null;
  if (!role) throw new Error('Verification is not configured. Please contact a server manager.');
  assertRoleManageable(interaction.guild, role);
  const member = await interaction.guild.members.fetch(interaction.user.id);
  const unverifiedId = getConfig(interaction.guildId, 'unverified_role');
  let unverifiedRole = null;
  if (unverifiedId && member.roles.cache.has(unverifiedId)) {
    unverifiedRole = await interaction.guild.roles.fetch(unverifiedId).catch(() => null);
    if (unverifiedRole) assertRoleManageable(interaction.guild, unverifiedRole);
  }
  const alreadyVerified = member.roles.cache.has(role.id);
  if (!alreadyVerified) await member.roles.add(role, 'Completed FSRP verification');
  if (unverifiedRole) {
    await member.roles.remove(unverifiedRole, 'Completed FSRP verification').catch(error => {
      throw new Error(`Verified role was granted, but I could not remove the unverified role: ${error.message}`);
    });
  }
  return { alreadyVerified };
}

function createChallenge(method) {
  if (method === 'number') {
    const answer = String(randomInt(1000, 10000));
    return { prompt: 'Enter the four-digit code shown privately.', answer };
  }
  let left = randomInt(2, 30);
  let right = randomInt(2, 30);
  const operator = randomInt(0, 2) === 0 ? '+' : '-';
  if (operator === '-' && right > left) [left, right] = [right, left];
  return { prompt: `What is ${left} ${operator} ${right}?`, answer: String(operator === '+' ? left + right : left - right) };
}

function pollComponents(id, options, disabled = false) {
  const row = new ActionRowBuilder();
  options.forEach((option, index) => row.addComponents(
    new ButtonBuilder().setCustomId(`poll:vote:${id}:${index}`).setLabel(option).setStyle(ButtonStyle.Primary).setDisabled(disabled)
  ));
  return [row];
}

function voteCounts(id, count) {
  return db.prepare('SELECT option_index, COUNT(*) AS count FROM poll_votes WHERE poll_id=? GROUP BY option_index').all(id)
    .reduce((list, row) => { list[row.option_index] = row.count; return list; }, Array(count).fill(0));
}

function pollEmbed(question, options, counts, id, endsAt = null, ended = false) {
  const total = counts.reduce((a, b) => a + b, 0);
  const lines = options.map((option, index) =>
    `**${index + 1}. ${option}** — ${counts[index]} vote${counts[index] === 1 ? '' : 's'}${total ? ` (${Math.round(counts[index] / total * 100)}%)` : ''}`
  );
  return embed(`📊 ${question}`, `${lines.join('\n')}\n\n${ended ? 'Poll closed' : endsAt ? `Closes <t:${Math.floor(endsAt / 1000)}:R>` : 'Vote using a button below.'}\nPoll ID: \`${id}\``);
}

async function setComponentsDisabled(message) {
  const rows = message.components.map(row => new ActionRowBuilder().addComponents(
    ...row.components.map(component => ButtonBuilder.from(component).setDisabled(true))
  ));
  await message.edit({ components: rows });
}

async function finishPoll(client, row) {
  const changed = db.prepare("UPDATE polls SET status='closed' WHERE id=? AND status='open'").run(row.id);
  if (!changed.changes) return;
  const channel = await client.channels.fetch(row.channel_id).catch(() => null);
  const message = channel?.isTextBased() ? await channel.messages.fetch(row.message_id).catch(() => null) : null;
  if (message) {
    const options = JSON.parse(row.options);
    await message.edit({ embeds: [pollEmbed(row.question, options, voteCounts(row.id, options.length), row.id, row.ends_at, true)], components: pollComponents(row.id, options, true) });
  }
}

async function handleModal(interaction) {
  if (interaction.customId !== 'verify:answer') return false;
  const challenge = db.prepare('SELECT * FROM verification_challenges WHERE guild_id=? AND user_id=?')
    .get(interaction.guildId, interaction.user.id);
  if (!challenge || challenge.expires_at <= Date.now()) {
    if (challenge) db.prepare('DELETE FROM verification_challenges WHERE guild_id=? AND user_id=?').run(interaction.guildId, interaction.user.id);
    throw new Error('That verification challenge expired. Press **Verify** on the panel to get a new one.');
  }
  if (challenge.attempts >= 3) throw new Error('Too many incorrect attempts. Press **Verify** on the panel to start a new challenge.');
  const answer = interaction.fields.getTextInputValue('answer').trim();
  if (answer !== challenge.answer) {
    const attempts = challenge.attempts + 1;
    if (attempts >= 3) {
      db.prepare('UPDATE verification_challenges SET attempts=? WHERE guild_id=? AND user_id=?')
        .run(attempts, interaction.guildId, interaction.user.id);
      throw new Error('That answer was incorrect. You have used all attempts; wait five minutes for the challenge to expire before starting over.');
    }
    db.prepare('UPDATE verification_challenges SET attempts=? WHERE guild_id=? AND user_id=?')
      .run(attempts, interaction.guildId, interaction.user.id);
    throw new Error(`That answer was incorrect. You have ${3 - attempts} attempt${attempts === 2 ? '' : 's'} left.`);
  }
  db.prepare('DELETE FROM verification_challenges WHERE guild_id=? AND user_id=?').run(interaction.guildId, interaction.user.id);
  const result = await grantVerifiedRole(interaction);
  await interaction.reply({
    embeds: [success('Verification complete', result.alreadyVerified ? 'You are already verified.' : 'You now have access to Florida State Roleplay.')],
    ephemeral: true
  });
  return true;
}

async function finishGiveaway(client, row) {
  const changed = db.prepare("UPDATE giveaways SET status='closed' WHERE id=? AND status='open'").run(row.id);
  if (!changed.changes) return;
  const entrants = db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id=?').all(row.id);
  const winner = entrants.length ? entrants[Math.floor(Math.random() * entrants.length)].user_id : null;
  db.prepare('UPDATE giveaways SET winner_id=? WHERE id=?').run(winner, row.id);
  const channel = await client.channels.fetch(row.channel_id).catch(() => null);
  const message = channel?.isTextBased() ? await channel.messages.fetch(row.message_id).catch(() => null) : null;
  if (message) {
    const e = embed('🎉 Giveaway ended', `**Prize:** ${row.prize}\n**Winner:** ${winner ? `<@${winner}>` : 'No valid entries'}\n**Giveaway ID:** \`${row.id}\``);
    await message.edit({ embeds: [e], components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`giveaway:enter:${row.id}`).setLabel('Giveaway ended').setStyle(ButtonStyle.Secondary).setDisabled(true)
    )] });
    if (winner) await channel.send(`Congratulations <@${winner}>! You won **${row.prize}**.`);
  }
}

async function updateGiveawayEntryCount(client, row) {
  const entrants = db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id=?').get(row.id).count;
  const channel = await client.channels.fetch(row.channel_id).catch(() => null);
  if (!channel?.isTextBased() || !row.message_id) return;
  const message = await channel.messages.fetch(row.message_id).catch(() => null);
  if (!message) return;
  const oldEmbed = message.embeds[0];
  if (!oldEmbed?.description) return;
  const description = oldEmbed.description.replace(/\*\*Entries:\*\* \d+/, `**Entries:** ${entrants}`);
  await message.edit({ embeds: [embed(oldEmbed.title || '🎉 FSRP Giveaway', description, oldEmbed.color)] }).catch(error => {
    console.error(`Could not update giveaway #${row.id} entry count:`, error);
  });
}

function schedule(client, id, endsAt, callback) {
  const delay = Math.max(0, Math.min(endsAt - Date.now(), 2_147_000_000));
  const timer = setTimeout(async () => {
    try {
      if (endsAt > Date.now()) return schedule(client, id, endsAt, callback);
      const row = db.prepare('SELECT * FROM ' + (callback === finishGiveaway ? 'giveaways' : 'polls') + ' WHERE id=?').get(id);
      if (row) await callback(client, row);
    } catch (error) {
      console.error(`Failed to close scheduled community item #${id}:`, error);
    }
  }, delay);
  timer.unref();
}

function scheduleOpenItems(client) {
  for (const row of db.prepare("SELECT id, ends_at FROM polls WHERE status='open' AND ends_at IS NOT NULL").all()) {
    schedule(client, row.id, row.ends_at, finishPoll);
  }
  for (const row of db.prepare("SELECT id, ends_at FROM giveaways WHERE status='open'").all()) {
    schedule(client, row.id, row.ends_at, finishGiveaway);
  }
}

async function execute(interaction) {
  requireGuild(interaction);
  const command = interaction.commandName;
  if (command === 'verify') {
    assertManageGuild(interaction);
    if (!interaction.channel?.isTextBased()) throw new Error('Post the panel in a text channel.');
    const roleId = getConfig(interaction.guildId, 'verified_role');
    const role = roleId ? await interaction.guild.roles.fetch(roleId).catch(() => null) : null;
    if (!role) throw new Error('Set a verified role first using `/setup wizard`.');
    assertRoleManageable(interaction.guild, role);
    const method = getConfig(interaction.guildId, 'verification_method') || 'button';
    const instructions = {
      button: 'Press **Verify** to receive access to the server.',
      number: 'Press **Verify** to receive a private number code, then enter it to receive access.',
      math: 'Press **Verify** and solve a short math question to receive access.'
    };
    await interaction.channel.send({
      embeds: [embed('Florida State Roleplay • Verification', `Welcome to FSRP! ${instructions[method] || instructions.button}`)],
      components: verificationComponents()
    });
    audit(interaction.guildId, interaction.user.id, interaction.user.id, 'verification_panel_posted', 'Posted verification panel', { channelId: interaction.channelId });
    return interaction.reply({ embeds: [success('Verification panel posted', `Posted in ${interaction.channel}.`)], ephemeral: true });
  }
  if (command === 'ticket') {
    assertManageGuild(interaction);
    await interaction.channel.send({ embeds: [embed('Florida State Roleplay • Support', 'Need help from the team? Press **Open a ticket** below. Your private ticket will only be visible to you and staff.')], components: ticketPanelComponents() });
    audit(interaction.guildId, interaction.user.id, interaction.user.id, 'ticket_panel_posted', 'Posted ticket panel', { channelId: interaction.channelId });
    return interaction.reply({ embeds: [success('Ticket panel posted', `Posted in ${interaction.channel}.`)], ephemeral: true });
  }
  if (command === 'suggest') {
    const channelId = getConfig(interaction.guildId, 'suggestion_channel');
    const channel = channelId ? await interaction.guild.channels.fetch(channelId).catch(() => null) : interaction.channel;
    if (!channel?.isTextBased() || !channel.permissionsFor(interaction.guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
      throw new Error('The suggestion channel is not configured or I cannot send there. Configure it with `/setup wizard`.');
    }
    const text = interaction.options.getString('idea');
    const created = db.prepare('INSERT INTO suggestions(guild_id,author_id,text) VALUES(?,?,?)').run(interaction.guildId, interaction.user.id, text);
    const id = Number(created.lastInsertRowid);
    const message = await channel.send({
      embeds: [embed(`💡 Suggestion #${id}`, `${text}\n\n**Submitted by:** ${interaction.user}\n**Status:** Pending review\n**Votes:** 👍 0 • 👎 0`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`suggestion:vote:${id}:1`).setLabel('👍 Support').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`suggestion:vote:${id}:-1`).setLabel('👎 Oppose').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`suggestion:review:${id}:approved`).setLabel('Approve').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`suggestion:review:${id}:rejected`).setLabel('Decline').setStyle(ButtonStyle.Danger)
      )]
    });
    db.prepare('UPDATE suggestions SET channel_id=?,message_id=? WHERE id=?').run(channel.id, message.id, id);
    return interaction.reply({ embeds: [success('Suggestion submitted', `Your suggestion **#${id}** was sent to ${channel}.`)], ephemeral: true });
  }
  if (command === 'poll') {
    const options = [1, 2, 3, 4, 5].map(n => interaction.options.getString(`option_${n}`)).filter(Boolean);
    if (options.length < 2) throw new Error('A poll needs at least two options.');
    if (new Set(options.map(option => option.toLocaleLowerCase())).size !== options.length) throw new Error('Poll options must be unique.');
    const question = interaction.options.getString('question');
    const duration = interaction.options.getInteger('duration_minutes');
    const endsAt = duration ? Date.now() + duration * 60_000 : null;
    const created = db.prepare('INSERT INTO polls(guild_id,channel_id,question,options,ends_at) VALUES(?,?,?,?,?)')
      .run(interaction.guildId, interaction.channelId, question, JSON.stringify(options), endsAt);
    const id = Number(created.lastInsertRowid);
    const message = await interaction.channel.send({
      embeds: [pollEmbed(question, options, Array(options.length).fill(0), id, endsAt)],
      components: pollComponents(id, options)
    });
    db.prepare('UPDATE polls SET message_id=? WHERE id=?').run(message.id, id);
    if (endsAt) schedule(interaction.client, id, endsAt, finishPoll);
    return interaction.reply({ embeds: [success('Poll created', `Poll **#${id}** is live in this channel.`)], ephemeral: true });
  }
  if (command === 'giveaway') {
    const action = interaction.options.getSubcommand();
    if (action === 'create') {
      if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new Error('You need **Manage Server** permission to create a giveaway.');
      const channel = interaction.options.getChannel('channel') || interaction.channel;
      if (!channel.isTextBased() || !channel.permissionsFor(interaction.guild.members.me)?.has(PermissionFlagsBits.SendMessages)) throw new Error('I cannot send messages in that giveaway channel.');
      const prize = interaction.options.getString('prize');
      const endsAt = Date.now() + interaction.options.getInteger('duration_minutes') * 60_000;
      const created = db.prepare('INSERT INTO giveaways(guild_id,channel_id,prize,ends_at) VALUES(?,?,?,?)')
        .run(interaction.guildId, channel.id, prize, endsAt);
      const id = Number(created.lastInsertRowid);
      const message = await channel.send({
        embeds: [embed('🎉 FSRP Giveaway', `**Prize:** ${prize}\n**Ends:** <t:${Math.floor(endsAt / 1000)}:F>\n**Entries:** 0\n**Giveaway ID:** \`${id}\`\n\nPress the button below to enter.`)],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`giveaway:enter:${id}`).setLabel('Enter giveaway').setStyle(ButtonStyle.Success))]
      });
      db.prepare('UPDATE giveaways SET message_id=? WHERE id=?').run(message.id, id);
      schedule(interaction.client, id, endsAt, finishGiveaway);
      audit(interaction.guildId, interaction.user.id, interaction.user.id, 'giveaway_created', `Created giveaway #${id}`, { prize, endsAt, channelId: channel.id });
      return interaction.reply({ embeds: [success('Giveaway created', `Giveaway **#${id}** started in ${channel}.`)], ephemeral: true });
    }
    assertManageGuild(interaction);
    const id = interaction.options.getInteger('giveaway_id');
    const row = db.prepare("SELECT * FROM giveaways WHERE guild_id=? AND id=? AND status='open'").get(interaction.guildId, id);
    if (!row) throw new Error(`Open giveaway #${id} was not found.`);
    await finishGiveaway(interaction.client, row);
    audit(interaction.guildId, interaction.user.id, interaction.user.id, 'giveaway_closed', `Closed giveaway #${id}`, { prize: row.prize });
    return interaction.reply({ embeds: [success('Giveaway closed', `Giveaway **#${id}** has ended.`)], ephemeral: true });
  }
}

async function handleComponent(interaction) {
  const [namespace, action, rawId, rawValue] = interaction.customId.split(':');
  if (namespace === 'verify' && action === 'click') {
    const method = getConfig(interaction.guildId, 'verification_method') || 'button';
    if (method !== 'button') {
      const now = Date.now();
      let challenge = db.prepare('SELECT * FROM verification_challenges WHERE guild_id=? AND user_id=?')
        .get(interaction.guildId, interaction.user.id);
      if (challenge && challenge.expires_at <= now) {
        db.prepare('DELETE FROM verification_challenges WHERE guild_id=? AND user_id=?').run(interaction.guildId, interaction.user.id);
        challenge = null;
      }
      if (challenge?.attempts >= 3) {
        throw new Error('This challenge has used all three attempts. Wait for it to expire, then press **Verify** to start again.');
      }
      if (!challenge) {
        const generated = createChallenge(method === 'number' ? 'number' : 'math');
        db.prepare(`INSERT INTO verification_challenges(guild_id,user_id,method,prompt,answer,expires_at)
          VALUES(?,?,?,?,?,?)`).run(interaction.guildId, interaction.user.id, method === 'number' ? 'code' : 'math',
          generated.prompt, generated.answer, now + 5 * 60_000);
        challenge = db.prepare('SELECT * FROM verification_challenges WHERE guild_id=? AND user_id=?')
          .get(interaction.guildId, interaction.user.id);
      }
      return interaction.reply({
        content: challengeDescription(challenge),
        components: challengeComponents(),
        ephemeral: true
      });
    }
    db.prepare('DELETE FROM verification_challenges WHERE guild_id=? AND user_id=?')
      .run(interaction.guildId, interaction.user.id);
    const result = await grantVerifiedRole(interaction);
    return interaction.reply({
      embeds: [success('Verification complete', result.alreadyVerified ? 'You are already verified.' : 'You now have access to Florida State Roleplay.')],
      ephemeral: true
    });
  }
  if (namespace === 'verify' && action === 'challenge') {
    const challenge = db.prepare('SELECT * FROM verification_challenges WHERE guild_id=? AND user_id=?')
      .get(interaction.guildId, interaction.user.id);
    if (!challenge || challenge.expires_at <= Date.now()) {
      if (challenge) db.prepare('DELETE FROM verification_challenges WHERE guild_id=? AND user_id=?').run(interaction.guildId, interaction.user.id);
      throw new Error('That verification challenge expired. Press **Verify** on the panel to get a new one.');
    }
    if (challenge.attempts >= 3) throw new Error('Too many incorrect attempts. Wait for this challenge to expire, then press **Verify** to start again.');
    return interaction.showModal(answerModal());
  }
  if (namespace === 'ticket' && action === 'open') {
    const existing = db.prepare("SELECT channel_id FROM tickets WHERE guild_id=? AND opener_id=? AND status='open'").get(interaction.guildId, interaction.user.id);
    if (existing) {
      const channel = await interaction.guild.channels.fetch(existing.channel_id).catch(() => null);
      if (channel) return interaction.reply({ content: `You already have an open ticket: ${channel}`, ephemeral: true });
      db.prepare("UPDATE tickets SET status='closed' WHERE channel_id=?").run(existing.channel_id);
    }
    const managerRoleId = getConfig(interaction.guildId, 'staff_manager_role');
    const staffRanks = db.prepare('SELECT role_id FROM rank_roles WHERE guild_id=?').all(interaction.guildId).map(row => row.role_id);
    const staffIds = [...new Set([managerRoleId, ...staffRanks].filter(Boolean))];
    const overwrites = [
      { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
      { id: interaction.guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
      ...staffIds.map(id => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }))
    ];
    const categoryId = getConfig(interaction.guildId, 'ticket_category');
    const category = categoryId ? await interaction.guild.channels.fetch(categoryId).catch(() => null) : null;
    if (category && category.type !== ChannelType.GuildCategory) throw new Error('The configured ticket category is no longer a category.');
    const channel = await interaction.guild.channels.create({
      name: `ticket-${interaction.user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 90),
      type: ChannelType.GuildText, parent: category?.id,
      permissionOverwrites: overwrites, reason: `Ticket opened by ${interaction.user.tag}`
    });
    const created = db.prepare('INSERT INTO tickets(guild_id,channel_id,opener_id) VALUES(?,?,?)').run(interaction.guildId, channel.id, interaction.user.id);
    const id = Number(created.lastInsertRowid);
    await channel.send({
      content: `<@${interaction.user.id}>${staffIds.map(role => ` <@&${role}>`).join('')}`,
      embeds: [embed(`Support ticket #${id}`, 'Please describe the issue. A staff member will assist you. Avoid sharing passwords or sensitive information.')],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ticket:close:${id}`).setLabel('Close ticket').setStyle(ButtonStyle.Danger))]
    });
    return interaction.reply({ content: `Your private ticket is ready: ${channel}`, ephemeral: true });
  }
  if (namespace === 'ticket' && action === 'close') {
    const id = Number(rawId);
    const row = db.prepare("SELECT * FROM tickets WHERE guild_id=? AND id=? AND status='open'").get(interaction.guildId, id);
    if (!row || row.channel_id !== interaction.channelId) throw new Error('This ticket is already closed or the ticket ID is invalid.');
    if (interaction.user.id !== row.opener_id && !interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels) &&
        !staffIdsFor(interaction.guildId, interaction.member)) throw new Error('Only the ticket opener or staff can close this ticket.');
    db.prepare("UPDATE tickets SET status='closed',closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(id);
    audit(interaction.guildId, row.opener_id, interaction.user.id, 'ticket_closed', `Closed ticket #${id}`, { channelId: interaction.channelId });
    await interaction.reply({ embeds: [success('Ticket closed', 'This channel will be deleted in 5 seconds.')] });
    setTimeout(() => interaction.channel.delete(`Ticket #${id} closed by ${interaction.user.tag}`).catch(error => console.error(`Could not delete ticket #${id}:`, error)), 5000).unref();
    return;
  }
  if (namespace === 'suggestion' && action === 'vote') {
    const id = Number(rawId), vote = Number(rawValue);
    if (![1, -1].includes(vote)) throw new Error('Invalid suggestion vote.');
    const suggestion = db.prepare('SELECT * FROM suggestions WHERE guild_id=? AND id=?').get(interaction.guildId, id);
    if (!suggestion) throw new Error('This suggestion no longer exists.');
    if (suggestion.status !== 'pending') throw new Error('Voting is closed for this suggestion.');
    const previous = db.prepare('SELECT vote FROM suggestion_votes WHERE suggestion_id=? AND user_id=?').get(id, interaction.user.id);
    if (previous?.vote === vote) db.prepare('DELETE FROM suggestion_votes WHERE suggestion_id=? AND user_id=?').run(id, interaction.user.id);
    else db.prepare(`INSERT INTO suggestion_votes(suggestion_id,user_id,vote) VALUES(?,?,?)
      ON CONFLICT(suggestion_id,user_id) DO UPDATE SET vote=excluded.vote`).run(id, interaction.user.id, vote);
    const counts = db.prepare('SELECT SUM(vote=1) AS up, SUM(vote=-1) AS down FROM suggestion_votes WHERE suggestion_id=?').get(id);
    const message = await interaction.channel.messages.fetch(suggestion.message_id);
    const old = message.embeds[0];
    const description = old.description.replace(/\*\*Votes:\*\*.*$/, `**Votes:** 👍 ${counts.up || 0} • 👎 ${counts.down || 0}`);
    const updated = embed(old.title, description);
    await message.edit({ embeds: [updated] });
    return interaction.reply({ content: previous?.vote === vote ? 'Your vote was removed.' : 'Your vote was recorded.', ephemeral: true });
  }
  if (namespace === 'suggestion' && action === 'review') {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new Error('Only server managers can review suggestions.');
    const id = Number(rawId), status = rawValue;
    if (!['approved', 'rejected'].includes(status)) throw new Error('Invalid review decision.');
    const suggestion = db.prepare('SELECT * FROM suggestions WHERE guild_id=? AND id=?').get(interaction.guildId, id);
    if (!suggestion || suggestion.status !== 'pending') throw new Error('This suggestion has already been reviewed or was not found.');
    db.prepare('UPDATE suggestions SET status=? WHERE id=?').run(status, id);
    const message = await interaction.channel.messages.fetch(suggestion.message_id);
    const description = message.embeds[0].description.replace('**Status:** Pending review', `**Status:** ${status} by ${interaction.user}`);
    const components = message.components.map(row => new ActionRowBuilder().addComponents(
      ...row.components.map(component => ButtonBuilder.from(component).setDisabled(component.customId.includes(':review:') || component.customId.includes(':vote:')))
    ));
    await message.edit({ embeds: [embed(message.embeds[0].title, description)], components });
    audit(interaction.guildId, suggestion.author_id, interaction.user.id, `suggestion_${status}`, `Suggestion #${id} ${status}`);
    return interaction.reply({ content: `Suggestion #${id} ${status}.`, ephemeral: true });
  }
  if (namespace === 'poll' && action === 'vote') {
    const id = Number(rawId), index = Number(rawValue);
    const pollRow = db.prepare("SELECT * FROM polls WHERE guild_id=? AND id=? AND status='open'").get(interaction.guildId, id);
    if (!pollRow) throw new Error('This poll is closed or no longer exists.');
    const options = JSON.parse(pollRow.options);
    if (!Number.isInteger(index) || index < 0 || index >= options.length) throw new Error('Invalid poll option.');
    db.prepare(`INSERT INTO poll_votes(poll_id,user_id,option_index) VALUES(?,?,?)
      ON CONFLICT(poll_id,user_id) DO UPDATE SET option_index=excluded.option_index`).run(id, interaction.user.id, index);
    const message = await interaction.channel.messages.fetch(pollRow.message_id);
    await message.edit({ embeds: [pollEmbed(pollRow.question, options, voteCounts(id, options.length), id, pollRow.ends_at)] });
    return interaction.reply({ content: `Your vote for **${options[index]}** was recorded. You can change it by choosing another option.`, ephemeral: true });
  }
  if (namespace === 'giveaway' && action === 'enter') {
    const id = Number(rawId);
    const row = db.prepare("SELECT * FROM giveaways WHERE guild_id=? AND id=? AND status='open'").get(interaction.guildId, id);
    if (!row) throw new Error('This giveaway has ended or no longer exists.');
    const previous = db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id=? AND user_id=?').get(id, interaction.user.id);
    if (previous) {
      db.prepare('DELETE FROM giveaway_entries WHERE giveaway_id=? AND user_id=?').run(id, interaction.user.id);
      await updateGiveawayEntryCount(interaction.client, row);
      return interaction.reply({ content: 'Your giveaway entry was removed.', ephemeral: true });
    }
    db.prepare('INSERT INTO giveaway_entries(giveaway_id,user_id) VALUES(?,?)').run(id, interaction.user.id);
    await updateGiveawayEntryCount(interaction.client, row);
    return interaction.reply({ content: 'You are entered in the giveaway. Press again to withdraw your entry.', ephemeral: true });
  }
}

function staffIdsFor(guildId, member) {
  const managerRoleId = getConfig(guildId, 'staff_manager_role');
  if (managerRoleId && member.roles.cache.has(managerRoleId)) return true;
  return db.prepare('SELECT role_id FROM rank_roles WHERE guild_id=?').all(guildId).some(row => member.roles.cache.has(row.role_id));
}

module.exports = {
  commands: [verify, ticket, suggest, poll, giveaway],
  execute,
  handleComponent,
  handleModal,
  scheduleOpenItems,
  finishPoll,
  finishGiveaway,
  staffIdsFor,
  createChallenge,
  challengeDescription
};
