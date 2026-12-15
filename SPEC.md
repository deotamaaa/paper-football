# Paper Football 5v5 — Shared Spec

> Turn-based table game where two teams of paper-cutout players kick a paper
> ball into the other team's goal. One laptop is the shared "board"; each player
> controls their whole team from their phone as a minimal remote.

**Status:** v0.5 — Phase 1 + Phase 2 complete and playable. Phase 3 (polish)
not started. This doc is the source of truth for rules.

---

## 1. One-line summary

Two teams (5 paper players each) take turns. On your turn you optionally nudge up
to two players, then aim and kick once with a nearby player. Every player has
random stats that shape how they play. The paper ball slides, spins, and bounces.
First team to 5 goals wins.

---

## 2. Players & roles

- **2 humans total** — 1 per team, each controlling all 5 of their paper players.
- The **laptop** is the shared board, visible to everyone (like the table).
- Each human uses their **phone** (browser) as a minimal controller, joined over
  the same Wi-Fi by scanning a QR code (or typing a room code).
- **Team names**: each phone can set its team name (shows on board + remotes).
- **Player names**: each of the 5 cards can be individually named during setup;
  the name renders above the card on the board.
- **Room Master**: the first board screen to connect is the master — only it can
  change match settings / start a new match. Later board screens are spectators
  (view-only, still get live state). If the master disconnects, the next board
  is promoted. The board's **Share watch link** copies the spectator URL; set
  `PUBLIC_BASE_URL` (e.g. a tunnel URL) so share/QR links work over the internet.
- Team names, player names, and team colours are **setup-only**: the fields hide
  and the server rejects changes once the match starts.
- **User names (2v2)**: each phone can set its own user name during setup; the
  board rosters list each connected user under their team (slot P1/P2) so
  teammates are distinguishable.

---

## 3. Match flow

1. **Join** — phones scan the QR. The 90s setup timer only starts once **both**
   phones are connected (pauses if one drops).
2. **Setup phase (90s)** — each team places its 5 players on their own half (no
   overlaps) using the phone joystick. They can:
   - name each player,
   - **re-roll their roster's stats** up to 3 times,
   - press **Ready** to early-start (match starts when both Ready).
3. **Kickoff setup** — coin flip (match start) or conceding team (after goals):
   both teams position around the centre circle (own half), press Ready or wait
   out the kickoff timer. The kickoff team designates its taker by selection
   (fallback closest); at the start the taker snaps to the centre spot and
   opponents are pushed outside the circle. Touch 1 must be a pass to a
   teammate in their own half (no moves before it, no direct shot); the first
   teammate touch freezes the ball and that receiver gets a normal turn —
   an opponent touch kills the sequence and play continues normally.
4. **Turns** — teams alternate. One turn = up to 2 moves + 1 kick. In **2v2**
   mode each team has two phones sharing the turn window: each phone keeps its
   own selection, but moves are **sequential** — only the active teammate
   (token passes after each committed move) may move a player, and once a player
   has been moved/grabbed they are locked for the other teammate that turn. Any
   teammate may shoot with an in-range player.
5. **Goal** — ball fully crosses the goal line between the posts.
6. **Win** — reach the goals-to-win target (default 3), or lead at full time.
7. **Free match (dev test)** — from the board or a phone: skips setup/waiting and
   all timers/clocks, resets the score, and lets any connected phone drive
   whichever team has the turn. Exit with **New match** on the board.

---

## 4. Turn rules (the core loop)

- **Turn timer:** 20 seconds (shown on phone + board). Expiry forfeits the turn.
- **Moves (up to 2 per turn):** each move must be on a **different player**.
  - Move radius is scaled by that player's **Speed** stat.
  - On a **kickoff turn** (match start / after a goal) the move is unrestricted.
- **Kick (once per turn):**
  - The kicker must be **within kick radius of the ball** (72px).
  - Press-drag-release on the phone's circular **LAND** or **LOB** button to aim
    + power; release kicks. Aim arrow + power render on the board.
  - **Land shot** stays on the ground. **Lob shot** launches the ball airborne
    (72% horizontal speed, gravity, bounces on landing) and flies *over* players
    while above ~34px height.
  - Power is capped by the kicker's **Power** stat; direction wobbles by **Accuracy**.
- **Cancel / undo:** the Cancel button (a) cancels a live aim, (b) reverts a
  mid-drag move, or (c) **undoes the last committed move** (frees up that move).
