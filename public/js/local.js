// Partida en este dispositivo: el motor corre en el navegador.
import { Engine } from './engine.js';
import { wait } from './utils.js';

export class LocalMatch {
  constructor(presenter) {
    this.presenter = presenter;
    this.stopped = false;
    this.acting = false;
    this.tk = 0;
  }

  /** configs: [{ name, color (índice), cpu }] */
  start(board, configs, options) {
    this.engine = new Engine({ layout: board.layout, players: configs, options });
    this.presenter.begin(board, configs, options, i => !this.engine.players[i].cpu);
    this.run(this.engine.start());
  }

  async run(events) {
    this.acting = true;
    await this.presenter.play(events);
    this.acting = false;
    if (!this.stopped) this.next();
  }

  next() {
    const e = this.engine;
    if (e.phase === 'over') return;
    const a = e.actor;
    if (e.players[a].cpu) {
      const tk = ++this.tk;
      wait(0.75).then(() => { if (tk === this.tk && !this.stopped) this.doAct(a); });
    }
  }

  doAct(a) {
    const ev = this.engine.act(a);
    if (ev) this.run(ev);
  }

  /** El usuario pulsó "Tirar" (botón, duelo o Espacio). */
  requestAct() {
    if (this.acting || this.stopped) return;
    const e = this.engine;
    const a = e.actor;
    if (a == null || e.players[a].cpu) return;
    this.doAct(a);
  }

  stop() {
    this.stopped = true;
    this.tk++;
  }
}
