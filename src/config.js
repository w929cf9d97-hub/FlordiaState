require('dotenv').config();

const config = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID || null,
  databasePath: process.env.DATABASE_PATH || './data/fsrp.sqlite',
  staffManagerRoleId: process.env.STAFF_MANAGER_ROLE_ID || null,
  staffManagerLevel: Number.parseInt(process.env.STAFF_MANAGER_LEVEL || '100', 10),
  maxTimeoutHours: Number.parseInt(process.env.MAX_TIMEOUT_HOURS || '672', 10),
  defaults: {
    log_channel: process.env.LOG_CHANNEL_ID,
    welcome_channel: process.env.WELCOME_CHANNEL_ID,
    verification_channel: process.env.VERIFICATION_CHANNEL_ID,
    verified_role: process.env.VERIFIED_ROLE_ID,
    unverified_role: process.env.UNVERIFIED_ROLE_ID,
    staff_manager_role: process.env.STAFF_MANAGER_ROLE_ID,
    ticket_category: process.env.TICKET_CATEGORY_ID,
    suggestion_channel: process.env.SUGGESTION_CHANNEL_ID,
    report_channel: process.env.REPORT_CHANNEL_ID
  }
};

if (!config.token || !config.clientId) {
  throw new Error('DISCORD_TOKEN and CLIENT_ID are required. Copy .env.example to .env and configure them.');
}
if (!Number.isInteger(config.staffManagerLevel) || config.staffManagerLevel < 1) {
  throw new Error('STAFF_MANAGER_LEVEL must be a positive integer.');
}
if (!Number.isInteger(config.maxTimeoutHours) || config.maxTimeoutHours < 1 || config.maxTimeoutHours > 672) {
  throw new Error('MAX_TIMEOUT_HOURS must be an integer from 1 through 672.');
}

module.exports = config;
