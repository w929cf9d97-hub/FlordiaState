const { EmbedBuilder, Colors } = require('discord.js');

const NAVY = 0x101B35;
const GOLD = 0xD4AF37;

function embed(title, description, color = NAVY) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp()
    .setFooter({ text: 'Florida State Roleplay • FSRP Bot' });
}

function success(title, description) {
  return embed(`✅ ${title}`, description, GOLD);
}

function error(title, description) {
  return embed(`⚠️ ${title}`, description, Colors.Red);
}

function logEmbed(title, description) {
  return embed(title, description, GOLD);
}

module.exports = { NAVY, GOLD, embed, success, error, logEmbed };
