// Partida en este dispositivo: el motor corre en el navegador.
import { Engine } from './engine.js';
import { addBotChat } from './botchat.js';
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
    await this.presenter.play(addBotChat(events, this.engine.players));   // los bots comentan la jugada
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

  doAct(a, choice) {
    const ev = this.engine.act(a, choice);
    if (ev) this.run(ev);
  }

  /**
   * El usuario pulsó "Tirar" (botón, duelo o Espacio) o eligió el brinco de la ranita robot.
   * En la fase de ranita robot sólo cuenta la elección (no se tira dado).
   */
  requestAct(choice) {
    if (this.acting || this.stopped) return;
    const e = this.engine;
    const a = e.actor;
    if (a == null || e.players[a].cpu) return;
    if (['robot', 'wires', 'aim', 'hook', 'bowl'].includes(e.phase) && !choice) return;   // en esas pausas sólo cuenta la elección
    this.doAct(a, choice);
  }

  stop() {
    this.stopped = true;
    this.tk++;
  }
}
