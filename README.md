# 🐍 Serpientes y Escaleras 3D 🪜

Serpientes y Escaleras en 3D con **JavaScript + Three.js**, para jugar en el mismo dispositivo
o **en línea con amigos** (WebSockets). Responsivo: funciona en computadora, tablet y celular.

## Cómo jugar

| Modo | Cómo |
|---|---|
| **Local, sin instalar nada** | Doble clic en `jugar.html` (versión de un solo archivo; no tiene modo en línea). |
| **Local + en línea** | `npm start` y abre <http://localhost:3000> |
| **En internet** | Súbelo a Railway (ver abajo) y comparte la URL. |

Requisitos: **Node.js 22** (el driver de MongoDB 7 necesita Node 20.19 o más nuevo; `engines` en `package.json` le dice a Railway que use la 22). La primera vez corre `npm install` (sólo instala el driver de MongoDB).
Three.js y la fuente se cargan desde CDN, así que el navegador necesita internet.

```bash
npm install      # una vez
npm run db:up    # prende MongoDB en Docker (docker compose up -d); npm run db:down lo apaga
cp .env.example .env   # trae MONGO_URL=mongodb://localhost:27017/sye3d
npm start        # servidor en el puerto 3000 (o el de la variable PORT)
npm run dev      # igual, pero se reinicia al guardar cambios del servidor
npm run build:standalone   # regenera jugar.html después de modificar el código
```

## Jugar en línea

1. Entra a **Jugar en línea**, escribe tu nombre (la primera vez se crea tu perfil) y pulsa **Crear sala**.
2. Comparte el código de 4 letras o el botón **🔗 Invitar** (el enlace abre la sala directamente).
3. El anfitrión elige tablero, contenido del tablero, dados, reglas y cuántas CPU agregar, y pulsa **¡Iniciar partida!** (los demás sólo ven la configuración).

- En la pantalla de inicio y en el lobby se ve cuánta gente está en línea, cuántos juegan y las salas abiertas.
- El **servidor decide todo** (dados, tablero, tuberías, ruleta de duelos); los navegadores sólo animan. Así nadie puede hacer trampa.
- Si alguien se desconecta, su lugar se conserva y la CPU juega por él hasta que vuelva (aunque haya cerrado la pestaña: su sesión lo regresa a la partida). Si un jugador no tira en 45 s, pasa a modo automático hasta que toque la pantalla.
- Si el anfitrión sale, otro jugador pasa a ser anfitrión.
- Con 💬 mandas reacciones a la sala: emojis, frases rápidas o un mensaje de hasta 40 letras. Aparecen en el lateral derecho de la pantalla, con el nombre y color de quien lo mandó (máximo una cada 1.2 s). Los avisos del juego salen al centro.

## Cuentas de jugador

- Para jugar en línea entras con **nombre y contraseña** (pestañas *Entrar* / *Crear cuenta* en el lobby; la contraseña lleva mínimo 4 caracteres).
  La contraseña se guarda con hash (scrypt con sal), nunca tal cual. Al entrar, la sesión queda en una cookie (`HttpOnly`, dura 1 año); puedes tener la sesión abierta en varios dispositivos y cerrarla con 🚪 **Salir**.
- Los nombres son únicos (no distingue mayúsculas ni espacios).
- En tu tarjeta de perfil puedes **cambiar tu nombre** (✏️) y tu **contraseña** (🔑); conservas puntos, partidas y estadísticas.
- Las cuentas de antes (sin contraseña) siguen dentro en el dispositivo donde se crearon y ahí les aparece un aviso para ponerle una. Con sólo el nombre no se pueden abrir.
- 📊 **Mis estadísticas**: partidas jugadas, ganadas y perdidas, % de victorias, **a quién has traído más de hijo** (al que más duelos le has ganado), **quién te ha traído más de hijo**, tu **mapa favorito** (el que más juegas) y **dónde más has ganado**, una tabla contra cada rival y por mapa, y tus últimas 25 partidas con su detalle (lugar, casilla, duelos, puntos…). Sólo cuentan las partidas en línea. También en `GET /api/stats` (con la sesión).
- Cada perfil guarda **juegos jugados**, **ganados** y **puntos**. Empiezas con **🪙 100 puntos**.
- Al terminar una partida en línea, cada jugador suma a sus puntos **el número de la casilla donde quedó**
  (el ganador suma la meta). Al final de la partida se ve cuánto ganó cada quien.
