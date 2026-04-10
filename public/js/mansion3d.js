/* ── mansion3d.js ─────────────────────────────────────────────────────
 *  Full 3D haunted mansion renderer using Three.js (r128).
 *  - 9 rooms in a 3x3 grid with floors, walls, doorways
 *  - Isometric-ish camera with smooth pan to player room
 *  - Fog, flickering candle lights per room, ambient glow
 *  - Player orbs (glowing spheres), spirit wisps (translucent)
 *  - Body indicators (red glow on floor)
 *  - Room hover/selection highlights
 *  - Raycasting for click-to-select rooms
 *  - Particle dust/motes floating in the air
 *  - Exports MansionRenderer class for client.js to drive
 * ──────────────────────────────────────────────────────────────────── */

'use strict';

// ── Room layout constants ───────────────────────────────────────────
const ROOM_SIZE = 8;          // world units per room
const WALL_HEIGHT = 4;
const WALL_THICKNESS = 0.3;
const GAP = 1.5;              // gap between rooms (hallway/corridor feel)
const GRID = 3;
const TOTAL_SPAN = GRID * ROOM_SIZE + (GRID - 1) * GAP;

// Room metadata (matches server)
const ROOM_DATA = [
  { id: 'attic',   name: 'Attic',   row: 0, col: 0 },
  { id: 'hallway', name: 'Hallway', row: 0, col: 1 },
  { id: 'study',   name: 'Study',   row: 0, col: 2 },
  { id: 'bedroom', name: 'Bedroom', row: 1, col: 0 },
  { id: 'foyer',   name: 'Foyer',   row: 1, col: 1 },
  { id: 'library', name: 'Library', row: 1, col: 2 },
  { id: 'kitchen', name: 'Kitchen', row: 2, col: 0 },
  { id: 'garden',  name: 'Garden',  row: 2, col: 1 },
  { id: 'chapel',  name: 'Chapel',  row: 2, col: 2 },
];

// Colors per room (floor tint)
const ROOM_COLORS = {
  attic:   0x2a1f3d,
  hallway: 0x1f2a3d,
  study:   0x3d2a1f,
  bedroom: 0x2d1f3d,
  foyer:   0x1f3d2a,
  library: 0x3d1f2a,
  kitchen: 0x1f2d3d,
  garden:  0x1a3d1f,
  chapel:  0x3d3d1f,
};

// ── Helper: room grid position → world XZ center ────────────────────
function roomWorldPos(row, col) {
  const x = col * (ROOM_SIZE + GAP) - (TOTAL_SPAN - ROOM_SIZE) / 2;
  const z = row * (ROOM_SIZE + GAP) - (TOTAL_SPAN - ROOM_SIZE) / 2;
  return { x, z };
}

// ── Mansion Renderer Class ──────────────────────────────────────────

class MansionRenderer {
  constructor(container) {
    this.container = container;
    this.width = container.clientWidth;
    this.height = container.clientHeight;

    // State
    this.rooms = {};            // id → { mesh, floor, walls, light, pos, row, col }
    this.playerAvatars = {};    // playerId → { group, sphere, nameTag }
    this.bodyIndicators = {};   // victimId → mesh
    this.selectedRoom = null;   // room id player has clicked to move to
    this.myRoom = null;         // current room id of local player
    this.myId = null;
    this.adjacentRooms = [];    // ids of rooms adjacent to myRoom
    this.hoveredRoom = null;
    this.phase = 'movement';
    this.isSpirit = false;

    // Three.js core
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060610);
    this.scene.fog = new THREE.FogExp2(0x060610, 0.018);

    // Camera — slightly elevated isometric view
    this.camera = new THREE.PerspectiveCamera(50, this.width / this.height, 0.1, 200);
    this.camera.position.set(0, 28, 22);
    this.camera.lookAt(0, 0, 0);
    this.cameraTarget = new THREE.Vector3(0, 0, 0);

