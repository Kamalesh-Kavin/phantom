'use strict';

const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { PhantomGame, ROOMS, ADJACENCY } = require('./game/PhantomGame');

const app = express();
const server = createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, '..', 'public')));

// ── Single lobby state ──────────────────────────────────────────────
let lobby = {
  players: [],   // { id, name, isHost }
  hostId: null,
};
let game = null;       // PhantomGame instance
let phaseTimer = null; // Timer for automatic phase transitions

// ── Helpers ─────────────────────────────────────────────────────────
function broadcastLobby() {
  io.emit('lobbyUpdate', {
    players: lobby.players.map(p => ({ id: p.id, name: p.name, isHost: p.isHost })),
    hostId: lobby.hostId,
  });
}

function broadcastGameState() {
  if (!game) return;
  for (const p of lobby.players) {
    const state = game.getStateForPlayer(p.id);
    io.to(p.id).emit('gameState', state);
  }
}

function broadcastEvent(event, data) {
  io.emit('gameEvent', { event, ...data });
}

// ── Phase Timer Loop ────────────────────────────────────────────────
// The server drives phase transitions on a timer.
function startPhaseTimer() {
  clearPhaseTimer();
  if (!game || game.status !== 'playing') return;

  const duration = game.phaseDurations[game.phase];
  if (!duration) return;

  // Tell clients which phase and how long
  io.emit('phaseChange', {
    phase: game.phase,
    duration,
    round: game.round,
  });

  broadcastGameState();

  phaseTimer = setTimeout(() => {
    advancePhase();
  }, duration);
}

function clearPhaseTimer() {
  if (phaseTimer) {
    clearTimeout(phaseTimer);
    phaseTimer = null;
  }
}

function advancePhase() {
  if (!game || game.status !== 'playing') return;

  switch (game.phase) {
    case 'movement':
      // Resolve all pending moves
      game.resolveMovement();
      // Phase is now 'action'
      startPhaseTimer();
      break;

    case 'action':
      // End of action phase — run event phase
      game.phase = 'event';
      const eventResult = game.resolveEvent();

      if (eventResult.discoveries.length > 0) {
        // Bodies found — announce and enter discussion
        for (const d of eventResult.discoveries) {
          broadcastEvent('bodyFound', {
            victimName: d.victimName,
            room: d.room,
            discoveredBy: d.discoveredBy,
          });
        }
      }

      if (game.status === 'finished') {
        handleGameOver();
        return;
      }

      if (eventResult.enterDiscussion) {
        // Discussion phase
        startPhaseTimer();
      } else {
        // No bodies — skip discussion/voting, go to next movement round
        startPhaseTimer();
      }
      break;

    case 'event':
      // Event display time is over — move on
      if (game.phase === 'event') {
        game.phase = 'movement';
        game.round++;
        startPhaseTimer();
      }
      break;

    case 'discussion':
      // Discussion time up — move to voting
      game.startVoting();
      startPhaseTimer();
      break;

    case 'voting':
      // Voting time up — resolve
      resolveVoting();
      break;

    default:
      break;
  }
}

function resolveVoting() {
  if (!game) return;

  const result = game.resolveVotes();

  broadcastEvent('voteResult', {
    tally: result.tally,
    skipCount: result.skipCount,
    ejected: result.ejectedName,
    wasPhantom: result.wasPhantom,
    wrongVotePenalty: result.wrongVotePenalty,
    gameOver: result.gameOver,
  });

  if (result.gameOver) {
    handleGameOver();
    return;
  }

  // Brief pause then start next movement phase
  broadcastGameState();
  setTimeout(() => {
    if (game && game.status === 'playing') {
      startPhaseTimer();
    }
  }, 3000);
}

function handleGameOver() {
  if (!game) return;
  const data = game.getGameOverData();
  io.emit('gameOver', data);
  broadcastGameState();
  clearPhaseTimer();
}