- En el lobby aparece el **🏆 Top jugadores**. También hay `GET /api/leaderboard`.
- Las partidas locales no dan puntos (no pasan por el servidor).
- Si abres tu sesión en otra pestaña, esa toma el control y la anterior se desconecta.

### Dónde se guardan

- Con la variable **`MONGO_URL`** se guardan en **MongoDB** (colecciones `profiles` y `matches`; base `sye3d` si la URL no trae una).
  En local: `docker compose up -d` con el `docker-compose.yml` del proyecto y `MONGO_URL=mongodb://localhost:27017/sye3d` (en `.env` o en la terminal).
- Sin `MONGO_URL`, en archivos: `DATA_DIR/profiles.json` y `DATA_DIR/matches.json` (por defecto la carpeta `data/`, ignorada por git).
- La primera vez que el servidor se conecta a una base de MongoDB vacía, copia ahí los perfiles y partidas que hubiera en esos archivos.
- Si hay `MONGO_URL` pero MongoDB no responde, el servidor no arranca y lo dice (así no se reparten los datos entre dos lugares).
- `GET /health` dice dónde se está guardando (`"storage": "mongodb"` o `"archivo"`).

## Subir a Railway

1. Sube esta carpeta a un repositorio de GitHub:
   ```bash
   git init
   git add .
   git commit -m "Serpientes y Escaleras 3D"
   git branch -M main
   git remote add origin https://github.com/TU_USUARIO/serpientes-escaleras-3d.git
   git push -u origin main
   ```
2. En <https://railway.com> → **New Project** → **Deploy from GitHub repo** → elige el repositorio.
   Railway detecta Node.js por el `package.json` y ejecuta `npm start`.
3. En el servicio → **Settings** → **Networking** → **Generate Domain** para obtener tu URL pública
   (`https://algo.up.railway.app`). Railway pone la variable `PORT` automáticamente.
4. **Base de datos (MongoDB)**: en el proyecto → **+ New** → **Database** → **Add MongoDB**. Luego en el servicio del juego →
   **Variables** → **New Variable** → `MONGO_URL` con el valor `${{MongoDB.MONGO_URL}}` (la referencia a la URL del servicio de MongoDB;
   si le pusiste otro nombre al servicio, usa ese). Al redesplegar, en los logs debe salir *🍃 Conectado a MongoDB*.
   - Sin MongoDB también funciona: guarda en archivos. En ese caso agrega un **Volume** montado en `/data` y la variable `DATA_DIR=/data`,
     o los perfiles se borrarán en cada deploy. Si ya tenías ese Volume, al conectar MongoDB se copian sus datos la primera vez.
5. Listo: comparte la URL con tus amigos. Cada `git push` vuelve a desplegar.

> Alternativa con la CLI: `npm i -g @railway/cli`, luego `railway login`, `railway init` y `railway up` desde esta carpeta.

Revisión de salud: `GET /health` → `{ ok, online, rooms, storage }`.

Variables de entorno: `MONGO_URL` (MongoDB; también se acepta `MONGODB_URI`), `MONGO_DB` (nombre de la base, opcional), `DATA_DIR` (carpeta de datos sin MongoDB), `AFK_MS` (inactividad antes del modo automático, 45000),
`EMPTY_TTL_MS` (cuánto se conserva una partida sin nadie conectado, 600000), `CPU_DELAY_MS` (pausa antes de que tire la CPU, 700).

## Controles

| Acción | Control |
|---|---|
| Tirar dado | Botón **Tirar dado**, `Espacio` o `Enter` |
| Rotar cámara | Arrastrar (un dedo en celular) |
| Mover cámara | Clic derecho + arrastrar (dos dedos en celular) |
| Zoom | Rueda del mouse / pellizcar |
| Seguir ficha del turno | 🎯 o `F` |
| Vista general | 🗺️ o `V` |
| Velocidad de animación | `1x` / `2x` / `3x` |
| Silenciar | 🔊 o `M` |
| Historial de la partida | 📜 o `H` |
| Animación de movimiento (activar/desactivar) | ☰ Menú, o la casilla en la configuración |
| Reacciones (emojis, frases o mensaje escrito) | 💬 o `R` |

## Reglas

