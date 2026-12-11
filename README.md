# Manhunty test build

Real-life hide and seek with GPS. A small Node game server plus a phone web app. No packages to install.

## What works

- Host a game with all the rules: Manhunt, Family (referee) and Hide & Seek modes; game length 15 min to 48 h; location updates every 30 s to 5 min or custom; head start 10 s to 5 min; what runners see (compass and distance, compass only, nothing, map, map with chasers); caught runners become chasers; power-ups on or off and how long they last; a play zone you place on the map, with shrinking.
- 5-digit join code, invite link, lobby with teams, Ready, random teams, remove player.
- Real GPS on every phone. Chasers see runners only at each location update. Runners get a compass pointing at each chaser (it turns with the phone once you allow the compass).
- Catching by typing the runner's 4-digit catch code.
- Power-ups: Scan, Decoy (tap the map to place it), Blackout, Stealth, Map. Everyone starts with 2 of each in this test build.
- Play zone warning with a 30-second countdown, alarm sound and vibration, then you're out.
- Chat to everyone or your team only (500 characters).
- Family mode referee: sees everyone live, can remove a player, can end the game and pick the winner.
- Game over screen with results and distance covered, and Play again.
- Positions are deleted about 5 minutes after a game and chat about 10 minutes after.
- Tabs: **Play** (host, join, invites, daily bonus, friends online), **Friends** (your friend code and link, add by code, online status), **History** (past games with role, result, distance, catches), **Shop** (coins and power-ups to buy) and **Settings** (name, alarm, metres or feet, test mode, export or delete your data).
- Each device gets a profile automatically, with no sign-up. It starts with 100 coins and 2 of each power-up. Games pay 10 coins, 20 more for a win and 15 per catch. Profiles are saved in `data/profiles.json`.

Not in this build: sign-in accounts (profiles live on the device, so clearing browser data starts a new one), payments (everything is free, with no Pro plan or subscription), widgets and Apple Watch.

## Try it on this computer

```
node server.js
```

Open http://localhost:3000/?sim=1 in two browser tabs. `?sim=1` turns on test mode: each tab is a separate player and you move by tapping the map or the N/E/S/W arrows. Your desktop browser may also share its real location on localhost.

## Quick https link from this PC (for phones)

Phones only share GPS with https sites. With the server running, start a free Cloudflare tunnel in a second terminal:

```
tools\cloudflared.exe tunnel --url http://localhost:3000
```

It prints an address like `https://some-random-words.trycloudflare.com`. Wait about a minute before opening it: if a phone or your router looks it up too early, it can remember "not found" for a while. Open that on every phone, on Wi-Fi or mobile data. The address changes each time you start the tunnel, and it stops working when you close the terminal or the PC sleeps. Anyone with the address can open the game while it runs.

## Put it online (free, about 10 minutes)

Phones only share GPS with sites on https, so the game has to be online to play outside.

1. Create a free GitHub account at https://github.com if you don't have one.
2. Create a new repository called `manhunty`. Choose Private if you like.
3. On the empty repository page, click **uploading an existing file** and drag in everything in this folder (`server.js`, `package.json`, `render.yaml`, `README.md` and the `public` folder). Click **Commit changes**.
4. Create a free account at https://render.com and sign in with GitHub.
5. In Render, click **New** then **Blueprint**, pick the `manhunty` repository and click **Apply**. Render reads `render.yaml` and starts the server.
6. When it shows **Live**, open the address it gives you (like `https://manhunty-xxxx.onrender.com`) on each phone.

## Playing outside

- Allow location when the phone asks. On iPhone, if you said no: Settings > Privacy & Security > Location Services > Safari Websites > While Using.
- Keep Manhunty open on screen during a game. Phone browsers stop sharing location when the screen locks or you switch apps. The app keeps the screen awake where the browser allows it.
- On iPhone, tap **Turn on phone compass** so the runner compass turns with you.
- Add it to the home screen (Share > Add to Home Screen) so it opens full screen.

## Near-chaser alert and floors

- **Near-chaser alert** (host option, off by default): a runner gets a banner, sound and vibration when a chaser is within 15, 30 or 50 m. "Very close" at half that distance repeats every few seconds. It allows for both phones' GPS error, and Blackout hides it.
- **Several floors** (host option): pick the lowest and highest floor (B5 to L20). Everyone has a floor picker in the top bar. Map labels show each player's floor, players on other floors are faded, the compass says "1 up" or "2 down", and the alert only fires for a chaser on your floor (otherwise it says "Chaser 1 floor above").
- **Seekers and floors:** at each location update a seeker only sees the runners who are on the seeker's floor, at their exact position. If none are, the seeker sees "No runners on this floor. Check other floors!" Changing floors with the picker shows that floor's runners from the last update straight away. Scan still reveals runners on every floor.
- **Automatic floors:** phones that report a reliable height (mostly iPhones) switch floors by themselves after a floor change has held for 6 seconds. Other phones change floors with the picker. The GPS check screen says which kind of phone you have.

## Google Maps (optional)

The game uses OpenStreetMap unless the server has a Google Maps key. To switch to Google Maps, set the environment variable `GOOGLE_MAPS_KEY` (in Render: the service › Environment) to a Maps JavaScript API key restricted to your site's address. If the key is missing or refused, the game says so once and keeps using OpenStreetMap.

## Playing in a mall or indoors

- Before you start, open **Check GPS at this venue** (Play tab or Settings) and walk around for a minute. *Good to play* means about ±25 m or better.
- Keep Wi-Fi switched on even on mobile data, and turn on Precise Location. Phones place you indoors using nearby Wi-Fi.
- GPS can't tell floors apart. Play on one floor or agree which floors count.
- Use the **Mall floor · 150 m** or **Big mall · 300 m** zone, and updates every 1 to 2 minutes.
- The app smooths indoor GPS jitter, ignores impossible jumps, and only starts the out-of-zone countdown when someone is clearly past the edge given their accuracy.
- Positions shown to chasers carry a soft ring showing how sure the position is.

## Good to know

- Render's free plan goes to sleep after 15 minutes without visitors. The first visit after that takes about a minute to load.
- Games live in the server's memory. If the server restarts or sleeps, games in progress end.
- Map tiles come from OpenStreetMap's free tile server, which is fine for testing with friends. Before a public launch, switch `TILE_URL` in `public/app.js` to a paid provider such as MapTiler or Stadia Maps.
