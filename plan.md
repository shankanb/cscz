# Defuse Zero: project plan

A browser-based tactical shooter (bomb defusal) with LAN multiplayer and a sandbox mode, styled as paintball. It is an original game: no third-party assets, names or level designs are used. All art and sound are generated in code.

Last updated after milestone 4 (commit `ab0621b`). 94 automated tests pass.

---

## 1. Goals and decisions

**Goals**
- A tactical shooter with classic bomb-defusal rules: T plant, CT defuse, a buy phase and an economy.
- Playable in a desktop browser (Chrome or Edge) with keyboard and mouse.
- Multiplayer over a LAN: 2 to 10 players, at most 5 per team, at least one per side.
- A sandbox mode where one player can practice and explore.
- Customizable rounds and matches.
- Source-style movement and physics, and Source-style netcode (prediction, interpolation, lag compensation).
- Built for a team-building event, so it has to be easy to host from one laptop.

**Decisions made along the way**
- **Language and stack:** TypeScript everywhere. Three.js and Vite on the client, Node.js with `ws` on the server, one shared simulation module.
- **Original content:** the map "Dune Run" has the classic two-site structure but is not a copy of any existing map. Weapon names stay generic. Spray patterns are recreated from well-known shapes, not extracted from any game.
- **Paintball theme:** the user liked the synthesized gun sound, so weapons became paintball markers, shots leave paint, and eliminations are "splattered".
- **No bots.** Everything is human multiplayer, plus the sandbox.
- **Same calls, not the same map:** callout names on the HUD give the team familiar calls without copying a copyrighted layout.
- **Procedural assets:** textures, models and sounds are drawn or synthesized in code, so there are no asset files or licensing questions.
- **Teammates only on the map:** the radar and Tab map never show enemies. The bomb is shown to T only.

**Out of scope for v1**
- Voice or text chat (voice would need HTTPS).
- Mobile and gamepad support.
- Wall penetration.
- Bots.
- Internet play (the server is meant for a LAN).

---

## 2. Architecture

```
shared/   simulation used by the server, the client prediction and the sandbox
server/   authoritative Node server (HTTP static files + WebSocket + 64 Hz loop)
client/   Three.js renderer, input, networking, prediction, HUD, audio
tests/    node:test suites run through tsx
scripts/  lan-firewall.ps1 (open/close the firewall for an event)
```

**Simulation (`shared/`)**
- `movement.ts` and `collision.ts`: Source-style movement (acceleration, friction, air strafing, crouch, step-up, crouch-jump) against axis-aligned boxes with exact swept tests.
- `combat.ts` and `weapons.ts`: one deterministic `stepSim` for movement and weapons. Weapons are data: damage, rate, spread, recoil patterns, speed, scope.
- `raycast.ts`: ray tests against the world and player hit boxes (head, body, legs).
- `map.ts`: the map is authored on a grid, merged into boxes, and carries props, floor zones and callouts as data.
- `match.ts` and `economy.ts`: match settings (validated and clamped), prices, rewards and bomb rules.
- `protocol.ts`: message types, wire packing and validation of untrusted input.

**Server (`server/`)**
- Authoritative 64 Hz simulation, transport-agnostic `Room` (unit-testable with fake connections).
- Round state machine: freeze, live, planted, round end; the economy, bomb, buying and win rules.
- Lag compensation: history of player positions, rewound up to 300 ms for hit tests.
- Safety: a command budget per player (speed-hack guard), message validation and rate limiting, path-traversal-safe static serving.

**Client (`client/`)**
- Prediction and reconciliation (`prediction.ts`): inputs run locally at once and are replayed against server snapshots; corrections are smoothed.
- Interpolation: other players are drawn 100 ms in the past between snapshots.
- Rendering: textured map, procedural markers and players, paint decals, soft shadows, sky reflections, first-person view model.
- HUD: health, ammo, money, score and timer, prompts, buy menu, minimap and Tab map, kill feed.
- Audio: synthesized, positional sound with wall muffling.