- Tablero de **150, 250 o 350 casillas**. Serpientes, escaleras y tuberías se generan **al azar en cada partida**: por cada 100 casillas hay 10 serpientes y 10 escaleras, y 5 de cada uno de los demás (tuberías, misteriosas, ranitas, ranitas robot, cucharas, cañones y cohetes); todo en proporción al tamaño (3 ¡Ven aquí! y 3 boleras por cada 100). A serpientes, escaleras y tuberías se suma 1 de la zona final (en 150: 16 serpientes, 16 escaleras y 9 tuberías). Tuberías, ranitas y casillas misteriosas se reparten parejo por bloques de 50 casillas.
- 2 a 8 jugadores, cada uno humano o CPU. Cada quien elige **color** (12 colores, sin repetir) y **ficha**: la clásica o una pieza de ajedrez (torre, caballo, alfil, reina o rey). En línea, tu elección se guarda en tu perfil.
- **Sorteo inicial**: antes de empezar, todos tiran un dado y el más alto empieza; los demás siguen en orden de su tiro. Si hay empate, sólo los empatados vuelven a tirar.
- **Dados**: 1 en el tablero de 150; hasta 2 en el de 250 y hasta 3 en el de 350. Se suman.
- **Ranking** en vivo ordenado por cercanía a la meta.
- **Forma del tablero** (se elige al crear la partida; en línea la elige el anfitrión):
  - ↕️ **Vertical**: 10 de ancho (150 = 10×15, 250 = 10×25, 350 = 10×35).
  - ↔️ **Horizontal**: a lo ancho (150 = 25×6, 250 = 25×10, 350 = 35×10).
  - ⏹️ **Cuadrado**: 150 = 13×12, 250 = 16×16, 350 = 19×19 (si sobran casillas, la última fila o el centro quedan vacíos).
  - En esas tres eliges el **recorrido**: 〰️ **Zigzag** (fila por fila, de ida y vuelta) o 🌀 **Caracol** (por la orilla y hacia adentro, con la meta en el centro).
  - 🔺 **Triángulo**: pirámide de filas cada vez más cortas; la meta está en la punta.
  - ⭐ **Estrella**: sales de la punta de un pico y das vueltas por toda la estrella hasta la meta en el centro (5 picos en 150, 7 en 250 y 9 en 350).
  - 🎯 **Diana**, 💎 **Rombo** y ❤️ **Corazón**: igual, de la orilla hacia el centro dando vueltas.
  - 🗺️ **Mapa del tesoro**: un caminito que serpentea y es **distinto en cada partida** (en línea todos ven el mismo).
  - Las ranitas, la ranita robot y la bomba brincan por la figura y rebotan en sus orillas.
