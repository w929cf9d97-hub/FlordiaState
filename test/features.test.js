const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const { randomUUID } = require('node:crypto');

const databasePath = path.join(os.tmpdir(), `fsrp-bot-tests-${process.pid}.sqlite`);
process.env.DATABASE_PATH = databasePath;
process.env.DISCORD_TOKEN = 'test-token';
process.env.CLIENT_ID = '123456789012345678';

const { db, setConfig } = require('../src/db');
const { createChallenge } = require('../src/commands/community');
const { handleMessage: checkSpam } = require('../src/commands/automod');
const { parseStart } = require('../src/commands/events');
const { handleMessage: awardXp, levelForXp, validateImageUrl } = require('../src/commands/levels');
const commandModules = [
  require('../src/commands/admin'),
  require('../src/commands/staff'),
  require('../src/commands/community'),
  require('../src/commands/automod'),
  require('../src/commands/events'),
  require('../src/commands/levels')
];

after(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${databasePath}${suffix}`;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('verification challenges generate a private numeric code and solvable math prompt', () => {
  const code = createChallenge('number');
  assert.match(code.answer, /^\d{4}$/);

  const math = createChallenge('math');
  const match = math.prompt.match(/^What is (\d+) ([+-]) (\d+)\?$/);
  assert.ok(match);
  const [, left, operator, right] = match;
  const expected = operator === '+' ? Number(left) + Number(right) : Number(left) - Number(right);
  assert.equal(Number(math.answer), expected);
  assert.ok(expected >= 0);
});

test('all slash commands serialize and setup exposes all verification methods', () => {
  const commands = commandModules.flatMap(module => module.commands.map(command => command.toJSON()));
  assert.equal(new Set(commands.map(command => command.name)).size, commands.length);
  const setup = commands.find(command => command.name === 'setup');
  const verify = setup.options.find(option => option.name === 'verify');
  const method = verify.options.find(option => option.name === 'method');
  assert.deepEqual(method.choices.map(choice => choice.value), ['button', 'number', 'math']);
});

test('spam detection stays off until enabled and logs a configured flood', async () => {
  const guildId = `automod-${randomUUID()}`;
  const logs = [];
  const sendLog = async (_guild, title, description) => logs.push({ title, description });
  const message = (content) => ({
    guild: { id: guildId },
    author: { id: 'user-1', bot: false },
    member: { permissions: { has: () => false } },
    webhookId: null,
    content,
    mentions: { users: { size: 0 }, roles: { size: 0 }, everyone: false },
    channel: { toString: () => '#general' }
  });

  await checkSpam(message('one'), sendLog);
  assert.equal(logs.length, 0);
  setConfig(guildId, 'automod_enabled', 'true');
  setConfig(guildId, 'automod_message_limit', 3);
  setConfig(guildId, 'automod_window_seconds', 5);
  setConfig(guildId, 'automod_duplicate_limit', 10);
  setConfig(guildId, 'automod_mention_limit', 20);
  await checkSpam(message('one'), sendLog);
  await checkSpam(message('two'), sendLog);
  await checkSpam(message('three'), sendLog);
  assert.equal(logs.length, 1);
  assert.match(logs[0].description, /message flood/);

  await checkSpam({
    ...message('admin spam'),
    author: { id: 'admin-1', bot: false },
    member: { permissions: { has: () => true } }
  }, sendLog);
  assert.equal(logs.length, 1);
});

test('event start times require an explicit timezone and must be in the future', () => {
  const valid = new Date(Date.now() + 60 * 60_000).toISOString();
  assert.equal(parseStart(valid), Date.parse(valid));
  assert.throws(() => parseStart(valid.slice(0, -1)), /explicit timezone/);
  assert.throws(() => parseStart(new Date(Date.now() - 1000).toISOString()), /future/);
});

test('level thresholds and level-500 animated banner URLs are validated', () => {
  assert.equal(levelForXp(99), 0);
  assert.equal(levelForXp(100), 1);
  assert.equal(levelForXp(50_000), 500);
  assert.equal(validateImageUrl('https://example.com/banner.gif?theme=gold', 500), 'https://example.com/banner.gif?theme=gold');
  assert.throws(() => validateImageUrl('https://example.com/banner.png', 500), /must be a GIF/);
  assert.throws(() => validateImageUrl('http://example.com/banner.gif', 500), /HTTPS/);
});

test('XP awards respect the one-minute cooldown', async () => {
  const guildId = `xp-${randomUUID()}`;
  const userId = randomUUID();
  const message = {
    guild: { id: guildId },
    author: { id: userId, bot: false, tag: 'Test user' },
    webhookId: null,
    content: 'A useful message',
    channel: { send: async () => assert.fail('No level-up announcement expected yet') }
  };

  await awardXp(message);
  const firstXp = db.prepare('SELECT xp FROM user_xp WHERE guild_id=? AND user_id=?').get(guildId, userId).xp;
  assert.ok(firstXp >= 5 && firstXp <= 15);
  await awardXp(message);
  const secondXp = db.prepare('SELECT xp FROM user_xp WHERE guild_id=? AND user_id=?').get(guildId, userId).xp;
  assert.equal(secondXp, firstXp);
});