**Netcode summary**
- Client sends one command per 64 Hz tick, predicts, and keeps unacknowledged commands.
- Server sends about 32 snapshots a second with the last processed command number.
- Hits are resolved on the server against rewound positions. Bullet directions are seeded by the command number, so client and server compute identical bullets.
- Round-state rules (`limitCmd`) are shared, so prediction always agrees with the server.
- Messages are compact JSON arrays today; moving to binary would only change `shared/protocol.ts`.

---

## 3. Milestones

| # | Milestone | Status |
|---|-----------|--------|
| 1 | Project setup, shared movement and collision, greybox map | Done |
| 2 | Server, prediction and interpolation, lobby for 2+ clients | Done |
| 3 | Weapons, damage, lag-compensated hit registration, HUD | Done |
| 3b | Sound, textures, paintball look, richer map, minimap (added between milestones) | Done |
| 4 | Rounds, bomb, economy, buy menu, customizable matches | Done |
| 5 | Grenades (smoke, frag, flashbang) and armor | **Remaining** |
| 6 | Sandbox mode | **Remaining** |
| 7 | Polish, scoreboard, spectating, two-machine LAN test | **Remaining** |

---

## 4. Implemented so far

### Milestone 1: movement and map
- Source-style movement with a fixed 64 Hz tick: acceleration, friction, air strafing, no auto-hop, walk and crouch speeds, step-up for stairs, crouch-jump to climb 64-unit crates.
- Box collision with exact swept tests (no tunnelling, perfect wall sliding), surface kinds for sound.
- The original map "Dune Run": T spawn south, CT spawn north, long lane to A, mid with a short link, tunnels to B, stairs and platforms at both sites, cover of several heights.
- First-person client with pointer-lock input, adjustable mouse sensitivity (saved).

### Milestone 2: LAN multiplayer
- Node server serves the built client and the WebSocket on one port; prints LAN URLs.
- Lobby: names, team select (max 5 per side), host starts the match, host is promoted if the host leaves, a match ends if a team empties.
- Client prediction with reconciliation and visual smoothing; interpolation for remote players; ping display.
- Speed-hack guard (command budget), message validation, rate limiting.

### Milestone 3: combat
- Six weapons: pistol, SMG, rifle, shotgun, scoped sniper, paddle (melee).
- Recoil, spread that grows with movement, jumping and spraying, reloads, draw times, semi-auto and auto fire, weapon speed factors.
- Hit zones: head (weapon multiplier), body (x1, includes arms), legs (x0.75); range falloff; crouching lowers the hit boxes.
- Lag-compensated hit registration, kill feed, hit markers, damage flash, scope with zoom and scaled sensitivity.

### Milestone 3b: look, sound and map dressing (done between milestones)
- **Sound:** footsteps per surface (silent when walking or crouching, also for remote players), jumps and landings, per-weapon shots, reload sequences, wall muffling, bomb beeps, ambience, volume slider (saved).
- **Textures and look:** brick, plaster and stone walls with plinth and cornice, paving and earth floors, wooden crates, sky dome; masked, geared players with a walk cycle and crouch pose; paintball markers with hoppers, tanks and scopes.
- **Paint:** splats on walls, floors, crates and players, shared with every player; hit splat on your own screen in the shooter's colour.
- **Lighting:** soft sun shadows and sky reflections.
- **Weapon feel:** AK-style rifle spray, MP5-style SMG spray, Glock-style pistol (20 rounds), visible paddle with a swing and whack (no paint).
- **Map:** roofed tunnels, beams, blue doors, arched windows, awnings, oil drums, pottery, crate stacks, a distant skyline, callout names for every area shown on the HUD.
- **Maps for the team:** round minimap and hold-Tab full map showing you and your teammates (never enemies) and, for T only, the bomb.

### Milestone 4: rounds, bomb and economy
- Round loop: freeze and buy (default 10 s), live (default 1:55), planted (bomb timer default 40 s), round end banner, no respawns, late joiners wait for the next round.
- Bomb: one T carries it, drops it on death, any T picks it up; plant on a site and defuse by holding E while standing still; explosion damages by distance.
- Win rules: eliminations, timeout, explosion, defuse; a planted bomb keeps the round alive; first to N rounds wins; half-time side swap (optional).
- Economy: start money, kill rewards by weapon, win and loss bonuses with loss streaks, plant bonus, money cap.
- Buy menu (B) near spawn during freeze and extra buy time; weapons carry over only if you survive.
- Host-customizable settings in the lobby (rounds to win, timers, plant and defuse time, money, friendly fire, swap sides), validated on the server and saved to `match-settings.json`.
- HUD: score bar, timer, alive counts, money, prompts, progress bar, round banner; bomb model with a blinking light and speeding beeps; explosion boom, flash and paint splash.
- Secrecy: the bomb position is only sent to T while carried or dropped, and to everyone once planted.