    // Renderer
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setSize(this.width, this.height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.8;
    container.appendChild(this.renderer.domElement);

    // Raycaster for mouse interaction
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();

    // HTML overlay elements for room labels
    this.labelElements = {};

    // Particle system
    this.particles = null;

    // Clock for animations
    this.clock = new THREE.Clock();

    // Build the scene
    this._buildLighting();
    this._buildRooms();
    this._buildParticles();
    this._buildRoomLabels();

    // Events
    this._onMouseMove = this._onMouseMove.bind(this);
    this._onClick = this._onClick.bind(this);
    this._onResize = this._onResize.bind(this);
    container.addEventListener('mousemove', this._onMouseMove);
    container.addEventListener('click', this._onClick);
    window.addEventListener('resize', this._onResize);

    // Callbacks
    this.onRoomClick = null;  // (roomId) => void

    // Start render loop
    this._animate();
  }

  // ── Lighting ────────────────────────────────────────────────────────
  _buildLighting() {
    // Dim ambient
    const ambient = new THREE.AmbientLight(0x1a1025, 0.4);
    this.scene.add(ambient);

    // Moonlight from above-right
    const moon = new THREE.DirectionalLight(0x4466aa, 0.3);
    moon.position.set(15, 25, -10);
    moon.castShadow = true;
    moon.shadow.mapSize.width = 1024;
    moon.shadow.mapSize.height = 1024;
    moon.shadow.camera.near = 1;
    moon.shadow.camera.far = 60;
    moon.shadow.camera.left = -25;
    moon.shadow.camera.right = 25;
    moon.shadow.camera.top = 25;
    moon.shadow.camera.bottom = -25;
    this.scene.add(moon);

    // Subtle hemisphere light for color variety
    const hemi = new THREE.HemisphereLight(0x2a1a3d, 0x0a0a0f, 0.2);
    this.scene.add(hemi);
  }

  // ── Build Rooms ─────────────────────────────────────────────────────
  _buildRooms() {
    for (const rd of ROOM_DATA) {
      const pos = roomWorldPos(rd.row, rd.col);
      const group = new THREE.Group();
      group.position.set(pos.x, 0, pos.z);
      group.userData = { roomId: rd.id };

      // Floor
      const floorGeo = new THREE.BoxGeometry(ROOM_SIZE, 0.15, ROOM_SIZE);
      const floorMat = new THREE.MeshStandardMaterial({
        color: ROOM_COLORS[rd.id] || 0x1a1a26,
        roughness: 0.9,
        metalness: 0.1,
      });
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.position.y = -0.075;
      floor.receiveShadow = true;
      floor.userData = { roomId: rd.id, isFloor: true };
      group.add(floor);

      // Walls — 4 sides with doorways on adjacent sides
      this._buildWalls(group, rd);

      // Candle point light (flickering handled in animate)
      const candleLight = new THREE.PointLight(0xff9944, 0.8, ROOM_SIZE * 1.8, 2);
      candleLight.position.set(0, 2.5, 0);
      candleLight.castShadow = false; // perf: only moonlight casts shadows
      group.add(candleLight);

      // Candle mesh (small cylinder)
      const candleGeo = new THREE.CylinderGeometry(0.08, 0.1, 0.5, 8);
      const candleMat = new THREE.MeshStandardMaterial({ color: 0xddcc88, emissive: 0xaa7722, emissiveIntensity: 0.5 });
      const candle = new THREE.Mesh(candleGeo, candleMat);
      candle.position.set(0, 0.25, 0);
      group.add(candle);

      // Flame (tiny bright sphere)
      const flameGeo = new THREE.SphereGeometry(0.1, 8, 8);
      const flameMat = new THREE.MeshBasicMaterial({ color: 0xffaa33 });
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.set(0, 0.55, 0);
      group.add(flame);

      // Room highlight ring (invisible by default)
      const ringGeo = new THREE.RingGeometry(ROOM_SIZE / 2 - 0.3, ROOM_SIZE / 2, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x9b59b6,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.08;
      group.add(ring);

      this.scene.add(group);

      this.rooms[rd.id] = {
        group,
        floor,
        light: candleLight,
        flame,
        ring,
        ringMat,
        pos,
        row: rd.row,
        col: rd.col,
        name: rd.name,
        baseIntensity: 0.8,
      };
    }
  }

  _buildWalls(group, rd) {
    // Determine which sides have adjacency (doorway)
    const hasNorth = rd.row > 0;
    const hasSouth = rd.row < 2;
    const hasWest = rd.col > 0;
    const hasEast = rd.col < 2;

    const half = ROOM_SIZE / 2;
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x1a1520,
      roughness: 0.95,
      metalness: 0.05,
    });

