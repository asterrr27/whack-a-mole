/* ============================================================
   WHACK-A-MOLE — Carnival Arcade Edition
   Full game logic: spawning, scoring, combos, audio, particles
   ============================================================ */

// ---------------- DOM REFERENCES ----------------
const board            = document.getElementById('board');
const scoreEl          = document.getElementById('score');
const timerEl           = document.getElementById('timer');
const highScoreEl      = document.getElementById('highScore');
const comboDisplay     = document.getElementById('comboDisplay');
const comboText        = document.getElementById('comboText');
const startOverlay      = document.getElementById('startOverlay');
const gameOverOverlay   = document.getElementById('gameOverOverlay');
const finalScoreEl      = document.getElementById('finalScore');
const newBestTag        = document.getElementById('newBestTag');
const startBtn          = document.getElementById('startBtn');
const restartBtn        = document.getElementById('restartBtn');
const resetBtn           = document.getElementById('resetBtn');
const muteBtn           = document.getElementById('muteBtn');
const containerEl       = document.getElementById('container');
const diffButtons        = document.querySelectorAll('.diff-btn');
const hudTimerBox        = document.querySelector('.hud-timer-box');

// ---------------- GAME STATE ----------------
const HOLE_COUNT = 9;
let holes = [];          // DOM references to each hole + mole wrapper
let score = 0;
let displayScore = 0;
let highScore = parseInt(localStorage.getItem('whackHighScore')) || 0;
let comboCount = 0;
let comboTimeout = null;
let timeLeft = 30;
let totalTime = 30;
let gameTimerInterval = null;
let spawnTimeoutId = null;
let running = false;
let muted = false;

// Difficulty (default Normal)
let speedMin = 650;
let speedMax = 1100;

// Active mole bookkeeping: holeIndex -> { type, hideTimeout }
let activeMoles = {};

highScoreEl.textContent = highScore;

// ---------------- BUILD BOARD ----------------
function buildBoard() {
  board.innerHTML = '';
  holes = [];
  for (let i = 0; i < HOLE_COUNT; i++) {
    const hole = document.createElement('div');
    hole.className = 'hole';
    hole.dataset.index = i;

    const dirt = document.createElement('div');
    dirt.className = 'hole-dirt';
    hole.appendChild(dirt);

    const moleWrap = document.createElement('div');
    moleWrap.className = 'mole-wrap';
    moleWrap.innerHTML = `
      <div class="mole">
        <div class="bomb-fuse"></div>
        <div class="mole-body"></div>
        <div class="mole-snout"></div>
        <div class="mole-nose"></div>
        <div class="mole-eye left"></div>
        <div class="mole-eye right"></div>
        <div class="mole-cheek left"></div>
        <div class="mole-cheek right"></div>
      </div>`;
    hole.appendChild(moleWrap);

    hole.addEventListener('click', () => handleHoleClick(i));
    board.appendChild(hole);
    holes.push({ holeEl: hole, moleEl: moleWrap });
  }
}
buildBoard();

// ---------------- AUDIO ENGINE (Web Audio API) ----------------
let audioCtx = null;
function initAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

function tone(freq, duration, type = 'square', volume = 0.12, delay = 0) {
  if (muted || !audioCtx) return;
  setTimeout(() => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(volume, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  }, delay);
}

function playHitSound()    { tone(523, 0.08, 'square', 0.12); tone(784, 0.1, 'square', 0.1, 40); }
function playGoldSound()   { [659, 784, 988, 1318].forEach((f, i) => tone(f, 0.12, 'triangle', 0.12, i * 60)); }
function playBombSound()   { tone(120, 0.3, 'sawtooth', 0.18); tone(80, 0.4, 'sawtooth', 0.15, 80); }
function playMissSound()   { tone(180, 0.12, 'sine', 0.06); }
function playStartSound()  { [330, 440, 550].forEach((f, i) => tone(f, 0.1, 'square', 0.1, i * 90)); }
function playEndSound()    { [440, 330, 220].forEach((f, i) => tone(f, 0.25, 'sawtooth', 0.12, i * 180)); }
function playComboSound(n) { tone(440 + n * 40, 0.08, 'triangle', 0.1); }

muteBtn.addEventListener('click', () => {
  muted = !muted;
  muteBtn.textContent = muted ? '🔇 SOUND OFF' : '🔊 SOUND ON';
});

// ---------------- DIFFICULTY SELECTOR ----------------
diffButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    if (running) return;
    diffButtons.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    speedMin = parseInt(btn.dataset.speedMin);
    speedMax = parseInt(btn.dataset.speedMax);
    totalTime = parseInt(btn.dataset.time);
    timeLeft = totalTime;
    timerEl.textContent = timeLeft;
  });
});

// ---------------- MOLE SPAWNING ----------------
function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function getEmptyHoleIndex() {
  const empty = holes
    .map((_, i) => i)
    .filter(i => !activeMoles[i]);
  if (empty.length === 0) return -1;
  return empty[randomBetween(0, empty.length - 1)];
}

