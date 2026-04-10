/* ── client.js ────────────────────────────────────────────────────────
 *  Phantom — Full client-side game logic.
 *  Connects to Socket.IO server, manages UI state, drives MansionRenderer.
 * ──────────────────────────────────────────────────────────────────── */

'use strict';

(function () {
  // ── Socket Connection ───────────────────────────────────────────────
  const socket = io();

  // ── State ───────────────────────────────────────────────────────────
  let gameState = null;       // latest gameState from server
  let myId = null;
  let isHost = false;
  let mansion = null;         // MansionRenderer instance
  let timerInterval = null;
  let timerEnd = 0;
  let timerDuration = 0;
  let pendingMove = null;     // room id selected during movement phase
  let taskInProgress = null;  // { taskId, startTime, duration, interval }
  let hasVoted = false;
  let killCooldownInterval = null;

  // ── DOM Elements ────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);

  const screens = {
    lobby: $('lobby-screen'),
    game: $('game-screen'),
    gameover: $('gameover-screen'),
  };

  const lobby = {
    joinSection: $('join-section'),
    lobbySection: $('lobby-section'),
    nameInput: $('name-input'),
    joinBtn: $('join-btn'),
    playerList: $('player-list'),
    playerCount: $('player-count'),
    startBtn: $('start-btn'),
    waitingText: $('waiting-text'),
  };

  const game = {
    phaseLabel: $('phase-label'),
    roundLabel: $('round-label'),
    timerFill: $('timer-fill'),
    roleBadge: $('role-badge'),
    cluePanel: $('clue-panel'),
    clueToggle: $('clue-toggle'),
    clueCount: $('clue-count'),
    clueList: $('clue-list'),
    taskProgressFill: $('task-progress-fill'),
    taskProgressText: $('task-progress-text'),
    mansionContainer: $('mansion-container'),
    sidePanel: $('side-panel'),
    roomName: $('room-name'),
    roomPlayers: $('room-players'),
    roomTasks: $('room-tasks'),
    roomActions: $('room-actions'),
    myTasks: $('my-tasks'),
    taskList: $('task-list'),
    phantomHints: $('phantom-hints'),
    hintList: $('hint-list'),
    killSection: $('kill-section'),
    killBtn: $('kill-btn'),
    killCooldown: $('kill-cooldown'),
    discussionOverlay: $('discussion-overlay'),
    discussionTitle: $('discussion-title'),
    chatMessages: $('chat-messages'),
    chatInput: $('chat-input'),
    chatSend: $('chat-send'),
    spiritWords: $('spirit-words'),
    spiritWordCount: $('spirit-word-count'),
    votingOverlay: $('voting-overlay'),
    voteOptions: $('vote-options'),
    skipVoteBtn: $('skip-vote-btn'),
    bodyOverlay: $('body-overlay'),
    bodyText: $('body-text'),
    bodyDetail: $('body-detail'),
    deathOverlay: $('death-overlay'),
    deathDismiss: $('death-dismiss'),
    voteResultOverlay: $('vote-result-overlay'),
    voteResultTitle: $('vote-result-title'),
    voteResultDetail: $('vote-result-detail'),
    voteResultTally: $('vote-result-tally'),
  };

  const gameover = {
    title: $('gameover-title'),
    subtitle: $('gameover-subtitle'),
    roles: $('gameover-roles'),
    backBtn: $('back-to-lobby'),
  };

  const announcement = {
    el: $('announcement'),
    text: $('announcement-text'),
  };

  // ── Screen Management ───────────────────────────────────────────────
  function showScreen(name) {
    for (const [key, el] of Object.entries(screens)) {
      el.classList.toggle('active', key === name);
    }
  }

  // ── Announcement ────────────────────────────────────────────────────
  let announcementTimer = null;
  function showAnnouncement(text, duration) {
    if (!duration) duration = 3000;
    announcement.text.textContent = text;
    announcement.el.style.display = 'block';
    if (announcementTimer) clearTimeout(announcementTimer);
    announcementTimer = setTimeout(() => {
      announcement.el.style.display = 'none';
    }, duration);
  }

  // ── Lobby Logic ─────────────────────────────────────────────────────
  lobby.joinBtn.addEventListener('click', () => {
    const name = lobby.nameInput.value.trim();
    if (!name) return lobby.nameInput.focus();
    socket.emit('join', { name });
    lobby.joinSection.style.display = 'none';
    lobby.lobbySection.style.display = 'block';
  });

  lobby.nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') lobby.joinBtn.click();
  });

  lobby.startBtn.addEventListener('click', () => {
    socket.emit('startGame');
  });

  socket.on('lobbyUpdate', (data) => {
    myId = socket.id;
    isHost = data.hostId === myId;

    lobby.playerList.innerHTML = '';
    for (const p of data.players) {
      const tag = document.createElement('div');
      tag.className = 'player-tag' + (p.isHost ? ' is-host' : '');
      tag.textContent = p.name;
      lobby.playerList.appendChild(tag);
    }

    lobby.playerCount.textContent = data.players.length + '/10 players';
    lobby.startBtn.style.display = isHost && data.players.length >= 4 ? 'inline-block' : 'none';
    lobby.waitingText.style.display = isHost ? 'none' : 'block';
    if (isHost && data.players.length < 4) {
      lobby.waitingText.style.display = 'block';
      lobby.waitingText.textContent = 'Need at least 4 players to start';
    }
  });

  socket.on('inProgress', () => {
    showAnnouncement('Game already in progress', 3000);
  });

  socket.on('error', (data) => {
    showAnnouncement(data.message, 3000);
  });

  // ── Game Start ──────────────────────────────────────────────────────
  socket.on('gameStart', () => {
    showScreen('game');
    pendingMove = null;
    hasVoted = false;
    taskInProgress = null;

    // Initialize 3D renderer
    if (!mansion) {
      mansion = new MansionRenderer(game.mansionContainer);
      mansion.onRoomClick = handleRoomClick;
    }
  });

  // ── Game State Updates ──────────────────────────────────────────────
  socket.on('gameState', (state) => {
    gameState = state;
    myId = state.myId;
    renderGameState();
  });

  function renderGameState() {
    if (!gameState) return;
    const s = gameState;

    // Phase / Round
    game.phaseLabel.textContent = s.phase.toUpperCase();
    game.roundLabel.textContent = 'Round ' + s.round;

    // Role badge
    if (s.myRole === 'phantom') {
      game.roleBadge.textContent = 'PHANTOM';
      game.roleBadge.className = 'role-badge role-phantom';
    } else {
      game.roleBadge.textContent = 'CREW';
      game.roleBadge.className = 'role-badge role-crew';
    }

    // Task progress
    const pct = Math.round((s.taskProgress || 0) * 100);
    game.taskProgressFill.style.width = pct + '%';
    game.taskProgressText.textContent = 'Tasks: ' + pct + '%';

    // Clues
    const allClues = [...(s.markedClues || []), ...(s.phantomClues || [])];
    game.clueCount.textContent = allClues.length;
    game.clueList.innerHTML = '';
    for (const c of allClues) {
      const div = document.createElement('div');
      const isPhantomClue = (s.phantomClues || []).includes(c);
      div.className = 'clue-item' + (isPhantomClue ? ' phantom-clue' : '');
      div.innerHTML = '<span class="clue-icon">' + (isPhantomClue ? '\u2620' : '\u26a0') + '</span> ' + c.clue;
      game.clueList.appendChild(div);
    }

    // Spirit mode
    if (s.isSpirit) {
      document.body.classList.add('spirit-mode');
    } else {
      document.body.classList.remove('spirit-mode');
    }

    // 3D Mansion updates
    if (mansion) {
      // Find my room data
      const myRoomData = s.rooms.find(r => r.id === s.myRoom);
      mansion.setMyRoom(s.myRoom);
      mansion.setAdjacentRooms(myRoomData ? myRoomData.adjacent : []);
      mansion.setPhase(s.phase);
      mansion.setSpiritMode(s.isSpirit);
      mansion.panToRoom(s.myRoom);

      // Update player positions on map
      const allPlayers = s.players.filter(p => p.alive || p.isSpirit);
      mansion.updatePlayers(allPlayers, myId);

      // Update body indicators
      mansion.updateBodies(s.rooms);
    }

    // Side panel — show current room detail
    updateRoomDetail(s.myRoom);

    // My tasks
    renderMyTasks();

    // Phantom hints
    if (s.myRole === 'phantom' && s.phantomMarkedHints) {
      game.phantomHints.style.display = 'block';
      game.hintList.innerHTML = '';
      for (const hint of s.phantomMarkedHints) {
        const div = document.createElement('div');
        div.className = 'hint-entry';
        div.textContent = hint;
        game.hintList.appendChild(div);
      }
    } else {
      game.phantomHints.style.display = 'none';
    }

    // Kill section (phantom only, action phase)
    updateKillSection();

    // Discussion overlay
    if (s.phase === 'discussion') {
      game.discussionOverlay.style.display = 'flex';
      renderChat();
      if (s.isSpirit) {
        game.spiritWords.style.display = 'block';
        game.spiritWordCount.textContent = s.spiritWords;
        if (s.spiritWords <= 0) {
          game.chatInput.disabled = true;
          game.chatInput.placeholder = 'No words remaining...';
        } else {
          game.chatInput.disabled = false;
          game.chatInput.placeholder = 'Type your words carefully...';
        }
      } else {
        game.spiritWords.style.display = 'none';
        game.chatInput.disabled = false;
        game.chatInput.placeholder = 'Type to discuss...';
      }
    } else {
      game.discussionOverlay.style.display = 'none';
    }

    // Voting overlay
    if (s.phase === 'voting' && s.alive && !s.isSpirit && !hasVoted) {
      game.votingOverlay.style.display = 'flex';
      renderVoteOptions();
    } else if (s.phase !== 'voting') {
      game.votingOverlay.style.display = 'none';
      hasVoted = false;
    }
  }

  // ── Room Detail Panel ───────────────────────────────────────────────
  function updateRoomDetail(roomId) {
    if (!gameState) return;
    const s = gameState;
    const roomData = s.rooms.find(r => r.id === roomId);
    if (!roomData) return;

    game.roomName.textContent = roomData.name;

    // Players in this room
    game.roomPlayers.innerHTML = '';
    for (const p of roomData.players) {
      const div = document.createElement('div');
      div.className = 'room-player-entry';

      // If phantom and in action phase, make targets clickable
      if (s.myRole === 'phantom' && s.phase === 'action' && s.canKill && s.killTargets.some(t => t.id === p.id)) {
        div.className += ' is-phantom-target';
        div.addEventListener('click', () => {
          socket.emit('kill', { targetId: p.id });
        });
      }

      div.innerHTML = '<span class="player-dot"></span> ' + p.name + (p.id === myId ? ' (you)' : '');
      game.roomPlayers.appendChild(div);
    }

    // Room tasks (tasks the player has in this room)
    game.roomTasks.innerHTML = '';
    const roomTasksForMe = (s.myTasks || []).filter(t => t.room === roomId && !t.completed);
    if (roomTasksForMe.length > 0 && s.phase === 'action' && s.alive) {
      const h4 = document.createElement('h4');
      h4.textContent = 'Available Tasks';
      game.roomTasks.appendChild(h4);

      for (const t of roomTasksForMe) {
        const div = document.createElement('div');
        div.className = 'task-entry';
        div.innerHTML = '<div class="task-name">' + t.name + '</div><div class="task-progress" style="width:0%"></div>';

        if (s.myRoom === roomId) {
          div.addEventListener('click', () => startTask(t));
        } else {
          div.classList.add('unavailable');
        }

        game.roomTasks.appendChild(div);
      }
    }
  }

  // ── My Tasks (side panel) ───────────────────────────────────────────
  function renderMyTasks() {
    if (!gameState) return;
    game.taskList.innerHTML = '';
    for (const t of gameState.myTasks || []) {
      const div = document.createElement('div');
      div.className = 'task-entry' + (t.completed ? ' completed' : '');
      if (!t.completed && t.room !== gameState.myRoom) div.classList.add('unavailable');

      const roomName = gameState.rooms.find(r => r.id === t.room)?.name || t.room;
      div.innerHTML = '<div class="task-name">' + t.name + '</div>'
        + '<div class="task-room">' + roomName + (t.completed ? ' \u2714' : '') + '</div>'
        + '<div class="task-progress" style="width:0%"></div>';

      if (!t.completed && t.room === gameState.myRoom && gameState.phase === 'action' && gameState.alive) {
        div.addEventListener('click', () => startTask(t));
      }

      game.taskList.appendChild(div);
    }
  }

  // ── Task Interaction ────────────────────────────────────────────────
  function startTask(task) {
    if (taskInProgress) return;
    if (!gameState || gameState.phase !== 'action' || !gameState.alive) return;
    if (task.room !== gameState.myRoom) return;

    taskInProgress = {
      taskId: task.id,
      startTime: Date.now(),
      duration: task.time,
    };

    showAnnouncement('Working on: ' + task.name, task.time);

    // Animate progress bar on the task entry in side panel
    const entries = game.taskList.querySelectorAll('.task-entry');
    let targetEntry = null;
    entries.forEach(e => {
      if (e.querySelector('.task-name').textContent === task.name && !e.classList.contains('completed')) {
        targetEntry = e;
      }
    });

    const progressInterval = setInterval(() => {
      if (!taskInProgress || taskInProgress.taskId !== task.id) {
        clearInterval(progressInterval);
        return;
      }
      const elapsed = Date.now() - taskInProgress.startTime;
      const pct = Math.min(100, (elapsed / taskInProgress.duration) * 100);

      if (targetEntry) {
        const bar = targetEntry.querySelector('.task-progress');
        if (bar) bar.style.width = pct + '%';
      }

      if (elapsed >= taskInProgress.duration) {
        clearInterval(progressInterval);
        // Send completion to server
        socket.emit('completeTask', { taskId: task.id });
        taskInProgress = null;
      }
    }, 50);
  }

  // ── Kill Section ────────────────────────────────────────────────────
  function updateKillSection() {
    if (!gameState) return;
    const s = gameState;

    if (s.myRole !== 'phantom' || !s.alive || s.isSpirit) {
      game.killSection.style.display = 'none';
      stopKillCooldownTimer();
      return;
    }

    game.killSection.style.display = 'flex';

    if (s.phase === 'action' && s.canKill) {
      game.killBtn.disabled = false;
      game.killCooldown.textContent = '';
    } else if (s.killCooldownEnd && Date.now() < s.killCooldownEnd) {
      game.killBtn.disabled = true;
      startKillCooldownTimer(s.killCooldownEnd);
    } else if (s.phase !== 'action') {
      game.killBtn.disabled = true;
      game.killCooldown.textContent = s.phase === 'movement' ? 'Wait for action phase' : '';
    } else {
      game.killBtn.disabled = true;
      game.killCooldown.textContent = s.killTargets.length === 0 ? 'No targets nearby' : '';
    }
  }

  function startKillCooldownTimer(endTime) {
    stopKillCooldownTimer();
    killCooldownInterval = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((endTime - Date.now()) / 1000));
      if (remaining <= 0) {
        game.killCooldown.textContent = '';
        stopKillCooldownTimer();
      } else {
        game.killCooldown.textContent = remaining + 's';
      }
    }, 250);
  }

  function stopKillCooldownTimer() {
    if (killCooldownInterval) {
      clearInterval(killCooldownInterval);
      killCooldownInterval = null;
    }
  }

  game.killBtn.addEventListener('click', () => {
    if (!gameState || gameState.myRole !== 'phantom') return;
    if (!gameState.canKill || gameState.killTargets.length === 0) return;

    // If only one target, kill immediately
    if (gameState.killTargets.length === 1) {
      socket.emit('kill', { targetId: gameState.killTargets[0].id });
    } else {
      // Multiple targets — show selection in room detail panel
      showAnnouncement('Click a target in the room panel', 2000);
    }
  });

  // ── Room Click Handler (from 3D) ───────────────────────────────────
  function handleRoomClick(roomId) {
    if (!gameState) return;

    if (gameState.isSpirit) {
      // Spirits can move freely
      socket.emit('spiritMove', { room: roomId });
      return;
    }

    if (gameState.phase === 'movement' && gameState.alive) {
      const myRoomData = gameState.rooms.find(r => r.id === gameState.myRoom);
      if (!myRoomData) return;

      if (roomId === gameState.myRoom || myRoomData.adjacent.includes(roomId)) {
        pendingMove = roomId;
        if (mansion) mansion.setSelectedMove(roomId);
        socket.emit('move', { room: roomId });
        showAnnouncement('Moving to ' + (gameState.rooms.find(r => r.id === roomId)?.name || roomId), 2000);
      }
    }

    // Always update side panel to show clicked room
    updateRoomDetail(roomId);
  }

  // ── Phase Timer ─────────────────────────────────────────────────────
  socket.on('phaseChange', (data) => {
    startTimer(data.duration);
    showAnnouncement(data.phase.toUpperCase() + ' PHASE', 2000);
    pendingMove = null;
    if (mansion) mansion.setSelectedMove(null);

    // Reset task in progress if phase changes
    if (data.phase !== 'action') {
      taskInProgress = null;
    }
  });

  function startTimer(durationMs) {
    if (timerInterval) clearInterval(timerInterval);
    timerEnd = Date.now() + durationMs;
    timerDuration = durationMs;
    game.timerFill.style.width = '100%';
    game.timerFill.className = 'timer-fill';

    timerInterval = setInterval(() => {
      const remaining = Math.max(0, timerEnd - Date.now());
      const pct = (remaining / timerDuration) * 100;
      game.timerFill.style.width = pct + '%';

      // Color thresholds
      if (pct < 15) {
        game.timerFill.className = 'timer-fill critical';
      } else if (pct < 35) {
        game.timerFill.className = 'timer-fill warning';
      } else {
        game.timerFill.className = 'timer-fill';
      }

      if (remaining <= 0) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
    }, 100);
  }

  // ── Move Confirmed ──────────────────────────────────────────────────
  socket.on('moveConfirmed', (data) => {
    // Visual feedback handled by gameState update
  });

  socket.on('spiritMoveConfirmed', (data) => {
    // Spirit moved — gameState will update
  });

  // ── Chat ────────────────────────────────────────────────────────────
  function renderChat() {
    if (!gameState) return;
    game.chatMessages.innerHTML = '';
    for (const msg of gameState.chatLog || []) {
      appendChatMessage(msg);
    }
    game.chatMessages.scrollTop = game.chatMessages.scrollHeight;
  }

  function appendChatMessage(msg) {
    const div = document.createElement('div');
    div.className = 'chat-msg' + (msg.isSpirit ? ' spirit' : '');
    div.innerHTML = '<span class="chat-name">' + msg.name + (msg.isSpirit ? ' (spirit)' : '') + ':</span>'
      + '<span class="chat-text">' + escapeHtml(msg.message) + '</span>';
    game.chatMessages.appendChild(div);
  }

  socket.on('chatMessage', (data) => {
    appendChatMessage(data);
    game.chatMessages.scrollTop = game.chatMessages.scrollHeight;

    // Update spirit word count
    if (gameState && gameState.isSpirit && data.playerId === myId) {
      const words = data.message.trim().split(/\s+/).filter(function(w) { return w.length > 0; });
      gameState.spiritWords = Math.max(0, gameState.spiritWords - words.length);
      game.spiritWordCount.textContent = gameState.spiritWords;
      if (gameState.spiritWords <= 0) {
        game.chatInput.disabled = true;
        game.chatInput.placeholder = 'No words remaining...';
      }
    }
  });

  function sendChat() {
    const msg = game.chatInput.value.trim();
    if (!msg) return;
    socket.emit('chat', { message: msg });
    game.chatInput.value = '';
  }

  game.chatSend.addEventListener('click', sendChat);
  game.chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendChat();
  });

  // ── Voting ──────────────────────────────────────────────────────────
  function renderVoteOptions() {
    if (!gameState) return;
    game.voteOptions.innerHTML = '';

    const alivePlayers = gameState.players.filter(p => p.alive && !p.isSpirit && p.id !== myId);
    for (const p of alivePlayers) {
      const div = document.createElement('div');
      div.className = 'vote-option';
      div.innerHTML = '<span class="vote-name">' + p.name + '</span><span class="vote-check">\u2714</span>';
      div.addEventListener('click', () => {
        // Deselect others
        game.voteOptions.querySelectorAll('.vote-option').forEach(o => o.classList.remove('selected'));
        div.classList.add('selected');
        // Send vote
        socket.emit('vote', { target: p.id });
        hasVoted = true;
        setTimeout(() => {
          game.votingOverlay.style.display = 'none';
        }, 500);
      });
      game.voteOptions.appendChild(div);
    }
  }

  game.skipVoteBtn.addEventListener('click', () => {
    socket.emit('vote', { target: 'skip' });
    hasVoted = true;
    game.votingOverlay.style.display = 'none';
  });

  socket.on('playerVoted', (data) => {
    // Could show a subtle indicator that someone voted
    const player = gameState ? gameState.players.find(p => p.id === data.playerId) : null;
    if (player) {
      showAnnouncement(player.name + ' has voted', 1500);
    }
  });

  // ── Game Events ─────────────────────────────────────────────────────
  socket.on('gameEvent', (data) => {
    switch (data.event) {
      case 'bodyFound':
        showBodyFound(data);
        break;
      case 'taskCompleted':
        showAnnouncement(data.playerName + ' completed: ' + data.taskName, 2500);
        break;
      case 'voteResult':
        showVoteResult(data);
        break;
      case 'playerLeft':
        showAnnouncement(data.name + ' left the game', 2500);
        break;
    }
  });

  function showBodyFound(data) {
    game.bodyText.textContent = 'A body was found!';
    game.bodyDetail.textContent = data.victimName + ' was found dead in the ' + getRoomName(data.room)
      + '. Discovered by ' + data.discoveredBy + '.';
    game.bodyOverlay.style.display = 'flex';

    setTimeout(() => {
      game.bodyOverlay.style.display = 'none';
    }, 4000);
  }

  // ── Killed (you died) ──────────────────────────────────────────────
  socket.on('killed', (data) => {
    game.deathOverlay.style.display = 'flex';
  });

  game.deathDismiss.addEventListener('click', () => {
    game.deathOverlay.style.display = 'none';
  });

  // ── Vote Result ─────────────────────────────────────────────────────
  function showVoteResult(data) {
    game.votingOverlay.style.display = 'none';

    if (data.ejected) {
      if (data.wasPhantom) {
        game.voteResultTitle.textContent = data.ejected + ' was the Phantom!';
        game.voteResultDetail.textContent = 'The crew has won!';
      } else {
        game.voteResultTitle.textContent = data.ejected + ' was ejected!';
        game.voteResultDetail.textContent = 'They were innocent. ' +
          (data.wrongVotePenalty ? 'Crew penalties applied. The Phantom grows stronger.' : '');
      }
    } else {
      game.voteResultTitle.textContent = 'No one was ejected';
      game.voteResultDetail.textContent = 'The vote was tied or skipped.';
    }

    // Tally
    game.voteResultTally.innerHTML = '';
    if (data.tally) {
      for (const [targetId, count] of Object.entries(data.tally)) {
        const player = gameState ? gameState.players.find(p => p.id === targetId) : null;
        const name = player ? player.name : targetId;
        const row = document.createElement('div');
        row.className = 'vote-tally-row';
        row.innerHTML = '<span class="vote-tally-name">' + name + '</span><span class="vote-tally-count">' + count + '</span>';
        game.voteResultTally.appendChild(row);
      }
    }
    if (data.skipCount > 0) {
      const row = document.createElement('div');
      row.className = 'vote-tally-row';
      row.innerHTML = '<span class="vote-tally-name">Skip</span><span class="vote-tally-count">' + data.skipCount + '</span>';
      game.voteResultTally.appendChild(row);
    }

    game.voteResultOverlay.style.display = 'flex';
    setTimeout(() => {
      game.voteResultOverlay.style.display = 'none';
    }, 4500);
  }

  // ── Game Over ───────────────────────────────────────────────────────
  socket.on('gameOver', (data) => {
    setTimeout(() => {
      showScreen('gameover');
      document.body.classList.remove('spirit-mode');

      if (data.winner === 'crew') {
        gameover.title.textContent = 'CREW WINS';
        gameover.title.className = 'gameover-title crew-wins';
        gameover.subtitle.textContent = 'The Phantom has been cast out of the mansion.';
      } else {
        gameover.title.textContent = 'PHANTOM WINS';
        gameover.title.className = 'gameover-title phantom-wins';
        gameover.subtitle.textContent = 'All Marked players have been eliminated.';
      }

      gameover.roles.innerHTML = '';
      for (const p of data.players) {
        const div = document.createElement('div');
        div.className = 'gameover-player';

        let roleLabel = 'Crew';
        let roleClass = 'role-crew';
        if (p.role === 'phantom') {
          roleLabel = 'Phantom';
          roleClass = 'role-phantom';
        } else if (p.isMarked) {
          roleLabel = 'Marked';
          roleClass = 'role-marked';
        }

        div.innerHTML = '<span class="gameover-player-name">' + p.name
          + (!p.alive ? '<span class="dead-marker">(dead)</span>' : '')
          + '</span><span class="gameover-player-role ' + roleClass + '">' + roleLabel + '</span>';
        gameover.roles.appendChild(div);
      }

      // Clean up mansion
      if (mansion) {
        mansion.destroy();
        mansion = null;
      }
      stopKillCooldownTimer();
      if (timerInterval) clearInterval(timerInterval);
    }, 2000);
  });

  gameover.backBtn.addEventListener('click', () => {
    socket.emit('backToLobby');
    showScreen('lobby');
    lobby.joinSection.style.display = 'flex';
    lobby.lobbySection.style.display = 'none';
    gameState = null;
    pendingMove = null;
    hasVoted = false;
    taskInProgress = null;
  });

  // ── Clue Panel Toggle ───────────────────────────────────────────────
  game.clueToggle.addEventListener('click', () => {
    game.cluePanel.classList.toggle('open');
  });

  // ── Helpers ─────────────────────────────────────────────────────────
  function getRoomName(roomId) {
    if (!gameState) return roomId;
    const r = gameState.rooms.find(function(room) { return room.id === roomId; });
    return r ? r.name : roomId;
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

})();