- **La meta es pared para los brincos**: ranitas, ranita robot y bomba nunca te dejan en la meta ni la cruzan; si la tocan, rebotan como en la orilla. A la meta sólo se llega con el dado.
- **Escaleras y serpientes ligeras**: en reposo sólo se ven sus puntas (la cabeza y la cola de la serpiente, los extremos de la escalera); el cuerpo aparece cuando alguien la usa o cuando pasas el mouse por su casilla, y se vuelve a esconder. Así el juego corre más ligero.
- **Aturdido = quieto** 💫: con un jugador aturdido (o congelado) no hay duelo en esa casilla (aunque puede haber batazo, ver abajo). La casilla **¡Ven aquí!** sí funciona aunque estés aturdido: si sale traértelo a pelear no hay duelo, pero si sale batazo, lo bateas. Los eventos de la casilla misteriosa que mueven gente (intercambios, revolución, ¡todos a…!, ¡adelante!, ¡para atrás!) **sí lo mueven**: baja una ✋ mano blanca y sale el letrero *«Pese a que está aturdido, una fuerza sobrenatural lo mueve hacia su nuevo destino»*. Y si lo mandan a otra casilla (la bomba, el batazo…), ahí **sólo le afectan la serpiente, la ranita normal y la tubería**: escalera, ❓, cohete, ¡Ven aquí!, ranita robot, cuchara, cañón y bomba escondida no hacen nada (sale un aviso). Esas cosas las hace alguien que no esté aturdido.
- **Flechitas de dirección**: cada casilla tiene en su orilla una flechita que apunta hacia la siguiente; en las vueltas (donde cambia la dirección) la flecha es amarilla y más grande.
- **Contador de casillas**: mientras tu ficha avanza, un globito encima de ella muestra cuántas casillas le faltan.
- **Contenido del tablero**: en *Predeterminado* se muestra lo que trae cada tamaño (siempre en proporción: por cada 100 casillas, 10 serpientes, 10 escaleras, 3 ¡Ven aquí!, 3 boleras y 5 de todo lo demás; en el de 150 son 15 serpientes, 15 escaleras y 8 de casi todo lo demás). En *Personalizado* aparecen esos mismos valores para cambiarlos: mínimo 1 de cada uno, con un tope por tipo y por el espacio del tablero. La zona final siempre agrega 1 serpiente, 1 escalera y 1 tubería más, así que con el mínimo habrá 2 de esas. En línea sólo el anfitrión lo cambia.
- **¡Pal lobby!** 🏠: cuando a alguien lo regresan a la salida aparece al azar *Pal lobby pa*, *Pal lobby* o *Pal Lobby Crack*; y si una casilla misteriosa manda a todos al inicio: *¡Órale todos, a chingar a su madre pa' allá!*
- **Tuberías** 🧪: tubos de cristal con dulce líquido y burbujas; al caer en uno entras y sales por otro al azar — puedes avanzar o retroceder.
- **Zona final**: `meta | vacía | X | X | X`, donde las tres X son una tubería, una cabeza de serpiente y el **final de una escalera** (la escalera sube hasta ahí desde más abajo), en orden al azar.
- **Ranitas** 🐸 (5 por cada 100): una ruleta elige una de las 8 direcciones (arriba, abajo, lados y diagonales) y otra cuántos brincos (1 a 6). La ficha brinca casilla por casilla; si topa con la orilla del tablero, rebota. Donde caiga se activa lo que haya ahí: escaleras, serpientes, tuberías, otra ranita, cuchara, cañón, casilla misteriosa… (hasta 6 casillas especiales encadenadas por jugada).
- **Ranita robot** 🤖 (5 por cada 100): tú eliges la dirección y cuántos brincos (1 a 6); el tablero te enseña dónde caerías. La CPU (y quien esté en automático) elige el mejor brinco.
- **Cañón** 💣 (5 por cada 100): una ruleta elige el disparo:
  - 🎯 **Tú apuntas** (55%): eliges a qué jugador dispararle; al seleccionarlo aparece una **mira** sobre su ficha y con *¡Fuego!* le pega y queda **aturdido 2 turnos**. La CPU le apunta al que va más adelante. En los disparos directos (este y la bala directa) hay un **10% de que el jugador lo esquive** brincando de lado, siempre que no esté aturdido.
  - En el otro 45% sale una de estas:
  - 💨 **Disparo al rival**: te dispara a la casilla de otro jugador y se arma un duelo.
  - 💣 **Bala rebotadora**: rebota 5 veces por el tablero; a quien le pegue en el último rebote queda **aturdido 2 turnos**.
  - 💥 **Bala directa**: le dispara a un jugador al azar, que queda **aturdido 2 turnos**.
- **Bomba escondida** 💣: al caer en una casilla sin efecto hay un 20% de que aparezca una bomba con **2 a 5 cables**. Te dice cuántos hay que cortar (de 1 a uno menos que el total) y tú eliges cuáles, uno por uno: si cortas todos los buenos, **la desactivas**; si cortas uno malo, **explota**. La CPU corta al azar. Si explota, sales volando —y **también los que estén en tu misma casilla**, cada uno para su lado y aturdido— en parábola, girando, de 1 a 3 casillas en una dirección al azar y quedas **aturdido de 2 a 4 turnos** (no te puedes mover; se ven estrellitas 💫 sobre tu ficha).
- **Cohete** 🚀 (5 por cada 100): una ruleta elige el lanzamiento:
  - 🎲 **Al azar** (45%): otra ruleta de países decide cuántos misiles salen a cualquier parte del tablero: 🇰🇵 Corea del Norte 1, 🇷🇺 Rusia 2 o 🇺🇸 Estados Unidos 3.
  - 🎯 **Dirigidos** (35%): *"Muy bien todos.... vámonos a la chingada"*: de 1 a 3 misiles, cada uno a la casilla de un jugador distinto (le puede tocar al que lo lanzó).
  - 😬 **¡UPS!** (20%): se le va la mano y salen de 4 a 6 misiles al azar.
  - Cada misil cae en una zona de **2×2 a 5×5** casillas (se marca en rojo mientras vuela); cada jugador que esté en alguna —incluso quien lo lanzó— queda **aturdido de 1 a 5 turnos**. Cada explosión levanta un 🍄 **hongo atómico** (bola de fuego, columna, nube y onda expansiva) del tamaño de su zona.
