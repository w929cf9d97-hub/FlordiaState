# FSRP Bot

FSRP Bot is a persistent Discord management bot for Florida State Roleplay, built with Node.js 22 or newer, Discord.js v14, and SQLite. It provides welcome and button verification, moderation, staff rank and history tools, tickets, suggestions, polls, giveaways, server event logs, and voice text-to-speech.

## Requirements

- Node.js 22 or newer and npm
- A Discord application and bot token from the [Discord Developer Portal](https://discord.com/developers/applications)
- A Discord server where you can install the bot
- For hosting on Render, a **Background Worker** and a persistent disk for SQLite

Enable **Server Members Intent** and **Message Content Intent** in the bot's Developer Portal settings. The bot uses voice state, guild moderation, guild message, and guild member gateway events as well.

## Local setup

1. Install dependencies: `npm ci`
2. Copy `.env.example` to `.env`; set `DISCORD_TOKEN` and `CLIENT_ID`.
3. Optionally set `GUILD_ID` to your test server. Guild-scoped slash commands update immediately; without it, commands are registered globally and may take time to appear.
4. Invite the application with the `bot` and `applications.commands` scopes. Grant only the permissions the features you enable. Commonly needed permissions include View Channels, Send Messages, Embed Links, Read Message History, Manage Roles, Manage Channels, Manage Messages, Moderate Members, Kick Members, Ban Members, Connect, and Speak. Put the bot's highest role above the verified, unverified, and staff rank roles it needs to assign.
5. Start the bot. On startup, it registers the slash commands automatically:

   ```sh
   npm start
   ```

Set `GUILD_ID` to your test server while configuring the bot; guild commands update immediately. Without it, commands are registered globally and can take up to an hour to appear. You can also run `npm run deploy` manually to register commands without starting the bot.

The SQLite database is created automatically at `./data/fsrp.sqlite` by default. Do not commit `.env` or the database.

## Render Background Worker deployment

1. Push this project to a Git repository connected to Render.
2. Create a **Background Worker** (not a web service) from the repository.
3. Set the build command to `npm ci` and the start command to `npm start`. Node.js 22 or newer is required.
4. Add a Render persistent disk (for example, mount path `/var/data`, at least 1 GB).
5. Set these Render environment variables:
   - `DISCORD_TOKEN`: bot token
   - `CLIENT_ID`: Discord application ID
   - `DATABASE_PATH`: `/var/data/fsrp.sqlite`
   - Optionally `GUILD_ID` while testing and `STAFF_MANAGER_ROLE_ID` / `STAFF_MANAGER_LEVEL` for staff authorization.
6. Start the worker. It registers slash commands on startup; set `GUILD_ID` to your test server for immediate command availability. Without it, global command updates can take up to an hour.
7. Check the worker logs for the connected account, command registration count, and configuration, Discord, SQLite, and voice errors. You can run `npm run deploy` manually if needed.

The disk is essential: without persistent storage a redeploy or worker restart can lose the SQLite database. Run a single worker instance against this SQLite file; SQLite is not a shared multi-instance database.

## First-time server configuration

1. Run `/setup wizard` as a member with **Manage Server**. Configure the log, welcome, verification, ticket category, suggestion, and report channels, plus verified/unverified roles.
2. Run `/setup verify role:<role> method:<button|number|math>` to choose the verified role and verification challenge. Then run `/verify panel` in the channel where new members should see it.
3. Set a welcome message with `/setup welcome-message`; the supported tokens are `{user}`, `{server}`, and `{memberCount}`.
4. Add rank roles in ascending order with unique levels using `/setup rank-add role:<role> level:<number>`. For example, use levels 10, 20, 30, and 100. Configure the staff manager role with `/setup wizard` (or `STAFF_MANAGER_ROLE_ID`) or grant trusted staff a configured rank at or above `STAFF_MANAGER_LEVEL`.
5. Check `/setup view`, then post the support panel with `/ticket panel`.
6. Confirm the bot can view and send in each configured channel and can manage the configured roles.

The bot never assigns arbitrary promotion roles: promotions and demotions move exactly one step along the configured rank ladder. Staff managers cannot promote a member to their own rank or higher. Discord role hierarchy is checked independently of the configured staff ladder.

## Features and commands

- **Welcome and verification:** configurable welcome embeds; optional unverified role on join; button verification assigns the configured verified role and removes the unverified role.
- **Logging:** member joins/leaves/updates, message edits/deletions, channel and role changes, bans/unbans, voice channel changes, and blacklist enforcement are sent to the configured log channel. Staff actions and moderation cases are also stored in SQLite.
- **Moderation:** `/mod warn`, `/mod timeout`, `/mod untimeout`, `/mod kick`, `/mod ban`, `/mod unban`, and `/mod purge`. Each action checks Discord permissions and role hierarchy; warnings and cases are persisted.
- **Staff:** `/staff promote`, `/staff demote`, `/staff strike`, `/staff loa-request`, `/staff loa-review`, `/staff history`, `/staff apply`, `/staff applications`, `/staff application-view`, and `/staff application-review`. Applications are private and require staff-manager review; approval never silently assigns a role.
- **Blacklist:** `/blacklist add`, `/blacklist remove`, `/blacklist check`, and `/blacklist list`. Adding a current member bans them; returning blacklisted users are automatically banned. Only authorized staff managers can change or inspect the list.
- **Verification:** `/setup verify` selects a verified role and one-click, private number-code, or math-question verification. `/verify panel` posts in the current channel. Number and math challenges are private, expire after five minutes, and allow three attempts.
- **AutoMod:** `/automod enable`, `/automod disable`, `/automod settings`, and `/automod configure`. It starts disabled; defaults are 5 messages per 5 seconds, 3 repeated messages, and 5 mentions. Detections are logged without deleting messages or punishing members.
- **Events:** `/event create`, `/event list`, and `/event cancel`. Events persist across restarts and send reminders 1 hour and 15 minutes before their start time.
- **Levels:** `/levels rank`, `/levels leaderboard`, `/levels banner-set`, and `/levels banner-remove`. Members earn 5–15 XP at most once per minute; each level takes 100 XP. Admins can configure level-up image URLs and message templates. Set a public HTTPS GIF URL with `/levels banner-set level:500 image_url:<gif-url>` for the animated level-500 milestone.
- **Community:** `/announce`, `/report`, `/suggest`, `/poll`, `/giveaway create`, `/giveaway close`, and `/ticket panel`. Ticket, poll, suggestion, and giveaway button interactions are stored and survive restarts; open polls/giveaways with timers are restored on startup.
- **Voice:** `!join`, `!leave`, `!tts <text>`, `!stop`, `!pause`, `!resume`, and `!help`.
- **Help:** `/help` lists the slash and prefix command groups.

Slash command names and options are defined in `src/commands/`. SQLite schema and persistence are in `src/db.js`; gateway event handlers are in `src/index.js`.

## Text-to-speech service

Voice playback uses `@discordjs/voice` and the included `ffmpeg-static` binary to play generated MP3 audio in Discord. Speech audio is requested from Google's public Translate text-to-speech endpoint; this is not an official Google Cloud Text-to-Speech API, has no service-level guarantee, and may impose rate or text-length limits. Keep messages reasonable and ensure the worker can make outbound HTTPS requests. No Google API key is required for this public endpoint. If you need production SLAs or a licensed voice service, replace the provider in `src/lib/voice.js` with an authenticated TTS provider and configure its credentials as environment variables.

## Security and operational notes

- Never share the bot token or commit `.env`.
- Restrict staff manager access. Keep bot, staff, and moderation roles below the server owner's role; the bot must also be above roles it needs to edit.
- The bot's interaction handlers return permission and configuration errors to the user and log operational failures to the worker console.
- SQLite is durable on Render only when `DATABASE_PATH` points to a mounted persistent disk.
- Configure Discord's privileged intents before inviting or restarting the bot. Prefix commands require Message Content Intent.

## Validation

Run `npm run check` for Node.js syntax checks and `npm test` for focused feature tests. `npm run deploy` manually registers slash commands for the configured application and guild/global scope.