function decideMoleType() {
  const roll = Math.random();
  if (roll < 0.08) return 'bomb';     // 8% chance bomb
  if (roll < 0.20) return 'golden';   // 12% chance golden
  return 'normal';
}

function spawnMole() {
  if (!running) return;

  const index = getEmptyHoleIndex();
  if (index === -1) {
    scheduleNextSpawn();
    return;
  }

  const type = decideMoleType();
  const { holeEl, moleEl } = holes[index];

  moleEl.classList.remove('golden', 'bomb', 'hit', 'whacked');
  if (type === 'golden') moleEl.classList.add('golden');
  if (type === 'bomb') moleEl.classList.add('bomb');

  moleEl.classList.add('up');

  // How long the mole stays up before auto-hiding (scales with difficulty)
  const upDuration = randomBetween(speedMin, speedMax);

  const hideTimeout = setTimeout(() => {
    if (activeMoles[index] && activeMoles[index].type === type) {
      hideMole(index, false);
    }
  }, upDuration);

  activeMoles[index] = { type, hideTimeout };

  scheduleNextSpawn();
}

function scheduleNextSpawn() {
  if (!running) return;
  const delay = randomBetween(Math.floor(speedMin * 0.5), Math.floor(speedMax * 0.7));
  spawnTimeoutId = setTimeout(spawnMole, delay);
}

function hideMole(index, wasHit) {
  const moleData = activeMoles[index];
  if (!moleData) return;
  clearTimeout(moleData.hideTimeout);

  const { moleEl } = holes[index];
  if (!wasHit) {
    moleEl.classList.remove('up');
  }
  delete activeMoles[index];
}

// ---------------- CLICK / WHACK HANDLING ----------------
function handleHoleClick(index) {
  if (!running) return;
  const moleData = activeMoles[index];
  const { holeEl, moleEl } = holes[index];

  // Smack flash effect regardless of hit
  holeEl.classList.remove('smacked');
  void holeEl.offsetWidth;
  holeEl.classList.add('smacked');

  if (!moleData) {
    playMissSound();
    return; // clicked an empty hole
  }

  const { type } = moleData;

  if (type === 'bomb') {
    handleBombHit(index);
    return;
  }

  // Successful hit (normal or golden)
  moleEl.classList.add('whacked', 'hit');
  clearTimeout(moleData.hideTimeout);
  delete activeMoles[index];
  setTimeout(() => moleEl.classList.remove('up', 'whacked', 'hit', 'golden'), 200);

  const points = type === 'golden' ? 50 : 10;
  registerScore(points, holeEl, type);

  if (type === 'golden') {
    playGoldSound();
    spawnParticles(holeEl, '#ffd700', 18);
  } else {
    playHitSound();
    spawnParticles(holeEl, '#ffb347', 10);
  }
}

function handleBombHit(index) {
  const { holeEl, moleEl } = holes[index];
  moleEl.classList.add('whacked', 'hit');
  clearTimeout(activeMoles[index].hideTimeout);
  delete activeMoles[index];
  setTimeout(() => moleEl.classList.remove('up', 'whacked', 'hit', 'bomb'), 200);

  playBombSound();
  spawnParticles(holeEl, '#ff3b3b', 16);
  shakeScreen();

  // Penalty
  score = Math.max(0, score - 15);
  updateScoreDisplay(score, true);
  resetCombo();
  spawnFloatText(holeEl, '-15', '#ff3b3b');
}

function registerScore(points, holeEl, type) {
  comboCount++;
  const comboBonus = comboCount >= 3 ? Math.floor(points * 0.5) : 0;
  const totalPoints = points + comboBonus;

  score += totalPoints;
  updateScoreDisplay(score, true);
  spawnFloatText(holeEl, `+${totalPoints}`, type === 'golden' ? '#ffd700' : '#ffb347');

  updateComboDisplay();
  playComboSound(Math.min(comboCount, 10));

  clearTimeout(comboTimeout);
  comboTimeout = setTimeout(resetCombo, 1800);
}

function resetCombo() {
  comboCount = 0;
  comboDisplay.classList.remove('show');
}

function updateComboDisplay() {
  if (comboCount >= 2) {
    comboText.textContent = `COMBO x${comboCount}`;
    comboDisplay.classList.add('show');
  } else {
    comboDisplay.classList.remove('show');
  }
}

// ---------------- SCORE ANIMATION ----------------
function updateScoreDisplay(target, pop) {
  if (pop) {
    scoreEl.classList.remove('score-pop');
    void scoreEl.offsetWidth;
    scoreEl.classList.add('score-pop');
  }
  const start = displayScore;
  const startTime = performance.now();
  const duration = 300;
  function tick(now) {
    const progress = Math.min((now - startTime) / duration, 1);
    displayScore = Math.round(start + (target - start) * progress);
    scoreEl.textContent = displayScore;
    if (progress < 1) requestAnimationFrame(tick);
    else displayScore = target;
  }
  requestAnimationFrame(tick);
}

