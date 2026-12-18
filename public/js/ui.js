// Interfaz HTML: ranking, turno, bitácora, avisos, duelo y pantalla de victoria.
import { $, esc, wait, randInt, tween, ease } from './utils.js';
import { DUEL_MODES, MYSTERY_EVENTS, FROG_DIRS, FROG_MAX_JUMPS, pieceBadge } from './config.js';
import { sfx } from './audio.js';

const duelSide = i => document.querySelector(`#duel .side[data-side="${i}"]`);

/** Ruleta genérica: va mostrando opciones cada vez más lento hasta caer en `finalKey`. */
async function spinRoulette(keys, finalKey, show, steps = 15) {
  let idx = randInt(0, keys.length - 1);
  const f = keys.indexOf(finalKey);
  const n = steps + (((f - idx - steps) % keys.length) + keys.length) % keys.length;
  for (let i = 0; i < n; i++) {
    idx = (idx + 1) % keys.length;
    show(keys[idx]);
    sfx.tick();
    await wait(0.05 + i * i * 0.0012);
  }
  show(finalKey);
}

/* ---------- Ruleta de verdad: una rueda que gira, frena con fricción y se asienta en el puntero ---------- */
const WHEEL_COLORS = ['#ff7a3d', '#3a86ff', '#2ec27e', '#ffb347', '#b05cff', '#e5484d', '#00c2d1', '#f15bb5', '#8ac926', '#ffd23f'];
const easeFriction = t => 1 - Math.pow(1 - t, 4);   // arranca rápido y frena poco a poco
const svgEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

class Wheel {
  constructor(host, { before = null, cls = '' } = {}) {
    this.el = document.createElement('div');
    this.el.className = `wheel-wrap hidden ${cls}`;
    this.el.innerHTML = '<div class="wheel-rot"><svg class="wheel" viewBox="-100 -100 200 200" aria-hidden="true"></svg></div>'
      + '<div class="wheel-pointer"></div><div class="wheel-hub"></div>';
    host.insertBefore(this.el, before);
    this.rot = this.el.querySelector('.wheel-rot');
    this.svg = this.el.querySelector('svg');
    this.pointer = this.el.querySelector('.wheel-pointer');
    this.angle = Math.random() * 360;
    this.n = 0;
  }

  show(on = true) { this.el.classList.toggle('hidden', !on); }

  /** labels: textos cortos (un emoji, un número o un nombre). */
  setItems(labels) {
    const n = this.n = labels.length;
    const seg = 360 / n;
    const pt = (a, r) => { const t = a * Math.PI / 180; return `${(r * Math.sin(t)).toFixed(2)} ${(-r * Math.cos(t)).toFixed(2)}`; };
    let colors = labels.map((_, i) => WHEEL_COLORS[i % WHEEL_COLORS.length]);
    if (n > 1 && n % WHEEL_COLORS.length === 1) colors[n - 1] = WHEEL_COLORS[2];   // que no queden dos iguales juntos
    let html = '<circle r="99" fill="#2a1d3f"/>';
    labels.forEach((label, i) => {
      const a0 = i * seg, a1 = (i + 1) * seg, mid = a0 + seg / 2;
      html += n === 1
        ? `<circle r="90" fill="${colors[i]}"/>`
        : `<path d="M0 0 L${pt(a0, 90)} A90 90 0 ${seg > 180 ? 1 : 0} 1 ${pt(a1, 90)} Z" fill="${colors[i]}" stroke="rgba(255,255,255,.55)" stroke-width="1.2"/>`;
      let txt = String(label);
      if (txt === '6' || txt === '9') txt += '.';   // como en las ruletas: que el 6 de cabeza no parezca 9
      const short = [...txt].length <= 3;
      if (short) {
        // emoji o número: de frente, cerca de la orilla
        const fs = Math.max(14, Math.min(34, 150 / n + 8));
        html += `<g transform="rotate(${mid.toFixed(2)})"><text y="-60" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.35)" stroke-width=".8" paint-order="stroke">${svgEsc(txt)}</text></g>`;
      } else {
        // nombre: a lo largo del radio
        const fs = Math.max(9, Math.min(15, 120 / n + 4));
        const cut = [...txt].length > 11 ? `${[...txt].slice(0, 10).join('')}…` : txt;
        html += `<g transform="rotate(${(mid - 90).toFixed(2)})"><text x="54" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.4)" stroke-width=".8" paint-order="stroke">${svgEsc(cut)}</text></g>`;
      }
    });
    // clavijas de la orilla (contra ellas pega el puntero)
    for (let i = 0; i < n; i++) html += `<circle cx="${pt(i * seg, 93).split(' ')[0]}" cy="${pt(i * seg, 93).split(' ')[1]}" r="3" fill="#ffe9a8" stroke="#7a5a1a" stroke-width=".8"/>`;
    html += '<circle r="99" fill="none" stroke="#ffd166" stroke-width="3"/>';
    this.svg.innerHTML = html;
    this.lastIdx = this.idxAt(this.angle);
    this.set(this.angle);
  }

  idxAt(a) {
    const seg = 360 / this.n;
    const r = ((-a % 360) + 360) % 360;
    return Math.floor(r / seg) % this.n;
  }

