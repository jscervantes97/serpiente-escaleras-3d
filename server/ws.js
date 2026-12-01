// Servidor WebSocket mínimo (RFC 6455) sin dependencias externas.
// Soporta mensajes de texto, fragmentación, ping/pong y cierre.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 64 * 1024;

export function attachWebSocket(server, pathName, onConnection) {
  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { /* url inválida */ }
    const key = req.headers['sec-websocket-key'];
    if (pathname !== pathName || (req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '', '',
    ].join('\r\n'));
    socket.setNoDelay(true);
    onConnection(new WSConnection(socket, head), req);
  });
}

export class WSConnection extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.frag = null;
    this.open = true;
    this.alive = true;
    socket.on('data', d => this.onData(d));
    socket.on('close', () => this.closed());
    socket.on('end', () => this.closed());
    socket.on('error', () => this.closed());
    if (head && head.length) this.onData(head);
    // latido: los proxies (Railway) cortan conexiones inactivas
    this.ping = setInterval(() => {
      if (!this.alive) return this.terminate();
      this.alive = false;
      this.sendFrame(0x9, Buffer.alloc(0));
    }, 25000);
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.open) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) return this.terminate();
        len = Number(big);
        off = 10;
      }
      if (len > MAX_PAYLOAD) return this.terminate();
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < off + maskLen + len) return;
      let payload = this.buf.subarray(off + maskLen, off + maskLen + len);
      if (masked) {
        const mask = this.buf.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this.buf = this.buf.subarray(off + maskLen + len);
      this.handleFrame(fin, op, payload);
    }
  }

  handleFrame(fin, op, payload) {
    this.alive = true;
    if (op === 0x8) return this.close();
    if (op === 0x9) return this.sendFrame(0xA, payload);
    if (op === 0xA) return;
    if (op === 0x1 || op === 0x2) this.frag = { op, parts: [payload], size: payload.length };
    else if (op === 0x0 && this.frag) {
      this.frag.parts.push(payload);
      this.frag.size += payload.length;
      if (this.frag.size > MAX_PAYLOAD) return this.terminate();
    } else return;
    if (!fin) return;
    const data = Buffer.concat(this.frag.parts);
    const type = this.frag.op;
    this.frag = null;
    if (type === 0x1) this.emit('message', data.toString('utf8'));
  }

  sendFrame(op, payload) {
    if (!this.open || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | op, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | op; header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | op; header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.socket.write(Buffer.concat([header, payload]));
  }

  send(text) { this.sendFrame(0x1, Buffer.from(text, 'utf8')); }

  close() {
    if (!this.open) return;
    try { this.sendFrame(0x8, Buffer.alloc(0)); } catch { /* ya cerrado */ }
    this.socket.end();
    this.closed();
  }

  terminate() {
    this.socket.destroy();
    this.closed();
  }

  closed() {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.ping);
    this.emit('close');
  }
}
