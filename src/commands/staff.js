const {
  SlashCommandBuilder, PermissionFlagsBits, ModalBuilder, ActionRowBuilder,
  TextInputBuilder, TextInputStyle
} = require('discord.js');
const { db, statements, audit } = require('../db');
const { embed, success } = require('../lib/embeds');
const {
  assertStaffManager, assertRoleManageable, assertTargetBelowActor, highestRank, requireGuild
} = require('../lib/security');

const staff = new SlashCommandBuilder().setName('staff').setDescription('Staff tools and applications')
  .addSubcommand(s => s.setName('apply').setDescription('Submit a private staff application'))
  .addSubcommand(s => s.setName('applications').setDescription('List pending staff applications'))
  .addSubcommand(s => s.setName('application-view').setDescription('Privately view a staff application')
    .addIntegerOption(o => o.setName('id').setDescription('Application ID').setMinValue(1).setRequired(true)))
  .addSubcommand(s => s.setName('application-review').setDescription('Approve or reject a staff application')
    .addIntegerOption(o => o.setName('id').setDescription('Application ID').setMinValue(1).setRequired(true))
    .addStringOption(o => o.setName('decision').setDescription('Review decision')
      .addChoices({ name: 'Approve', value: 'approved' }, { name: 'Reject', value: 'rejected' }).setRequired(true))
    .addStringOption(o => o.setName('note').setDescription('Optional note to the applicant').setMaxLength(300)))
  .addSubcommand(s => s.setName('promote').setDescription('Promote a staff member to the next configured rank')
    .addUserOption(o => o.setName('member').setDescription('Staff member').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for promotion').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('demote').setDescription('Demote a staff member by one configured rank')
    .addUserOption(o => o.setName('member').setDescription('Staff member').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for demotion').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('strike').setDescription('Issue a recorded staff strike')
    .addUserOption(o => o.setName('member').setDescription('Staff member').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Strike reason').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('loa-request').setDescription('Submit a leave-of-absence request')
    .addStringOption(o => o.setName('start').setDescription('Start date (YYYY-MM-DD)').setRequired(true))
    .addStringOption(o => o.setName('end').setDescription('End date (YYYY-MM-DD)').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for leave').setMaxLength(500).setRequired(true)))
  .addSubcommand(s => s.setName('loa-review').setDescription('Approve or reject a pending LOA request')
    .addIntegerOption(o => o.setName('request_id').setDescription('LOA request ID').setMinValue(1).setRequired(true))
    .addStringOption(o => o.setName('decision').setDescription('Review decision').addChoices({ name: 'Approve', value: 'approved' }, { name: 'Reject', value: 'rejected' }).setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Optional review note').setMaxLength(300)))
  .addSubcommand(s => s.setName('history').setDescription('View a member staff action history')
    .addUserOption(o => o.setName('member').setDescription('Staff member').setRequired(true)));

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function applicationModal() {
  const questions = [
    ['availability', 'What days and times are you available?', 500],
    ['experience', 'What relevant experience do you have?', 1000],
    ['motivation', 'Why do you want to join the staff team?', 1000],
    ['contribution', 'How would you help the community?', 1000]
  ];
  return new ModalBuilder().setCustomId('staff-application:submit').setTitle('Staff application')
    .addComponents(...questions.map(([id, label, maxLength]) =>
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(id).setLabel(label)
          .setStyle(TextInputStyle.Paragraph).setMaxLength(maxLength).setRequired(true)
      )
    ));
}

async function execute(interaction) {
  requireGuild(interaction);
  const action = interaction.options.getSubcommand();

  if (action === 'apply') {
    const pending = db.prepare("SELECT id FROM staff_applications WHERE guild_id=? AND user_id=? AND status='pending'")
      .get(interaction.guildId, interaction.user.id);
    if (pending) throw new Error(`You already have a pending staff application (#${pending.id}).`);
    return interaction.showModal(applicationModal());
  }

  if (action === 'applications') {
    assertStaffManager(interaction);
    const rows = db.prepare("SELECT id,user_id,created_at FROM staff_applications WHERE guild_id=? AND status='pending' ORDER BY id DESC LIMIT 10")
      .all(interaction.guildId);
    const description = rows.length
      ? rows.map(row => `**#${row.id}** • <@${row.user_id}> • <t:${Math.floor(Date.parse(row.created_at) / 1000)}:R>`).join('\n')
      : 'There are no pending staff applications.';
    return interaction.reply({ embeds: [embed('Pending staff applications', description)], ephemeral: true });
  }

  if (action === 'application-view') {
    assertStaffManager(interaction);
    const id = interaction.options.getInteger('id');
    const application = db.prepare('SELECT * FROM staff_applications WHERE guild_id=? AND id=?').get(interaction.guildId, id);
    if (!application) throw new Error(`Staff application #${id} was not found.`);
    const answers = JSON.parse(application.answers);
    const result = embed(`Staff application #${id}`, `**Applicant:** <@${application.user_id}>\n**Status:** ${application.status}`);
    result.addFields(
      { name: 'Availability', value: answers.availability.slice(0, 1000) },
      { name: 'Experience', value: answers.experience.slice(0, 1000) },
      { name: 'Motivation', value: answers.motivation.slice(0, 1000) },
      { name: 'Contribution', value: answers.contribution.slice(0, 1000) }
    );
    return interaction.reply({ embeds: [result], ephemeral: true });
  }

  if (action === 'application-review') {
    assertStaffManager(interaction);
    const id = interaction.options.getInteger('id');
    const application = db.prepare("SELECT * FROM staff_applications WHERE guild_id=? AND id=? AND status='pending'")
      .get(interaction.guildId, id);
    if (!application) throw new Error(`Pending staff application #${id} was not found.`);
    const decision = interaction.options.getString('decision');
    const note = interaction.options.getString('note') || 'No additional note was provided.';
    const result = db.prepare(`UPDATE staff_applications SET status=?,reviewer_id=?,review_note=?,
      reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE guild_id=? AND id=? AND status='pending'`)
      .run(decision, interaction.user.id, note, interaction.guildId, id);
    if (!result.changes) throw new Error(`Staff application #${id} was already reviewed.`);
    audit(interaction.guildId, application.user_id, interaction.user.id, `application_${decision}`, note, { applicationId: id });
    const applicant = await interaction.client.users.fetch(application.user_id).catch(error => {
      console.error(`Could not fetch applicant for application #${id}:`, error);
      return null;
    });
    if (applicant) await applicant.send({
      content: `Your staff application in **${interaction.guild.name}** was **${decision}**.\n${note}`,
      allowedMentions: { parse: [] }
    })
      .catch(error => console.error(`Could not notify applicant for application #${id}:`, error));
    return interaction.reply({ embeds: [success(`Application ${decision}`, `Staff application **#${id}** was ${decision}.`)], ephemeral: true });
  }

  if (action === 'loa-request') {
    if (highestRank(interaction.member) === 0) throw new Error('Only configured staff members can submit an LOA request.');
    const start = interaction.options.getString('start');
    const end = interaction.options.getString('end');
    if (!validDate(start) || !validDate(end)) throw new Error('Enter valid dates in `YYYY-MM-DD` format.');
    const now = new Date().toISOString().slice(0, 10);
    if (start < now || end < start) throw new Error('The start date must be today or later, and the end date cannot precede it.');
    const result = statements.addLoa.run(interaction.guildId, interaction.user.id, start, end, interaction.options.getString('reason'));
    audit(interaction.guildId, interaction.user.id, interaction.user.id, 'loa_requested', interaction.options.getString('reason'), { requestId: result.lastInsertRowid, start, end });
    return interaction.reply({ embeds: [success('LOA request submitted', `Request **#${result.lastInsertRowid}** for **${start}** through **${end}** is pending staff review.`)], ephemeral: true });
  }

  if (action === 'loa-review') {
    assertStaffManager(interaction);
    const id = interaction.options.getInteger('request_id');
    const request = statements.getLoa.get(interaction.guildId, id);
    if (!request) throw new Error(`LOA request #${id} does not exist.`);
    if (request.status !== 'pending') throw new Error(`LOA request #${id} has already been ${request.status}.`);
    const decision = interaction.options.getString('decision');
    statements.updateLoa.run(decision, interaction.user.id, interaction.guildId, id);
    const note = interaction.options.getString('reason') || 'No note provided';
    audit(interaction.guildId, request.user_id, interaction.user.id, `loa_${decision}`, note, { requestId: id, start: request.start_date, end: request.end_date });
    return interaction.reply({ embeds: [success(`LOA ${decision}`, `Request **#${id}** for <@${request.user_id}> was **${decision}**.\n${note}`)] });
  }

  if (action === 'history') {
    assertStaffManager(interaction);
    const user = interaction.options.getUser('member');
    const rows = statements.getStaffHistory.all(interaction.guildId, user.id);
    const description = rows.length ? rows.map(row =>
      `**#${row.id} ${row.action}** • <t:${Math.floor(Date.parse(row.created_at) / 1000)}:R>\nBy <@${row.actor_id}> — ${row.reason}`
    ).join('\n\n') : 'No staff actions have been recorded for this member.';
    return interaction.reply({ embeds: [embed(`Staff history: ${user.tag}`, description.slice(0, 4000))], ephemeral: true });
  }

  assertStaffManager(interaction);
  const user = interaction.options.getUser('member');
  const reason = interaction.options.getString('reason');
  if (user.id === interaction.user.id || user.id === interaction.guild.ownerId) throw new Error('You cannot manage yourself or the server owner.');
  const target = await interaction.guild.members.fetch(user.id).catch(() => null);
  if (!target) throw new Error('That user is not a member of this server.');
  assertTargetBelowActor(interaction, target, { strict: true });

  if (action === 'strike') {
    const count = db.prepare("SELECT COUNT(*) AS count FROM staff_actions WHERE guild_id=? AND target_id=? AND action='strike'").get(interaction.guildId, user.id).count + 1;
    audit(interaction.guildId, user.id, interaction.user.id, 'strike', reason, { strikeNumber: count });
    return interaction.reply({ embeds: [success('Staff strike issued', `${user.tag} received staff strike **#${count}**.\n**Reason:** ${reason}`)] });
  }

  const ranks = statements.getRanks.all(interaction.guildId);
  if (ranks.length < 2) throw new Error('Configure at least two rank roles with `/setup rank-add` before promoting or demoting.');
  const currentLevel = highestRank(target);
  const index = ranks.findIndex(rank => rank.level === currentLevel);
  if (index < 0) throw new Error(`${user.tag} does not have a configured staff rank.`);
  const next = action === 'promote' ? ranks[index + 1] : ranks[index - 1];
  if (!next) throw new Error(action === 'promote' ? 'This member is already at the highest configured rank.' : 'This member is already at the lowest configured rank.');
  const nextRole = await interaction.guild.roles.fetch(next.role_id);
  const currentRole = await interaction.guild.roles.fetch(ranks[index].role_id);
  if (!nextRole || !currentRole) throw new Error('A configured rank role no longer exists. Update the rank ladder with `/setup rank-remove` and `/setup rank-add`.');
  assertRoleManageable(interaction.guild, nextRole);
  const assignedRankRoles = ranks
    .map(rank => interaction.guild.roles.cache.get(rank.role_id))
    .filter(role => role && role.id !== nextRole.id && target.roles.cache.has(role.id));
  for (const role of assignedRankRoles) assertRoleManageable(interaction.guild, role);
  const actorLevel = highestRank(interaction.member);
  if (interaction.user.id !== interaction.guild.ownerId && next.level >= actorLevel) {
    throw new Error('You cannot assign a rank equal to or higher than your own.');
  }
  await target.roles.add(nextRole, `${action} by ${interaction.user.tag}: ${reason}`);
  const removedRoles = [];
  try {
    for (const role of assignedRankRoles) {
      await target.roles.remove(role, `${action} by ${interaction.user.tag}: ${reason}`);
      removedRoles.push(role);
    }
  } catch (error) {
    for (const role of removedRoles) {
      await target.roles.add(role, `Rollback incomplete ${action} by ${interaction.user.tag}`).catch(rollbackError => {
        console.error(`Role rollback failed for ${user.tag} after ${action}:`, rollbackError);
      });
    }
    await target.roles.remove(nextRole, `Rollback incomplete ${action} by ${interaction.user.tag}`).catch(rollbackError => {
      console.error(`Role rollback failed for ${user.tag} after ${action}:`, rollbackError);
    });
    throw new Error(`Could not complete the rank change: ${error.message}`);
  }
  audit(interaction.guildId, user.id, interaction.user.id, action, reason, {
    fromRole: currentRole.id, toRole: nextRole.id, fromLevel: currentLevel, toLevel: next.level,
    removedRankRoles: assignedRankRoles.map(role => role.id)
  });
  return interaction.reply({ embeds: [success(`Staff ${action}d`, `${user.tag} moved from ${currentRole} to ${nextRole}.\n**Reason:** ${reason}`)] });
}

async function handleModal(interaction) {
  if (interaction.customId !== 'staff-application:submit') return false;
  requireGuild(interaction);
  const pending = db.prepare("SELECT id FROM staff_applications WHERE guild_id=? AND user_id=? AND status='pending'")
    .get(interaction.guildId, interaction.user.id);
  if (pending) throw new Error(`You already have a pending staff application (#${pending.id}).`);
  const answers = Object.fromEntries(['availability', 'experience', 'motivation', 'contribution'].map(id => [
    id, interaction.fields.getTextInputValue(id).trim()
  ]));
  if (Object.values(answers).some(answer => !answer)) {
    throw new Error('Please provide an answer to every application question.');
  }
  const result = db.prepare('INSERT INTO staff_applications(guild_id,user_id,answers) VALUES(?,?,?)')
    .run(interaction.guildId, interaction.user.id, JSON.stringify(answers));
  audit(interaction.guildId, interaction.user.id, interaction.user.id, 'application_submitted', 'Submitted a staff application', { applicationId: result.lastInsertRowid });
  return interaction.reply({
    embeds: [success('Application submitted', `Your staff application **#${result.lastInsertRowid}** was sent privately to the staff team.`)],
    ephemeral: true
  });
}

module.exports = { commands: [staff], execute: (interaction) => execute(interaction), handleModal };