  set(a, onChange) {
    this.angle = a;
    this.rot.style.transform = `rotate(${a}deg)`;
    const i = this.idxAt(a);
    if (i !== this.lastIdx) {
      this.lastIdx = i;
      onChange?.(i);
      const now = performance.now();
      if (!this.lastTick || now - this.lastTick > 45) { this.lastTick = now; sfx.tick(); }
      this.pointer.classList.remove('flick');
      void this.pointer.offsetWidth;
      this.pointer.classList.add('flick');
    }
  }

  /** Gira hasta que el puntero quede en el segmento `finalIdx`. */
  async spin(finalIdx, { duration = 3, onChange } = {}) {
    this.show(true);
    this.el.classList.add('spinning');
    this.el.classList.remove('locked');
    const seg = 360 / this.n;
    const center = finalIdx * seg + seg / 2 + (Math.random() - 0.5) * seg * 0.55;
    const target = ((-center % 360) + 360) % 360;
    const base = this.angle;
    const cur = ((base % 360) + 360) % 360;
    const delta = ((target - cur) % 360 + 360) % 360;
    const end = base + 360 * (3 + Math.floor(Math.random() * 2)) + delta;
    const over = Math.min(seg * 0.3, 10);   // se pasa un poquito y regresa (como la clavija)
    await tween(duration, e => this.set(base + (end + over - base) * e, onChange), easeFriction);
    await tween(0.35, e => this.set(end + over - over * e, onChange), ease.inOutSine);
    this.set(end, onChange);
    onChange?.(finalIdx);
    this.el.classList.remove('spinning');
    this.el.classList.add('locked');
  }
}

/** Gira una rueda con estas opciones y va mostrando la que pasa por el puntero. */
async function wheelSpin(wheel, keys, finalKey, label, show, duration) {
  const f = keys.indexOf(finalKey);
  if (f < 0 || !wheel) return spinRoulette(keys, finalKey, show);
  wheel.setItems(keys.map(label));
  await wheel.spin(f, { duration, onChange: i => show(keys[i]) });
  show(finalKey);
}

function fillStake(stake, m) {
  stake.querySelector('.stake-icon').textContent = m.icon;
  stake.querySelector('.stake-title').textContent = m.title;
  stake.querySelector('.stake-desc').textContent = m.desc;
}