// ── Socket.IO Connection Handling ───────────────────────────────────
io.on('connection', (socket) => {
  console.log(`Connected: ${socket.id}`);

  // Send current state on connect
  if (game && game.status === 'playing') {
    socket.emit('inProgress');
  } else {
    broadcastLobby();
  }

  // ── Lobby Events ────────────────────────────────────────────────
  socket.on('join', (data) => {
    if (game) return socket.emit('error', { message: 'Game already in progress' });
    if (lobby.players.length >= 10) return socket.emit('error', { message: 'Lobby full (max 10)' });
    if (lobby.players.find(p => p.id === socket.id)) return;

    const name = (data.name || 'Player').substring(0, 16).trim() || 'Player';
    const isHost = lobby.players.length === 0;
    lobby.players.push({ id: socket.id, name, isHost });
    if (isHost) lobby.hostId = socket.id;

    broadcastLobby();
  });

  socket.on('startGame', () => {
    if (socket.id !== lobby.hostId) {
      return socket.emit('error', { message: 'Only the host can start' });
    }
    if (lobby.players.length < 4) {
      return socket.emit('error', { message: 'Need at least 4 players' });
    }

    try {
      game = new PhantomGame(lobby.players);
      game.start();
      io.emit('gameStart');
      startPhaseTimer();
    } catch (err) {
      console.error('Failed to start game:', err);
      socket.emit('error', { message: 'Failed to start: ' + err.message });
      game = null;
    }
  });

  // ── Movement ────────────────────────────────────────────────────
  socket.on('move', (data) => {
    if (!game || game.phase !== 'movement') return;
    const result = game.submitMove(socket.id, data.room);
    if (result.success) {
      socket.emit('moveConfirmed', { room: data.room });
    } else {
      socket.emit('error', { message: result.message });
    }
  });

  // ── Tasks ───────────────────────────────────────────────────────
  socket.on('completeTask', (data) => {
    if (!game || game.phase !== 'action') return;
    const result = game.completeTask(socket.id, data.taskId);
    if (result.success) {
      broadcastGameState(); // Update task progress for everyone
      broadcastEvent('taskCompleted', {
        playerName: game.getPlayer(socket.id)?.name,
        taskName: result.taskName,
      });
    } else {
      socket.emit('error', { message: result.message });
    }
  });

  // ── Kill ────────────────────────────────────────────────────────
  socket.on('kill', (data) => {
    if (!game || game.phase !== 'action') return;
    const result = game.attemptKill(socket.id, data.targetId);
    if (result.success) {
      if (result.gameOver) {
        handleGameOver();
      } else {
        broadcastGameState();
        // Notify the victim privately
        io.to(data.targetId).emit('killed', {
          message: 'The Phantom found you...',
        });
      }
    } else {
      socket.emit('error', { message: result.message });
    }
  });

  // ── Chat ────────────────────────────────────────────────────────
  socket.on('chat', (data) => {
    if (!game || game.phase !== 'discussion') return;
    const result = game.sendChat(socket.id, data.message);
    if (result.success) {
      const player = game.getPlayer(socket.id);
      io.emit('chatMessage', {
        playerId: socket.id,
        name: player.name,
        message: data.message.substring(0, 200),
        isSpirit: player.isSpirit,
      });
    } else {
      socket.emit('error', { message: result.message });
    }
  });

  // ── Voting ──────────────────────────────────────────────────────
  socket.on('vote', (data) => {
    if (!game || game.phase !== 'voting') return;
    const result = game.submitVote(socket.id, data.target);
    if (result.success) {
      // Broadcast that someone voted (but not who they voted for until reveal)
      io.emit('playerVoted', { playerId: socket.id });

      // If everyone has voted, resolve immediately
      if (game.hasEveryoneVoted()) {
        clearPhaseTimer();
        resolveVoting();
      }
    } else {
      socket.emit('error', { message: result.message });
    }
  });

  // ── Spirit Move (free movement for dead players) ────────────────
  socket.on('spiritMove', (data) => {
    if (!game) return;
    const player = game.getPlayer(socket.id);
    if (!player || !player.isSpirit) return;
    const room = ROOMS.find(r => r.id === data.room);
    if (!room) return;
    player.room = data.room;
    // Don't broadcast — spirits observe silently
    socket.emit('spiritMoveConfirmed', { room: data.room });
  });

  // ── Back to Lobby ───────────────────────────────────────────────
  socket.on('backToLobby', () => {
    if (game && game.status !== 'finished') return;
    game = null;
    clearPhaseTimer();
    broadcastLobby();
  });

  // ── Disconnect ──────────────────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`Disconnected: ${socket.id}`);
    const idx = lobby.players.findIndex(p => p.id === socket.id);
    if (idx === -1) return;

    lobby.players.splice(idx, 1);

    // Reassign host if needed
    if (lobby.hostId === socket.id) {
      if (lobby.players.length > 0) {
        lobby.players[0].isHost = true;
        lobby.hostId = lobby.players[0].id;
      } else {
        lobby.hostId = null;
      }
    }

    if (game && game.status === 'playing') {
      // Mark player as dead if in game
      const player = game.getPlayer(socket.id);
      if (player && player.alive) {
        player.alive = false;
        player.isSpirit = true;
        broadcastEvent('playerLeft', { name: player.name });

        // Check win conditions
        if (player.role === 'phantom') {
          game.status = 'finished';
          game.winner = 'crew';
          handleGameOver();
          return;
        }
        if (player.isMarked && game.getMarkedAlive().length === 0) {
          game.status = 'finished';
          game.winner = 'phantom';
          handleGameOver();
          return;
        }
        broadcastGameState();
      }
    } else {
      broadcastLobby();
    }
  });
});

// ── Start Server ────────────────────────────────────────────────────
const PORT = process.env.PORT || 3003;
server.listen(PORT, () => {
  console.log(`Phantom server running on http://localhost:${PORT}`);
});
