const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { statements, getConfig } = require('../db');

function hasStaffManager(member) {
  return member.permissions.has(PermissionFlagsBits.Administrator) ||
    (getConfig(member.guild.id, 'staff_manager_role') && member.roles.cache.has(getConfig(member.guild.id, 'staff_manager_role'))) ||
    highestRank(member) >= config.staffManagerLevel;
}

function highestRank(member) {
  if (!member?.guild) return 0;
  const ranks = statements.getRanks.all(member.guild.id);
  let highest = ranks.reduce((level, rank) =>
    member.roles.cache.has(rank.role_id) ? Math.max(level, rank.level) : level, 0);
  const managerRoleId = getConfig(member.guild.id, 'staff_manager_role');
  if (member.permissions.has(PermissionFlagsBits.Administrator) ||
      (managerRoleId && member.roles.cache.has(managerRoleId))) {
    highest = Math.max(highest, config.staffManagerLevel);
  }
  if (member.id === member.guild.ownerId) highest = Number.MAX_SAFE_INTEGER;
  return highest;
}

function assertStaffManager(interaction) {
  if (!hasStaffManager(interaction.member)) {
    throw new Error('Only an authorized staff manager can use this command.');
  }
}

function assertManageGuild(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) &&
      !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    throw new Error('You need the **Manage Server** permission to use this command.');
  }
}

function assertRoleManageable(guild, role) {
  const botMember = guild.members.me;
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    throw new Error('I need the **Manage Roles** permission.');
  }
  if (!role) throw new Error('That role no longer exists.');
  if (role.managed || role.id === guild.id || role.position >= botMember.roles.highest.position) {
    throw new Error('I cannot manage that role. Check that it is not managed and is below my highest role.');
  }
}

function assertTargetBelowActor(interaction, targetMember, { strict = false } = {}) {
  if (targetMember.id === interaction.user.id) throw new Error('You cannot use this action on yourself.');
  if (targetMember.id === interaction.guild.ownerId) throw new Error('The server owner cannot be targeted.');
  const actorRank = highestRank(interaction.member);
  const targetRank = highestRank(targetMember);
  if (interaction.user.id !== interaction.guild.ownerId &&
      (targetRank > actorRank || (strict && targetRank === actorRank))) {
    throw new Error('You cannot manage a member whose configured staff rank is equal to or higher than yours.');
  }
}

function requireGuild(interaction) {
  if (!interaction.guild || !interaction.member) throw new Error('This command can only be used in a server.');
}

module.exports = {
  hasStaffManager, highestRank, assertStaffManager, assertManageGuild,
  assertRoleManageable, assertTargetBelowActor, requireGuild
};
