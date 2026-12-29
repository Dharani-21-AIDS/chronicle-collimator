(() => {
  "use strict";

  const LOGICAL_W = 960;
  const LOGICAL_H = 540;
  const FIXED_DT = 1 / 60;
  const MAX_ACCUM = 0.25;
  const PARTICLE_POOL_SIZE = 320;
  const GRID_COLS = 24;
  const GRID_ROWS = 13;
  const CELL_SIZE = 36;
  const GRID_OX = (LOGICAL_W - GRID_COLS * CELL_SIZE) * 0.5;
  const GRID_OY = (LOGICAL_H - GRID_ROWS * CELL_SIZE) * 0.5;

  const CELL_TYPES = Object.freeze({
    EMPTY: "EMPTY",
    EMITTER: "EMITTER",
    SEAL: "SEAL",
    CONVEYOR: "CONVEYOR",
    APERTURE: "APERTURE",
    BLOCKER: "BLOCKER",
  });

  const STATES = Object.freeze({
    MENU: "MENU",
    PLAYING: "PLAYING",
    PAUSED: "PAUSED",
    WIN: "WIN",
    LOSE: "LOSE",
  });

  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const parchmentCanvas = document.createElement("canvas");
  parchmentCanvas.width = LOGICAL_W;
  parchmentCanvas.height = LOGICAL_H;
  const pCtx = parchmentCanvas.getContext("2d");

  // Single source of truth for all game state
  const G = {
    state: STATES.MENU,
    dpr: 1,
    time: 0,
    accumulator: 0,
    lastFrameTime: 0,

    // Run metrics
    score: 0,
    wave: 1,
    maxWaves: 3,
    integrity: 3,
    maxIntegrity: 3,
    timer: 75,
    loseReason: "",
    energy: 100,
    maxEnergy: 100,
    energyRegen: 14,
    beamNarrowing: 0.5, // 0.0 (wide) -> 1.0 (narrow/focused)
    beamIntensity: 0.8,
    selectedSeal: 0,
    seals: [
      { id: "focus", name: "Focus", key: "1", cooldown: 0, maxCooldown: 8, activeTimer: 0, color: "#38bdf8" },
      { id: "ricochet", name: "Ricochet", key: "2", cooldown: 0, maxCooldown: 10, activeTimer: 0, color: "#a78bfa" },
      { id: "stasis", name: "Stasis", key: "3", cooldown: 0, maxCooldown: 12, activeTimer: 0, color: "#34d399" },
    ],
    history: [],
    ui: {
      buttons: [],
      hoveredId: null,
    },

    // Input state
    keys: Object.create(null),
    mouse: {
      x: LOGICAL_W * 0.5,
      y: LOGICAL_H * 0.5,
      down: false,
      active: false,
    },

    // Player-controlled collimator deflector
    player: {
      x: 190,
      y: LOGICAL_H * 0.5,
      angle: 0,
      radius: 34,
      speed: 320,
      rotSpeed: 2.8,
      pulseCooldown: 0,
      invuln: 0,
    },

    // Fixed chronal emitter on the left
    emitter: {
      x: 52,
      y: LOGICAL_H * 0.5,
      phase: 0,
    },

    // Active entities
    level: {
      cols: GRID_COLS,
      rows: GRID_ROWS,
      cells: [],
    },
    pulses: [],
    nodes: [],
    hazards: [],
    particlePool: Array.from({ length: PARTICLE_POOL_SIZE }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 1,
      radius: 2,
      color: "#38bdf8",
    })),
    beamSegments: [],
  };

  function resizeCanvas() {
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
    G.dpr = dpr;
    canvas.width = Math.round(LOGICAL_W * dpr);
    canvas.height = Math.round(LOGICAL_H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function pointInRect(x, y, r) {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  function pushHistory() {
    G.history.push({
      score: G.score,
      wave: G.wave,
      integrity: G.integrity,
      timer: G.timer,
      beamNarrowing: G.beamNarrowing,
      selectedSeal: G.selectedSeal,
      playerY: G.player.y,
      playerAngle: G.player.angle,
      nodes: G.nodes.map((n) => ({ ...n })),
      seals: G.seals.map((s) => ({ ...s })),
    });
    if (G.history.length > 15) G.history.shift();
  }

  function undoAction() {
    if (G.state !== STATES.PLAYING && G.state !== STATES.PAUSED) return;
    const snap = G.history.pop();
    if (!snap) return;
    G.score = snap.score;
    G.wave = snap.wave;
    G.integrity = snap.integrity;
    G.timer = snap.timer;
    G.beamNarrowing = snap.beamNarrowing;
    G.selectedSeal = snap.selectedSeal;
    G.player.y = snap.playerY;
    G.player.angle = snap.playerAngle;
    G.nodes = snap.nodes.map((n) => ({ ...n }));
    G.seals = snap.seals.map((s) => ({ ...s }));
    G.pulses = [];
    spawnParticles(G.player.x, G.player.y, "#93c5fd", 10, 110);
  }

  function selectSeal(index) {
    G.selectedSeal = ((index % G.seals.length) + G.seals.length) % G.seals.length;
  }

  function activateSeal(index = G.selectedSeal) {
    if (G.state !== STATES.PLAYING) return;
    const seal = G.seals[index];
    if (!seal || seal.cooldown > 0) return;
    pushHistory();
    seal.cooldown = seal.maxCooldown;
    seal.activeTimer = 4.5;
    spawnParticles(G.player.x, G.player.y, seal.color, 16, 170);
  }

  function adjustBeamNarrowing(delta) {
    G.beamNarrowing = clamp(G.beamNarrowing + delta, 0, 1);
  }

  function spawnParticles(x, y, color, count, speed = 140, baseAngle = 0, spread = Math.PI * 2) {
    let spawned = 0;
    const pool = G.particlePool;
    for (let i = 0; i < pool.length && spawned < count; i++) {
      const pt = pool[i];
      if (pt.active) continue;
      const a = baseAngle + (Math.random() - 0.5) * spread;
      const s = (0.35 + Math.random() * 0.65) * speed;
      pt.active = true;
      pt.x = x;
      pt.y = y;
      pt.vx = Math.cos(a) * s;
      pt.vy = Math.sin(a) * s;
      pt.maxLife = 0.35 + Math.random() * 0.35;
      pt.life = pt.maxLife;
      pt.radius = 1.4 + Math.random() * 2.2;
      pt.color = color;
      spawned++;
    }
  }

  function buildLevelGrid(wave) {
    const cells = [];
    for (let r = 0; r < GRID_ROWS; r++) {
      const row = [];
      for (let c = 0; c < GRID_COLS; c++) {
        row.push({ type: CELL_TYPES.EMPTY, dir: 0, lit: false });
      }
      cells.push(row);
    }

    // Emitter on left-center
    cells[6][1] = { type: CELL_TYPES.EMITTER, dir: 0, lit: true };

    // Blockers
    const blockers = [
      [2, 9],
      [3, 9],
      [9, 9],
      [10, 9],
      [5, 15],
      [7, 15],
    ];
    if (wave >= 2) blockers.push([4, 12], [8, 12]);
    if (wave >= 3) blockers.push([1, 18], [11, 18]);
    for (const [r, c] of blockers) {
      cells[r][c].type = CELL_TYPES.BLOCKER;
    }

    // Apertures
    const apertures = [
      [6, 8],
      [3, 14],
      [9, 14],
    ];
    for (const [r, c] of apertures) {
      cells[r][c].type = CELL_TYPES.APERTURE;
    }

    // Conveyors (dir: 0=R, 1=D, 2=L, 3=U)
    for (let c = 10; c <= 13; c++) {
      cells[4][c] = { type: CELL_TYPES.CONVEYOR, dir: 0, lit: false };
      cells[8][c] = { type: CELL_TYPES.CONVEYOR, dir: 2, lit: false };
    }

    // Seals
    const seals = [
      [2, 20],
      [6, 21],
      [10, 20],
    ];
    if (wave >= 2) seals.push([4, 18]);
    if (wave >= 3) seals.push([8, 18]);
    for (const [r, c] of seals) {
      cells[r][c].type = CELL_TYPES.SEAL;
    }

    G.level.cells = cells;
  }

  function setupWave(wave) {
    buildLevelGrid(wave);
    G.nodes = [];
    G.hazards = [];
    G.pulses = [];

    const nodeCount = 2 + wave;
    for (let i = 0; i < nodeCount; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const nx = 640 + col * 170 + (Math.random() * 40 - 20);
      const ny = 120 + row * 145 + (Math.random() * 30 - 15);
      G.nodes.push({
        x: clamp(nx, 540, LOGICAL_W - 60),
        y: clamp(ny, 80, LOGICAL_H - 80),
        radius: 20,
        charge: 0,
        maxCharge: 1,
        lit: false,
        bobPhase: Math.random() * Math.PI * 2,
      });
    }

    const hazardCount = 2 + wave * 2;
    for (let i = 0; i < hazardCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 75 + wave * 22 + Math.random() * 35;
      G.hazards.push({
        x: 420 + Math.random() * 420,
        y: 80 + Math.random() * (LOGICAL_H - 160),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        radius: 14 + Math.random() * 6,
        spin: Math.random() * Math.PI * 2,
      });
    }
  }

  function startNewGame() {
    G.state = STATES.PLAYING;
    G.score = 0;
    G.wave = 1;
    G.integrity = G.maxIntegrity;
    G.timer = 75;
    G.energy = G.maxEnergy;
    G.loseReason = "";
    G.beamNarrowing = 0.5;
    G.beamIntensity = 0.8;
    G.selectedSeal = 0;
    for (const s of G.seals) {
      s.cooldown = 0;
      s.activeTimer = 0;
    }
    G.history = [];
    for (const pt of G.particlePool) pt.active = false;
    G.player.x = 190;
    G.player.y = LOGICAL_H * 0.5;
    G.player.angle = 0;
    G.player.pulseCooldown = 0;
    G.player.invuln = 0;
    setupWave(G.wave);
  }

  function firePulse() {
    if (G.player.pulseCooldown > 0) return;
    const energyCost = 6 + (1 - G.beamNarrowing) * 6 + G.beamIntensity * 4;
    if (G.energy < energyCost) return;

    G.energy -= energyCost;
    G.player.pulseCooldown = 0.22;

    const focusActive = G.seals[0].activeTimer > 0;
    const ricochetActive = G.seals[1].activeTimer > 0;
    const speed = (480 + G.beamNarrowing * 220) * (focusActive ? 1.25 : 1);
    const radius = 8 - G.beamNarrowing * 3.5;

    const dirX = Math.cos(G.player.angle);
    const dirY = Math.sin(G.player.angle);
    G.pulses.push({
      x: G.player.x + dirX * 26,
      y: G.player.y + dirY * 26,
      vx: dirX * speed,
      vy: dirY * speed,
      radius,
      life: 2.0,
      bounces: 2 + (ricochetActive ? 2 : 0),
    });
    spawnParticles(G.player.x + dirX * 24, G.player.y + dirY * 24, focusActive ? "#7dd3fc" : "#38bdf8", 6, 90);
  }

  function updateBeamPreview() {
    // Visual guide beam from emitter -> player deflector -> reflected ray
    const ex = G.emitter.x;
    const ey = G.emitter.y;
    const px = G.player.x;
    const py = G.player.y;
    const dirX = Math.cos(G.player.angle);
    const dirY = Math.sin(G.player.angle);

    G.beamSegments = [
      { x1: ex, y1: ey, x2: px, y2: py },
      { x1: px, y1: py, x2: px + dirX * 760, y2: py + dirY * 760 },
    ];
  }

  function updatePlaying(dt) {
    G.timer -= dt;
    if (G.timer <= 0) {
      G.timer = 0;
      G.loseReason = "Chronal stability expired";
      G.state = STATES.LOSE;
      return;
    }

    const p = G.player;
    p.pulseCooldown = Math.max(0, p.pulseCooldown - dt);
    p.invuln = Math.max(0, p.invuln - dt);
    G.energy = Math.min(G.maxEnergy, G.energy + G.energyRegen * dt);

    // Emit realistic spreading particle beam from emitter
    const spread = (1 - G.beamNarrowing) * 0.45 + 0.04;
    const beamSpeed = 210 + G.beamIntensity * 180;
    const emitCount = G.beamIntensity > 0.65 ? 2 : 1;
    spawnParticles(G.emitter.x + 10, G.emitter.y, "#38bdf8", emitCount, beamSpeed, 0, spread);

    for (const s of G.seals) {
      s.cooldown = Math.max(0, s.cooldown - dt);
      s.activeTimer = Math.max(0, s.activeTimer - dt);
    }

    if (G.keys["BracketLeft"] || G.keys["Minus"] || G.keys["KeyZ"]) {
      adjustBeamNarrowing(-0.9 * dt);
    }
    if (G.keys["BracketRight"] || G.keys["Equal"] || G.keys["KeyX"]) {
      adjustBeamNarrowing(0.9 * dt);
    }

    // Movement (W/S or Up/Down, plus optional mouse Y tracking)
    let moveY = 0;
    if (G.keys["KeyW"] || G.keys["ArrowUp"]) moveY -= 1;
    if (G.keys["KeyS"] || G.keys["ArrowDown"]) moveY += 1;

    if (moveY !== 0) {
      p.y += moveY * p.speed * dt;
      G.mouse.active = false;
    } else if (G.mouse.active) {
      const dy = G.mouse.y - p.y;
      p.y += clamp(dy * 10 * dt, -p.speed * dt, p.speed * dt);
    }
    p.y = clamp(p.y, 48, LOGICAL_H - 48);

    // Aiming (A/D or Left/Right or Q/E, or aim toward mouse)
    let rot = 0;
    if (G.keys["KeyA"] || G.keys["ArrowLeft"] || G.keys["KeyQ"]) rot -= 1;
    if (G.keys["KeyD"] || G.keys["ArrowRight"] || G.keys["KeyE"]) rot += 1;
    if (rot !== 0) {
      p.angle += rot * p.rotSpeed * dt;
      G.mouse.active = false;
    } else if (G.mouse.active) {
      p.angle = Math.atan2(G.mouse.y - p.y, Math.max(40, G.mouse.x - p.x));
    }
    p.angle = clamp(p.angle, -Math.PI * 0.44, Math.PI * 0.44);

    if (G.keys["Space"] || G.mouse.down) {
      firePulse();
    }

    updateBeamPreview();

    // Update pulses
    for (let i = G.pulses.length - 1; i >= 0; i--) {
      const b = G.pulses[i];
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.life -= dt;

      // Wall bounce (top/bottom/right)
      if (b.y - b.radius < 24) {
        b.y = 24 + b.radius;
        b.vy = Math.abs(b.vy);
        b.bounces--;
      } else if (b.y + b.radius > LOGICAL_H - 24) {
        b.y = LOGICAL_H - 24 - b.radius;
        b.vy = -Math.abs(b.vy);
        b.bounces--;
      }
      if (b.x + b.radius > LOGICAL_W - 20) {
        b.x = LOGICAL_W - 20 - b.radius;
        b.vx = -Math.abs(b.vx);
        b.bounces--;
      }

      // Check collision with Chronicle Nodes
      let consumed = false;
      for (const node of G.nodes) {
        if (node.lit) continue;
        const dx = b.x - node.x;
        const dy = b.y - node.y;
        const r = b.radius + node.radius;
        if (dx * dx + dy * dy <= r * r) {
          pushHistory();
          node.lit = true;
          node.charge = node.maxCharge;
          G.score += 150 * G.wave;
          spawnParticles(node.x, node.y, "#34d399", 18, 190);
          consumed = true;
          break;
        }
      }

      if (consumed || b.life <= 0 || b.bounces < 0 || b.x < -20) {
        G.pulses.splice(i, 1);
      }
    }

    // Update hazards
    const hazardScale = G.seals[2].activeTimer > 0 ? 0.35 : 1;
    for (const h of G.hazards) {
      h.x += h.vx * hazardScale * dt;
      h.y += h.vy * hazardScale * dt;
      h.spin += 2.2 * hazardScale * dt;

      if (h.x - h.radius < 120) {
        h.x = 120 + h.radius;
        h.vx = Math.abs(h.vx);
      } else if (h.x + h.radius > LOGICAL_W - 24) {
        h.x = LOGICAL_W - 24 - h.radius;
        h.vx = -Math.abs(h.vx);
      }
      if (h.y - h.radius < 28) {
        h.y = 28 + h.radius;
        h.vy = Math.abs(h.vy);
      } else if (h.y + h.radius > LOGICAL_H - 28) {
        h.y = LOGICAL_H - 28 - h.radius;
        h.vy = -Math.abs(h.vy);
      }

      // Player collision
      if (p.invuln <= 0) {
        const dx = h.x - p.x;
        const dy = h.y - p.y;
        const r = h.radius + p.radius * 0.65;
        if (dx * dx + dy * dy <= r * r) {
          G.integrity -= 1;
          p.invuln = 1.25;
          spawnParticles(p.x, p.y, "#f87171", 22, 210);
          if (G.integrity <= 0) {
            G.integrity = 0;
            G.loseReason = "Collimator integrity depleted";
            G.state = STATES.LOSE;
            return;
          }
        }
      }
    }

    // Check wave completion
    if (G.nodes.length > 0 && G.nodes.every((n) => n.lit)) {
      if (G.wave >= G.maxWaves) {
        G.score += Math.round(G.timer * 10);
        G.state = STATES.WIN;
      } else {
        G.wave += 1;
        G.timer = Math.min(90, G.timer + 12);
        setupWave(G.wave);
      }
    }
  }

  function step(dt) {
    G.time += dt;
    G.emitter.phase += dt * 3;

    // Update pooled particles in-place (zero allocations)
    const pool = G.particlePool;
    for (let i = 0; i < pool.length; i++) {
      const pt = pool[i];
      if (!pt.active) continue;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.life -= dt;
      if (pt.life <= 0) pt.active = false;
    }

    if (G.state === STATES.PLAYING) {
      updatePlaying(dt);
    }
  }

  function drawFlourish(targetCtx, x, y, scaleX, scaleY) {
    targetCtx.save();
    targetCtx.translate(x, y);
    targetCtx.scale(scaleX, scaleY);
    targetCtx.strokeStyle = "#c8962e";
    targetCtx.lineWidth = 1.6;
    targetCtx.beginPath();
    targetCtx.moveTo(0, 0);
    targetCtx.bezierCurveTo(18, -2, 26, 10, 14, 18);
    targetCtx.bezierCurveTo(6, 23, -2, 14, 6, 8);
    targetCtx.moveTo(0, 0);
    targetCtx.bezierCurveTo(-2, 18, 10, 26, 18, 14);
    targetCtx.stroke();

    targetCtx.fillStyle = "#9b2c2c";
    targetCtx.beginPath();
    targetCtx.arc(4, 4, 2.5, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  function buildParchmentBuffer() {
    // Base aged vellum gradient
    const bg = pCtx.createRadialGradient(
      LOGICAL_W * 0.5,
      LOGICAL_H * 0.5,
      80,
      LOGICAL_W * 0.5,
      LOGICAL_H * 0.5,
      LOGICAL_W * 0.65
    );
    bg.addColorStop(0, "#f3e7cd");
    bg.addColorStop(0.7, "#e6d2aa");
    bg.addColorStop(1, "#cbb082");
    pCtx.fillStyle = bg;
    pCtx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    // Subtle organic foxing / tea-stain blotches
    for (let i = 0; i < 28; i++) {
      const bx = (Math.sin(i * 78.233) * 0.5 + 0.5) * LOGICAL_W;
      const by = (Math.cos(i * 45.164) * 0.5 + 0.5) * LOGICAL_H;
      const br = 24 + ((i * 19) % 55);
      const stain = pCtx.createRadialGradient(bx, by, 2, bx, by, br);
      stain.addColorStop(0, "rgba(138, 96, 48, 0.09)");
      stain.addColorStop(1, "rgba(138, 96, 48, 0)");
      pCtx.fillStyle = stain;
      pCtx.beginPath();
      pCtx.arc(bx, by, br, 0, Math.PI * 2);
      pCtx.fill();
    }

    // Fine parchment grain
    for (let i = 0; i < 1600; i++) {
      const gx = ((i * 9301 + 49297) % 233280) / 233280 * LOGICAL_W;
      const gy = ((i * 49297 + 9301) % 233280) / 233280 * LOGICAL_H;
      pCtx.fillStyle = i % 2 === 0 ? "rgba(92, 62, 30, 0.05)" : "rgba(255, 250, 235, 0.06)";
      pCtx.fillRect(gx, gy, 1.5, 1.5);
    }

    // Ruled margins & scribal lines
    pCtx.strokeStyle = "rgba(120, 74, 36, 0.25)";
    pCtx.lineWidth = 1;
    for (let y = 56; y <= LOGICAL_H - 56; y += 24) {
      pCtx.beginPath();
      pCtx.moveTo(22, y);
      pCtx.lineTo(LOGICAL_W - 22, y);
      pCtx.stroke();
    }

    // Double-ruled crimson/sepia margin frame
    pCtx.strokeStyle = "rgba(145, 42, 36, 0.45)";
    pCtx.lineWidth = 1.2;
    pCtx.strokeRect(20, 18, LOGICAL_W - 40, LOGICAL_H - 36);
    pCtx.strokeRect(26, 24, LOGICAL_W - 52, LOGICAL_H - 48);

    // Golden outer & inner borders
    const goldGrad = pCtx.createLinearGradient(0, 0, LOGICAL_W, LOGICAL_H);
    goldGrad.addColorStop(0, "#b8860b");
    goldGrad.addColorStop(0.5, "#f5d77f");
    goldGrad.addColorStop(1, "#a67518");
    pCtx.strokeStyle = goldGrad;
    pCtx.lineWidth = 3;
    pCtx.strokeRect(8, 8, LOGICAL_W - 16, LOGICAL_H - 16);
    pCtx.lineWidth = 1.2;
    pCtx.strokeRect(13, 13, LOGICAL_W - 26, LOGICAL_H - 26);

    // Corner decorative flourishes
    drawFlourish(pCtx, 18, 18, 1, 1);
    drawFlourish(pCtx, LOGICAL_W - 18, 18, -1, 1);
    drawFlourish(pCtx, 18, LOGICAL_H - 18, 1, -1);
    drawFlourish(pCtx, LOGICAL_W - 18, LOGICAL_H - 18, -1, -1);

    // Illuminated drop-cap 'C' in top-left margin
    pCtx.save();
    pCtx.fillStyle = "#1e3a5f";
    pCtx.fillRect(32, 28, 30, 30);
    pCtx.strokeStyle = "#e6be53";
    pCtx.lineWidth = 2;
    pCtx.strokeRect(32, 28, 30, 30);
    pCtx.fillStyle = "#f7df8d";
    pCtx.font = "bold 22px Georgia, serif";
    pCtx.textAlign = "center";
    pCtx.textBaseline = "middle";
    pCtx.fillText("C", 47, 44);
    pCtx.restore();
  }

  function drawGrid() {
    ctx.drawImage(parchmentCanvas, 0, 0);

    // Translucent dark-inked astrolabe panel inside the ruled arena so gameplay stays crisp
    ctx.fillStyle = "rgba(12, 18, 32, 0.78)";
    ctx.fillRect(28, 26, LOGICAL_W - 56, LOGICAL_H - 52);

    ctx.strokeStyle = "rgba(230, 190, 83, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(28, 26, LOGICAL_W - 56, LOGICAL_H - 52);

    // Subtle astrolabe grid lines
    ctx.strokeStyle = "rgba(230, 190, 83, 0.08)";
    ctx.lineWidth = 1;
    const spacing = 48;
    for (let x = spacing; x < LOGICAL_W - 28; x += spacing) {
      ctx.beginPath();
      ctx.moveTo(x, 26);
      ctx.lineTo(x, LOGICAL_H - 26);
      ctx.stroke();
    }
    for (let y = spacing; y < LOGICAL_H - 26; y += spacing) {
      ctx.beginPath();
      ctx.moveTo(28, y);
      ctx.lineTo(LOGICAL_W - 28, y);
      ctx.stroke();
    }
  }

  function drawLevelGrid() {
    const cells = G.level.cells;
    if (!cells || cells.length === 0) return;

    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const cell = cells[r][c];
        const x = GRID_OX + c * CELL_SIZE;
        const y = GRID_OY + r * CELL_SIZE;
        const cx = x + CELL_SIZE * 0.5;
        const cy = y + CELL_SIZE * 0.5;

        // Subtle empty cell border
        ctx.strokeStyle = "rgba(230, 190, 83, 0.08)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, CELL_SIZE, CELL_SIZE);

        if (cell.type === CELL_TYPES.EMITTER) {
          ctx.fillStyle = "rgba(56, 189, 248, 0.22)";
          ctx.fillRect(x + 3, y + 3, CELL_SIZE - 6, CELL_SIZE - 6);
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 3, y + 3, CELL_SIZE - 6, CELL_SIZE - 6);
          ctx.fillStyle = "#e0f2fe";
          ctx.beginPath();
          ctx.arc(cx, cy, 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#38bdf8";
          ctx.fillRect(cx + 4, cy - 3, 10, 6);
        } else if (cell.type === CELL_TYPES.SEAL) {
          ctx.strokeStyle = cell.lit ? "#34d399" : "#f59e0b";
          ctx.fillStyle = cell.lit ? "rgba(52, 211, 153, 0.2)" : "rgba(245, 158, 11, 0.16)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx, cy - 7);
          ctx.lineTo(cx + 7, cy);
          ctx.lineTo(cx, cy + 7);
          ctx.lineTo(cx - 7, cy);
          ctx.closePath();
          ctx.stroke();
        } else if (cell.type === CELL_TYPES.CONVEYOR) {
          ctx.fillStyle = "rgba(167, 139, 250, 0.14)";
          ctx.fillRect(x + 2, y + 2, CELL_SIZE - 4, CELL_SIZE - 4);
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate((cell.dir * Math.PI) / 2);
          const shift = ((G.time * 24) % 10) - 5;
          ctx.strokeStyle = "#a78bfa";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(-6 + shift, -6);
          ctx.lineTo(2 + shift, 0);
          ctx.lineTo(-6 + shift, 6);
          ctx.stroke();
          ctx.restore();
        } else if (cell.type === CELL_TYPES.APERTURE) {
          ctx.strokeStyle = "#fbbf24";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, 12, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = "#7dd3fc";
          ctx.beginPath();
          ctx.arc(cx, cy, 5, 0, Math.PI * 2);
          ctx.stroke();
        } else if (cell.type === CELL_TYPES.BLOCKER) {
          ctx.fillStyle = "rgba(51, 65, 85, 0.9)";
          ctx.fillRect(x + 3, y + 3, CELL_SIZE - 6, CELL_SIZE - 6);
          ctx.strokeStyle = "#94a3b8";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x + 3, y + 3, CELL_SIZE - 6, CELL_SIZE - 6);
          ctx.beginPath();
          ctx.moveTo(x + 6, y + 6);
          ctx.lineTo(x + CELL_SIZE - 6, y + CELL_SIZE - 6);
          ctx.moveTo(x + CELL_SIZE - 6, y + 6);
          ctx.lineTo(x + 6, y + CELL_SIZE - 6);
          ctx.stroke();
        }
      }
    }
  }

  function drawGameplay() {
    drawLevelGrid();
    // Beam guide
    ctx.save();
    ctx.setLineDash([6, 8]);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.32)";
    ctx.lineWidth = 2;
    for (const seg of G.beamSegments) {
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();
    }
    ctx.restore();

    // Emitter
    const em = G.emitter;
    const pulseR = 16 + Math.sin(em.phase) * 3;
    ctx.fillStyle = "rgba(56, 189, 248, 0.2)";
    ctx.beginPath();
    ctx.arc(em.x, em.y, pulseR + 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(em.x, em.y, 12, 0, Math.PI * 2);
    ctx.fill();

    // Chronicle Nodes
    for (const n of G.nodes) {
      const bob = Math.sin(G.time * 2.5 + n.bobPhase) * 3;
      const ny = n.y + bob;
      ctx.fillStyle = n.lit ? "rgba(52, 211, 153, 0.25)" : "rgba(251, 191, 36, 0.16)";
      ctx.beginPath();
      ctx.arc(n.x, ny, n.radius + 8, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = n.lit ? "#34d399" : "#fbbf24";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(n.x, ny, n.radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = n.lit ? "#34d399" : "#fde68a";
      ctx.beginPath();
      ctx.arc(n.x, ny, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hazards
    for (const h of G.hazards) {
      ctx.save();
      ctx.translate(h.x, h.y);
      ctx.rotate(h.spin);
      ctx.strokeStyle = "#f87171";
      ctx.fillStyle = "rgba(248, 113, 113, 0.2)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        const r = i % 2 === 0 ? h.radius : h.radius * 0.55;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Pulses
    for (const b of G.pulses) {
      ctx.fillStyle = "#7dd3fc";
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player Deflector
    const p = G.player;
    if (p.invuln <= 0 || Math.floor(G.time * 16) % 2 === 0) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.strokeStyle = "#e0f2fe";
      ctx.fillStyle = "rgba(56, 189, 248, 0.25)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 0.65, -Math.PI * 0.45, Math.PI * 0.45);
      ctx.stroke();

      // Aiming barrel
      ctx.fillStyle = "#38bdf8";
      ctx.fillRect(8, -4, 18, 8);
      ctx.restore();
    }

    // Pooled Particles
    const pool = G.particlePool;
    for (let i = 0; i < pool.length; i++) {
      const pt = pool[i];
      if (!pt.active) continue;
      ctx.globalAlpha = clamp(pt.life / pt.maxLife, 0, 1);
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // HUD
    ctx.fillStyle = "#e6f1ff";
    ctx.font = "600 16px Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`SCORE: ${G.score}`, 72, 46);
    ctx.fillText(`WAVE: ${G.wave}/${G.maxWaves}`, 200, 46);
    ctx.fillStyle = G.energy < 20 ? "#f87171" : "#38bdf8";
    ctx.fillText(`ENERGY: ${Math.floor(G.energy)}%`, 320, 46);

    ctx.textAlign = "center";
    ctx.fillStyle = G.timer <= 15 ? "#f87171" : "#e6f1ff";
    ctx.fillText(`TIME: ${Math.ceil(G.timer)}s`, LOGICAL_W * 0.5, 46);

    ctx.textAlign = "right";
    ctx.fillStyle = "#e6f1ff";
    ctx.fillText(`INTEGRITY: ${"◆".repeat(G.integrity)}${"◇".repeat(G.maxIntegrity - G.integrity)}`, LOGICAL_W - 32, 46);
  }

  function drawOverlay(title, subtitle, hint) {
    ctx.fillStyle = "rgba(7, 9, 15, 0.72)";
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    ctx.textAlign = "center";
    ctx.fillStyle = "#e0f2fe";
    ctx.font = "700 44px Segoe UI, sans-serif";
    ctx.fillText(title, LOGICAL_W * 0.5, LOGICAL_H * 0.5 - 44);

    ctx.fillStyle = "#93c5fd";
    ctx.font = "500 20px Segoe UI, sans-serif";
    ctx.fillText(subtitle, LOGICAL_W * 0.5, LOGICAL_H * 0.5 + 4);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "400 16px Segoe UI, sans-serif";
    ctx.fillText(hint, LOGICAL_W * 0.5, LOGICAL_H * 0.5 + 54);
  }

  function rebuildUIButtons() {
    const btns = [];
    if (G.state === STATES.PLAYING) {
      // Seal buttons (bottom-left)
      G.seals.forEach((seal, idx) => {
        btns.push({
          id: `seal-${seal.id}`,
          x: 24 + idx * 108,
          y: LOGICAL_H - 52,
          w: 100,
          h: 30,
          label: seal.cooldown > 0 ? `${seal.key}:${seal.name} ${Math.ceil(seal.cooldown)}s` : `${seal.key}:${seal.name}`,
          selected: G.selectedSeal === idx,
          active: seal.activeTimer > 0,
          disabled: seal.cooldown > 0,
          accent: seal.color,
          onClick: () => {
            selectSeal(idx);
            activateSeal(idx);
          },
        });
      });

      // Beam narrowing buttons (bottom-center)
      btns.push({
        id: "beam-widen",
        x: 372,
        y: LOGICAL_H - 52,
        w: 28,
        h: 30,
        label: "-",
        onClick: () => adjustBeamNarrowing(-0.15),
      });
      btns.push({
        id: "beam-narrow",
        x: 506,
        y: LOGICAL_H - 52,
        w: 28,
        h: 30,
        label: "+",
        onClick: () => adjustBeamNarrowing(0.15),
      });

      // Action buttons (bottom-right)
      btns.push({
        id: "undo",
        x: 564,
        y: LOGICAL_H - 52,
        w: 84,
        h: 30,
        label: "UNDO (U)",
        disabled: G.history.length === 0,
        onClick: undoAction,
      });
      btns.push({
        id: "pause",
        x: 656,
        y: LOGICAL_H - 52,
        w: 88,
        h: 30,
        label: "PAUSE (P)",
        onClick: () => {
          G.state = STATES.PAUSED;
        },
      });
      btns.push({
        id: "restart",
        x: 752,
        y: LOGICAL_H - 52,
        w: 96,
        h: 30,
        label: "RESTART (R)",
        onClick: startNewGame,
      });
      btns.push({
        id: "menu",
        x: 856,
        y: LOGICAL_H - 52,
        w: 80,
        h: 30,
        label: "MENU (M)",
        onClick: () => {
          G.state = STATES.MENU;
        },
      });
    } else if (G.state === STATES.MENU) {
      btns.push({
        id: "start",
        x: LOGICAL_W * 0.5 - 110,
        y: LOGICAL_H * 0.5 + 88,
        w: 220,
        h: 40,
        label: "START GAME (SPACE)",
        accent: "#38bdf8",
        onClick: startNewGame,
      });
    } else if (G.state === STATES.PAUSED) {
      btns.push(
        {
          id: "resume",
          x: LOGICAL_W * 0.5 - 210,
          y: LOGICAL_H * 0.5 + 88,
          w: 100,
          h: 36,
          label: "RESUME (P)",
          accent: "#38bdf8",
          onClick: () => {
            G.state = STATES.PLAYING;
          },
        },
        {
          id: "undo",
          x: LOGICAL_W * 0.5 - 102,
          y: LOGICAL_H * 0.5 + 88,
          w: 92,
          h: 36,
          label: "UNDO (U)",
          disabled: G.history.length === 0,
          onClick: undoAction,
        },
        {
          id: "restart",
          x: LOGICAL_W * 0.5 - 2,
          y: LOGICAL_H * 0.5 + 88,
          w: 108,
          h: 36,
          label: "RESTART (R)",
          onClick: startNewGame,
        },
        {
          id: "menu",
          x: LOGICAL_W * 0.5 + 114,
          y: LOGICAL_H * 0.5 + 88,
          w: 96,
          h: 36,
          label: "MENU (M)",
          onClick: () => {
            G.state = STATES.MENU;
          },
        }
      );
    } else if (G.state === STATES.WIN || G.state === STATES.LOSE) {
      btns.push(
        {
          id: "again",
          x: LOGICAL_W * 0.5 - 148,
          y: LOGICAL_H * 0.5 + 88,
          w: 168,
          h: 38,
          label: "PLAY AGAIN (SPACE)",
          accent: "#38bdf8",
          onClick: startNewGame,
        },
        {
          id: "menu",
          x: LOGICAL_W * 0.5 + 28,
          y: LOGICAL_H * 0.5 + 88,
          w: 120,
          h: 38,
          label: "MENU (M)",
          onClick: () => {
            G.state = STATES.MENU;
          },
        }
      );
    }

    for (const b of btns) {
      b.hovered = !b.disabled && pointInRect(G.mouse.x, G.mouse.y, b);
    }
    G.ui.buttons = btns;
    const hovered = btns.find((b) => b.hovered);
    G.ui.hoveredId = hovered ? hovered.id : null;
    canvas.style.cursor = hovered ? "pointer" : "crosshair";
  }

  function drawButtons() {
    if (G.state === STATES.PLAYING) {
      // Beam narrowing gauge between '-' and '+'
      const gx = 406;
      const gy = LOGICAL_H - 44;
      const gw = 94;
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fillRect(gx, gy, gw, 14);
      ctx.fillStyle = "#38bdf8";
      ctx.fillRect(gx, gy, gw * G.beamNarrowing, 14);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = 1;
      ctx.strokeRect(gx, gy, gw, 14);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "600 11px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`BEAM ${Math.round(G.beamNarrowing * 100)}%`, gx + gw * 0.5, gy - 4);
    }

    for (const b of G.ui.buttons) {
      const accent = b.accent || "#60a5fa";
      ctx.fillStyle = b.disabled
        ? "rgba(15, 23, 42, 0.45)"
        : b.hovered
          ? "rgba(56, 189, 248, 0.28)"
          : b.active
            ? "rgba(52, 211, 153, 0.22)"
            : "rgba(15, 23, 42, 0.82)";
      ctx.fillRect(b.x, b.y, b.w, b.h);

      ctx.strokeStyle = b.disabled
        ? "rgba(100, 116, 139, 0.3)"
        : b.hovered || b.selected
          ? accent
          : "rgba(148, 163, 184, 0.4)";
      ctx.lineWidth = b.hovered || b.selected ? 2 : 1;
      ctx.strokeRect(b.x, b.y, b.w, b.h);

      ctx.fillStyle = b.disabled ? "#64748b" : b.hovered ? "#ffffff" : "#e2e8f0";
      ctx.font = "600 12px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(b.label, b.x + b.w * 0.5, b.y + b.h * 0.5 + 1);
    }
    ctx.textBaseline = "alphabetic";
  }

  function render() {
    rebuildUIButtons();
    ctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
    drawGrid();

    if (G.state === STATES.MENU) {
      drawOverlay(
        "CHRONICLE COLLIMATOR",
        "Bounce chronal pulses into all amber nodes across 3 waves",
        "Move: W/S or Mouse  •  Aim: A/D or Mouse  •  Fire: Space/Click  •  Press SPACE or Click to Start"
      );
    } else if (G.state === STATES.PLAYING) {
      drawGameplay();
    } else if (G.state === STATES.PAUSED) {
      drawGameplay();
      drawOverlay("PAUSED", "Chronal stream suspended", "Press P or ESC to Resume  •  Press R to Restart");
    } else if (G.state === STATES.WIN) {
      drawGameplay();
      drawOverlay(
        "TIMELINE STABILIZED",
        `Final Score: ${G.score}`,
        "Press SPACE, R, or Click to Play Again"
      );
    } else if (G.state === STATES.LOSE) {
      drawGameplay();
      drawOverlay(
        "COLLIMATION FAILED",
        `${G.loseReason}  •  Score: ${G.score}`,
        "Press SPACE, R, or Click to Retry"
      );
    }

    drawButtons();
  }

  function loop(now) {
    if (!G.lastFrameTime) G.lastFrameTime = now;
    const rawDt = Math.min((now - G.lastFrameTime) / 1000, MAX_ACCUM);
    G.lastFrameTime = now;
    G.accumulator += rawDt;

    while (G.accumulator >= FIXED_DT) {
      step(FIXED_DT);
      G.accumulator -= FIXED_DT;
    }

    render();
    requestAnimationFrame(loop);
  }

  // Input listeners
  window.addEventListener("keydown", (e) => {
    if (["Space", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
    }
    G.keys[e.code] = true;

    if (e.code === "Space" && (G.state === STATES.MENU || G.state === STATES.WIN || G.state === STATES.LOSE)) {
      startNewGame();
    } else if (e.code === "KeyP" || e.code === "Escape") {
      if (G.state === STATES.PLAYING) G.state = STATES.PAUSED;
      else if (G.state === STATES.PAUSED) G.state = STATES.PLAYING;
    } else if (e.code === "KeyR" && (G.state === STATES.PLAYING || G.state === STATES.PAUSED || G.state === STATES.WIN || G.state === STATES.LOSE)) {
      startNewGame();
    } else if (e.code === "KeyM" && G.state !== STATES.MENU) {
      G.state = STATES.MENU;
    } else if (e.code === "KeyU" || ((e.ctrlKey || e.metaKey) && e.code === "KeyZ")) {
      e.preventDefault();
      undoAction();
    } else if (e.code === "Digit1") {
      selectSeal(0);
    } else if (e.code === "Digit2") {
      selectSeal(1);
    } else if (e.code === "Digit3") {
      selectSeal(2);
    } else if (e.code === "Tab" && G.state === STATES.PLAYING) {
      selectSeal(G.selectedSeal + 1);
    } else if ((e.code === "KeyF" || e.code === "Enter") && G.state === STATES.PLAYING) {
      activateSeal(G.selectedSeal);
    }
  });

  window.addEventListener("keyup", (e) => {
    G.keys[e.code] = false;
  });

  canvas.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    G.mouse.x = ((e.clientX - rect.left) / rect.width) * LOGICAL_W;
    G.mouse.y = ((e.clientY - rect.top) / rect.height) * LOGICAL_H;
    G.mouse.active = true;
  });

  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    G.mouse.x = ((e.clientX - rect.left) / rect.width) * LOGICAL_W;
    G.mouse.y = ((e.clientY - rect.top) / rect.height) * LOGICAL_H;

    const clickedBtn = G.ui.buttons.find((b) => !b.disabled && pointInRect(G.mouse.x, G.mouse.y, b));
    if (clickedBtn) {
      clickedBtn.onClick();
      return;
    }

    if (e.button === 2 && G.state === STATES.PLAYING) {
      activateSeal(G.selectedSeal);
      return;
    }

    if (e.button === 0) {
      G.mouse.down = true;
    }
  });

  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (G.state === STATES.PLAYING) {
        adjustBeamNarrowing(e.deltaY < 0 ? 0.08 : -0.08);
      }
    },
    { passive: false }
  );

  window.addEventListener("mouseup", (e) => {
    if (e.button === 0) {
      G.mouse.down = false;
    }
  });

  window.addEventListener("resize", resizeCanvas);

  // Initialize
  buildParchmentBuffer();
  resizeCanvas();
  requestAnimationFrame(loop);
})();
