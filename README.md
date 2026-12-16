# Paper Football 5v5

> A childhood tabletop game, rebuilt for the glowing table.
> Two teams of five paper players, one shared screen, phones as controllers —
> and a full AI opponent when a friend isn't around.

## The idea

This game comes from the playground classic played on a school notebook: paper
players cut out and stood along the edges, a folded paper ball flicked across
the page, goals scratched at each end. You set your pieces, took turns flicking,
and argued about whether the ball *really* crossed the line.

Paper Football 5v5 keeps that script — set up your paper players, take turns to
move and kick, watch the ball slide, spin, and bounce — but puts the notebook on
a laptop screen in 2D or 3D, with every phone at the table as a controller.
No human opponent? The server-side **bots** play complete matches: they set up
formations, take kickoffs, pass, shoot, lob, tackle, and reposition at halftime.

## Quick start

**You need:** Node.js 20+ · a laptop (the shared board) · phones/players on the
same Wi-Fi (or bot slots — see below).

```bash
npm install
npm start
```

Open the Board URL printed in the terminal (e.g. `http://<your-lan-ip>:3000/`) on
the laptop. Players scan the **QR code** on screen with their phones (or open
the room link / type the room code) — each phone becomes that team's controller.
Anyone else can open the same Board URL on their own screen to **watch live**
as a spectator.

> Local play needs no accounts and no internet.

## How to play

### Screens and roles

- **Board** (laptop/TV): the shared table everyone watches — field, players,
  ball, aim arrows, rosters with stats, and the bot log.
- **Room Master**: the *first* board screen to connect. Only the master can
  change Settings, start New/Free matches, or stop a match. Later board screens
  are **spectators** (view-only; they can still switch 2D/3D and cameras).
  If the master's tab closes, the next board is promoted automatically.
- **Phone controller**: select players, move them, aim and shoot. Portrait and
  landscape layouts are both supported.

### Before the match — setup (90s)

The setup clock only starts once every slot is filled (by a human or a bot).

1. Drag your 5 paper players anywhere on **your own half** (no overlaps).
   The shaded **keeper lane** in front of each goal is off-limits — the server
   blocks the move and warns *"No blocking the keeper"*.
2. Optional identity: set your **team name**, your **user name**, each
   **player's name**, and your **team colour** — all lock once the match starts.
3. **Re-roll stats** up to 3 times per team if you don't like the roll.
4. Press **Ready** when done — the match starts as soon as both teams are ready.

While waiting for players to join, there's a **warm-up free ball** at the centre:
move anywhere on the whole field and kick it around freely (land or lob). It
resets when the room fills and normal setup rules return.

### Kickoff

At match start (coin flip), after every goal (the team that conceded), and at
the start of the second half:

1. Both teams get a short positioning window (20s default) around the centre
   circle — move players on your own half, then Ready.
2. The kicking team **designates its taker**: tap that player on the phone
   before Ready (fallback: whoever ends closest to the spot). At the start the
   taker snaps to the centre spot and opponents inside the circle are pushed out.
3. **Touch 1 is a pass, not a shot.** Nobody may move before it, and the server
   rejects goalward first kicks — pass (land or lob) to a teammate in your half.
4. The **first teammate to touch the pass** freezes the ball under control and
   immediately gets a normal turn (move + kick — shooting is legal from here).
   If an opponent touches it first, or it stops untouched, the sequence is dead
   and play continues with the opponent's turn.

### Your turn

Turns alternate (20s default; expiry forfeits the turn). On your turn:

1. **Select** one of your players (buttons 1–5, or tap). The selected player
   glows and bobs. At turn start the player nearest the ball is auto-selected.
2. **Move (up to 2 per turn, different players each):** drag the **MOVE**
   joystick to slide the selected player — direction and distance per drag,
   released to commit. How far you may move depends on that player's **Speed**
   stat. Moving next to an opponent can trigger a **tackle duel** (below).
3. **Kick (once per turn):** the kicker must be inside the dashed **kick ring**
   around the ball (72px). Move players into range first if needed.
   - **LAND** button: press-drag-release to aim (direction = drag direction,
     length = power), release to shoot along the ground.
   - **LOB** button: same aiming, but launches the ball airborne — it flies
     *over* players while high, bounces on landing, and can clear the keeper.
   - **Skip** passes your turn.
