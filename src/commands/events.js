const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { db, audit } = require('../db');
const { embed, success } = require('../lib/embeds');
const { assertManageGuild, requireGuild } = require('../lib/security');

const eventCommand = new SlashCommandBuilder().setName('event').setDescription('Schedule server events and reminders')
  .addSubcommand(s => s.setName('create').setDescription('Schedule an event')
    .addStringOption(o => o.setName('title').setDescription('Event title').setMaxLength(150).setRequired(true))
    .addStringOption(o => o.setName('description').setDescription('Event details').setMaxLength(1500).setRequired(true))
    .addStringOption(o => o.setName('starts_at').setDescription('ISO date/time with timezone, for example 2027-01-10T18:00:00Z').setMaxLength(35).setRequired(true))
    .addChannelOption(o => o.setName('channel').setDescription('Announcement channel (defaults to this channel)')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand(s => s.setName('list').setDescription('List upcoming server events'))
  .addSubcommand(s => s.setName('cancel').setDescription('Cancel a scheduled event')
    .addIntegerOption(o => o.setName('id').setDescription('Event ID').setMinValue(1).setRequired(true)));

let scheduler;
let processing = false;

function parseStart(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error('Enter an ISO date/time with an explicit timezone, such as `2027-01-10T18:00:00Z`.');
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error('That event date/time is invalid.');
  if (timestamp <= Date.now()) throw new Error('The event must start in the future.');
  if (timestamp > Date.now() + 365 * 24 * 60 * 60_000) throw new Error('Events can be scheduled up to one year ahead.');
  return timestamp;
}

async function fetchWritableChannel(client, channelId) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !channel.permissionsFor(channel.guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
    throw new Error(`I cannot send event announcements in channel ${channelId}.`);
  }
  return channel;
}

async function sendEventNotice(client, row, title, body) {
  const channel = await fetchWritableChannel(client, row.channel_id);
  await channel.send({
    embeds: [embed(title, body)],
    allowedMentions: { parse: [] }
  });
}

async function processEvents(client) {
  if (processing) return;
  processing = true;
  try {
    const now = Date.now();
    const rows = db.prepare("SELECT * FROM scheduled_events WHERE status='scheduled' ORDER BY starts_at LIMIT 100").all();
    for (const row of rows) {
      const seconds = Math.floor(row.starts_at / 1000);
      if (row.starts_at <= now) {
        try {
          await sendEventNotice(client, row, `🔴 Event starting: ${row.title}`,
            `${row.description}\n\n**Started:** <t:${seconds}:F>`);
        } catch (error) {
          console.error(`Could not send start notice for event #${row.id}:`, error);
        }
        db.prepare("UPDATE scheduled_events SET status='started' WHERE id=? AND status='scheduled'").run(row.id);
        continue;
      }

      const remaining = row.starts_at - now;
      const reminder = remaining <= 15 * 60_000 && !row.reminder_15m_sent
        ? ['reminder_15m_sent', '⏰ Event starting soon']
        : remaining <= 60 * 60_000 && remaining > 15 * 60_000 && !row.reminder_1h_sent
          ? ['reminder_1h_sent', '📅 Event reminder']
          : null;
      if (!reminder) continue;
      try {
        await sendEventNotice(client, row, `${reminder[1]}: ${row.title}`,
          `${row.description}\n\n**Starts:** <t:${seconds}:F> (<t:${seconds}:R>)`);
        db.prepare(`UPDATE scheduled_events SET ${reminder[0]}=1 WHERE id=? AND status='scheduled'`).run(row.id);
      } catch (error) {
        console.error(`Could not send reminder for event #${row.id}:`, error);
      }
    }
  } finally {
    processing = false;
  }
}

function scheduleOpenEvents(client) {
  if (scheduler) clearInterval(scheduler);
  scheduler = setInterval(() => {
    processEvents(client).catch(error => console.error('Event reminder scheduler failed:', error));
  }, 30_000);
  scheduler.unref();
  processEvents(client).catch(error => console.error('Could not restore event reminders:', error));
}

async function execute(interaction) {
  requireGuild(interaction);
  const action = interaction.options.getSubcommand();

  if (action === 'create') {
    assertManageGuild(interaction);
    const startsAt = parseStart(interaction.options.getString('starts_at'));
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    if (!channel?.isTextBased() || !channel.permissionsFor(interaction.guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
      throw new Error('I cannot send event announcements in that channel.');
    }
    const title = interaction.options.getString('title');
    const description = interaction.options.getString('description');
    const created = db.prepare(`INSERT INTO scheduled_events(guild_id,channel_id,creator_id,title,description,starts_at)
      VALUES(?,?,?,?,?,?)`).run(interaction.guildId, channel.id, interaction.user.id, title, description, startsAt);
    const id = Number(created.lastInsertRowid);
    try {
      const message = await channel.send({
        embeds: [embed(`📅 ${title}`, `${description}\n\n**Starts:** <t:${Math.floor(startsAt / 1000)}:F> (<t:${Math.floor(startsAt / 1000)}:R>)`)],
        allowedMentions: { parse: [] }
      });
      db.prepare('UPDATE scheduled_events SET message_id=? WHERE id=?').run(message.id, id);
    } catch (error) {
      db.prepare('DELETE FROM scheduled_events WHERE id=?').run(id);
      throw new Error(`Could not post the event announcement: ${error.message}`);
    }
    audit(interaction.guildId, interaction.user.id, interaction.user.id, 'event_created', title, { eventId: id, startsAt, channelId: channel.id });
    return interaction.reply({ embeds: [success('Event scheduled', `Event **#${id} — ${title}** is posted in ${channel}. I’ll send reminders 1 hour and 15 minutes before it starts.`)], ephemeral: true });
  }

  if (action === 'list') {
    const rows = db.prepare("SELECT id,title,starts_at,channel_id FROM scheduled_events WHERE guild_id=? AND status='scheduled' ORDER BY starts_at LIMIT 10")
      .all(interaction.guildId);
    const description = rows.length
      ? rows.map(row => `**#${row.id} — ${row.title}**\n<t:${Math.floor(row.starts_at / 1000)}:F> • <#${row.channel_id}>`).join('\n\n')
      : 'There are no upcoming events.';
    return interaction.reply({ embeds: [embed('Upcoming events', description)], ephemeral: true });
  }

  assertManageGuild(interaction);
  const id = interaction.options.getInteger('id');
  const row = db.prepare("SELECT * FROM scheduled_events WHERE guild_id=? AND id=? AND status='scheduled'")
    .get(interaction.guildId, id);
  if (!row) throw new Error(`Scheduled event #${id} was not found.`);
  db.prepare("UPDATE scheduled_events SET status='cancelled' WHERE guild_id=? AND id=? AND status='scheduled'")
    .run(interaction.guildId, id);
  if (row.message_id) {
    const channel = await interaction.guild.channels.fetch(row.channel_id).catch(error => {
      console.error(`Could not fetch channel for cancelled event #${id}:`, error);
      return null;
    });
    const message = channel?.isTextBased() ? await channel.messages.fetch(row.message_id).catch(error => {
      console.error(`Could not fetch announcement for cancelled event #${id}:`, error);
      return null;
    }) : null;
    if (message?.embeds[0]) {
      const original = message.embeds[0];
      await message.edit({ embeds: [embed(`❌ Cancelled: ${row.title}`, original.description || 'This event has been cancelled.')] })
        .catch(error => console.error(`Could not update announcement for cancelled event #${id}:`, error));
    }
  }
  audit(interaction.guildId, interaction.user.id, interaction.user.id, 'event_cancelled', row.title, { eventId: id });
  return interaction.reply({ embeds: [success('Event cancelled', `Event **#${id} — ${row.title}** was cancelled.`)], ephemeral: true });
}

module.exports = { commands: [eventCommand], execute, scheduleOpenEvents, processEvents, parseStart };
