(() => {
  "use strict";

  const LOGICAL_W = 960;
  const LOGICAL_H = 540;
  const FIXED_DT = 1 / 60;
  const MAX_ACCUM = 0.25;

  const STATES = Object.freeze({
    MENU: "MENU",
    PLAYING: "PLAYING",
    PAUSED: "PAUSED",
    WIN: "WIN",
    LOSE: "LOSE",
  });

  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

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
    pulses: [],
    nodes: [],
    hazards: [],
    particles: [],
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

  function spawnParticles(x, y, color, count, speed = 140) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (0.3 + Math.random() * 0.7) * speed;
      G.particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: 0.35 + Math.random() * 0.35,
        maxLife: 0.7,
        radius: 1.5 + Math.random() * 2.5,
        color,
      });
    }
  }

  function setupWave(wave) {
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
    G.loseReason = "";
    G.particles = [];
    G.player.x = 190;
    G.player.y = LOGICAL_H * 0.5;
    G.player.angle = 0;
    G.player.pulseCooldown = 0;
    G.player.invuln = 0;
    setupWave(G.wave);
  }

  function firePulse() {
    if (G.player.pulseCooldown > 0) return;
    G.player.pulseCooldown = 0.22;

    const dirX = Math.cos(G.player.angle);
    const dirY = Math.sin(G.player.angle);
    G.pulses.push({
      x: G.player.x + dirX * 26,
      y: G.player.y + dirY * 26,
      vx: dirX * 560,
      vy: dirY * 560,
      radius: 6,
      life: 2.0,
      bounces: 2,
    });
    spawnParticles(G.player.x + dirX * 24, G.player.y + dirY * 24, "#38bdf8", 6, 90);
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
    for (const h of G.hazards) {
      h.x += h.vx * dt;
      h.y += h.vy * dt;
      h.spin += 2.2 * dt;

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

    // Update particles in all states for visual polish
    for (let i = G.particles.length - 1; i >= 0; i--) {
      const pt = G.particles[i];
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.life -= dt;
      if (pt.life <= 0) G.particles.splice(i, 1);
    }

    if (G.state === STATES.PLAYING) {
      updatePlaying(dt);
    }
  }

  function drawGrid() {
    ctx.strokeStyle = "rgba(56, 189, 248, 0.08)";
    ctx.lineWidth = 1;
    const spacing = 48;
    for (let x = spacing; x < LOGICAL_W; x += spacing) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, LOGICAL_H);
      ctx.stroke();
    }
    for (let y = spacing; y < LOGICAL_H; y += spacing) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(LOGICAL_W, y);
      ctx.stroke();
    }

    // Arena border
    ctx.strokeStyle = "rgba(110, 210, 255, 0.25)";
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 20, LOGICAL_W - 32, LOGICAL_H - 40);
  }

  function drawGameplay() {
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

    // Particles
    for (const pt of G.particles) {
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
    ctx.fillText(`SCORE: ${G.score}`, 32, 46);
    ctx.fillText(`WAVE: ${G.wave}/${G.maxWaves}`, 190, 46);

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

  function render() {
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
    G.keys[e.code] = true;

    if (e.code === "Space" && (G.state === STATES.MENU || G.state === STATES.WIN || G.state === STATES.LOSE)) {
      e.preventDefault();
      startNewGame();
    } else if (e.code === "KeyP" || e.code === "Escape") {
      if (G.state === STATES.PLAYING) G.state = STATES.PAUSED;
      else if (G.state === STATES.PAUSED) G.state = STATES.PLAYING;
    } else if (e.code === "KeyR" && (G.state === STATES.PAUSED || G.state === STATES.WIN || G.state === STATES.LOSE)) {
      startNewGame();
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

  canvas.addEventListener("mousedown", () => {
    G.mouse.down = true;
    if (G.state === STATES.MENU || G.state === STATES.WIN || G.state === STATES.LOSE) {
      startNewGame();
    }
  });

  window.addEventListener("mouseup", () => {
    G.mouse.down = false;
  });

  window.addEventListener("resize", resizeCanvas);

  // Initialize
  resizeCanvas();
  requestAnimationFrame(loop);
})();
