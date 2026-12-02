// Interfaz HTML: ranking, turno, bitácora, avisos, duelo y pantalla de victoria.
import { $, esc, wait, randInt } from './utils.js';
import { DUEL_MODES, MYSTERY_EVENTS, FROG_DIRS, FROG_MAX_JUMPS } from './config.js';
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

function fillStake(stake, m) {
  stake.querySelector('.stake-icon').textContent = m.icon;
  stake.querySelector('.stake-title').textContent = m.title;
  stake.querySelector('.stake-desc').textContent = m.desc;
}

export function createUI({ onTurnColor }) {
  let toastTimer = null;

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
          <span class="dot" style="background:${p.color.css}"></span>
          <div class="info">
            <div class="top">
              <span class="name">${esc(p.name)}</span>
              ${p.frozen ? '<span title="Congelado">❄️</span>' : ''}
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

    toast(text, sub = '') {
      const t = $('#toast');
      t.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ''}`;
      t.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('show'), 1500);
    },

    showWin(p, sub, players, total) {
      $('#win-title').innerHTML = `¡<span style="color:${p.color.css}">${esc(p.name)}</span> gana!`;
      $('#win-sub').textContent = sub;
      const ranked = [...players].sort((a, b) => b.pos - a.pos || a.index - b.index);
      $('#win-rank').innerHTML = ranked.map((pl, i) => `
        <div class="wr">
          <span class="m">${['🥇', '🥈', '🥉'][i] || `${i + 1}°`}</span>
          <span class="dot" style="background:${pl.color.css}"></span>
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
          await spinRoulette(Object.keys(DUEL_MODES), finalKey, show);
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
        s.querySelector('.dwait').textContent = canAct ? '¡Tu tiro!' : isCpu ? 'CPU tirando…' : 'Esperando su tiro…';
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
      show(p) {
        const box = $('#frog');
        box.querySelector('.frog-who').innerHTML = `<span style="color:${p.color.css}">●</span> ${esc(p.name)} va a brincar como ranita`;
        const cells = Array.from({ length: 9 }, (_, g) => {
          if (g === 4) return '<div class="fc center">🐸</div>';
          const d = FROG_DIRS.find(x => x.grid === g);
          return `<div class="fc" data-g="${g}">${d.arrow}</div>`;
        });
        box.querySelector('.frog-grid').innerHTML = cells.join('');
        const n = box.querySelector('.frog-n');
        n.textContent = '?';
        n.className = 'frog-n';
        box.querySelector('.frog-result').textContent = '';
        box.classList.remove('hidden');
      },
      async spin(dirIdx, jumps) {
        const box = $('#frog');
        const cell = i => box.querySelector(`.fc[data-g="${FROG_DIRS[i].grid}"]`);
        // la luz da vueltas por las 8 direcciones y se frena en la elegida
        await spinRoulette(FROG_DIRS.map((_, i) => i), dirIdx, i => {
          box.querySelectorAll('.fc.on').forEach(el => el.classList.remove('on'));
          cell(i).classList.add('on');
        }, 10);
        cell(dirIdx).classList.remove('on');
        cell(dirIdx).classList.add('locked');
        sfx.stake();
        await wait(0.5);
        // cuántos brincos
        const n = box.querySelector('.frog-n');
        n.classList.add('rolling');
        const nums = Array.from({ length: FROG_MAX_JUMPS }, (_, i) => i + 1);
        await spinRoulette(nums, jumps, v => { n.textContent = v; }, 8);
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
            <span class="dot" style="background:${p.color.css}"></span>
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

    mystery: {
      show(p) {
        const box = $('#mystery');
        box.querySelector('.mys-who').innerHTML = `<span style="color:${p.color.css}">●</span> ${esc(p.name)} cayó en una casilla misteriosa`;
        const stake = box.querySelector('.stake');
        stake.classList.remove('locked', 'spinning');
        stake.querySelector('.stake-icon').textContent = '❓';
        stake.querySelector('.stake-title').textContent = '…';
        stake.querySelector('.stake-desc').textContent = '';
        box.querySelector('.mys-pick').classList.add('hidden');
        box.querySelector('.mys-result').textContent = '';
        box.classList.remove('hidden');
      },
      async spin(finalKey) {
        const stake = $('#mystery .stake');
        stake.classList.add('spinning');
        await spinRoulette(Object.keys(MYSTERY_EVENTS), finalKey, k => fillStake(stake, MYSTERY_EVENTS[k]), 18);
        stake.classList.remove('spinning');
        stake.classList.add('locked');
        sfx.stake();
        await wait(1.3);
      },
      /** Segunda ruleta (jugador o zona). */
      async pick(labels, finalLabel) {
        const el = $('#mystery .mys-pick');
        el.classList.remove('hidden', 'locked');
        await spinRoulette(labels, finalLabel, l => { el.textContent = l; }, 12);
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
