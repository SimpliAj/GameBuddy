<p align="center">
  <img src="screenshots/banner.png" alt="GameBuddy: free games, claimed for you" width="100%">
</p>

<p align="center">
  <img src="screenshots/popup.png" alt="GameBuddy popup: free games now, claimed inventory with money saved, and settings" width="100%">
</p>

# GameBuddy

GameBuddy is a browser extension for Chrome, Firefox, Brave, Opera, Opera GX and other Chromium browsers that claims free games for you on **Steam**, **Epic Games** and **GOG**, shows what is free right now, and keeps an inventory of everything it got you, with how much you saved.

**Website:** [gamebuddy.simpliaj.xyz](https://gamebuddy.simpliaj.xyz), with the install buttons for every browser.

Formerly **SteamBuddy**. Version 2.0 adds Epic Games and GOG, a new popup, Discord posts and sync between computers.

## Features
- **Auto-claim** free-to-keep games on Steam, Epic Games and GOG: when Chrome starts, every 1, 6 or 12 hours, daily, or right away with **Claim now**.
- **Free now**: the current free games with their cover, how long they stay free, whether you already own them, and the next Epic mystery game.
- **Claimed**: an inventory of every claimed game and DLC, with its store, its normal price and the total you saved.
- **Store sign-in status**: see at a glance whether you are signed in to each store, with a direct sign-in link.
- **Only list, never claim** mode, and a filter to skip Steam games below a chosen review score.
- **Discord**: one post per claimed game (picture, store, price, link) and one post when something needs your attention. Paste a webhook URL in Settings and press Test.
- **Discord bot**: [add GameBuddy to your server](https://discord.com/oauth2/authorize?client_id=1582770011070529660&scope=bot+applications.commands&permissions=150528) and it posts every new free game there. Run `/setup` to pick the channel and stores.
- **Toolbar icon**: green while auto-claim is on, grey while it is off.
- **Sync between computers**: your inventory and settings follow your Chrome profile.
- **On Steam pages**: a review chip under the game title, and Steam store links open in the Steam app.

<p align="center">
  <img src="screenshots/steam-page.png" alt="Review chip under the title on a Steam game page" width="420">
</p>

## Installation

### Chrome Web Store
Install GameBuddy from the [Chrome Web Store](https://chromewebstore.google.com/detail/blndmimoddockojkaopkklogifpgjcjc). Updates arrive automatically.

This works in Chrome, Brave, Opera, Opera GX, Vivaldi and other Chromium browsers. Opera asks once whether to allow extensions from the Chrome Web Store.

### Firefox Add-ons
Install GameBuddy for Firefox from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/gamebuddy-free-games/). Updates arrive automatically.

### From this repository
1. Download the zip from the [latest release](../../releases/latest) and unpack it, or clone this repository.
2. Open `chrome://extensions/` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unpacked folder.
4. Pin GameBuddy to the toolbar, open it, and turn on auto-claim in **Settings**.

Sign in to Steam, Epic Games and GOG in the same Chrome profile: GameBuddy claims with your own sessions and never sees your passwords.

## How auto-claim works
- Free games are read from the stores' public data: Epic's free games feed and its search for 100%-off games, Steam's search for 100%-off games, and GOG's giveaway. [GamerPower](https://www.gamerpower.com) adds more free Epic Games and GOG games.
- Claiming runs in background tabs that use your store login.
  - **Steam**: submits the game page's own free-license form, then checks the game shows as owned.
  - **Epic Games**: clicks **Get** and goes through the checkout. If Epic asks for a captcha or an age check, the tab comes to the front and waits for you.
  - **GOG**: claims the running giveaway. GOG signs you up for its marketing emails when you claim one; you can turn them off in your GOG account under Privacy & settings.
- **Keep sign-ins alive** (optional, in Settings): every 6 hours the stores you claim on are opened in a background tab so your sign-in renews, and you are told once when a store has signed you out. Tick "Remember me" when you sign in. It cannot stop Epic from asking for two-factor confirmation again, Chrome clearing cookies on exit, or sign-outs after an IP change (VPN).
- Games you own are remembered and skipped. A failed game is retried after about 20 hours, and each problem is reported only once.
- Some free Steam DLC can only be claimed if you own the base game; GameBuddy shows **Needs base game** for those.

## Sync between computers
Claimed games, the list of owned games and your settings are kept in Chrome's sync storage, so every computer signed in to the same Chrome profile sees the same inventory.
- Sign in to Chrome with the same Google account on each computer and keep sync on for extensions.
- The manifest has a fixed `key`, so the extension has the same ID wherever it is loaded unpacked from this repository. Don't remove it, or each copy gets its own ID and its own sync data.
- A copy from the Chrome Web Store has a different ID and does not share sync data with an unpacked copy.
- Chrome allows about 100 KB of sync data, so the latest 150 claims are synced; each computer keeps up to 300.

## Files
- `manifest.json`: extension metadata and permissions.
- `background.js`: Steam link redirect rules and starts the claim engine.
- `content.js`: Steam link redirect, age check and the review chip on Steam pages.
- `popup.html`, `popup.css`, `popup.js`: the popup (Free now, Claimed, Settings).
- `help.html`, `help.css`, `help.js`: the help page.
- `claimer/engine.js`: lists free games, schedules runs, opens claim tabs, records results, notifications and Discord posts.
- `claimer/sync.js`: sync between computers.
- `claimer/*-worker.js`, `claimer/epic-checkout.js`: the store-specific claim steps.
- `icons/`: the logo, green (auto-claim on) and grey (off).
- `fonts/`: Barlow and Barlow Condensed (SIL Open Font License).

## Credits
The auto-claim code is written from scratch, inspired by the feature set of [spin311/epic-free-games-claim](https://github.com/spin311/epic-free-games-claim).

## Contributing
Issues and pull requests are welcome.

## License
This project is licensed under the [MIT License](LICENSE). See the `LICENSE` file for details.

## Privacy
See the [privacy policy](privacypolicy.md). The GameBuddy extension has no server and collects no data.

The Discord bot has its own [terms of service](discord-bot/terms.md) and [privacy policy](discord-bot/privacy.md).
