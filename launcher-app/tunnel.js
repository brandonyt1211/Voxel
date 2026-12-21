// VOXEL Launcher · túnel para jugar con amigos (lado PC)
// La conexión entre PCs (WebRTC, directa o por relevo) vive en la interfaz. Aquí solo:
//  · anfitrión: conectar cada jugador que llega al puerto de tu mundo LAN o de tu servidor
//  · invitado: abrir un puerto local y anunciarlo como «Mundo LAN» para que aparezca en Multijugador
//  · detectar el puerto cuando abres tu mundo en LAN (Minecraft lo anuncia por la red local)
'use strict';
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');

const LAN_GROUP = '224.0.2.60', LAN_PORT = 4445;
const CHUNK = 16 * 1024;
const ID_RE = /^[a-z0-9]{1,40}$/i;

function localAddrs() {
  const out = new Set(['127.0.0.1', '::1']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) out.add(a.address);
  return out;
}
const clean = (a) => String(a || '').replace(/^::ffff:/, '');
// MOTD como lo escribe Minecraft; se quitan corchetes para no romper el formato
const lanPacket = (motd, port) => Buffer.from(`[MOTD]${String(motd).replace(/[\[\]]/g, '').slice(0, 80)}[/MOTD][AD]${port}[/AD]`, 'utf8');
function parseLan(buf) {
  const s = buf.toString('utf8'), m = /\[MOTD\](.*?)\[\/MOTD\]/.exec(s), a = /\[AD\](\d{1,5})\[\/AD\]/.exec(s);
  if (!a) return null;
  const port = Number(a[1]); if (!(port > 0 && port < 65536)) return null;
  return { motd: m ? m[1] : '', port };
}

class Tunnel extends EventEmitter {
  constructor() {
    super();
    this.conns = new Map();      // connId -> socket
    this.listens = new Map();    // key -> { server, port, timer }
    this.lan = null;
    this.ourPorts = new Set();
    this.n = 0;
  }
  // ---------- anfitrión ----------
  connect(connId, port) {
    if (!ID_RE.test(connId) || !(port > 0 && port < 65536)) throw new Error('Conexión no válida.');
    if (this.conns.has(connId)) return;
    const s = net.connect({ host: '127.0.0.1', port });
    this._wire(connId, s);
    s.on('connect', () => this.emit('open', connId));
  }
  // ---------- invitado ----------
  listen(key, motd) {
    if (!ID_RE.test(key)) throw new Error('Sala no válida.');
    if (this.listens.has(key)) return Promise.resolve(this.listens.get(key).port);
    return new Promise((resolve, reject) => {
      const server = net.createServer((s) => {
        // solo esta PC puede usar el puerto (nadie más de tu red)
        if (!localAddrs().has(clean(s.remoteAddress))) { s.destroy(); return; }
        const connId = 'g' + (++this.n) + key.slice(0, 6);
        s.pause();
        this._wire(connId, s);
        this.emit('incoming', key, connId);
      });
      server.on('error', reject);
      server.listen(0, '0.0.0.0', () => {
        const port = server.address().port;
        this.ourPorts.add(port);
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        const send = () => { try { sock.send(lanPacket(motd, port), LAN_PORT, LAN_GROUP); } catch (_) {} };
        sock.on('error', () => {});
        sock.bind(() => { try { sock.setMulticastTTL(1); sock.setMulticastLoopback(true); } catch (_) {} send(); });
        const timer = setInterval(send, 1500);
        this.listens.set(key, { server, port, timer, sock });
        resolve(port);
      });
    });
  }
  unlisten(key) {
    const l = this.listens.get(key); if (!l) return;
    clearInterval(l.timer); try { l.sock.close(); } catch (_) {}
    l.server.close(); this.ourPorts.delete(l.port); this.listens.delete(key);
    for (const [id, s] of this.conns) if (id.endsWith(key.slice(0, 6)) && id.startsWith('g')) s.destroy();
  }
  // ---------- datos ----------
  _wire(connId, s) {
    s.setNoDelay(true);
    this.conns.set(connId, s);
    s.on('data', (d) => { for (let i = 0; i < d.length; i += CHUNK) this.emit('data', connId, d.subarray(i, i + CHUNK)); });
    s.on('close', () => { this.conns.delete(connId); this.emit('close', connId); });
    s.on('error', () => {});
  }
  write(connId, data) { const s = this.conns.get(connId); if (s && !s.destroyed) s.write(Buffer.from(data)); }
  pause(connId) { const s = this.conns.get(connId); if (s) s.pause(); }
  resume(connId) { const s = this.conns.get(connId); if (s) s.resume(); }
  close(connId) { const s = this.conns.get(connId); if (s) s.end(); }
  // ---------- detectar tu mundo LAN ----------
  watchLan() {
    if (this.lan) return true;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => { try { sock.close(); } catch (_) {} this.lan = null; });
    sock.on('message', (buf, rinfo) => {
      const w = parseLan(buf); if (!w || this.ourPorts.has(w.port)) return;
      if (!localAddrs().has(clean(rinfo.address))) return; // solo mundos abiertos en esta PC
      this.emit('lan', w);
    });
    sock.bind(LAN_PORT, () => { try { sock.addMembership(LAN_GROUP); } catch (_) {} });
    this.lan = sock;
    return true;
  }
  stopAll() {
    for (const k of [...this.listens.keys()]) this.unlisten(k);
    for (const s of this.conns.values()) s.destroy();
    if (this.lan) { try { this.lan.close(); } catch (_) {} this.lan = null; }
  }
}

module.exports = { Tunnel, parseLan, lanPacket };