- **¡Ven aquí!** ⛓️ (3 por cada 100, y también puede salir en la casilla ❓): lanzas una cadena con gancho y te traes a otro jugador. Una ruleta decide si **tú eliges** a quién (aparece la mira sobre su ficha) o si es **al azar**; la CPU se trae al que va más adelante. Antes, otra ruleta 50/50 decide qué le toca:
  - ⛓️ **¡Ven aquí!**: se queda en tu casilla y, si ninguno está aturdido, **hay duelo** (aunque los duelos estén apagados). Se lo puede traer aunque esté aturdido.
  - 🧊 Si al que te traes **está congelado**, siempre le toca batazo: **se rompe el hielo** (ya no está congelado) y se queda con el aturdido del batazo.
  - 🏏 **¡Batazo!**: llega a tu casilla y le das un batazo que lo manda volando **de 10 a 20 casillas para atrás** de tu casilla (si estás en la 100, cae en la 90 o antes; si él ya iba más atrás, cuenta desde la suya, así el batazo nunca le ayuda). Sin duelo; si no alcanza, cae en la salida. Queda **aturdido de 1 a 3 turnos**, salvo un 10% de las veces: *"voló n casillas, pero lo resistió como todo un campeón"* 💪. Donde cae se activa la casilla (si quedó aturdido, sólo serpiente, ranita o tubería).
- **Cuchara** 🥄 (5 por cada 100): aparece el letrero *¿Cuchara?* y la cuchara te lanza como catapulta a una casilla al azar de todo el tablero (nunca a la meta). Donde caigas se activan escaleras, serpientes y tuberías.
- **Casa bolera** 🎳 (3 por cada 100): eliges hacia dónde tirar la bola (o 🎲 al azar; la CPU tira hacia donde haya más jugadores) y la bola recorre toda la línea recta hasta la orilla. Cada jugador que esté en esa línea tiene **50% de esquivarla** (se hace a un lado una casilla); si le pega, **¡CHUSA!** 🎳: sale volando de **2 a 4 casillas** en la dirección de la bola y queda **aturdido de 2 a 4 turnos**. Donde cae se activa la casilla.
- **Casillas misteriosas** ❓ (5 por cada 100): una ruleta elige un evento. Lo que pase ahí no activa escaleras, serpientes, tuberías ni duelos.
  - 🔀 **Revolución**: todos cambian de lugar al azar.
  - 🔄 **Cambio de lugares**: dos jugadores al azar intercambian posiciones.
  - 🎯 **El destino elige**: otra ruleta elige a un jugador y quien cayó intercambia lugar con él.
  - 🌋 **¡Todos a…!**: otra ruleta manda a todos a la salida, a la mitad o casi a la meta.
  - 🚀 **Cohete**: quedas justo detrás del líder (si vas primero, avanzas 10).
  - 🐸 **Ranita**: brincas como en una casilla de ranita.
  - ⏩ **¡Adelante!**: una ruleta elige a un jugador (puedes ser tú) y avanza lo que salga en el dado.
  - ⏪ **¡Para atrás!**: una ruleta elige a un jugador y retrocede lo que salga en el dado.
  - 🎆 **Misiles**: igual que en la casilla de cohete.
  - **Efectos de las casillas**: 🐸 ranita, ⛓️ ¡ven aquí!, 💣 cañón, 🥄 cuchara, 🤖 ranita robot, 🧨 bomba, 🧪 tubería y 🎳 bolera. Una segunda ruleta dice **para quién es**: **🙋 Yo** (el que cayó), **👥 Todos** o **🎲 Al azar** (gira otra ruleta con los nombres de todos para elegir a uno). Un jugador lo hace como si hubiera caído en esa casilla; con Todos:
    - 🐸 Todos van a la casilla ❓ y desde ahí brinca cada uno.
    - ⛓️ El que cayó se trae a todos y **a todos les da un batazo**.
    - 💣 Le dispara a todos.
    - 🥄 Lanza a todos a casillas al azar.
    - 🤖 Cada uno brinca solo a su mejor lugar.
    - 🧨 A cada quien le sale una bomba (los cables se cortan al azar).
    - 🧪 Todos salen por tuberías al azar.
    - 🎳 El que cayó **acomoda a todos en fila** en la dirección que elija (o al azar) y les tira la bola: sólo **5% la esquiva** y el aturdimiento es de **0 a 1 turno**.
    - En los efectos para todos que aturden (cañón, batazo, bomba…) sólo hay **50% de quedar aturdido y es 1 turno**, para que el que lo invocó no se quede jugando solo.
    - Un aturdido sólo se mueve con la ranita y la tubería; desde la salida no se puede brincar, tirar la bola, ni explotar una bomba (sale un aviso).