    // North wall (z = -half)
    if (!hasNorth) {
      this._addFullWall(group, wallMat, 0, -half, 0);
    } else {
      this._addWallWithDoor(group, wallMat, 0, -half, 0);
    }
    // South wall (z = +half)
    if (!hasSouth) {
      this._addFullWall(group, wallMat, 0, half, Math.PI);
    } else {
      this._addWallWithDoor(group, wallMat, 0, half, Math.PI);
    }
    // West wall (x = -half)
    if (!hasWest) {
      this._addFullWall(group, wallMat, -half, 0, Math.PI / 2);
    } else {
      this._addWallWithDoor(group, wallMat, -half, 0, Math.PI / 2);
    }
    // East wall (x = +half)
    if (!hasEast) {
      this._addFullWall(group, wallMat, half, 0, -Math.PI / 2);
    } else {
      this._addWallWithDoor(group, wallMat, half, 0, -Math.PI / 2);
    }
  }

  _addFullWall(group, mat, x, z, rotY) {
    const geo = new THREE.BoxGeometry(ROOM_SIZE, WALL_HEIGHT, WALL_THICKNESS);
    const wall = new THREE.Mesh(geo, mat);
    wall.position.set(x, WALL_HEIGHT / 2, z);
    wall.rotation.y = rotY;
    wall.castShadow = true;
    wall.receiveShadow = true;
    group.add(wall);
  }

  _addWallWithDoor(group, mat, x, z, rotY) {
    const doorWidth = 2.0;
    const sideWidth = (ROOM_SIZE - doorWidth) / 2;

    // Left side
    const leftGeo = new THREE.BoxGeometry(sideWidth, WALL_HEIGHT, WALL_THICKNESS);
    const left = new THREE.Mesh(leftGeo, mat);
    left.position.set(-(doorWidth / 2 + sideWidth / 2), WALL_HEIGHT / 2, 0);
    left.castShadow = true;
    left.receiveShadow = true;

    // Right side
    const rightGeo = new THREE.BoxGeometry(sideWidth, WALL_HEIGHT, WALL_THICKNESS);
    const right = new THREE.Mesh(rightGeo, mat);
    right.position.set(doorWidth / 2 + sideWidth / 2, WALL_HEIGHT / 2, 0);
    right.castShadow = true;
    right.receiveShadow = true;

    // Top (lintel above door)
    const topGeo = new THREE.BoxGeometry(doorWidth, WALL_HEIGHT - 3, WALL_THICKNESS);
    const top = new THREE.Mesh(topGeo, mat);
    top.position.set(0, WALL_HEIGHT - (WALL_HEIGHT - 3) / 2, 0);
    top.castShadow = true;

    const doorGroup = new THREE.Group();
    doorGroup.add(left);
    doorGroup.add(right);
    doorGroup.add(top);
    doorGroup.position.set(x, 0, z);
    doorGroup.rotation.y = rotY;
    group.add(doorGroup);
  }

  // ── Particles (dust motes) ──────────────────────────────────────────
  _buildParticles() {
    const count = 500;
    const positions = new Float32Array(count * 3);
    const spread = TOTAL_SPAN * 0.7;

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * spread;
      positions[i * 3 + 1] = Math.random() * WALL_HEIGHT * 1.5;
      positions[i * 3 + 2] = (Math.random() - 0.5) * spread;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const mat = new THREE.PointsMaterial({
      color: 0x9b8fbf,
      size: 0.08,
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.particles = new THREE.Points(geo, mat);
    this.scene.add(this.particles);
  }

  // ── Room Labels (HTML overlay) ──────────────────────────────────────
  _buildRoomLabels() {
    for (const rd of ROOM_DATA) {
      const el = document.createElement('div');
      el.className = 'room-label-3d';
      el.textContent = rd.name;
      this.container.appendChild(el);
      this.labelElements[rd.id] = el;
    }
  }

  _updateLabels() {
    const halfW = this.width / 2;
    const halfH = this.height / 2;

    for (const rd of ROOM_DATA) {
      const room = this.rooms[rd.id];
      const worldPos = new THREE.Vector3(room.pos.x, 0.5, room.pos.z);
      worldPos.project(this.camera);

      const el = this.labelElements[rd.id];
      const sx = (worldPos.x * halfW) + halfW;
      const sy = -(worldPos.y * halfH) + halfH;

      if (worldPos.z > 1) {
        el.style.display = 'none';
      } else {
        el.style.display = 'block';
        el.style.left = sx + 'px';
        el.style.top = sy + 'px';
      }
    }
  }

  // ── Player Avatars ──────────────────────────────────────────────────
  updatePlayers(players, myId) {
    this.myId = myId;
    const seen = new Set();

    for (const p of players) {
      seen.add(p.id);

      if (!this.playerAvatars[p.id]) {
        // Create new avatar
        this._createAvatar(p);
      }

      const avatar = this.playerAvatars[p.id];
      const room = this.rooms[p.room];
      if (!room) continue;

      // Target position within the room (offset so players don't overlap)
      const idx = players.filter(pp => pp.room === p.room).indexOf(p);
      const angle = (idx / Math.max(1, players.filter(pp => pp.room === p.room).length)) * Math.PI * 2;
      const spread = Math.min(2.0, players.filter(pp => pp.room === p.room).length * 0.4);
      const tx = room.pos.x + Math.cos(angle) * spread;
      const tz = room.pos.z + Math.sin(angle) * spread;

      // Smooth lerp position
      avatar.group.position.x += (tx - avatar.group.position.x) * 0.08;
      avatar.group.position.z += (tz - avatar.group.position.z) * 0.08;

      // Alive vs spirit styling
      if (p.alive) {
        avatar.sphere.material.opacity = 1;
        avatar.sphere.material.color.setHex(p.id === myId ? 0x9b59b6 : 0x2ecc71);
        avatar.glow.material.opacity = 0.25;
        avatar.group.position.y = 0.6;
      } else if (p.isSpirit) {
        avatar.sphere.material.opacity = 0.3;
        avatar.sphere.material.color.setHex(0x5dade2);
        avatar.glow.material.opacity = 0.1;
        avatar.group.position.y = 1.2 + Math.sin(Date.now() * 0.002 + p.id.charCodeAt(0)) * 0.3;
      }
    }

    // Remove avatars for players no longer present
    for (const id of Object.keys(this.playerAvatars)) {
      if (!seen.has(id)) {
        this.scene.remove(this.playerAvatars[id].group);
        if (this.playerAvatars[id].nameEl) {
          this.playerAvatars[id].nameEl.remove();
        }
        delete this.playerAvatars[id];
      }
    }
  }

  _createAvatar(player) {
    const group = new THREE.Group();
    group.position.y = 0.6;

    // Main sphere
    const geo = new THREE.SphereGeometry(0.35, 16, 16);
    const mat = new THREE.MeshStandardMaterial({
      color: player.id === this.myId ? 0x9b59b6 : 0x2ecc71,
      emissive: player.id === this.myId ? 0x4a2060 : 0x0a3a15,
      emissiveIntensity: 0.6,
      roughness: 0.3,
      metalness: 0.5,
      transparent: true,
      opacity: 1,
    });
    const sphere = new THREE.Mesh(geo, mat);
    group.add(sphere);

    // Glow halo
    const glowGeo = new THREE.SphereGeometry(0.5, 16, 16);
    const glowMat = new THREE.MeshBasicMaterial({
      color: player.id === this.myId ? 0x9b59b6 : 0x2ecc71,
      transparent: true,
      opacity: 0.25,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glow = new THREE.Mesh(glowGeo, glowMat);
    group.add(glow);

    // Name tag (HTML overlay)
    const nameEl = document.createElement('div');
    nameEl.className = 'player-nametag-3d' + (player.id === this.myId ? ' is-me' : '');
    nameEl.textContent = player.name;
    this.container.appendChild(nameEl);

    this.scene.add(group);
    this.playerAvatars[player.id] = { group, sphere, glow, nameEl, name: player.name };
  }

  _updateNameTags() {
    const halfW = this.width / 2;
    const halfH = this.height / 2;

    for (const [id, avatar] of Object.entries(this.playerAvatars)) {
      const worldPos = new THREE.Vector3();
      avatar.group.getWorldPosition(worldPos);
      worldPos.y += 1.0;
      worldPos.project(this.camera);

      const sx = (worldPos.x * halfW) + halfW;
      const sy = -(worldPos.y * halfH) + halfH;

      if (worldPos.z > 1) {
        avatar.nameEl.style.display = 'none';
      } else {
        avatar.nameEl.style.display = 'block';
        avatar.nameEl.style.left = sx + 'px';
        avatar.nameEl.style.top = sy + 'px';
      }
    }
  }

  // ── Body Indicators ─────────────────────────────────────────────────
  updateBodies(rooms) {
    // rooms from gameState — check hasBodies flag per room
    const activeBodyRooms = new Set();

    for (const r of rooms) {
      if (r.hasBodies) {
        activeBodyRooms.add(r.id);
        if (!this.bodyIndicators[r.id]) {
          this._createBodyIndicator(r.id);
        }
      }
    }

    // Remove indicators for rooms that no longer have undiscovered bodies
    for (const roomId of Object.keys(this.bodyIndicators)) {
      if (!activeBodyRooms.has(roomId)) {
        this.scene.remove(this.bodyIndicators[roomId]);
        delete this.bodyIndicators[roomId];
      }
    }
  }

  _createBodyIndicator(roomId) {
    const room = this.rooms[roomId];
    if (!room) return;

    const geo = new THREE.CircleGeometry(1.2, 32);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe74c3c,
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const indicator = new THREE.Mesh(geo, mat);
    indicator.rotation.x = -Math.PI / 2;
    indicator.position.set(room.pos.x, 0.1, room.pos.z);
    this.scene.add(indicator);
    this.bodyIndicators[roomId] = indicator;
  }

  // ── Room Highlighting ───────────────────────────────────────────────
  setMyRoom(roomId) {
    this.myRoom = roomId;
  }

  setAdjacentRooms(adjacentIds) {
    this.adjacentRooms = adjacentIds || [];
  }

  setSelectedMove(roomId) {
    this.selectedRoom = roomId;
  }

  setPhase(phase) {
    this.phase = phase;
  }

  setSpiritMode(isSpirit) {
    this.isSpirit = isSpirit;
  }

  _updateRoomHighlights() {
    for (const [id, room] of Object.entries(this.rooms)) {
      let targetOpacity = 0;
      let color = 0x9b59b6;

      if (id === this.myRoom) {
        // Current room — subtle purple ring
        targetOpacity = 0.25;
        color = 0x9b59b6;
      }

      if (this.phase === 'movement' || this.isSpirit) {
        if (this.adjacentRooms.includes(id) && id !== this.myRoom) {
          // Adjacent — can move here
          targetOpacity = 0.15;
          color = 0x9b59b6;
        }
        if (id === this.hoveredRoom && (this.adjacentRooms.includes(id) || id === this.myRoom || this.isSpirit)) {
          targetOpacity = 0.4;
          color = 0xbb77dd;
        }
      }

      if (id === this.selectedRoom) {
        targetOpacity = 0.5;
        color = 0x2ecc71;
      }

      // Smooth transition
      room.ringMat.color.setHex(color);
      room.ringMat.opacity += (targetOpacity - room.ringMat.opacity) * 0.12;
    }
  }

  // ── Camera ──────────────────────────────────────────────────────────
  panToRoom(roomId) {
    const room = this.rooms[roomId];
    if (!room) return;
    this.cameraTarget.set(room.pos.x, 0, room.pos.z);
  }

  _updateCamera() {
    // Smooth follow camera target
    const target = this.cameraTarget;
    const cam = this.camera.position;
    const desiredX = target.x;
    const desiredZ = target.z + 22;
    const desiredY = 28;

    cam.x += (desiredX - cam.x) * 0.04;
    cam.y += (desiredY - cam.y) * 0.04;
    cam.z += (desiredZ - cam.z) * 0.04;
    this.camera.lookAt(target.x, 0, target.z);
  }

  // ── Mouse Interaction ───────────────────────────────────────────────
  _onMouseMove(event) {
    const rect = this.container.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    // Raycast to find hovered room
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersects = this.raycaster.intersectObjects(this.scene.children, true);

    this.hoveredRoom = null;
    for (const hit of intersects) {
      const roomId = this._findRoomId(hit.object);
      if (roomId) {
        this.hoveredRoom = roomId;
        this.container.style.cursor = this._isClickableRoom(roomId) ? 'pointer' : 'default';
        break;
      }
    }
    if (!this.hoveredRoom) {
      this.container.style.cursor = 'default';
    }
  }

  _onClick(event) {
    if (!this.hoveredRoom) return;
    if (this._isClickableRoom(this.hoveredRoom) && this.onRoomClick) {
      this.onRoomClick(this.hoveredRoom);
    }
  }

  _isClickableRoom(roomId) {
    if (this.isSpirit) return true;
    if (this.phase === 'movement') {
      return this.adjacentRooms.includes(roomId) || roomId === this.myRoom;
    }
    return false;
  }

  _findRoomId(object) {
    let current = object;
    while (current) {
      if (current.userData && current.userData.roomId) return current.userData.roomId;
      current = current.parent;
    }
    return null;
  }

  // ── Resize ──────────────────────────────────────────────────────────
  _onResize() {
    this.width = this.container.clientWidth;
    this.height = this.container.clientHeight;
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height);
  }

  // ── Animation Loop ──────────────────────────────────────────────────
  _animate() {
    requestAnimationFrame(() => this._animate());

    const elapsed = this.clock.getElapsedTime();

    // Flicker candle lights
    for (const [id, room] of Object.entries(this.rooms)) {
      const flicker = Math.sin(elapsed * 8 + id.charCodeAt(0) * 3) * 0.15
                    + Math.sin(elapsed * 13 + id.charCodeAt(1) * 5) * 0.1
                    + Math.sin(elapsed * 21 + id.charCodeAt(2) * 7) * 0.05;
      room.light.intensity = room.baseIntensity + flicker;

      // Flame scale pulse
      const scale = 1.0 + flicker * 0.5;
      room.flame.scale.set(scale, scale, scale);
    }

    // Animate body indicators (pulse)
    for (const [roomId, mesh] of Object.entries(this.bodyIndicators)) {
      mesh.material.opacity = 0.25 + Math.sin(elapsed * 3) * 0.15;
      mesh.scale.setScalar(1 + Math.sin(elapsed * 2) * 0.1);
    }

    // Particle drift
    if (this.particles) {
      const positions = this.particles.geometry.attributes.position.array;
      for (let i = 0; i < positions.length; i += 3) {
        positions[i] += Math.sin(elapsed * 0.3 + i) * 0.002;
        positions[i + 1] += 0.003;
        positions[i + 2] += Math.cos(elapsed * 0.2 + i) * 0.002;
        if (positions[i + 1] > WALL_HEIGHT * 2) {
          positions[i + 1] = 0;
        }
      }
      this.particles.geometry.attributes.position.needsUpdate = true;
    }

    // Spirit mode — desaturate scene slightly
    // (handled via CSS filter on the container — no shader needed)

    this._updateRoomHighlights();
    this._updateCamera();

    this.renderer.render(this.scene, this.camera);

    // Update HTML overlays
    this._updateLabels();
    this._updateNameTags();
  }

  // ── Cleanup ─────────────────────────────────────────────────────────
  destroy() {
    this.container.removeEventListener('mousemove', this._onMouseMove);
    this.container.removeEventListener('click', this._onClick);
    window.removeEventListener('resize', this._onResize);

    // Remove HTML overlays
    for (const el of Object.values(this.labelElements)) el.remove();
    for (const avatar of Object.values(this.playerAvatars)) {
      if (avatar.nameEl) avatar.nameEl.remove();
    }

    this.renderer.dispose();
    this.container.removeChild(this.renderer.domElement);
  }
}

// Export globally for client.js
window.MansionRenderer = MansionRenderer;
