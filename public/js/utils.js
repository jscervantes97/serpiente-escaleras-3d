// Utilidades de animación

// moveAnim: animar el movimiento de las fichas casilla por casilla (se puede apagar en el menú)
export const settings = { speed: 1, moveAnim: true };

export const ease = {
  linear: t => t,
  inOutCubic: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: t => 1 - Math.pow(1 - t, 3),
  outBack: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
};

/**
 * Anima durante `duration` segundos (afectado por settings.speed).
 * onUpdate(tEased, tRaw) se llama en cada frame. Devuelve una promesa.
 */
const hasDoc = typeof document !== 'undefined';
const isHidden = () => hasDoc && document.hidden;
const activeTweens = new Set();

export function tween(duration, onUpdate, easing = ease.linear) {
  const ms = (duration * 1000) / settings.speed;
  return new Promise(resolve => {
    let done = false;
    const job = {
      finish() {
        if (done) return;
        done = true;
        activeTweens.delete(job);
        onUpdate(easing(1), 1);
        resolve();
      },
    };
    // pestaña en segundo plano (p. ej. celular con la pantalla apagada): sin animación
    if (isHidden()) return job.finish();
    activeTweens.add(job);
    const start = performance.now();
    function step(now) {
      if (done) return;
      const t = Math.min(1, (now - start) / ms);
      if (t >= 1) return job.finish();
      onUpdate(easing(t), t);
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  });
}

// si la pestaña se oculta a media animación, terminarla al instante
// (el navegador pausa requestAnimationFrame y la partida en línea se quedaría esperando)
if (hasDoc) {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) [...activeTweens].forEach(j => j.finish());
  });
}

export const wait = s => (isHidden()
  ? Promise.resolve()
  : new Promise(r => setTimeout(r, (s * 1000) / settings.speed)));

export const randInt = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

export const $ = sel => document.querySelector(sel);

export function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