- **Tackle:** when two *opposing* players get within 58px, the higher-**Toughness**
  one knocks the other back a **random direction** (tie → random victim;
  500ms cooldown).
- **Ball:** top-down paper ball (circle). Slides with friction, spins, deflects off
  players, bounces off walls. Only leaves the field through the goal mouths.
- **Skip** — pass the turn without acting.

---

## 5. Scoring & restart

- **Goal:** ball fully crosses the goal line between the posts → 1 point.
- **After a goal:** center kick-off, and **all players reset to their setup
  formation** (snapshot taken at match start); the conceding team kicks off.
- **Win:** first to the goals-to-win target (default 3, adjustable in Settings),
  or the higher score when the final half ends.
- **Keeper lane:** players cannot be positioned inside the shaded lane in front
  of either goal (setup/halftime/pause) — the server blocks the move and warns
  “No blocking the keeper”.

---

## 6. Player stats

Each player rolls **4 stats at match start**: every stat starts at a base of
**35**, then a shared bonus budget (stat total 240–300) is split by random
weights, so each stat lands in **35–100** with a consistent team quality. Stats
affect turn actions only, not setup.

| Stat | Effect |
| --- | --- |
| ⚡ **Power** | Max shot power = `min(100, power)%` — **≥90 → full 100%**, below → scaled. |
| 🏃 **Speed** | Move radius = `95px × max(0.3, speed/100)` — **≥90 → full**, floor 30%. |
| 🎯 **Accuracy** | Kick aim error = `(100 − acc) × 0.12°` (100 = dead straight). |
| 🛡️ **Toughness** | Wins tackles (higher knocks the opponent away); tie → random. |

**Overall star:** `★ = clamp(round(avg/20), 1, 5)` — avg 100 = 5★, 80 = 4★, 60 = 3★.

**Re-rolls:** 3 per team per match (whole roster at once), available during setup.

**Display:** side roster panels — Team A on the left, Team B on the right
(default team names) — showing each player's name, 4 stat bars + values, and
star rating.

---

## 7. Architecture (laptop board + phone remotes)

```
        LAPTOP (host)                      PHONE A              PHONE B
  ┌──────────────────────────┐
  │  board (Canvas)          │
  │  - field, players, ball  │        ┌─────────────┐      ┌─────────────┐
  │  - aim arrow + power     │  ◄──── │  remote UI  │      │  remote UI  │
  │  - QR code + room code   │  Wi-Fi │  (minimal)  │      │  (minimal)  │
  │  - side stat rosters     │  ────► │  inputs     │      │  inputs     │
  │  - authoritative state   │        └─────────────┘      └─────────────┘
  └──────────────────────────┘
```

- **Laptop hosts** a Node server (`server.js`): static files + WebSocket +
  authoritative game engine (state, physics, turn logic, stats).
- **Board** is a dumb renderer; **phones** send only inputs.
- Phones join by **QR code** (same Wi-Fi), no internet/accounts.

### Stack
- **Server:** Node.js + `ws` + `qrcode` (HTTP static + WebSocket).
- **Board/remote:** vanilla JS, HTML5 canvas (board) + DOM (remote).

### Files
```
server.js            # engine + net
public/board.html/js # board UI, rosters, 2D renderer, view toggle
public/board3d.js    # 3D renderer (Three.js)
public/vendor/       # vendored three.module.js, three.core.js, CSS2DRenderer.js
public/remote.html/js# phone controller
phase1/              # archived single-screen prototype
```

---

## 8. Remote control layout (each phone)

- **5 numbered buttons (1–5)** — select player (selected one glows on board).
- **MOVE joystick** (left) — drag to slide the selected player.
- **LAND / LOB round buttons** (right, icons) — press-drag to aim + power, release to shoot.
- **CAMERA joystick** — rotates/tilts the board's 3D camera.
- **PAUSE** / **CANCEL** / **SKIP** (during turn).
- **READY** + **RE-ROLL** + per-player name field (during setup).
- **Team name** field in the header.
- Live **turn/setup countdown + progress bar** on the phone.

---

## 9. Visual style

- **Hand-drawn paper cutout** aesthetic: graph-paper background, players as
  sketchy cutouts with rotation jitter, pencil-line aim arrow.
- **Ball:** crumpled paper ball (circle + seam + rotation dot so spin reads).
- **Rosters:** side panels in each team's color.
- **Sound:** not yet (Phase 3).

### 3D board (default view)