### Quality and tooling
- 94 automated tests: movement, map connectivity (with props), room and lobby logic, prediction against the real server, lag compensation, combat and recoil patterns, rounds and bomb and economy, minimap rules, sound and footsteps, a full round over real websockets.
- `npm run host` builds and serves everything; `npm run lan:on/off/status` opens and closes the Windows Firewall for an event.
- README documents setup, controls, rules and design.

---

## 5. Remaining work

### Milestone 5: grenades and armor
- **Frag grenade:** thrown with physics (bounce, fuse), radius damage with falloff.
- **Flashbang:** per-player blind amount based on facing and distance, with a screen effect and ringing sound.
- **Smoke grenade:** a volume that blocks vision for about 18 seconds (rendered cloud, line of sight for hits stays physical).
- **Armor:** absorbs part of the damage (hook already exists in `damageFor`), bought in the menu, lost on death.
- Add grenade and armor prices, kill rewards, inventory slots, HUD icons, sounds and paint-themed effects (paint grenades). Protocol messages for throws and grenade events, with prediction of the throw and server authority on the result.
- Tests for grenade physics, damage, flash blind logic, smoke blocking and armor math.

### Milestone 6: sandbox mode
- One-player practice with free buying and unlimited money.
- Target dummies that can be shot (and respawn), plus moving targets.
- Noclip and free exploration, spawn and give-item commands, reset round, set time of day.
- Practice for bomb plant, grenades and recoil patterns. The sandbox already runs the same simulation locally; today it has no targets and no rounds.

### Milestone 7: polish
- **Scoreboard** (kills, deaths, money, ping) on a key other than Tab, plus end-of-match summary.
- **Spectating:** eliminated players watch teammates instead of waiting with a frozen camera.
- **Two-machine LAN test** and any firewall or network-isolation fixes; a "server address" box on the join screen.
- **Performance pass** with 10 players (shadows, models, decals); tune frame rate and possibly reduce draw calls.
- **Tuning:** weapon damage and recoil, economy numbers, bomb and round timings, sound levels, minimap zoom.
- **Menus:** main menu polish, settings (volume, sensitivity, graphics quality), controls help.
- **Optional:** binary wire format, ramps in the map, more props and cover, round-start spawn variety.

### Known gaps and caveats
- Plant, defuse, the explosion and half time are covered by automated tests (including real websockets) but have **not been played by hand** yet.
- Not yet tested on a second machine; the Windows network here is public and the firewall blocks inbound traffic for Node unless `npm run lan:on` is used (it may be reset by company policy).
- Spray patterns (rifle, SMG, pistol) are approximations and may need tuning after playtests.
- Performance with 10 players is unmeasured.
- The browser preview used during development cannot run animation frames, so visuals were checked through screenshots with a hand-driven loop, not in a normal tab.
- No wall penetration, no bots, no voice chat.

---

## 6. How to run

```powershell
npm install
npm run host        # build the client, serve game + websocket on port 3000
npm run server      # game server only (development)
npm run dev         # Vite client on :5173 (proxies /ws to the server)
npm test            # 94 tests
npm run typecheck
npm run build
npm run lan:on      # open the firewall for LAN play (admin prompt); lan:off to restore
```

Two players on one PC: open two separate browser windows side by side (not tabs). Others on the LAN open the URL the server prints.

---

## 7. Playtest checklist for the next session

- Plant and defuse feel: progress bar, prompts, stand-still rule, beeps.
- Economy balance: do rifles and snipers appear at sensible rounds?
- Whether eliminated players waiting is too dull (spectating is the planned fix).
- Spray patterns: rifle, SMG and pistol.
- Frame rate with more players.
- Anything that blocks movement or looks wrong on the map.
