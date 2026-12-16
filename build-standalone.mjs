// Genera jugar.html: versión de un solo archivo para jugar LOCAL con doble clic (sin servidor).
// El modo en línea necesita el servidor (npm start).
// Uso: node build-standalone.mjs
import fs from 'node:fs';

const order = [
  'shapes', 'config', 'engine', 'botchat', 'utils', 'audio', 'board', 'dice', 'diceview', 'pawn', 'confetti',
  'ui', 'boardconfig', 'history', 'presenter', 'local', 'online', 'main',
];
let js = `window.__STANDALONE = true;\nimport * as THREE from 'three';\nimport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\n`;
for (const f of order) {
  const src = fs.readFileSync(`public/js/${f}.js`, 'utf8')
    .replace(/^import\b[^;]*;[ \t]*\r?$/gm, '')   // quita imports, también los de varias líneas
    .split('\n')
    .map(l => l.replace(/^export /, ''))
    .join('\n');
  js += `\n// ===== ${f}.js =====\n${src}`;
}
let html = fs.readFileSync('public/index.html', 'utf8');
const css = fs.readFileSync('public/css/styles.css', 'utf8');
html = html.replace('<link rel="stylesheet" href="css/styles.css" />', () => `<style>\n${css}</style>`);
html = html.replace('<script type="module" src="js/main.js"></script>', () => `<script type="module">\n${js}\n</script>`);
fs.writeFileSync('jugar.html', html);
console.log(`jugar.html generado (${(html.length / 1024).toFixed(1)} KB)`);