4. **Cancel** aborts a live drag/aim for free — while aiming, you can also
   release over the floating **✕** above LAND/LOB to cancel the shot. The big
   round **UNDO** button (left side) undoes your last committed move only
   (once per move, like Cancel's undo). After a committed move you may
   **undo it once** (Cancel greys out until your next committed move) — undoing
   a duel move also reverts the victim's knockback.
5. **Pause** (2 per team per match): either team may call it during the turn
   phase to re-strategize — the paused team freely repositions (except the
   keeper lane) while clocks freeze, then Resume. With timers off, pause is
   manual-resume only.

When the ball stops after a kick, the turn passes to the other team.

### Shooting & physics

- **Curve shots:** where your player stands relative to the ball bends the shot.
  Strike from directly behind the ball for a straight shot; stand off to one
  side and strike *across* the ball and it curls away — mirror your stance to
  curl the other way. The aim preview (board + phone mirror) bends live so you
  can see it before releasing. Curl strength scales with the strike angle, the
  kick's power, and the player's **Accuracy** (low-Accuracy players keep only
  part of the intended bend); spin decays over time and is bled by wall and
  player bounces. Hard bots aim off-line to curve shots around blockers.
- The paper ball slides with friction, spins, deflects off players and bounces
  off the cardboard walls. It only leaves play through the goal mouths.
- **Power stat** caps your shot speed (≥90 = full power). **Accuracy stat**
  adds aim wobble: max error = `(100 − Accuracy) × 0.12°`, so a 35-Accuracy
  player can spray ~±8° — the aim arrow shows your *intended* direction, the
  real ball may drift. Soft passes drift less in pixels than full-power shots.
- Lob height matters: above ~34px the ball flies over players, and above
  **45px at the goal line it goes over the crossbar and bounces back** — no goal.

### Tackle duels

Ending a move within 55px of the nearest opponent triggers a duel:

- Win chance = **50% + 1.5% per Toughness point of difference** (clamped 15–85%).
- The loser is knocked **away from the winner** by `30 + 0.6 × gap` px (max 75).
- Once per move; positioning phases (setup/kickoff/halftime/pause) never duel.

### Player stats

Every player rolls 4 stats when a match is created: base **35** each, plus a
shared bonus budget (team total 240–300) split by random weights, so stats land
in **35–100** as specialists with consistent quality. Shown on the board rosters
with bars and a ★ rating (average ÷ 20).

| Stat | Effect |
| --- | --- |
| ⚡ **Power** | Caps shot speed (and lob height). ≥90 = full power. |
| 🏃 **Speed** | Scales your move radius (95px at 90+, floor 30%). |
| 🎯 **Accuracy** | Aim wobble up to `(100 − acc) × 0.12°` either way. |
| 🛡️ **Toughness** | Wins move-end duels (chance-based, see above). |

Change the balance in **Settings → Stats & colours** (floor + total range);
new values apply on the next roll/re-roll.

### Scoring & winning

- Score by putting the ball fully across the opponent's goal line between the
  posts (and under the bar if it's airborne).
- **Reach the goals-to-win target first** (default 3) or **lead at full time**:
  matches run as timed halves (default 2 × 90s) with a 60s halftime to
  reposition — both teams Ready starts the second half early, and the new
  positions become the formation for the rest of the match. Draws are possible.
- After a goal, players reset to the formation and the conceding team kicks off.

### Match modes

- **1v1** — one phone per team; that player controls all 5 kids.
- **2v2** — two phones per team sharing each turn, as explicit **sub-turns**:
  the active slot (▶ on the board roster) makes one committed move, then decides
  — shoot, **End my turn** (hand over to the partner), or **End team turn**
  (finish without shooting). Only the token holder may move or shoot, and a
  player already moved/grabbed by your teammate is locked for you that turn.
  Phones make turns obvious:
  **YOUR TURN** only when it's your slot (plus a buzz), a **WAIT** overlay and
  **YOU/PARTNER chip** otherwise; slot 1 highlights gold, slot 2 violet
  (player buttons, mirror, board rings), and tapping the player your teammate
  currently holds is blocked until they pick another. The squad/stats list is
  hidden by default — tap the **Squad** tab on the phone's right edge to peek
  (remembered per device).
- **Free match** — instant start, score reset, all clocks off. Bot slots play
  themselves; your phone drives its own team (and hot-seats empty Human slots).
- **Stop match** — board button (visible during play) or the phone's red
  **Stop** in the actions row. Resets to the lobby and latches stopped — bots stay
  idle until the master starts a New/Free match again.

### Bots

In board **Settings → Bots**, set each slot (A1, A2, B1, B2) to
**Human / Bot Easy / Bot Normal / Bot Hard**:

- Bots fill empty slots: solo practice vs CPU, a CPU partner in 2v2, or
  all-bot demo matches. They play every phase — setup formations, kickoff
  positioning and pass (with designated taker), turns (move chains, shoot /
  pass / lob decisions weighted by player stats), halftime adjustments, and
  difficulty-based stat re-rolls. They never call pause.
- Think delays by difficulty: Easy ~1.5s, Normal ~0.8s, Hard ~0.4s, then
  animated moves at normal speed. Hard seeks favourable duels and lobs over
  lane blockers; Easy makes mistakes (extra aim error, power jitter).
- A human joining a bot slot takes over instantly; disconnecting hands back
  to the bot. Difficulty changes apply from its next action; Human↔Bot slot
  changes apply from the next match.
- **Bot Log** (Settings → Bots → “Bot log panel”, draggable, remembered):
  a scrolling journal of bot decisions — re-rolls, formations, moves, and
  shot/pass choices with blockers, distance, power, and error — so you can see
  exactly why a bot played the way it did and tune it.

### Phone controls at a glance

| Control | What it does |
| --- | --- |
| 1–5 buttons | Select player (glows on board + mini field) |
| MOVE joystick (left) | Drag to slide selected player; release commits the move |
| LAND / LOB buttons (right) | Press-drag to aim + set power, release to kick |
| UNDO button (big circle, left) | Undo your last committed move |
| Pause / Resume | Team timeout to re-strategize (see above) |
| Cancel | Abort drag/aim, or undo your last committed move (once per move) |
| Skip | Pass the turn |
| Ready / Re-roll | Setup, halftime, kickoff confirm / re-roll team stats |
| Stop (by the score) | Stop/reset the match (any player) |
| Right-side list | Your team's players, names, stars and stats during the match |

Landscape mode overlays the sticks on the mini field, eFootball-style.

### Board controls

- **2D/3D view** (`V`), **Camera** (`C`: Auto / Overhead / Look-drag-orbit),
  **Rotate cam** (`T`): free 3D camera control.
- **Share watch link**: copies the spectator URL for other screens.
- **Sound: On/Off**: master sound toggle (click the board once to unlock audio).
- **Match ▾**: New match / Free match. **Stop match**: visible during play.
- **Settings**: grouped panels — Match & timers, Bots, Pauses & moves,
  Stats & colours. Timers can be disabled entirely; durations are entered as
  minutes:seconds (`1:30`).

### Sound

Synthesized live (no audio files): power-tiered kick thumps and lob whooshes,
start jingle and kickoff whistle, goal arpeggio, paper-slide while players move,
wall/player bounce thocks, tackle win/lose sounds, ready blips, last-5-seconds
turn ticks, and a full-time fanfare.

## Hosting online

Local Wi-Fi play works out of the box. For internet play, expose the server
(tunnel or a free host like Render) and restart it with `PUBLIC_BASE_URL` set
to the public address — the QR code, phone link, and watch link all use it:

```bash
PUBLIC_BASE_URL=https://your-public-url npm start
```

Game state lives in memory, so restarts reset rooms/codes.

### Multiple private rooms (lobby)

One hosted server can run many simultaneous, fully isolated rooms (own match
state, settings, bots, and sounds). Open **`/lobby`** on your public URL:

- **Create room** → generates an 8-character room code and a Room Master PIN.
  Open the *master link* yourself (keep it private) to claim Room Master —
  only that board can change that room's settings or start/stop matches.
  No auto-promotion: if you disconnect, master returns only via the PIN link.
- **Watch link** (`/?room=CODE`) — share with spectators; view-only, and
  opening it first never makes them master.
- **Player link** (`/remote?room=CODE`, also the board QR) — share only with
  intended players; joining requires the correct code (server rejects others).
- Or **join by code** on the lobby page (Watch or Play).

The bare board URL (`/`) is a built-in default room (its master link is printed
at startup; set `ROOM_MASTER_PIN` for a stable PIN). On a purely local server
(no `PUBLIC_BASE_URL`), a board on the same machine is trusted automatically.
Empty rooms are cleaned up after 30 minutes idle.

## Project layout

```
server.js            Authoritative engine: rules, physics, bots, sounds, net
public/board.html/js Shared board UI (2D canvas), rosters, settings, bot log
public/board3d.js    3D paper-diorama board (Three.js, vendored for offline use)
public/remote.html/js Phone controller (portrait + landscape)
public/vendor/       Vendored Three.js (no CDN needed)
phase1/              Archived single-screen prototype
SPEC.md              Design spec / rules reference
```

## Tech stack

Node.js + `ws` (WebSocket) + `qrcode` on the server; vanilla JS with Canvas 2D
and Three.js clients. No build step, no accounts, no database.
