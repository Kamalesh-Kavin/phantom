'use strict';

// ── Mansion Map ─────────────────────────────────────────────────────
// 9 rooms in a 3x3 grid. Each room has an id, name, and list of adjacent room ids.
//
//   [Attic]     — [Hallway]  — [Study]
//   [Bedroom]   — [Foyer]    — [Library]
//   [Kitchen]   — [Garden]   — [Chapel]
//

const ROOMS = [
  { id: 'attic',    name: 'Attic',    row: 0, col: 0 },
  { id: 'hallway',  name: 'Hallway',  row: 0, col: 1 },
  { id: 'study',    name: 'Study',    row: 0, col: 2 },
  { id: 'bedroom',  name: 'Bedroom',  row: 1, col: 0 },
  { id: 'foyer',    name: 'Foyer',    row: 1, col: 1 },
  { id: 'library',  name: 'Library',  row: 1, col: 2 },
  { id: 'kitchen',  name: 'Kitchen',  row: 2, col: 0 },
  { id: 'garden',   name: 'Garden',   row: 2, col: 1 },
  { id: 'chapel',   name: 'Chapel',   row: 2, col: 2 },
];

// Build adjacency map (orthogonal neighbours only)
const ADJACENCY = {};
for (const room of ROOMS) {
  ADJACENCY[room.id] = ROOMS
    .filter(r => r.id !== room.id &&
      Math.abs(r.row - room.row) + Math.abs(r.col - room.col) === 1)
    .map(r => r.id);
}

// ── Task Definitions ────────────────────────────────────────────────
// Each room has 1-2 tasks. Simple click-to-complete interactions.
const ROOM_TASKS = {
  attic:   [{ id: 'dust_portraits',   name: 'Dust the portraits',    room: 'attic',   time: 3000 },
            { id: 'fix_window',        name: 'Board up the window',   room: 'attic',   time: 4000 }],
  hallway: [{ id: 'light_candles',     name: 'Light the candles',     room: 'hallway', time: 3000 }],
  study:   [{ id: 'sort_papers',       name: 'Sort the papers',       room: 'study',   time: 3500 },
            { id: 'wind_clock',        name: 'Wind the clock',        room: 'study',   time: 2500 }],
  bedroom: [{ id: 'make_bed',          name: 'Make the bed',          room: 'bedroom', time: 3000 }],
  foyer:   [{ id: 'sweep_floor',       name: 'Sweep the floor',       room: 'foyer',   time: 3000 },
            { id: 'fix_chandelier',    name: 'Fix the chandelier',    room: 'foyer',   time: 4500 }],
  library: [{ id: 'shelve_books',      name: 'Shelve the books',      room: 'library', time: 3500 },
            { id: 'read_journal',      name: 'Read the old journal',  room: 'library', time: 3000 }],
  kitchen: [{ id: 'clean_stove',       name: 'Clean the stove',       room: 'kitchen', time: 3000 }],
  garden:  [{ id: 'trim_hedges',       name: 'Trim the hedges',       room: 'garden',  time: 4000 },
            { id: 'fill_fountain',     name: 'Fill the fountain',     room: 'garden',  time: 3000 }],
  chapel:  [{ id: 'light_altar',       name: 'Light the altar',       room: 'chapel',  time: 3500 },
            { id: 'ring_bell',         name: 'Ring the bell',         room: 'chapel',  time: 2500 }],
};

// ── Clue Templates ──────────────────────────────────────────────────

// Marked player clues — revealed when Marked players die
// Generated dynamically based on the Marked player's state
function generateMarkedClue(markedPlayer, game, level) {
  if (level === 'vague') {
    // Clue based on task location
    const taskRoom = game.getPlayerTasks(markedPlayer.id)
      .find(t => !t.completed);
    if (taskRoom) {
      const wing = getWing(taskRoom.room);
      return `A Marked player has a task in the ${wing}`;
    }
    return `A Marked player visited the ${markedPlayer.room} recently`;
  }
  if (level === 'specific') {
    return `A Marked player is currently in the ${markedPlayer.room}`;
  }
  if (level === 'identity') {
    return `The last Marked player is ${markedPlayer.name}`;
  }
  return null;
}