// ---------------- PARTICLES & FLOATING TEXT ----------------
function spawnParticles(holeEl, color, count) {
  const rect = holeEl.getBoundingClientRect();
  const boardRect = board.getBoundingClientRect();
  const cx = rect.left - boardRect.left + rect.width / 2;
  const cy = rect.top - boardRect.top + rect.height / 2;

  for (let i = 0; i < count; i++) {
    const p = document.createElement('div');
    p.className = 'particle';
    p.style.background = color;
    p.style.left = cx + 'px';
    p.style.top = cy + 'px';
    p.style.boxShadow = `0 0 8px ${color}`;
    board.appendChild(p);

    const angle = Math.random() * Math.PI * 2;
    const dist = 40 + Math.random() * 50;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist;

    p.animate([
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) scale(0)`, opacity: 0 }
    ], { duration: 500 + Math.random() * 300, easing: 'ease-out' });

    setTimeout(() => p.remove(), 850);
  }
}

function spawnFloatText(holeEl, text, color) {
  const rect = holeEl.getBoundingClientRect();
  const boardRect = board.getBoundingClientRect();
  const cx = rect.left - boardRect.left + rect.width / 2;
  const cy = rect.top - boardRect.top + rect.height * 0.3;

  const el = document.createElement('div');
  el.className = 'float-text';
  el.textContent = text;
  el.style.color = color;
  el.style.left = cx + 'px';
  el.style.top = cy + 'px';
  el.style.transform = 'translateX(-50%)';
  board.appendChild(el);
  setTimeout(() => el.remove(), 750);
}

function shakeScreen() {
  containerEl.classList.remove('shake');
  void containerEl.offsetWidth;
  containerEl.classList.add('shake');
}

// ---------------- TIMER ----------------
function startTimer() {
  gameTimerInterval = setInterval(() => {
    timeLeft--;
    timerEl.textContent = timeLeft;

    if (timeLeft <= 10) hudTimerBox.classList.add('low-time');
    if (timeLeft <= 0) {
      timerEl.textContent = 0;
      endGame();
    }
  }, 1000);
}

// ---------------- GAME FLOW ----------------
function startGame() {
  initAudio();
  resetState();
  running = true;
  startOverlay.classList.remove('show');
  gameOverOverlay.classList.remove('show');
  playStartSound();
  spawnMole();
  startTimer();
}

function resetState() {
  score = 0;
  displayScore = 0;
  comboCount = 0;
  timeLeft = totalTime;
  scoreEl.textContent = '0';
  timerEl.textContent = timeLeft;
  hudTimerBox.classList.remove('low-time');
  comboDisplay.classList.remove('show');

  // Clear any active moles / timeouts
  Object.keys(activeMoles).forEach(i => clearTimeout(activeMoles[i].hideTimeout));
  activeMoles = {};
  holes.forEach(h => h.moleEl.classList.remove('up', 'golden', 'bomb', 'whacked', 'hit'));

  clearInterval(gameTimerInterval);
  clearTimeout(spawnTimeoutId);
}

function endGame() {
  running = false;
  clearInterval(gameTimerInterval);
  clearTimeout(spawnTimeoutId);
  Object.keys(activeMoles).forEach(i => clearTimeout(activeMoles[i].hideTimeout));
  activeMoles = {};
  holes.forEach(h => h.moleEl.classList.remove('up'));

  playEndSound();

  finalScoreEl.textContent = score;
  if (score > highScore) {
    highScore = score;
    localStorage.setItem('whackHighScore', highScore);
    highScoreEl.textContent = highScore;
    newBestTag.classList.add('show');
  } else {
    newBestTag.classList.remove('show');
  }

  gameOverOverlay.classList.add('show');
}

function hardReset() {
  running = false;
  clearInterval(gameTimerInterval);
  clearTimeout(spawnTimeoutId);
  Object.keys(activeMoles).forEach(i => clearTimeout(activeMoles[i].hideTimeout));
  activeMoles = {};
  holes.forEach(h => h.moleEl.classList.remove('up', 'golden', 'bomb', 'whacked', 'hit'));

  score = 0;
  displayScore = 0;
  comboCount = 0;
  timeLeft = totalTime;
  scoreEl.textContent = '0';
  timerEl.textContent = timeLeft;
  hudTimerBox.classList.remove('low-time');
  comboDisplay.classList.remove('show');

  gameOverOverlay.classList.remove('show');
  startOverlay.classList.add('show');
}

// ---------------- EVENT LISTENERS ----------------
startBtn.addEventListener('click', startGame);
restartBtn.addEventListener('click', startGame);
resetBtn.addEventListener('click', hardReset);

// Show start overlay on load
startOverlay.classList.add('show');