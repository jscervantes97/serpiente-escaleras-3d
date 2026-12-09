// "Contenido del tablero": muestra cuántas serpientes, escaleras, etc. trae el tablero
// y, en modo Personalizado, deja cambiarlas (mínimo 1). Lo usan la partida local y la sala en línea.
import { BOARD_ITEMS, defaultCounts, itemMax, cellsNeeded, cellsAvailable, BOARD_SHAPES, BOARD_PATHS, PATH_SHAPES } from './config.js';

/**
 * Recorrido (zigzag o caracol) para los tableros rectangulares. wrap: contenedor que se esconde
 * cuando la forma no lo usa.
 */
export function renderPathPicker(wrap, el, { shape, path, editable, onChange }) {
  wrap.classList.toggle('hidden', !PATH_SHAPES.includes(shape));
  el.innerHTML = Object.entries(BOARD_PATHS).map(([k, s]) => `
    <button data-path="${k}" class="${k === path ? 'active' : ''}" title="${s.desc}" ${editable ? '' : 'disabled'}>
      ${s.icon} ${s.name}
    </button>`).join('');
  if (editable) el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.path !== path) onChange(b.dataset.path);
  }));
}

/** Selector de forma del tablero. */
export function renderShapePicker(el, { shape, editable, onChange }) {
  el.innerHTML = Object.entries(BOARD_SHAPES).map(([k, s]) => `
    <button data-shape="${k}" class="${k === shape ? 'active' : ''}" title="${s.desc}" ${editable ? '' : 'disabled'}>
      <span class="sh-icon">${s.icon}</span><small>${s.name}</small>
    </button>`).join('');
  if (editable) el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.shape !== shape) onChange(b.dataset.shape);
  }));
}

/**
 * el: contenedor · total: tamaño del tablero · counts: null (predeterminado) u objeto (personalizado)
 * editable: si se puede cambiar · onChange(countsONull)
 */
export function renderBoardConfig(el, { total, counts, editable, onChange }) {
  const custom = !!counts;
  const values = counts || defaultCounts(total);
  const used = cellsNeeded(values);
  const cap = cellsAvailable(total);
  const pct = Math.min(100, Math.round((used / cap) * 100));
  // cuánto puede subir cada tipo sin pasarse del espacio del tablero
  const room = cap - used;

  el.innerHTML = `
    <div class="segmented bc-mode">
      <button data-m="def" class="${custom ? '' : 'active'}" ${editable ? '' : 'disabled'}>Predeterminado</button>
      <button data-m="custom" class="${custom ? 'active' : ''}" ${editable ? '' : 'disabled'}>Personalizado</button>
    </div>
    <div class="bc-grid ${custom && editable ? 'edit' : ''}">
      ${BOARD_ITEMS.map(i => {
        const v = values[i.key];
        const max = itemMax(i, total);
        const extra = i.extra ? `<small class="bc-extra" title="La zona final agrega ${i.extra}">+${i.extra}</small>` : '';
        const ctrl = custom && editable
          ? `<div class="bc-step">
               <button data-k="${i.key}" data-d="-1" ${v <= 1 ? 'disabled' : ''} aria-label="Menos ${i.name}">−</button>
               <input data-k="${i.key}" type="number" inputmode="numeric" min="1" max="${max}" value="${v}" aria-label="${i.name}" />
               <button data-k="${i.key}" data-d="1" ${v >= max || room < i.cells ? 'disabled' : ''} aria-label="Más ${i.name}">+</button>
             </div>`
          : `<b class="bc-val">${v}</b>`;
        return `<div class="bc-item"><span class="bc-icon">${i.icon}</span><span class="bc-name">${i.name}${extra}</span>${ctrl}</div>`;
      }).join('')}
    </div>
    <div class="bc-meter ${used > cap ? 'over' : ''}">
      <div class="bar"><i style="width:${pct}%"></i></div>
      <span>${used}/${cap} casillas especiales</span>
    </div>
    <p class="note">La zona final siempre agrega <b>+1</b> serpiente, escalera y tubería${custom ? '' : ' (no se cuentan arriba)'}.</p>`;

  if (!editable) return;
  el.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.m === 'def') onChange(null);
    else if (!custom) onChange(defaultCounts(total));   // empieza con los valores predeterminados
  }));
  const set = (key, v) => {
    const item = BOARD_ITEMS.find(i => i.key === key);
    const next = { ...values, [key]: Math.min(Math.max(1, Math.round(v) || 1), itemMax(item, total)) };
    // si no cabe en el tablero, se baja hasta donde quepa
    while (cellsNeeded(next) > cap && next[key] > 1) next[key]--;
    onChange(next);
  };
  el.querySelectorAll('.bc-step button').forEach(b => b.addEventListener('click', () => {
    set(b.dataset.k, values[b.dataset.k] + Number(b.dataset.d));
  }));
  el.querySelectorAll('.bc-step input').forEach(inp => inp.addEventListener('change', () => set(inp.dataset.k, Number(inp.value))));
}
