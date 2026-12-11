// Efectos de sonido sintetizados con WebAudio (sin archivos externos)

let ctx = null;
let muted = false;

function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, dur, { type = 'sine', vol = 0.15, when = 0, slideTo = null } = {}) {
  if (muted) return;
  const a = ac();
  const t0 = a.currentTime + when;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(a.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

/**
 * Croar sintetizado: diente de sierra grave, filtrado como garganta de rana y
 * "tartamudeado" muy rápido (la vibración del saco vocal).
 */
function croak(when, dur, pitch = 1, vol = 0.22) {
  if (muted) return;
  const a = ac();
  const t0 = a.currentTime + when;
  const osc = a.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(95 * pitch, t0);
  osc.frequency.linearRampToValueAtTime(140 * pitch, t0 + dur * 0.35);
  osc.frequency.linearRampToValueAtTime(80 * pitch, t0 + dur);

  const filter = a.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = 4;
  filter.frequency.setValueAtTime(420 * pitch, t0);
  filter.frequency.linearRampToValueAtTime(900 * pitch, t0 + dur * 0.4);
  filter.frequency.linearRampToValueAtTime(380 * pitch, t0 + dur);

  // pulsos rápidos de volumen (~32 por segundo)
  const pulse = a.createGain();
  pulse.gain.value = 0.5;
  const lfo = a.createOscillator();
  lfo.type = 'square';
  lfo.frequency.value = 32;
  const lfoDepth = a.createGain();
  lfoDepth.gain.value = 0.5;
  lfo.connect(lfoDepth).connect(pulse.gain);

  const env = a.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(vol, t0 + 0.03);
  env.gain.setValueAtTime(vol, t0 + dur * 0.7);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

  osc.connect(filter).connect(pulse).connect(env).connect(a.destination);
  osc.start(t0); lfo.start(t0);
  osc.stop(t0 + dur + 0.05); lfo.stop(t0 + dur + 0.05);
}

export const sfx = {
  roll() {
    for (let i = 0; i < 9; i++) tone(180 + Math.random() * 380, 0.045, { type: 'square', vol: 0.04, when: i * 0.075 });
  },
  land() { tone(140, 0.12, { type: 'triangle', vol: 0.2 }); },
  hop() { tone(480 + Math.random() * 60, 0.08, { type: 'triangle', vol: 0.1 }); },
  ladder() {
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.16, { type: 'triangle', vol: 0.12, when: i * 0.08 }));
  },
  snake() {
    tone(760, 0.9, { type: 'sawtooth', vol: 0.06, slideTo: 90 });
    tone(380, 0.9, { type: 'sine', vol: 0.08, slideTo: 60, when: 0.05 });
  },
  turn() { tone(880, 0.1, { type: 'sine', vol: 0.08 }); tone(1175, 0.12, { type: 'sine', vol: 0.08, when: 0.08 }); },
  bounce() { tone(300, 0.2, { type: 'square', vol: 0.06, slideTo: 150 }); },
  win() {
    const notes = [523, 659, 784, 1047, 784, 1047, 1319];
    notes.forEach((f, i) => tone(f, 0.22, { type: 'triangle', vol: 0.14, when: i * 0.13 }));
  },
  unlock() { ac(); },
  toggle() { muted = !muted; return muted; },
  get muted() { return muted; },
};