- **Rebote** (opcional): si te pasas de la meta, retrocedes lo que sobra; si no, necesitas el número exacto.
- **Turno extra** (opcional): un 6, o con varios dados, que todos salgan iguales.
- **Día de suerte** 🍀: al terminar tu movimiento en una casilla hay un **0.01%** de que salga *¡Enhorabuena, es tu día de suerte, tira un dado más!* y tiras otra vez (no si quedaste aturdido o congelado). Se ajusta con `LUCKY_CHANCE` en `public/js/config.js`.
- **Escaleras: inicio y destino**: la casilla donde empieza una escalera tiene una cinta verde *▲ SUBE A n* y la de llegada una naranja *★ LLEGA DE n*; al usar la escalera o pasar el mouse aparecen además los letreros 🪜 INICIO y 🏁 DESTINO.
- **Historial** 📜: botón 📜 (o `H`), en el menú ☰ y en la pantalla de victoria. Por jugador muestra cada movimiento de la partida (por turno), con quién tuvo más duelos, **a quién trajo de hijo** y **quién lo trajo de hijo** (cuentan los duelos ganados y los ataques que sí pegaron: cañón, batazo, misiles y bomba), y una tabla contra cada rival. Se arma en tu navegador: si te reconectas a media partida, empieza desde que volviste.
- **Avisos del juego** al centro de la pantalla; los **mensajes del chat** de los jugadores, a la derecha (se apilan y duran unos segundos).
- **Ruletas**: duelo, casilla misteriosa, cañón, cohete, ¡Ven aquí! y los brincos de la ranita giran como rueda de verdad (frenan poco a poco y el puntero pega en las clavijas); la dirección de la ranita la marca una aguja que gira.
- **Duelos** (opcional): si caes en la casilla de otro jugador, ambos tiran; gana el total más alto (empate = tiran otra vez). Antes se anuncia lo que está en juego:
  - 🏠 **Regreso a casa**: el ganador se queda y el perdedor vuelve a la salida.
  - ↕️ **Avance y retroceso**: el ganador avanza el total de sus dados y el perdedor retrocede el de los suyos.
- **Al retroceder caminando** (el que pierde el duelo de avance y retroceso, ¡para atrás!…) **sólo te mueves**: la casilla donde quedas no hace nada.
  - ❄️ **Congelado**: el ganador avanza la diferencia y el perdedor queda congelado **de 2 a 6 turnos**.
  - 🏏 **Batazo**: el ganador le da un batazo al perdedor (sale volando de 10 a 20 casillas para atrás y queda aturdido de 1 a 3 turnos; 10% lo resiste).
  - 🎰 **Ruleta** (por defecto): elige una de las cuatro al azar en cada duelo.
- **Sin duelo… pero con batazo** 🏏: si caes en la casilla de alguien aturdido o congelado no hay duelo, pero hay **70%** de que *«decidas pasarte de Brga»* y le des un batazo (sólo si tú no estás aturdido).

## Estructura

```
package.json          npm start → server/index.js
server/
  index.js            HTTP (archivos de public/) + WebSocket en /ws
  ws.js               servidor WebSocket mínimo, sin dependencias
  lobby.js            conteo en línea, lobby, salas y partidas (el servidor corre el motor)
  profiles.js         cuentas (nombre + contraseña con hash, sesiones por cookie), puntos y top de jugadores
  store.js            persistencia: MongoDB (MONGO_URL) o archivos JSON (DATA_DIR)
  stats.js            estadísticas del jugador a partir de sus partidas guardadas
public/
  index.html          pantallas: inicio, partida local, lobby, sala, juego, duelo, victoria
  css/styles.css      estilos responsivos
  js/config.js        tamaños, colores, generación aleatoria del tablero, modos de duelo
  js/engine.js        motor de reglas puro (se usa en el navegador y en el servidor)
  js/presenter.js     anima en 3D los eventos del motor
  js/local.js         partida en este dispositivo
  js/online.js        cliente en línea: lobby, sala y partida sincronizada
  js/ui.js            ranking, avisos, ruletas, panel de duelo, historial, pantalla de victoria
  js/history.js       historial de movimientos y duelos de la partida (quién trajo de hijo a quién)
  js/main.js          escena, cámara, pantallas y controles
  js/board.js, dice.js, pawn.js, confetti.js, audio.js, utils.js
build-standalone.mjs  genera jugar.html (versión local de un solo archivo)
```

Para ajustar cuántas serpientes, escaleras o tuberías salen, edita `generateLayout()` en `public/js/config.js`.
