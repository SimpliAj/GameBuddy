# Privacy Policy – GameBuddy Discord Bot

**Last updated:** December 16, 2026

This policy covers the GameBuddy Discord bot. The Chrome extension has [its own policy](../privacypolicy.md).

## What is stored

When an admin runs `/setup`, the bot stores for that server:

* the server ID
* for each store: whether it is on, the ID of the channel for the posts, the ID of the role to ping (if one was chosen) and the time of the setup

It also stores which games were already posted in the server and when, so no game is posted twice.

## What is not stored

The bot does **not** read messages and does not store user names, user IDs, messages or member lists. When someone uses a command, Discord sends the bot details about that person. The bot uses the command to answer and does not save who sent it.

## What the data is used for

Only to post free games in the chosen channel. The data is not sold, not used for advertising and not shared with third parties.

Technical logs can contain server and channel IDs, for example when the bot can no longer post in a channel.

## Other services

* **Discord** delivers the posts and commands. See [Discord's privacy policy](https://discord.com/privacy).
* **Steam, Epic Games and GamerPower** are asked for free games. These requests contain no information about servers or users.

Links in the posts open the websites of the stores, which have their own privacy policies.

## How long data is kept

`/stop` ends the posts and deletes the stores, channels and roles you chose. If the bot was removed from the server, they are deleted the next time it tries to post there. The server ID with the list of already posted games stays stored until you ask for it to be deleted. Deleted data can remain in backups for a limited time.

## Deleting your data

Ask in the [support server](https://discord.gg/X5YKZBh9xV) and name your server. You need to be its owner or an admin. Everything stored for the server is then deleted.

## Changes

This policy can change. The current version is always on this page, with the date at the top.

## Contact

Open an issue at https://github.com/SimpliAj/GameBuddy/issues or ask in the [support server](https://discord.gg/X5YKZBh9xV).
