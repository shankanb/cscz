# Defuse Zero

Browser tactical shooter (bomb defusal) with LAN multiplayer and a sandbox mode. Original game, not affiliated with or using assets from any existing title.

## Status: milestone 3 of 7

Done: Source-style movement + collision, greybox map "Dune Run", authoritative LAN server, lobby, client prediction + interpolation, and now weapons: knife, pistol, SMG, rifle, shotgun and scoped sniper with recoil, spread, reloads, hitboxes (head/body/legs), damage falloff, lag-compensated hit registration, kills and 3 s respawns.
Next: rounds, bomb plant/defuse, economy and the buy menu (milestone 4). Grenades and armor are milestone 5.

## Playing over LAN

```powershell
npm run host       # builds the client, then serves game + websocket on port 3000
```

The server prints a LAN URL (e.g. `http://192.168.1.20:3000`); everyone opens it in Chrome/Edge. Allow Node.js through Windows Firewall (private networks) the first time. Host = first player to join; 1 to 5 players per team, 10 max, host starts once both teams have a player. A match ends if a team empties.

## Development

```powershell
npm run server     # game server on :3000 (terminal 1)
npm run dev        # Vite client on :5173, proxies /ws to the server (terminal 2)
npm test           # movement, map, room, prediction and websocket tests
npm run typecheck
npm run build
```

## Layout

- `shared/` - code used by client, server and sandbox (constants, collision, movement, map, protocol)
- `server/` - `room.ts` (lobby + authoritative sim, transport-agnostic), `index.ts` (HTTP static + WebSocket + 64 Hz loop)
- `client/` - Three.js renderer, input, networking, prediction, interpolation, UI
- `tests/` - node:test suites run through tsx

## Controls

WASD move, mouse look, Space jump, Ctrl/C crouch, Shift walk, left click fire, right click scope (sniper), R reload, 1/2/3 primary/pistol/knife, Q last weapon, wheel cycle, F3 debug HUD. Temporary dev keys until the buy menu: G cycles the primary weapon, K respawns in sandbox.

## Sound and textures

Everything is generated in code, so there are no asset files and no licensing questions.

- `client/audio.ts` synthesises all sounds with WebAudio: per-weapon shots (plus pump/bolt cycling), reload sequences, footsteps that differ on sand/stone/wood, jumps and landings scaled by fall speed, bullet impacts, hurt/death, hit ticks and a wind ambience. Sounds are positional: distance falloff, stereo pan, and muffled when a wall is in the way.
- `client/footsteps.ts` turns movement into step/jump/land events for the local player (every sim tick) and remote players (from snapshots). Walking (Shift) and crouching are silent, like classic tactical shooters.
- `client/textures.ts` draws the textures: sandstone brick, paving, stone blocks, wooden crates, brushed metal, fabric, a sky dome. `client/uvtile.ts` maps them in world space so patterns are continuous across boxes.
- A volume slider (saved in the browser) is in the start screen and pause menu.

## Combat design

- Weapons are data in `shared/weapons.ts` (damage, rate, spread, recoil, speed...), easy to retune.
- Movement and weapons are one deterministic sim (`stepSim` in `shared/combat.ts`). Bullet directions are seeded by the command number, so the client predicts exactly the bullets the server resolves; recoil and spread are part of the predicted state.
- Hit registration is server-side: the server rewinds other players to what the shooter was seeing (`viewTick`, max 300 ms) using the same snapshot history clients interpolate, then ray-casts head/body/legs boxes and the map.
- Friendly fire is off (setting exists in `RoomSettings`; configurable in milestone 4).

## Netcode (Source-style)

- Client sends one command per 64 Hz tick, predicts locally, and keeps unacknowledged commands.
- Server runs the same `stepSim`, throttles commands to 64/s per player (speed-hack guard), sends 32 snapshots/s with the last processed command number.
- On a snapshot the client rewinds to the server state and replays pending commands; corrections are smoothed visually, snapped above 64 units.
- Other players are drawn 100 ms in the past, interpolated between snapshots.
- Messages are compact JSON arrays today (`shared/protocol.ts`); moving to binary only touches that file.

## Conventions

Units are Source-style (1 unit ~ 1 inch). +X east, +Y up, +Z south. yaw 0 faces north (-Z).
Fixed 64 Hz tick; `stepSim(sim, cmd, world, seq)` is deterministic so the server and client prediction can share it.
Crates marked 64 units high need a crouch-jump; 48-unit ones need a plain jump. Jump does not auto-hop.
