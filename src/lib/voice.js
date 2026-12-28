const { Readable } = require('node:stream');
const {
  joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus,
  VoiceConnectionStatus, entersState, StreamType, NoSubscriberBehavior
} = require('@discordjs/voice');
const ffmpegPath = require('ffmpeg-static');

if (ffmpegPath) process.env.FFMPEG_PATH = ffmpegPath;

const sessions = new Map();
const MAX_CHUNK = 180;

function splitText(text) {
  const words = text.trim().split(/\s+/);
  const chunks = [];
  let chunk = '';
  for (const word of words) {
    if (word.length > MAX_CHUNK) throw new Error('A single word is too long for text-to-speech.');
    if (chunk && `${chunk} ${word}`.length > MAX_CHUNK) {
      chunks.push(chunk);
      chunk = word;
    } else {
      chunk = chunk ? `${chunk} ${word}` : word;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

async function join(message) {
  const channel = message.member?.voice?.channel;
  if (!channel) throw new Error('Join a voice channel first, then use `!join`.');
  const permissions = channel.permissionsFor(message.guild.members.me);
  const { PermissionFlagsBits } = require('discord.js');
  if (!permissions?.has(PermissionFlagsBits.Connect | PermissionFlagsBits.Speak)) throw new Error('I need **Connect** and **Speak** permissions in your voice channel.');
  const previous = sessions.get(message.guild.id);
  if (previous && previous.channelId !== channel.id) {
    throw new Error('I am already active in another voice channel in this server. Use `!leave` there before moving me.');
  }
  if (previous) return channel;
  const connection = joinVoiceChannel({
    channelId: channel.id, guildId: message.guild.id,
    adapterCreator: message.guild.voiceAdapterCreator,
    selfDeaf: false
  });
  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Stop } });
  connection.subscribe(player);
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000)
      ]);
    } catch {
      connection.destroy();
      if (sessions.get(message.guild.id)?.connection === connection) sessions.delete(message.guild.id);
    }
  });
  connection.on('error', error => console.error(`Voice connection error in guild ${message.guild.id}:`, error));
  player.on('error', error => console.error(`Voice player error in guild ${message.guild.id}:`, error));
  player.on(AudioPlayerStatus.Idle, () => {
    const current = sessions.get(message.guild.id);
    if (current?.queue.length) playNext(message.guild.id).catch(error => console.error('TTS playback error:', error));
  });
  sessions.set(message.guild.id, { connection, player, queue: [], channelId: channel.id });
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  } catch (error) {
    connection.destroy();
    sessions.delete(message.guild.id);
    throw new Error(`Could not connect to voice: ${error.message}`);
  }
  return channel;
}

async function playNext(guildId) {
  const session = sessions.get(guildId);
  if (!session || !session.queue.length) return;
  const text = session.queue.shift();
  const query = new URLSearchParams({
    ie: 'UTF-8', q: text, tl: 'en-US', total: '1', idx: '0',
    textlen: String(text.length), client: 'tw-ob', prev: 'input'
  });
  const url = `https://translate.google.com/translate_tts?${query}`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`The text-to-speech provider returned HTTP ${response.status}.`);
    const audio = Buffer.from(await response.arrayBuffer());
    const resource = createAudioResource(Readable.from(audio), { inputType: StreamType.Arbitrary });
    session.player.play(resource);
  } catch (error) {
    session.queue.length = 0;
    throw error;
  }
}

async function speak(guildId, text) {
  const session = sessions.get(guildId);
  if (!session) throw new Error('Use `!join` from a voice channel before using `!tts`.');
  if (!text.trim()) throw new Error('Provide the text to speak: `!tts Hello everyone`.');
  const chunks = splitText(text);
  if (chunks.length > 10) throw new Error('Keep each TTS message under 1,800 characters.');
  session.queue.push(...chunks);
  if (session.player.state.status === AudioPlayerStatus.Idle) await playNext(guildId);
}

function getSession(guildId) {
  const session = sessions.get(guildId);
  if (!session) throw new Error('The bot is not connected to a voice channel. Use `!join` first.');
  return session;
}

function assertSameVoiceChannel(message) {
  const session = getSession(message.guild.id);
  if (!message.member?.voice?.channelId || message.member.voice.channelId !== session.channelId) {
    throw new Error('Join the same voice channel as the bot to control playback.');
  }
  return session;
}

function leave(guildId) {
  const session = getSession(guildId);
  session.queue.length = 0;
  session.player.stop(true);
  session.connection.destroy();
  sessions.delete(guildId);
}

function stop(guildId) {
  const session = getSession(guildId);
  session.queue.length = 0;
  session.player.stop(true);
}

function pause(guildId) {
  const session = getSession(guildId);
  if (!session.player.pause()) throw new Error('There is no audio currently playing.');
}

function resume(guildId) {
  const session = getSession(guildId);
  if (!session.player.unpause()) throw new Error('Audio is not paused.');
}

module.exports = { join, speak, leave, stop, pause, resume, assertSameVoiceChannel };