// Sonidos extra: tuberías y duelos
Object.assign(sfx, {
  // tubo de cristal: campanitas que bajan con un "glup" de burbuja, y suben al salir
  pipe() {
    [2093, 1568, 1319, 1047, 784].forEach((f, i) => {
      tone(f, 0.22, { type: 'sine', vol: 0.05, when: i * 0.07 });
      tone(f * 2.01, 0.12, { type: 'sine', vol: 0.015, when: i * 0.07 });
    });
    tone(520, 0.18, { type: 'sine', vol: 0.06, slideTo: 140, when: 0.36 });
  },
  pipeOut() {
    tone(160, 0.14, { type: 'sine', vol: 0.06, slideTo: 620 });
    [784, 1047, 1319, 1568, 2093].forEach((f, i) => {
      tone(f, 0.2, { type: 'sine', vol: 0.05, when: 0.1 + i * 0.06 });
      tone(f * 2.01, 0.1, { type: 'sine', vol: 0.015, when: 0.1 + i * 0.06 });
    });
  },
  duel() {
    tone(220, 0.25, { type: 'sawtooth', vol: 0.07 });
    tone(330, 0.25, { type: 'sawtooth', vol: 0.07, when: 0.18 });
    tone(440, 0.45, { type: 'sawtooth', vol: 0.07, when: 0.36 });
  },
  clash() { tone(1400, 0.18, { type: 'square', vol: 0.05, slideTo: 250 }); },
  fly() { tone(900, 1.0, { type: 'sine', vol: 0.08, slideTo: 120 }); },
});

Object.assign(sfx, {
  tick() { tone(1200, 0.03, { type: 'square', vol: 0.04 }); },
  stake() { [660, 880, 1320].forEach((f, i) => tone(f, 0.12, { type: 'triangle', vol: 0.1, when: i * 0.07 })); },
  freeze() {
    [2093, 1760, 2349, 1568].forEach((f, i) => tone(f, 0.25, { type: 'sine', vol: 0.06, when: i * 0.06 }));
  },
});

Object.assign(sfx, {
  /** Croar de rana: "crooac-crooac" (dos croares graves y rasposos). */
  frog() {
    croak(0, 0.32, 1);
    croak(0.42, 0.26, 1.08);
  },
  /** Cuchara: rechinido al cargarse y "¡boing!" al lanzar. */
  creak() {
    tone(140, 0.45, { type: 'sawtooth', vol: 0.05, slideTo: 260 });
    tone(150, 0.45, { type: 'square', vol: 0.025, slideTo: 280, when: 0.03 });
  },
  launch() {
    tone(180, 0.35, { type: 'sine', vol: 0.18, slideTo: 900 });
    tone(360, 0.3, { type: 'triangle', vol: 0.06, slideTo: 1500, when: 0.02 });
    tone(1200, 0.9, { type: 'sine', vol: 0.05, slideTo: 300, when: 0.25 });
  },
  /** Globito de reacción. */
  pop() { tone(620, 0.07, { type: 'sine', vol: 0.1, slideTo: 980 }); },
  /** Croar cortito (cuando la ficha cae del último brinco). */
  ribbit() { croak(0, 0.18, 1.15, 0.12); },
  mystery() {
    [523, 784, 659, 988, 784, 1175].forEach((f, i) => tone(f, 0.12, { type: 'triangle', vol: 0.08, when: i * 0.07 }));
  },
});

Object.assign(sfx, {
  /** Ranita robot: pitidos de computadora. */
  robot() {
    [880, 1320, 990, 1480, 1760].forEach((f, i) => tone(f, 0.07, { type: 'square', vol: 0.05, when: i * 0.08 }));
  },
  /** Cañón: ¡PUM! grave y seco. */
  boom() {
    tone(110, 0.6, { type: 'sawtooth', vol: 0.22, slideTo: 38 });
    tone(70, 0.7, { type: 'square', vol: 0.12, slideTo: 30, when: 0.02 });
    tone(900, 0.12, { type: 'square', vol: 0.05, slideTo: 120 });
  },
  /** Rebote de la bala de cañón. */
  /** ¡Batazo!: chasquido de madera + golpe seco. */
  bat() {
    tone(2600, 0.04, { type: 'square', vol: 0.08 });
    tone(1300, 0.06, { type: 'triangle', vol: 0.12, slideTo: 700 });
    tone(210, 0.22, { type: 'triangle', vol: 0.2, slideTo: 70 });
    tone(900, 0.7, { type: 'sine', vol: 0.05, slideTo: 300, when: 0.08 });
  },
  thud() { tone(150, 0.18, { type: 'triangle', vol: 0.18, slideTo: 70 }); },
});
