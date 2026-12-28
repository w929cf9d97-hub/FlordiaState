const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { randomInt } = require('node:crypto');
const { db, audit, getConfig } = require('../db');
const { embed, success } = require('../lib/embeds');
const { assertManageGuild, requireGuild } = require('../lib/security');

const XP_PER_LEVEL = 100;

const levelsCommand = new SlashCommandBuilder().setName('levels').setDescription('View XP, leaderboards, and custom level banners')
  .addSubcommand(s => s.setName('rank').setDescription('View a member’s XP and level')
    .addUserOption(o => o.setName('member').setDescription('Member to view')))
  .addSubcommand(s => s.setName('leaderboard').setDescription('Show the top 10 members by XP'))
  .addSubcommand(s => s.setName('banner-set').setDescription('Set an image and message for a level-up banner')
    .addIntegerOption(o => o.setName('level').setDescription('Level that triggers this banner (1-5000)').setMinValue(1).setMaxValue(5000).setRequired(true))
    .addStringOption(o => o.setName('image_url').setDescription('Public HTTPS image URL; use a GIF for level 500').setMaxLength(500).setRequired(true))
    .addStringOption(o => o.setName('message').setDescription('Optional template; supports {user} and {level}').setMaxLength(500)))
  .addSubcommand(s => s.setName('banner-remove').setDescription('Remove a custom level-up banner')
    .addIntegerOption(o => o.setName('level').setDescription('Level').setMinValue(1).setMaxValue(5000).setRequired(true)));

function levelForXp(xp) {
  return Math.floor(xp / XP_PER_LEVEL);
}

function validateImageUrl(value, level) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter a valid public HTTPS image URL.');
  }
  if (url.protocol !== 'https:') throw new Error('The banner image URL must use HTTPS.');
  if (level === 500 && !url.pathname.toLowerCase().endsWith('.gif')) {
    throw new Error('The level 500 banner must be a GIF URL so Discord can display it as an animation.');
  }
  return url.toString();
}

async function execute(interaction) {
  requireGuild(interaction);
  const action = interaction.options.getSubcommand();
  if (action === 'rank') {
    const member = interaction.options.getUser('member') || interaction.user;
    const row = db.prepare('SELECT xp FROM user_xp WHERE guild_id=? AND user_id=?').get(interaction.guildId, member.id);
    const xp = row?.xp || 0;
    const level = levelForXp(xp);
    return interaction.reply({
      embeds: [embed(`🏅 ${member.username} • Level ${level}`,
        `**Total XP:** ${xp.toLocaleString()}\n**Progress:** ${xp % XP_PER_LEVEL}/${XP_PER_LEVEL} XP to level ${level + 1}`)],
      ephemeral: true
    });
  }
  if (action === 'leaderboard') {
    const rows = db.prepare('SELECT user_id,xp FROM user_xp WHERE guild_id=? ORDER BY xp DESC, user_id LIMIT 10')
      .all(interaction.guildId);
    const description = rows.length
      ? rows.map((row, index) => `**${index + 1}.** <@${row.user_id}> — Level **${levelForXp(row.xp)}** • ${row.xp.toLocaleString()} XP`).join('\n')
      : 'No XP has been earned yet. Send messages to start climbing the leaderboard.';
    return interaction.reply({ embeds: [embed('🏆 Server XP leaderboard', description)], ephemeral: true });
  }

  assertManageGuild(interaction);
  const level = interaction.options.getInteger('level');
  if (action === 'banner-remove') {
    const result = db.prepare('DELETE FROM level_banners WHERE guild_id=? AND level=?').run(interaction.guildId, level);
    if (!result.changes) throw new Error(`There is no custom banner configured for level ${level}.`);
    audit(interaction.guildId, interaction.guildId, interaction.user.id, 'level_banner_removed', `Removed level ${level} banner`, { level });
    return interaction.reply({ embeds: [success('Level banner removed', `Level **${level}** will use the default announcement.`)], ephemeral: true });
  }

  const imageUrl = validateImageUrl(interaction.options.getString('image_url'), level);
  const template = interaction.options.getString('message') ||
    (level === 500 ? '🏆 {user} reached the legendary level {level}!' : '🎉 {user} reached level {level}!');
  db.prepare(`INSERT INTO level_banners(guild_id,level,image_url,message_template) VALUES(?,?,?,?)
    ON CONFLICT(guild_id,level) DO UPDATE SET image_url=excluded.image_url,message_template=excluded.message_template`)
    .run(interaction.guildId, level, imageUrl, template);
  audit(interaction.guildId, interaction.guildId, interaction.user.id, 'level_banner_set', `Set level ${level} banner`, { level, imageUrl });
  return interaction.reply({
    embeds: [success('Level banner saved', `Members who reach level **${level}** will receive this custom banner${level === 500 ? ' (animated GIF)' : ''}.`)],
    ephemeral: true
  });
}

async function handleMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId ||
      message.content.startsWith('!') || getConfig(message.guild.id, 'xp_enabled') === 'false') return;

  const now = Date.now();
  const existing = db.prepare('SELECT xp,last_message_at FROM user_xp WHERE guild_id=? AND user_id=?')
    .get(message.guild.id, message.author.id);
  if (existing && now - existing.last_message_at < 60_000) return;

  const oldXp = existing?.xp || 0;
  const gained = randomInt(5, 16);
  const newXp = oldXp + gained;
  const oldLevel = levelForXp(oldXp);
  const newLevel = levelForXp(newXp);
  db.prepare(`INSERT INTO user_xp(guild_id,user_id,xp,last_message_at) VALUES(?,?,?,?)
    ON CONFLICT(guild_id,user_id) DO UPDATE SET xp=excluded.xp,last_message_at=excluded.last_message_at`)
    .run(message.guild.id, message.author.id, newXp, now);

  if (newLevel <= oldLevel) return;
  const banner = db.prepare('SELECT image_url,message_template FROM level_banners WHERE guild_id=? AND level=?')
    .get(message.guild.id, newLevel);
  const template = banner?.message_template ||
    (newLevel === 500 ? '🏆 {user} reached the legendary level {level}!' : '🎉 {user} reached level {level}!');
  const description = template.replaceAll('{user}', `<@${message.author.id}>`).replaceAll('{level}', String(newLevel));
  const announcement = embed(newLevel === 500 ? '🏆 Legendary milestone!' : '🎉 Level up!', description);
  if (banner) announcement.setImage(banner.image_url);
  await message.channel.send({
    embeds: [announcement],
    allowedMentions: { users: [message.author.id] }
  }).catch(error => console.error(`Could not announce level ${newLevel} for ${message.author.tag}:`, error));
}

module.exports = { commands: [levelsCommand], execute, handleMessage, levelForXp, validateImageUrl };