The laptop board has two renderers that read the same server state:
`public/board3d.js` (Three.js, stored in `public/vendor/` so it works offline) and
the original 2D canvas. Toggle with the **2D/3D view** button or the `V` key
(saved in localStorage). In 3D the HTML UI floats over the scene. Rosters
can be hidden with the **Rosters** button or `R`.

- **World:** a paper diorama. Graph-paper field on a wooden table, pencil lines,
  cardboard walls, folded-paper goals with nets, a crumpled low-poly paper ball.
  1 world unit = 10 server px.
- **Players:** A-frame warning-sign boards: team-coloured panels outside, white
  inside, player number on both panels, and the name label floating above.
  Team colours are adjustable from the board Settings panel (Team A / Team B
  colour pickers) or from each phone (own team only) and sync to the 2D board,
  3D board, and phone remotes.
- **Facing (client-only):** the kicker faces its aim, a moving player faces its
  movement, and everyone else faces the ball.
- **Camera:**
  - `turn` → third-person over the shoulder of the active team's
    selected player, facing the opponent's goal (or the live aim direction).
  - `simulate` → ball-chase cam.
  - `goal` → low cut behind the net with confetti, then overhead for the kickoff.
  - `setup`/`halftime`/`paused`/`gameover` → overhead.
  - Camera button / `C` cycles Auto → Overhead → Look (drag-orbit + wheel zoom);
    **Rotate cam** / `T` spins the third-person/chase POV by 45°.
  - The phone has a **CAMERA joystick** (portrait row / landscape top-left):
    dragging it relays `camRotate` deltas via the server to spin/tilt the board
    camera continuously.
- **Indicators:**
  - Pencil aim arrow on the ground, coloured by power, with a % label.
  - Dotted predicted path (server physics without accuracy wobble or
    player deflections).
  - Dashed kick-range circle and move-radius ring.
  - The selected player glows and bobs.
  - A tackled player does a paper-flick tumble.
- Phone controls stay field-relative and match the phone's top-down mirror. No
  protocol changes.

---

## 10. Settings / tuning knobs (server.js constants)

| Knob | Value | Notes |
| --- | --- | --- |
| Turn timer | 20s | 10/20/30/off planned |
| Setup timer | 90s | starts only after both join |
| Goals to win | 3 | reach this score to win instantly |
| Match mode | 1v1 | 2v2 = 2 phones/team sharing each turn (move-owner lock per player) |
| Kick radius | 72px | |
| Move radius (base) | 95px | scaled by Speed |
| Max shot speed | 950 px/s | capped by Power |
| Move speed (joystick) | 340 px/s | setup + turn |
| Friction | 2.3 | |
| Accuracy error | 0.12°/pt | |
| Tackle distance | 58px | |
| Knockback | 55px | |
| Tackle cooldown | 500ms | |
| Stat base / range | 35 / 35–100 | base 35 + shared bonus budget (total 240–300) |
| Re-rolls | 3/team | |
| Team colours | `#e4572e` / `#3b7dd8` | board Settings or phone; runtime only |
| Timers enabled | on | off = no turn/setup/half/halftime/pause clocks (pause is manual-resume) |
| Halves | 2 | 1 = no halftime; halftime reposition ends early when both teams press Ready, and the new positions become the formation |

---

## 11. Future improvements (parked)

- **Full field mirror on the phone** (drag-to-aim directly on the field) if the
  minimal remote feels limiting.
- **Up to 10 phones** (one human per paper player).
- **Online play** beyond same-Wi-Fi.
- **Sound, kick animations, settings menu, rematch polish** (Phase 3).
- Setup refinements (formations/presets, hidden placement).

---

## 12. Build plan

- **Phase 1 — single-screen core** ✅ (`phase1/`, archived)
- **Phase 2 — phone controllers + networking + stats** ✅ (current)
- **Phase 3 — polish** ⏳ sound, animations, settings menu, rematch flow

---

## 13. State & message sketch

**Authoritative state (laptop):**
`teams[{name, players[{x,y,name,stats{power,speed,accuracy,toughness}}]}],
ball{x,y,angle,spin}, phase, turn, turnDeadline, score, selected, rerollsLeft,
aim{x,y,power}, formation`

**Phone → laptop:** `hello, name, playerName, select, mode(move|kick), joy,
joyRelease, cancel, skip, ready, reroll`

**Laptop → phone (status):** `names, phase, yourTurn, turnMs/setupMs,
score, selected, playerNames, rerollsLeft, movesLeft, movedPlayers, inRange,
kicked, isKickoff, waiting, message`
