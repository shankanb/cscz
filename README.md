# Defuse Zero

Browser tactical shooter (bomb defusal) with LAN multiplayer and a sandbox mode. Original game, not affiliated with or using assets from any existing title.

## Status: milestone 4 of 7 done

Done so far:
- **Core:** Source-style movement and collision, authoritative LAN server, lobby, client prediction and interpolation.
- **Combat:** six weapons (pistol, SMG, rifle, shotgun, sniper, paddle) with fixed spray patterns for the rifle, SMG and pistol, hit zones (head, body, legs), range falloff and lag-compensated hit registration.
- **Paintball look:** markers, masked players, paint splatter on walls and players, soft shadows and reflections, positional synthesized sound.
- **Map:** the original map "Dune Run" with textures, props, a distant skyline, callout names on the HUD, a minimap and a hold-Tab full map (teammates only, never enemies; the bomb is shown to T only).

- **Rounds and bomb (milestone 4):** freeze and buy time, live rounds, bomb plant, defuse and explosion, win rules, an economy and buy menu, and host-customizable match settings. Details below.

Next: grenades and armor (milestone 5), the sandbox practice mode (milestone 6), and final polish (milestone 7).

## Rounds, bomb and economy

**A round**
- **Freeze (default 10 s):** nobody can move or shoot, but everyone can look around and buy near their spawn.
- **Live (default 1:55):** one T carries the bomb. If the carrier dies, the bomb drops and any T who walks over it picks it up.
- **Plant:** the carrier stands still on a bomb site and holds **E** (default 3.2 s). Moving or letting go restarts it.
- **Defuse:** a CT stands next to the planted bomb and holds **E** (default 10 s). The bomb explodes after its timer (default 40 s), killing players near the blast.
- **Round ends when:** all CTs are eliminated (T win), all Ts are eliminated before a plant (CT win), time runs out (CT win), the bomb explodes (T win) or is defused (CT win). A planted bomb keeps the round alive even if every T dies. Rounds repeat until a team has won the "rounds to win" count; the match then returns to the lobby.
- **Half time:** teams swap sides after (rounds to win - 1) rounds, with scores and money reset (can be switched off).
- **No respawns:** eliminated players wait for the next round. Players who join mid-round start with the next one.

**Money and buying** (`shared/economy.ts`)
- Everyone starts with a pistol and the start money (default $800). Press **B** near your spawn during freeze or the extra buy time to open the menu; press a number to buy: SMG $1250, Shotgun $1200, Rifle $2700, Sniper $4750. Weapons you live with carry over; dying loses your primary.
- Kill rewards: paddle $1500, shotgun $900, SMG $600, rifle and pistol $300, sniper $100 (none for team kills).
- Round bonuses: win $3250; loss $1400 rising by $500 per consecutive loss up to $3400; Ts also get $800 each if the bomb was planted and they still lost. Money is capped (default $16000).

**Match settings** (host only, in the lobby; the server validates and clamps everything, and saves the last settings to `match-settings.json`)
- Rounds to win, round time, freeze/buy time, extra buy time, bomb timer, plant time, defuse time, start money, money cap, friendly fire, swap sides at half time.

**The bomb is secret**: its position is only ever sent to T while it is carried or dropped, and to everyone once planted (CT needs it to defuse). The map shows it to T only.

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

WASD move, mouse look, Space jump, Ctrl/C crouch, Shift walk, left click fire, right click scope (sniper), R reload, 1/2/3 primary/pistol/paddle, Q last weapon, wheel cycle, **B** buy menu, hold **E** to plant or defuse, hold Tab for the full map, F3 debug HUD. In the sandbox, G cycles the primary weapon and K respawns.

## Paintball look

The game is a paintball take on the tactical-shooter formula: the weapons are markers, the "bullets" are paintballs, and hits leave paint.

- `client/gunmodels.ts` builds each marker from primitives: barrels and shrouds, hoppers and pods full of paint, air tanks, grips, a scoped sniper and a foam paddle for melee.
- `client/playermodel.ts` builds players: mask and goggles, helmet, vest, gloves, boots, a walk cycle, a crouch pose, arms that hold the marker, and paint splats on the body.
- `client/paint.ts` places paint decals (a ring buffer of 320) on walls, floors and crates. Everyone sees every splat: the server sends the impact point and surface normal with each shot (`shot.hits`, `shot.pv`), and shooters predict their own. Paint colour comes from the team (T warm, CT cool) and the player id.
- Getting hit splashes paint on your screen in the shooter's colour.
- Lighting uses soft sun shadows and sky reflections (PMREM) on glossy and metallic materials.

## Weapon feel

- **Rifle** follows an AK-style spray (`RIFLE_PATTERN` in `shared/weapons.ts`): straight up, then left, then right, then left again. The pattern is fixed, so you learn it and pull the mouse the opposite way. Kick holds while you keep firing and recovers after you stop; it restarts after a short pause.
- **SMG** follows an MP5-style spray (`SMG_PATTERN`): a tight ~5 degree climb with only a small sideways wobble, far easier to hold than the rifle.
- **Pistol** is Glock-like: 20 rounds, semi-auto, 30 damage, a gentle climb that levels off after ~10 shots (`PISTOL_PATTERN`).
- Both patterns are recreated from the well-known shapes, not extracted from any game; they are plain number tables, easy to retune.
- **Paddle** (slot 3): a 0.5 s foam-paddle swing with 72 units of reach and 50 damage. It animates, whacks, and leaves no paint.

## Callouts

Every area has a name, shown bottom-left on the HUD as you move (`callouts` in `shared/map.ts`, `calloutAt()` to look one up): T Spawn, Lower Tunnels, Upper Tunnels, Tunnel Exit, B Site, B Platform, B Doors, CT Spawn, CT-A Link, Short, Short Door, Mid to Short, A Site, A Platform, Long A, Long Doors, Outside Long, Mid Doors, Mid, Lower Mid, Mid to B. Sub-areas override the larger area they sit in. The map layout itself is original ("Dune Run"), not a copy of any existing map.

## Minimap and full map

- A round radar sits top-left: it rotates so you always face up, shows the layout, you, and your living teammates.
- Hold **Tab** for the whole map: every callout name, the sites, you, teammates (with names, an X when dead) and the bomb.
- **Enemies never appear**, not even spotted ones. `selectTeammates()` in `client/minimap.ts` is the only gate between the world and the map, and a test pins it.
- The **bomb is shown to T only** (`bombFor()`); CT never sees it. `Game.bomb` is the hook the bomb logic (milestone 4) will set; until then nothing is shown (sandbox plays as T, so you can try it by setting `__game.game.bomb` in the console).

## Map dressing

`shared/map.ts` carries scenery as data (`props`, `floorZones`); `client/props.ts` builds it.

- Oil drums and pottery are solid (they are collision boxes too), tucked into corners and along walls. Taller crate stacks ('C', 96 high) guard the plant areas.
- Roofs over the tunnels and passages, wooden beams, blue double doors, arched windows, cloth awnings: all out of reach or flush with walls, so they never block movement. A test checks that every spawn and site stays connected.
- Walls alternate between brick, plaster and plaster-over-brick, each with a stone plinth and cornice. Sites and the CT spawn have flagstone paving; the tunnels have packed earth.
- A ring of distant minarets, domed halls and houses shows above the walls.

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