function getWing(roomId) {
  const room = ROOMS.find(r => r.id === roomId);
  if (!room) return 'mansion';
  if (room.col === 0) return 'West Wing';
  if (room.col === 2) return 'East Wing';
  return 'Central Hall';
}

// Phantom clues — revealed as tasks are completed
function generatePhantomClue(phantom, game, level) {
  if (level === 'vague') {
    // Room the phantom has visited
    const visited = game.moveHistory
      .filter(m => m.playerId === phantom.id)
      .map(m => m.to);
    if (visited.length > 0) {
      const room = visited[Math.floor(Math.random() * visited.length)];
      return `The Phantom has visited the ${ROOMS.find(r => r.id === room)?.name || room}`;
    }
    return 'The Phantom lurks among you';
  }
  if (level === 'medium') {
    // Voting behavior
    const lastVote = game.voteHistory.findLast(v => v.voter === phantom.id);
    if (lastVote) {
      if (lastVote.target === 'skip') {
        return 'The Phantom voted to skip last round';
      }
      return 'The Phantom voted to eject someone last round';
    }
    return `The Phantom has NOT completed any tasks`;
  }
  if (level === 'strong') {
    // Narrow it down
    const killRoom = game.killHistory.length > 0
      ? game.killHistory[0].room
      : null;
    if (killRoom) {
      return `The Phantom was in the ${ROOMS.find(r => r.id === killRoom)?.name || killRoom} when the first kill happened`;
    }
    return `The Phantom has been suspiciously quiet during discussions`;
  }
  if (level === 'final') {
    // Give 2 suspects
    const alive = game.players.filter(p => p.alive && p.role !== 'phantom');
    const suspects = [phantom, ...alive.slice(0, 1)];
    // Shuffle
    suspects.sort(() => Math.random() - 0.5);
    return `The Phantom is one of: ${suspects.map(p => p.name).join(' or ')}`;
  }
  return null;
}

// ── Game State Machine ──────────────────────────────────────────────
//
// Phases:
//   setup → movement → action → event → discussion → voting → (back to movement)
//
// The game ticks through phases driven by timers from the server.

class PhantomGame {
  constructor(lobbyPlayers) {
    // Minimum 4 players
    if (lobbyPlayers.length < 4) throw new Error('Need at least 4 players');

    this.status = 'setup'; // setup | playing | finished
    this.phase = 'setup';  // setup | movement | action | event | discussion | voting
    this.round = 0;

    // Initialize players
    this.players = lobbyPlayers.map(p => ({
      id: p.id,
      name: p.name,
      role: 'crew',      // crew | phantom | (marked is a flag on crew)
      isMarked: false,
      alive: true,
      isSpirit: false,
      isVengeful: false,
      room: 'foyer',     // everyone starts in the foyer
      pendingMove: null,
      tasks: [],          // assigned tasks
      completedTasks: 0,
      spiritWords: 0,     // words remaining for discussion
      killCooldownEnd: 0, // timestamp when phantom can kill again (phantom only)
    }));

    // Assign roles
    this._assignRoles();

    // Assign tasks
    this._assignTasks();

    // Game state
    this.bodies = [];         // { playerId, room, discoveredBy, round }
    this.killHistory = [];    // { killerId, victimId, room, round, wasMarked }
    this.moveHistory = [];    // { playerId, from, to, round }
    this.voteHistory = [];    // { voter, target, round }
    this.chatLog = [];        // { playerId, name, message, round, phase }

    // Clue state
    this.markedClues = [];    // revealed clues about marked players
    this.phantomClues = [];   // revealed clues about the phantom
    this.markedDeaths = 0;    // count of marked players killed
    this.totalMarked = this.players.filter(p => p.isMarked).length;

    // Task progress
    this.totalTasks = this.players.reduce((sum, p) => sum + p.tasks.length, 0);
    this.completedTaskCount = 0;
    this.phantomClueThresholds = [0.25, 0.5, 0.75, 1.0];
    this.phantomCluesRevealed = 0;

    // Kill cooldown (ms)
    this.baseKillCooldown = 60000;  // 60 seconds
    this.killCooldownReduction = 5000; // reduces 5s per round
    this.minKillCooldown = 20000;   // minimum 20s
    this.killCooldownPenalty = 15000; // +15s for wrong kill

    // Voting state
    this.votes = {};          // { voterId: targetId | 'skip' }
    this.ejectedThisRound = null;
    this.crewAbilitiesDisabled = false; // penalty flag (for future abilities)

    // Phase timers (ms)
    this.phaseDurations = {
      movement: 20000,
      action: 20000,
      event: 8000,
      discussion: 75000, // 75 seconds base, scales with player count
      voting: 15000,
    };

    // Phantom partial clues about marked players
    this.phantomMarkedHints = [];
  }