export function createUI({ onTurnColor }) {
  let toastTimer = null;
  // una rueda por panel (duelo, casilla misteriosa/cañón/cohete/cadena y brincos de la ranita)
  const wheels = {
    duel: new Wheel($('#duel'), { before: $('#duel .stake') }),
    mystery: new Wheel($('#mystery'), { before: $('#mystery .stake') }),
    frog: new Wheel($('#frog .frog-jumps'), { before: $('#frog .frog-n'), cls: 'mini' }),
  };

  const ui = {
    onAct: () => {},   // lo asigna main.js: el usuario quiere tirar

    renderPlayers(players, current, total) {
      const ranked = [...players].sort((a, b) => b.pos - a.pos || a.index - b.index);
      $('#rank-list').innerHTML = ranked.map(p => {
        const rank = 1 + players.filter(o => o.pos > p.pos).length;
        const medal = ['🥇', '🥈', '🥉'][rank - 1] || `${rank}°`;
        const pct = Math.max(0, Math.min(100, (p.pos / total) * 100));
        return `
        <div class="pl ${p.index === current ? 'current' : ''}">
          <span class="medal">${medal}</span>
          ${pieceBadge(p.color, p.piece)}
          <div class="info">
            <div class="top">
              <span class="name">${esc(p.name)}</span>
              ${p.frozen ? (p.frozenKind === 'stun' ? '<span title="Aturdido">💫</span>' : '<span title="Congelado">❄️</span>') : ''}
              ${p.away ? '<span class="away" title="La CPU juega por este jugador">🤖</span>' : ''}
              ${p.cpu ? '<span class="cpu">CPU</span>' : ''}
              <span class="pos">${p.pos === 0 ? 'Salida' : `${p.pos}/${total}`}</span>
            </div>
            <div class="bar"><i style="width:${pct}%;background:${p.color.css}"></i></div>
          </div>
        </div>`;
      }).join('');
    },

    setTurn(p, canRoll) {
      $('#turn-label').innerHTML = canRoll
        ? `¡Te toca, <span style="color:${p.color.css}">${esc(p.name)}</span>!`
        : `Turno de <span style="color:${p.color.css}">${esc(p.name)}</span>`;
      $('#btn-roll').disabled = !canRoll;
      $('#roll-area').classList.toggle('mine', canRoll);
      onTurnColor(p.color.hex);
    },

    log(html) {
      const el = $('#log');
      const d = document.createElement('div');
      d.innerHTML = html;
      el.appendChild(d);
      while (el.children.length > 6) el.removeChild(el.firstChild);
    },
    clearLog() { $('#log').innerHTML = ''; },

    /** Aviso del juego en el centro de la pantalla (como siempre). opts: { big, ms } */
    toast(text, sub = '', opts = {}) {
      const t = $('#toast');
      t.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ''}`;
      t.classList.toggle('big', !!opts.big);
      t.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('show'), opts.ms || 1500);
    },

    /**
     * Mensaje del chat de los jugadores (reacciones, frases, mensajes escritos) en el lateral derecho:
     * se apilan, el más nuevo arriba, y duran unos segundos para que no se pierdan.
     */
    chat(whoHtml, text, { emoji = false, ms = 6000 } = {}) {
      const box = $('#chat-feed');
      if (!box) return;
      const t = document.createElement('div');
      t.className = `tst${emoji ? ' emoji' : ''}`;
      t.innerHTML = `${whoHtml ? `<small class="who">${whoHtml}</small>` : ''}<div class="tst-t">${esc(text)}</div>`;
      box.prepend(t);
      requestAnimationFrame(() => t.classList.add('show'));
      const max = window.innerWidth <= 760 || window.innerHeight <= 500 ? 3 : 6;
      [...box.children].slice(max).forEach(old => old.remove());
      setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
    },

    clearToasts() {
      clearTimeout(toastTimer);
      $('#toast')?.classList.remove('show');
      const box = $('#chat-feed');
      if (box) box.innerHTML = '';
    },

    showWin(p, sub, players, total) {
      $('#win-title').innerHTML = `¡<span style="color:${p.color.css}">${esc(p.name)}</span> gana!`;
      $('#win-sub').textContent = sub;
      const ranked = [...players].sort((a, b) => b.pos - a.pos || a.index - b.index);
      $('#win-rank').innerHTML = ranked.map((pl, i) => `
        <div class="wr">
          <span class="m">${['🥇', '🥈', '🥉'][i] || `${i + 1}°`}</span>
          ${pieceBadge(pl.color, pl.piece)}
          <span class="n">${esc(pl.name)}</span>
          <span class="p">${pl.pos === 0 ? 'Salida' : `${pl.pos}/${total}`}</span>
        </div>`).join('');
      $('#win').classList.remove('hidden');
    },

    duel: {
      show(a, b) {
        [a, b].forEach((pl, i) => {
          const s = duelSide(i);
          s.querySelector('.dname').innerHTML = `<span style="color:${pl.color.css}">●</span> ${esc(pl.name)}`;
          s.classList.remove('win', 'lose');
        });
        ui.duel.reset();
        wheels.duel.show(false);
        const stake = $('#duel .stake');
        stake.classList.remove('locked', 'spinning');
        stake.querySelector('.stake-icon').textContent = '🎰';
        stake.querySelector('.stake-title').textContent = '…';
        stake.querySelector('.stake-desc').textContent = '';
        $('#duel').classList.remove('hidden');
      },
      /** Animación tipo ruleta que revela la consecuencia del duelo. */
      async spinStake(finalKey, spin) {
        const stake = $('#duel .stake');
        const show = k => fillStake(stake, DUEL_MODES[k]);
        if (spin) {
          stake.classList.add('spinning');
          await wheelSpin(wheels.duel, Object.keys(DUEL_MODES), finalKey, k => DUEL_MODES[k].icon, show, 3);
          stake.classList.remove('spinning');
        }
        show(finalKey);
        stake.classList.add('locked');
        sfx.stake();
        await wait(spin ? 1.6 : 1.3);
      },
      /** Muestra la consecuencia ya elegida, sin ruleta (al reconectarse a mitad de un duelo). */
      showStake(mode) {
        const stake = $('#duel .stake');
        fillStake(stake, DUEL_MODES[mode]);
        stake.classList.add('locked');
      },
      prompt(side, canAct, isCpu) {
        const s = duelSide(side);
        s.querySelector('.dbtn').classList.toggle('show', canAct);
        s.querySelector('.dwait').textContent = canAct ? '¡Tu tiro!' : isCpu ? 'Bot tirando…' : 'Esperando su tiro…';
      },
      rolling(side) {
        const s = duelSide(side);
        s.querySelector('.dbtn').classList.remove('show');
        s.querySelector('.dwait').textContent = '';
        const v = s.querySelector('.dval');
        v.textContent = '🎲';
        v.classList.add('rolling');
      },
      setValue(side, value, values = []) {
        const s = duelSide(side);
        const v = s.querySelector('.dval');
        v.classList.remove('rolling');
        v.textContent = value;
        s.querySelector('.dsub').textContent = values.length > 1 ? values.join(' + ') : '';
      },
      tie() { $('#duel .duel-status').textContent = '¡Empate! Tiren otra vez'; },
      reset() {
        [0, 1].forEach(i => {
          const s = duelSide(i);
          s.querySelector('.dval').textContent = '–';
          s.querySelector('.dval').classList.remove('rolling');
          s.querySelector('.dsub').textContent = '';
          s.querySelector('.dbtn').classList.remove('show');
          s.querySelector('.dwait').textContent = '';
        });
        $('#duel .duel-status').textContent = 'Ambos tiran: gana el total más alto';
      },
      result(winSide, outcomeHtml) {
        duelSide(winSide).classList.add('win');
        duelSide(1 - winSide).classList.add('lose');
        $('#duel .duel-status').innerHTML = outcomeHtml;
      },
      hide() { $('#duel').classList.add('hidden'); },
    },

    /** Letrero "¿Cuchara? 😎" que baja colgando antes del lanzamiento. */
    spoon: {
      async sign() {
        const el = $('#spoon-sign');
        el.classList.remove('hidden', 'out');
        void el.offsetWidth;            // reinicia la animación de caída
        await wait(1.7);
        el.classList.add('out');
        await wait(0.35);
        el.classList.add('hidden');
      },
      hide() { $('#spoon-sign').classList.add('hidden'); },
    },

    /** Ranita: ruleta de dirección (3x3) y de cuántos brincos. */
    frog: {
      show(p, robot = false) {
        const box = $('#frog');
        box.querySelector('.frog-title').textContent = robot ? '🤖 ¡RANITA ROBOT! 🤖' : '🐸 ¡RANITA! 🐸';
        box.classList.toggle('robot', robot);
        box.querySelector('.frog-who').innerHTML = robot
          ? `<span style="color:${p.color.css}">●</span> La ranita robot calcula el mejor brinco para ${esc(p.name)}`
          : `<span style="color:${p.color.css}">●</span> ${esc(p.name)} va a brincar como ranita`;
        const cells = Array.from({ length: 9 }, (_, g) => {
          if (g === 4) return `<div class="fc center"><span class="frog-ico">${robot ? '🤖' : '🐸'}</span><i class="needle"></i></div>`;
          const d = FROG_DIRS.find(x => x.grid === g);
          return `<div class="fc" data-g="${g}">${d.arrow}</div>`;
        });
        box.querySelector('.frog-grid').innerHTML = cells.join('');
        const n = box.querySelector('.frog-n');
        n.textContent = '?';
        n.className = 'frog-n';
        wheels.frog.show(false);
        box.querySelector('.frog-result').textContent = '';
        box.classList.remove('hidden');
      },
      async spin(dirIdx, jumps) {
        const box = $('#frog');
        const cell = i => box.querySelector(`.fc[data-g="${FROG_DIRS[i].grid}"]`);
        // una aguja gira en el centro, frena con fricción y apunta a la dirección elegida
        const angleOf = i => { const g = FROG_DIRS[i].grid; return (Math.atan2(g % 3 - 1, -(Math.floor(g / 3) - 1)) * 180 / Math.PI + 360) % 360; };
        const byAngle = {};
        FROG_DIRS.forEach((_, i) => { byAngle[Math.round(angleOf(i) / 45) % 8] = i; });
        const needle = box.querySelector('.needle');
        const center = box.querySelector('.fc.center');
        center.classList.add('spinning');
        let lit = null;
        const setNeedle = a => {
          needle.style.transform = `rotate(${a}deg)`;
          const i = byAngle[Math.round((((a % 360) + 360) % 360) / 45) % 8];
          if (i !== lit) {
            if (lit != null) cell(lit).classList.remove('on');
            cell(i).classList.add('on');
            lit = i;
            sfx.tick();
          }
        };
        const start = Math.random() * 360;
        const goal = angleOf(dirIdx);
        const end = start + 360 * 3 + (((goal - start) % 360) + 360) % 360;
        await tween(2.6, e => setNeedle(start + (end + 12 - start) * e), easeFriction);
        await tween(0.3, e => setNeedle(end + 12 - 12 * e), ease.inOutSine);
        setNeedle(end);
        center.classList.remove('spinning');
        if (lit != null && lit !== dirIdx) cell(lit).classList.remove('on');
        cell(dirIdx).classList.remove('on');
        cell(dirIdx).classList.add('locked');
        sfx.stake();
        await wait(0.5);
        // cuántos brincos
        const n = box.querySelector('.frog-n');
        n.classList.add('rolling');
        const nums = Array.from({ length: FROG_MAX_JUMPS }, (_, i) => i + 1);
        await wheelSpin(wheels.frog, nums, jumps, String, v => { n.textContent = v; }, 2.2);
        n.classList.remove('rolling');
        n.classList.add('locked');
        sfx.clash();
        box.querySelector('.frog-result').textContent =
          `${FROG_DIRS[dirIdx].arrow} ${jumps} brinco${jumps === 1 ? '' : 's'}`;
        await wait(1);
      },
      hide() { $('#frog').classList.add('hidden'); },
    },

    /** Sorteo del orden de turnos al empezar la partida. */
    draw: {
      async play(players, rounds, order) {
        const box = $('#draw');
        const list = box.querySelector('.draw-list');
        const status = box.querySelector('.draw-status');
        const names = ids => ids.map(i => `<b>${esc(players[i].name)}</b>`).join(', ');
        list.innerHTML = players.map(p => `
          <div class="draw-row" data-p="${p.index}">
            <span class="ord"></span>
            ${pieceBadge(p.color, p.piece)}
            <span class="n">${esc(p.name)}</span>
            <span class="h" title="Tiros anteriores"></span>
            <span class="v">–</span>
          </div>`).join('');
        const row = i => list.querySelector(`.draw-row[data-p="${i}"]`);
        $('#turn-label').textContent = '🎲 Sorteando el orden de turnos…';
        $('#btn-roll').disabled = true;
        $('#roll-area').classList.remove('mine');
        status.textContent = 'Todos tiran un dado: el más alto empieza';
        box.classList.remove('hidden');
        await wait(0.6);

        for (let r = 0; r < rounds.length; r++) {
          const { players: group, rolls } = rounds[r];
          if (r > 0) {
            list.querySelectorAll('.draw-row').forEach(el => el.classList.remove('tie'));
            status.innerHTML = `¡Empate! Desempatan ${names(group)}`;
            players.forEach(p => row(p.index).classList.toggle('out', !group.includes(p.index)));
            group.forEach(i => row(i).classList.add('tie'));
            sfx.bounce();
            await wait(1);
          }
          group.forEach(i => {
            const v = row(i).querySelector('.v');
            // el tiro anterior pasa al historial (chiquito, a la izquierda)
            if (/^\d$/.test(v.textContent)) {
              const h = row(i).querySelector('.h');
              h.textContent = h.textContent ? `${h.textContent} · ${v.textContent}` : v.textContent;
            }
            v.textContent = '🎲';
            v.classList.add('rolling');
          });
          sfx.roll();
          await wait(0.5);
          for (let k = 0; k < group.length; k++) {
            const v = row(group[k]).querySelector('.v');
            v.classList.remove('rolling');
            v.textContent = rolls[k];
            sfx.tick();
            await wait(0.3);
          }
          await wait(0.4);
        }

        // orden final
        list.querySelectorAll('.draw-row').forEach(el => el.classList.remove('tie', 'out'));
        order.forEach((i, k) => {
          const el = row(i);
          el.querySelector('.ord').textContent = `${k + 1}°`;
          el.classList.toggle('first', k === 0);
          el.classList.toggle('out', k > 0);
          list.appendChild(el);
        });
        status.innerHTML = `¡Empieza ${names([order[0]])}!`;
        sfx.stake();
        await wait(2);
        box.classList.add('hidden');
      },
      hide() { $('#draw').classList.add('hidden'); },
    },

    /** Ranita robot: el jugador elige dirección y número de brincos (con vista previa en el tablero). */
    robot: {
      /**
       * opts: { canChoose, isCpu, onPreview(dir, jumps) -> { cell, desc }, onChoose({ dir, jumps }) }
       */
      open(p, opts) {
        const box = $('#robot');
        this.opts = opts;
        this.dir = 1;      // ⬆ por defecto
        this.jumps = 3;
        // el mismo panel sirve para la casa bolera 🎳 (sólo se elige la dirección de la bola)
        const bowl = !!opts.bowl;
        box.classList.toggle('bowl', bowl);
        box.querySelector('.robot-title').textContent = bowl ? (opts.all ? '🎳 ¡BOLERA PARA TODOS! 🎳' : '🎳 ¡CASA BOLERA! 🎳') : '🤖 ¡RANITA ROBOT! 🤖';
        box.querySelector('.robot-jumps').classList.toggle('hidden', bowl);
        box.querySelector('.robot-go').textContent = bowl ? '🎳 ¡Tirar la bola!' : '🚀 ¡Brincar!';
        if (!box.querySelector('.robot-rand')) {
          const rb = document.createElement('button');
          rb.className = 'btn robot-rand';
          rb.textContent = '🎲 Al azar';
          box.querySelector('.robot-go').after(rb);
        }
        box.querySelector('.robot-rand').classList.toggle('hidden', !(bowl && opts.canChoose));
        box.querySelector('.robot-rand').disabled = false;
        const verb = bowl ? (opts.all ? 'hacia dónde acomodar a todos y tirar la bola' : 'hacia dónde tirar la bola') : 'a dónde brincar';
        box.querySelector('.robot-who').innerHTML = opts.canChoose
          ? `<span style="color:${p.color.css}">●</span> ${esc(p.name)}, elige ${verb}`
          : `<span style="color:${p.color.css}">●</span> ${esc(p.name)} ${opts.isCpu ? (bowl ? 'está apuntando la bola…' : 'está calculando su brinco…') : `está eligiendo ${verb}…`}`;
        box.querySelector('.robot-grid').innerHTML = Array.from({ length: 9 }, (_, g) => {
          if (g === 4) return `<div class="fc center">${bowl ? '🎳' : '🤖'}</div>`;
          const i = FROG_DIRS.findIndex(x => x.grid === g);
          return `<button class="fc" data-d="${i}" ${opts.canChoose ? '' : 'disabled'} aria-label="Dirección ${FROG_DIRS[i].arrow}">${FROG_DIRS[i].arrow}</button>`;
        }).join('');
        box.querySelector('.robot-n').innerHTML = Array.from({ length: FROG_MAX_JUMPS }, (_, i) =>
          `<button data-j="${i + 1}" ${opts.canChoose ? '' : 'disabled'}>${i + 1}</button>`).join('');
        box.querySelector('.robot-go').classList.toggle('hidden', !opts.canChoose);
        box.querySelector('.robot-go').disabled = false;
        box.querySelector('.robot-preview').textContent = '';
        box.classList.toggle('waiting', !opts.canChoose);
        box.classList.remove('hidden');
        if (!box.dataset.bound) {
          box.dataset.bound = '1';
          box.addEventListener('click', e => {
            const o = ui.robot.opts;
            if (!o?.canChoose) return;
            const d = e.target.closest('[data-d]'), j = e.target.closest('[data-j]');
            if (d) { ui.robot.dir = +d.dataset.d; sfx.tick(); ui.robot.refresh(); }
            if (j) { ui.robot.jumps = +j.dataset.j; sfx.tick(); ui.robot.refresh(); }
            if (e.target.closest('.robot-go')) ui.robot.choose();
            if (e.target.closest('.robot-rand')) ui.robot.chooseRandom();
          });
        }
        if (opts.canChoose) this.refresh();
      },
      refresh() {
        const box = $('#robot');
        box.querySelectorAll('[data-d]').forEach(b => b.classList.toggle('on', +b.dataset.d === this.dir));
        box.querySelectorAll('[data-j]').forEach(b => b.classList.toggle('active', +b.dataset.j === this.jumps));
        const r = this.opts.onPreview?.(this.dir, this.jumps);
        if (r) box.querySelector('.robot-preview').textContent = r.text ?? `${FROG_DIRS[this.dir].arrow} ${this.jumps} → casilla ${r.cell}${r.desc ? ` · ${r.desc}` : ''}`;
      },
      choose() {
        const box = $('#robot');
        box.querySelector('.robot-go').disabled = true;
        sfx.stake();
        this.opts.onChoose?.({ dir: this.dir, jumps: this.jumps });
      },
      /** Bolera: que la dirección la decida la suerte. */
      chooseRandom() {
        const box = $('#robot');
        box.querySelector('.robot-go').disabled = true;
        box.querySelector('.robot-rand').disabled = true;
        sfx.stake();
        this.opts.onChoose?.({ rand: true });
      },
      isChoosing() { return !$('#robot').classList.contains('hidden') && !!this.opts?.canChoose; },
      hide() { $('#robot').classList.add('hidden'); this.opts = null; },
    },

    /**
     * Bomba con cables: hay que cortar los buenos antes de tocar uno malo.
     * opts: { wires, need, cut: [{ wire, ok }], canChoose, isCpu, onCut(wire) }
     */
    wires: {
      COLORS: [['#e5484d', 'rojo'], ['#3e8bff', 'azul'], ['#ffd23f', 'amarillo'], ['#3ecf6e', 'verde'], ['#f1f1f1', 'blanco']],
      open(p, opts) {
        const box = $('#wires');
        this.opts = opts;
        this.p = p;
        box.classList.remove('boom', 'safe');
        box.querySelector('.wires-who').innerHTML = opts.canChoose
          ? `<span style="color:${p.color.css}">●</span> ${esc(p.name)}, ¡corta los cables buenos!`
          : `<span style="color:${p.color.css}">●</span> ${esc(p.name)} ${opts.isCpu ? 'está cortando cables…' : 'está eligiendo qué cable cortar…'}`;
        box.querySelector('.wires-row').innerHTML = Array.from({ length: opts.wires }, (_, w) => {
          const [c, name] = this.COLORS[w];
          const done = opts.cut.find(x => x.wire === w);
          const cls = done ? `cut ${done.ok ? 'ok' : 'bad'}` : '';
          return `<button class="wire ${cls}" data-w="${w}" style="--c:${c}" aria-label="Cable ${name}"
            ${opts.canChoose && !done ? '' : 'disabled'}><i class="w-top"></i><i class="w-bot"></i><b class="w-mark"></b></button>`;
        }).join('');
        this.status();
        box.classList.toggle('waiting', !opts.canChoose);
        box.classList.remove('hidden');
        if (!box.dataset.bound) {
          box.dataset.bound = '1';
          box.addEventListener('click', e => {
            const b = e.target.closest('.wire');
            const o = ui.wires.opts;
            if (!b || b.disabled || !o?.canChoose) return;
            o.canChoose = false;
            box.querySelectorAll('.wire').forEach(x => { x.disabled = true; });
            sfx.tick();
            o.onCut?.(+b.dataset.w);
          });
        }
      },
      status(text) {
        const o = this.opts;
        const left = o.need - o.cut.filter(c => c.ok).length;
        $('#wires .wires-status').innerHTML = text ?? (
          `Hay que cortar <b>${o.need}</b> de ${o.wires} cables` +
          (o.cut.length ? ` · faltan <b>${left}</b>` : '') + '<br><small>Si cortas uno malo… 💥</small>');
      },
      /** Animación del corte de un cable. */
      cut(wire, ok, left) {
        if (!this.opts) return;
        this.opts.cut.push({ wire, ok });
        const b = $(`#wires .wire[data-w="${wire}"]`);
        if (b) { b.disabled = true; b.classList.add('cut', ok ? 'ok' : 'bad'); }
        if (ok && left > 0) this.status();
      },
      boom() {
        $('#wires').classList.add('boom');
        this.status('💥 <b>¡BOOM!</b> Ese era el cable equivocado');
      },
      defused() {
        $('#wires').classList.add('safe');
        this.status('✅ <b>¡Bomba desactivada!</b>');
      },
      isChoosing() { return !$('#wires').classList.contains('hidden') && !!this.opts?.canChoose; },
      hide() { $('#wires').classList.add('hidden'); this.opts = null; },
    },

    /**
     * Cañón: el jugador elige a quién dispararle.
     * opts: { targets: [jugadores], canChoose, isCpu, onSelect(i), onChoose(i) }
     */
    aim: {
      open(p, opts) {
        const box = $('#aim');
        this.opts = opts;
        this.sel = null;
        const hook = opts.kind === 'hook';   // ¡Ven aquí! (y el batazo) usan el mismo panel
        const bat = hook && opts.effect === 'bat';
        box.classList.toggle('hook', hook);
        box.querySelector('.aim-title').textContent = bat ? '🏏 ¡BATAZO! 🏏' : hook ? '⛓️ ¡VEN AQUÍ! ⛓️' : '🎯 ¡TÚ APUNTAS! 🎯';
        box.querySelector('.aim-go').textContent = bat ? '🏏 ¡Batazo!' : hook ? '⛓️ ¡Ven aquí!' : '🔥 ¡Fuego!';
        const verb = bat ? 'darle un batazo' : hook ? 'traerte con la cadena' : 'dispararle';
        box.querySelector('.aim-who').innerHTML = opts.canChoose
          ? `<span style="color:${p.color.css}">●</span> ${esc(p.name)}, elige a quién ${verb}`
          : `<span style="color:${p.color.css}">●</span> ${esc(p.name)} ${opts.isCpu ? (hook ? 'está eligiendo a quién jalar…' : 'está apuntando…') : `está eligiendo a quién ${verb}…`}`;
        box.querySelector('.aim-list').innerHTML = opts.targets.map(t => `
          <button class="aim-t" data-t="${t.index}" ${opts.canChoose ? '' : 'disabled'}>
            <span class="dot" style="background:${t.color.css}"></span>
            <span class="nm">${esc(t.name)}${t.frozen > 0 ? ' 💫' : ''}</span><small>${t.pos ? `casilla ${t.pos}` : 'en la salida'}</small>
          </button>`).join('');
        const go = box.querySelector('.aim-go');
        go.classList.toggle('hidden', !opts.canChoose);
        go.disabled = true;
        box.classList.remove('hidden');
        if (!box.dataset.bound) {
          box.dataset.bound = '1';
          box.addEventListener('click', e => {
            const o = ui.aim.opts;
            if (!o?.canChoose) return;
            const t = e.target.closest('.aim-t');
            if (t) {
              ui.aim.sel = +t.dataset.t;
              box.querySelectorAll('.aim-t').forEach(b => b.classList.toggle('on', b === t));
              box.querySelector('.aim-go').disabled = false;
              sfx.tick();
              o.onSelect?.(ui.aim.sel);
            }
            if (e.target.closest('.aim-go') && ui.aim.sel != null) {
              o.canChoose = false;
              box.querySelectorAll('button').forEach(b => { b.disabled = true; });
              sfx.stake();
              o.onChoose?.(ui.aim.sel);
            }
          });
        }
      },
      isChoosing() { return !$('#aim').classList.contains('hidden') && !!this.opts?.canChoose; },
      hide() { $('#aim').classList.add('hidden'); this.opts = null; },
    },

    /** 📜 Historial de la partida: movimientos de cada jugador, duelos y quién trajo de hijo a quién. */
    history: {
      sel: null,
      open(players, history) {
        this.players = players;
        this.data = history;
        if (this.sel == null || !players[this.sel]) this.sel = players.find(p => !p.cpu)?.index ?? 0;
        const box = $('#history');
        if (!box.dataset.bound) {
          box.dataset.bound = '1';
          box.addEventListener('click', e => {
            const t = e.target.closest('[data-hp]');
            if (t) { ui.history.sel = +t.dataset.hp; sfx.tick(); ui.history.render(); }
            if (e.target === box || e.target.closest('.hist-close')) ui.history.hide();
          });
        }
        box.classList.remove('hidden');
        this.render(true);
      },
      isOpen() { return !$('#history').classList.contains('hidden'); },
      /** Si está abierto, se actualiza con lo nuevo (lo llama el Presenter en cada cambio). */
      refresh() { if (this.isOpen()) this.render(); },
      hide() { $('#history').classList.add('hidden'); },
      render(scroll = false) {
        const P = this.players, H = this.data;
        const box = $('#history');
        if (!P?.length || !H?.ready) {
          box.querySelector('.hist-tabs').innerHTML = '';
          box.querySelector('.hist-summary').innerHTML = '<p class="note">Todavía no hay movimientos.</p>';
          box.querySelector('.hist-rivals').innerHTML = '';
          box.querySelector('.hist-list').innerHTML = '';
          return;
        }
        const i = this.sel;
        const nm = j => `<b style="color:${P[j].color.css}">${esc(P[j].name)}</b>`;
        const who = (r, empty) => (r.count ? `${r.who.map(nm).join(', ')} <small>(${r.count} ${r.count === 1 ? 'vez' : 'veces'})</small>` : `<span class="muted">${empty}</span>`);
        box.querySelector('.hist-tabs').innerHTML = P.map(p => `
          <button class="hist-tab ${p.index === i ? 'on' : ''}" data-hp="${p.index}">
            ${pieceBadge(p.color, p.piece)}<span>${esc(p.name)}</span>
          </button>`).join('');
        const s = H.summary(i);
        box.querySelector('.hist-summary').innerHTML = `
          <div class="hs"><span>⚔️ Duelos</span><b>${s.totalDuels}</b><small>${s.duelsWon} ganados · ${s.duelsLost} perdidos</small></div>
          <div class="hs"><span>🤺 Con quién tuvo más duelos</span><div>${s.mostDuels.count ? `${s.mostDuels.who.map(nm).join(', ')} <small>(${s.mostDuels.count})</small>` : '<span class="muted">Ningún duelo todavía</span>'}</div></div>
          <div class="hs good"><span>👶 A quién trajo de hijo</span><div>${who(s.owns, 'A nadie todavía')}</div></div>
          <div class="hs bad"><span>😵 Quién lo trajo de hijo</span><div>${who(s.ownedBy, 'Nadie todavía')}</div></div>`;
        box.querySelector('.hist-rivals').innerHTML = s.rivals.length ? `
          <table>
            <thead><tr><th>Rival</th><th title="Duelos entre los dos">⚔️</th><th title="Duelos que le ganó (lo trajo de hijo)">👶</th><th title="Duelos que perdió (lo trajeron de hijo)">😵</th><th title="Ataques que le pegó (cañón, batazo, misiles, bomba)">💥</th><th title="Ataques que recibió de ese rival">🤕</th></tr></thead>
            <tbody>${s.rivals.map(r => `<tr><td>${nm(r.p)}</td><td>${r.duels}</td><td>${r.won}</td><td>${r.lost}</td><td>${r.hits}</td><td>${r.hitBy}</td></tr>`).join('')}</tbody>
          </table>
          <p class="note">"Traer de hijo" = ganarle duelos. 💥 son los ataques que sí pegaron (cañón, batazo, misiles y bomba).</p>` : '';
        const list = H.entries[i];
        const el = box.querySelector('.hist-list');
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
        el.innerHTML = list.length
          ? list.map(x => `<div class="he ${x.kind}"><span class="ht">T${x.turn}</span><span class="hi">${x.icon}</span><span class="hx">${esc(x.text)}</span></div>`).join('')
          : '<p class="note">Todavía no ha hecho ningún movimiento.</p>';
        box.querySelector('.hist-count').textContent = `${list.length} movimiento${list.length === 1 ? '' : 's'}`;
        if (scroll || atBottom) el.scrollTop = el.scrollHeight;
      },
    },

    /**
     * Panel con ruleta de eventos. Lo usan la casilla misteriosa y el cañón
     * (opts: { title, who, label, icon } para cambiar los textos).
     */
    mystery: {
      show(p, opts = {}) {
        const box = $('#mystery');
        box.querySelector('.mys-title').textContent = opts.title || '❓ ¡CASILLA MISTERIOSA! ❓';
        box.querySelector('.mys-who').innerHTML = `<span style="color:${p.color.css}">●</span> ${esc(p.name)} ${esc(opts.who || 'cayó en una casilla misteriosa')}`;
        box.classList.toggle('cannon', opts.theme === 'cannon');
        const stake = box.querySelector('.stake');
        stake.querySelector('.stake-label').textContent = opts.label || 'Evento';
        stake.classList.remove('locked', 'spinning');
        stake.querySelector('.stake-icon').textContent = opts.icon || '❓';
        stake.querySelector('.stake-title').textContent = '…';
        stake.querySelector('.stake-desc').textContent = '';
        box.querySelector('.mys-pick').classList.add('hidden');
        wheels.mystery.show(false);
        box.querySelector('.mys-result').textContent = '';
        box.classList.remove('hidden');
      },
      async spin(finalKey, dict = MYSTERY_EVENTS, steps = 18) {
        const stake = $('#mystery .stake');
        stake.classList.add('spinning');
        await wheelSpin(wheels.mystery, Object.keys(dict), finalKey, k => dict[k].icon, k => fillStake(stake, dict[k]), steps > 12 ? 3 : 2.6);
        stake.classList.remove('spinning');
        stake.classList.add('locked');
        sfx.stake();
        await wait(1.3);
      },
      /** Segunda ruleta (jugador o zona). */
      async pick(labels, finalLabel) {
        const el = $('#mystery .mys-pick');
        el.classList.remove('hidden', 'locked');
        const short = l => String(l).split(' · ')[0];
        await wheelSpin(wheels.mystery, labels, finalLabel, short, l => { el.textContent = l; }, 2.6);
        el.classList.add('locked');
        sfx.clash();
        await wait(0.9);
      },
      result(text) { $('#mystery .mys-result').textContent = text; },
      hide() { $('#mystery').classList.add('hidden'); },
    },
  };

  document.querySelectorAll('#duel .dbtn').forEach(b =>
    b.addEventListener('click', () => { sfx.unlock(); ui.onAct(); }));

  return ui;
}