  // ── Role Assignment ───────────────────────────────────────────────
  _assignRoles() {
    const count = this.players.length;
    const indices = this.players.map((_, i) => i);

    // Shuffle indices
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }

    // First shuffled index = phantom
    this.players[indices[0]].role = 'phantom';

    // Next 2-3 are marked (depending on player count)
    const markedCount = count >= 8 ? 3 : 2;
    for (let i = 1; i <= markedCount; i++) {
      this.players[indices[i]].isMarked = true;
    }

    // Generate phantom's partial hints about marked players
    const marked = this.players.filter(p => p.isMarked);
    const phantom = this.players.find(p => p.role === 'phantom');
    this.phantomMarkedHints = marked.map(m => {
      // Give vague hint — task location or room preference
      const tasks = this._getTasksForPlayer(m);
      if (tasks.length > 0) {
        const t = tasks[Math.floor(Math.random() * tasks.length)];
        return `A Marked target has a task in the ${ROOMS.find(r => r.id === t.room)?.name || t.room}`;
      }
      return `A Marked target is among the crew`;
    });
  }

  // ── Task Assignment ───────────────────────────────────────────────
  _getTasksForPlayer(player) {
    // Assign 3 tasks from different rooms (not the starting room)
    const allTasks = [];
    for (const [roomId, tasks] of Object.entries(ROOM_TASKS)) {
      for (const t of tasks) {
        allTasks.push({ ...t });
      }
    }
    // Shuffle
    for (let i = allTasks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [allTasks[i], allTasks[j]] = [allTasks[j], allTasks[i]];
    }
    return allTasks.slice(0, 3);
  }

  _assignTasks() {
    for (const player of this.players) {
      if (player.role === 'phantom') {
        // Phantom gets tasks too (to blend in) but completing them doesn't count
        player.tasks = this._getTasksForPlayer(player).map(t => ({
          ...t, completed: false, isFake: true,
        }));
      } else {
        player.tasks = this._getTasksForPlayer(player).map(t => ({
          ...t, completed: false, isFake: false,
        }));
      }
    }
    // Recalculate total (only real tasks)
    this.totalTasks = this.players
      .filter(p => p.role !== 'phantom')
      .reduce((sum, p) => sum + p.tasks.length, 0);
  }

  // ── Start Game ────────────────────────────────────────────────────
  start() {
    this.status = 'playing';
    this.phase = 'movement';
    this.round = 1;

    // Set phantom's initial kill cooldown
    const phantom = this.getPhantom();
    if (phantom) {
      phantom.killCooldownEnd = Date.now() + this.baseKillCooldown;
    }
  }

  // ── Getters ───────────────────────────────────────────────────────
  getPhantom() {
    return this.players.find(p => p.role === 'phantom');
  }

  getPlayer(id) {
    return this.players.find(p => p.id === id);
  }

  getAlivePlayers() {
    return this.players.filter(p => p.alive);
  }

  getMarkedAlive() {
    return this.players.filter(p => p.isMarked && p.alive);
  }

  getPlayerTasks(playerId) {
    const player = this.getPlayer(playerId);
    return player ? player.tasks : [];
  }

  getPlayersInRoom(roomId) {
    return this.players.filter(p => p.alive && p.room === roomId);
  }

  getCurrentKillCooldown() {
    const base = Math.max(
      this.baseKillCooldown - (this.round - 1) * this.killCooldownReduction,
      this.minKillCooldown
    );
    return base;
  }

  // ── Movement Phase ────────────────────────────────────────────────
  submitMove(playerId, targetRoom) {
    const player = this.getPlayer(playerId);
    if (!player || !player.alive) return { success: false, message: 'Invalid player' };
    if (this.phase !== 'movement') return { success: false, message: 'Not movement phase' };

    // Validate adjacency — can stay in current room or move to adjacent
    if (targetRoom !== player.room && !ADJACENCY[player.room]?.includes(targetRoom)) {
      return { success: false, message: 'Room not adjacent' };
    }

    player.pendingMove = targetRoom;
    return { success: true };
  }

  resolveMovement() {
    for (const player of this.players) {
      if (!player.alive) continue;
      if (player.pendingMove) {
        const from = player.room;
        player.room = player.pendingMove;
        player.pendingMove = null;
        this.moveHistory.push({ playerId: player.id, from, to: player.room, round: this.round });
      }
    }
    // Spirits can move freely (no adjacency restriction, handled separately)
    this.phase = 'action';
  }

  // ── Action Phase ──────────────────────────────────────────────────

  // Complete a task
  completeTask(playerId, taskId) {
    const player = this.getPlayer(playerId);
    if (!player || !player.alive) return { success: false, message: 'Invalid player' };
    if (this.phase !== 'action') return { success: false, message: 'Not action phase' };

    const task = player.tasks.find(t => t.id === taskId && !t.completed);
    if (!task) return { success: false, message: 'Task not found or already done' };
    if (task.room !== player.room) return { success: false, message: 'Not in the right room' };

    task.completed = true;
    player.completedTasks++;

    // Only count real tasks
    if (!task.isFake) {
      this.completedTaskCount++;
      this._checkPhantomClueThreshold();
    }

    return { success: true, taskId, taskName: task.name };
  }

  _checkPhantomClueThreshold() {
    const progress = this.completedTaskCount / this.totalTasks;
    const levels = ['vague', 'medium', 'strong', 'final'];

    while (this.phantomCluesRevealed < this.phantomClueThresholds.length &&
           progress >= this.phantomClueThresholds[this.phantomCluesRevealed]) {
      const level = levels[this.phantomCluesRevealed];
      const phantom = this.getPhantom();
      const clue = generatePhantomClue(phantom, this, level);
      if (clue) {
        this.phantomClues.push({ clue, level, round: this.round });
      }
      this.phantomCluesRevealed++;
    }
  }

  // Phantom kill
  attemptKill(phantomId, targetId) {
    const phantom = this.getPlayer(phantomId);
    if (!phantom || phantom.role !== 'phantom') return { success: false, message: 'Not the phantom' };
    if (this.phase !== 'action') return { success: false, message: 'Not action phase' };

    // Check cooldown
    if (Date.now() < phantom.killCooldownEnd) {
      const remaining = Math.ceil((phantom.killCooldownEnd - Date.now()) / 1000);
      return { success: false, message: `Kill on cooldown (${remaining}s)` };
    }

    const target = this.getPlayer(targetId);
    if (!target || !target.alive) return { success: false, message: 'Invalid target' };
    if (target.id === phantom.id) return { success: false, message: 'Cannot kill yourself' };
    if (target.room !== phantom.room) return { success: false, message: 'Not in the same room' };

    // Check room conditions — 2 or fewer OTHER living players in room (phantom + target + at most 0 others)
    const othersInRoom = this.getPlayersInRoom(phantom.room)
      .filter(p => p.id !== phantom.id && p.id !== target.id);
    if (othersInRoom.length > 0) {
      return { success: false, message: 'Too many witnesses' };
    }

    // Execute kill
    target.alive = false;
    target.isSpirit = true;
    target.spiritWords = 3;

    const wasMarked = target.isMarked;
    this.killHistory.push({
      killerId: phantom.id, victimId: target.id,
      room: phantom.room, round: this.round, wasMarked,
    });

    // Body left in room
    this.bodies.push({
      playerId: target.id, name: target.name,
      room: phantom.room, round: this.round,
      discovered: false, discoveredBy: null,
    });

    // Handle consequences
    let cooldown = this.getCurrentKillCooldown();

    if (wasMarked) {
      // Marked kill — reveal clue about next marked player
      this.markedDeaths++;
      this._revealMarkedClue();
      // Normal cooldown
    } else {
      // Wrong kill — punishment
      cooldown += this.killCooldownPenalty;
      target.isVengeful = true;
      target.spiritWords = 6;

      // Bonus phantom clue for wrong kill
      const phantomObj = this.getPhantom();
      const clue = `The Phantom killed an innocent in the ${ROOMS.find(r => r.id === phantom.room)?.name || phantom.room}`;
      this.phantomClues.push({ clue, level: 'punishment', round: this.round });
    }

    phantom.killCooldownEnd = Date.now() + cooldown;

    // Check win condition — all marked dead?
    if (this.getMarkedAlive().length === 0) {
      this.status = 'finished';
      this.phase = 'finished';
      this.winner = 'phantom';
      return { success: true, gameOver: true, winner: 'phantom' };
    }

    return {
      success: true,
      wasMarked,
      victimName: target.name,
      gameOver: false,
    };
  }

  _revealMarkedClue() {
    const markedAlive = this.getMarkedAlive();
    if (markedAlive.length === 0) return;

    let level;
    if (markedAlive.length === 1) {
      level = 'identity'; // Last marked — full reveal
    } else if (this.markedDeaths === 1) {
      level = 'vague';
    } else {
      level = 'specific';
    }

    const target = markedAlive[0]; // Next marked to protect
    const clue = generateMarkedClue(target, this, level);
    if (clue) {
      this.markedClues.push({ clue, level, round: this.round });
    }
  }

  // ── Event Phase ───────────────────────────────────────────────────
  // Discover bodies when players enter rooms
  discoverBodies() {
    const discoveries = [];
    for (const body of this.bodies) {
      if (body.discovered) continue;
      // Check if any alive player (other than phantom) is in the room
      const witnesses = this.getPlayersInRoom(body.room)
        .filter(p => p.id !== body.playerId);
      if (witnesses.length > 0) {
        body.discovered = true;
        body.discoveredBy = witnesses[0].id;
        discoveries.push({
          victimName: body.name,
          room: body.room,
          discoveredBy: witnesses[0].name,
        });
      }
    }
    return discoveries;
  }

  // Auto-discover all undiscovered bodies at end of action phase
  resolveEvent() {
    const discoveries = this.discoverBodies();
    this.phase = discoveries.length > 0 ? 'discussion' : 'movement';

    // If entering discussion, reset spirit words
    if (this.phase === 'discussion') {
      for (const p of this.players) {
        if (p.isSpirit) {
          p.spiritWords = p.isVengeful ? 6 : 3;
        }
      }
    } else {
      // No bodies found, advance to next round
      this.round++;
    }

    return {
      discoveries,
      enterDiscussion: this.phase === 'discussion',
    };
  }

  // ── Discussion Phase ──────────────────────────────────────────────
  sendChat(playerId, message) {
    const player = this.getPlayer(playerId);
    if (!player) return { success: false };
    if (this.phase !== 'discussion') return { success: false, message: 'Not discussion phase' };

    if (player.isSpirit) {
      // Count words
      const words = message.trim().split(/\s+/).filter(w => w.length > 0);
      if (words.length > player.spiritWords) {
        return { success: false, message: `Spirits can only say ${player.spiritWords} words` };
      }
      player.spiritWords -= words.length;
    }

    this.chatLog.push({
      playerId: player.id,
      name: player.name,
      message: message.substring(0, 200), // cap length
      round: this.round,
      phase: this.phase,
      isSpirit: player.isSpirit,
    });

    return { success: true };
  }

  startVoting() {
    this.phase = 'voting';
    this.votes = {};
    this.ejectedThisRound = null;
  }

  // ── Voting Phase ──────────────────────────────────────────────────
  submitVote(voterId, targetId) {
    const voter = this.getPlayer(voterId);
    if (!voter || !voter.alive) return { success: false, message: 'Invalid voter' };
    if (voter.isSpirit) return { success: false, message: 'Spirits cannot vote' };
    if (this.phase !== 'voting') return { success: false, message: 'Not voting phase' };

    // targetId can be a player id or 'skip'
    if (targetId !== 'skip') {
      const target = this.getPlayer(targetId);
      if (!target || !target.alive) return { success: false, message: 'Invalid target' };
      if (target.id === voterId) return { success: false, message: 'Cannot vote for yourself' };
    }

    this.votes[voterId] = targetId;
    this.voteHistory.push({ voter: voterId, target: targetId, round: this.round });
    return { success: true };
  }

  hasEveryoneVoted() {
    const aliveVoters = this.getAlivePlayers().filter(p => !p.isSpirit);
    return aliveVoters.every(p => this.votes[p.id] !== undefined);
  }

  resolveVotes() {
    // Count votes
    const tally = {};
    let skipCount = 0;
    for (const [voterId, targetId] of Object.entries(this.votes)) {
      if (targetId === 'skip') {
        skipCount++;
      } else {
        tally[targetId] = (tally[targetId] || 0) + 1;
      }
    }

    // Find majority
    const aliveCount = this.getAlivePlayers().filter(p => !p.isSpirit).length;
    const majority = Math.floor(aliveCount / 2) + 1;
    let ejected = null;
    let maxVotes = 0;

    for (const [targetId, count] of Object.entries(tally)) {
      if (count > maxVotes) {
        maxVotes = count;
        ejected = targetId;
      }
    }

    // Check if skip wins or it's a tie
    if (skipCount >= maxVotes) {
      ejected = null; // skip wins
    }
    // Check if there's a tie between two players
    const topVoted = Object.entries(tally).filter(([_, c]) => c === maxVotes);
    if (topVoted.length > 1) {
      ejected = null; // tie = no ejection
    }

    const result = {
      tally,
      skipCount,
      ejected: null,
      ejectedName: null,
      wasPhantom: false,
      gameOver: false,
      wrongVotePenalty: false,
    };

    if (ejected && maxVotes >= majority) {
      const ejectedPlayer = this.getPlayer(ejected);
      ejectedPlayer.alive = false;
      ejectedPlayer.isSpirit = true;
      ejectedPlayer.spiritWords = 3;
      this.ejectedThisRound = ejected;

      result.ejected = ejected;
      result.ejectedName = ejectedPlayer.name;

      if (ejectedPlayer.role === 'phantom') {
        // Crew wins!
        this.status = 'finished';
        this.phase = 'finished';
        this.winner = 'crew';
        result.wasPhantom = true;
        result.gameOver = true;
      } else {
        // Wrong vote — harsh penalty
        result.wrongVotePenalty = true;
        this.crewAbilitiesDisabled = true; // disable for 1 round (future)

        // Phantom's cooldown gets reduced as reward
        const phantom = this.getPhantom();
        if (phantom) {
          phantom.killCooldownEnd = Math.max(
            Date.now(),
            phantom.killCooldownEnd - 10000
          );
        }

        // If ejected was marked, treat as marked death
        if (ejectedPlayer.isMarked) {
          this.markedDeaths++;
          this._revealMarkedClue();

          // Check if all marked dead
          if (this.getMarkedAlive().length === 0) {
            this.status = 'finished';
            this.phase = 'finished';
            this.winner = 'phantom';
            result.gameOver = true;
            return result;
          }
        }
      }
    }

    // Endgame check: if only 2 alive (phantom + 1), next round is final
    const aliveAfter = this.getAlivePlayers();
    if (aliveAfter.length <= 2 && this.status !== 'finished') {
      // Game continues but tension is max
    }

    if (this.status !== 'finished') {
      this.phase = 'movement';
      this.round++;
      this.crewAbilitiesDisabled = false; // reset penalty after round passes
    }

    return result;
  }

  // ── Sanitized State (per-player view) ─────────────────────────────
  getStateForPlayer(playerId) {
    const viewer = this.getPlayer(playerId);
    const isPhantom = viewer && viewer.role === 'phantom';
    const isSpirit = viewer && viewer.isSpirit;

    return {
      phase: this.phase,
      status: this.status,
      round: this.round,
      winner: this.winner || null,

      // Player's own info
      myId: playerId,
      myRole: viewer ? viewer.role : null,
      myRoom: viewer ? viewer.room : null,
      myTasks: viewer ? viewer.tasks.map(t => ({
        id: t.id, name: t.name, room: t.room, completed: t.completed,
        time: t.time,
      })) : [],
      alive: viewer ? viewer.alive : false,
      isSpirit,
      spiritWords: viewer ? viewer.spiritWords : 0,

      // Phantom-only info
      phantomMarkedHints: isPhantom ? this.phantomMarkedHints : null,
      killCooldownEnd: isPhantom ? viewer.killCooldownEnd : null,
      canKill: isPhantom ? this._canPhantomKill(viewer) : false,
      killTargets: isPhantom ? this._getKillTargets(viewer) : [],

      // Map state — who is where (visible to all alive + spirits)
      rooms: ROOMS.map(r => ({
        id: r.id,
        name: r.name,
        row: r.row,
        col: r.col,
        adjacent: ADJACENCY[r.id],
        players: this.players
          .filter(p => p.alive && p.room === r.id)
          .map(p => ({ id: p.id, name: p.name })),
        hasBodies: this.bodies.some(b => b.room === r.id && !b.discovered),
        bodyCount: this.bodies.filter(b => b.room === r.id && !b.discovered).length,
      })),

      // All players (public info)
      players: this.players.map(p => ({
        id: p.id,
        name: p.name,
        alive: p.alive,
        isSpirit: p.isSpirit,
        isVengeful: p.isVengeful,
        // Only reveal role for dead players (and only phantom role if game over)
        role: this.status === 'finished' ? p.role : (p.alive ? null : 'dead'),
        isMarked: this.status === 'finished' ? p.isMarked :
                  (!p.alive && p.isMarked ? true : null), // reveal marked status on death
        completedTasks: p.completedTasks,
        room: p.room,
      })),

      // Clues
      markedClues: this.markedClues,
      phantomClues: this.phantomClues,

      // Task progress
      taskProgress: this.completedTaskCount / this.totalTasks,

      // Bodies (discovered only)
      discoveredBodies: this.bodies.filter(b => b.discovered).map(b => ({
        name: b.name, room: b.room, round: b.round,
      })),

      // Chat log (last 50 messages)
      chatLog: this.chatLog.slice(-50),

      // Voting
      votes: this.phase === 'voting' || this.ejectedThisRound
        ? Object.fromEntries(
            Object.entries(this.votes).map(([k, v]) => [k, v])
          )
        : {},
      ejectedThisRound: this.ejectedThisRound,

      // Phase durations for client timers
      phaseDurations: this.phaseDurations,
    };
  }

  _canPhantomKill(phantom) {
    if (this.phase !== 'action') return false;
    if (Date.now() < phantom.killCooldownEnd) return false;
    const othersInRoom = this.getPlayersInRoom(phantom.room)
      .filter(p => p.id !== phantom.id);
    return othersInRoom.length > 0 && othersInRoom.length <= 2;
  }

  _getKillTargets(phantom) {
    if (!this._canPhantomKill(phantom)) return [];
    return this.getPlayersInRoom(phantom.room)
      .filter(p => p.id !== phantom.id && p.alive)
      .map(p => ({ id: p.id, name: p.name }));
  }

  // ── Game Over Data ────────────────────────────────────────────────
  getGameOverData() {
    return {
      winner: this.winner,
      phantom: (() => {
        const p = this.getPhantom();
        return p ? { id: p.id, name: p.name } : null;
      })(),
      marked: this.players.filter(p => p.isMarked).map(p => ({
        id: p.id, name: p.name, alive: p.alive,
      })),
      players: this.players.map(p => ({
        id: p.id, name: p.name, role: p.role,
        isMarked: p.isMarked, alive: p.alive,
      })),
      rounds: this.round,
      kills: this.killHistory.length,
    };
  }
}

module.exports = { PhantomGame, ROOMS, ADJACENCY, ROOM_TASKS };
