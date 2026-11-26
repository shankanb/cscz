import type { ClientMsg, ServerMsg } from '../shared/protocol';

export class Net {
  id = 0;
  rtt = 0; // smoothed round-trip time, ms
  onMessage: (m: ServerMsg) => void = () => {};
  onClose: () => void = () => {};
  private ws: WebSocket | null = null;
  private pingTimer = 0;

  /** Same-origin websocket: works behind the Vite dev proxy and when served by the game server. */
  static defaultUrl(): string {
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  }

  connect(url: string, name: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        this.send({ t: 'join', name });
        this.pingTimer = window.setInterval(() => this.send({ t: 'ping', ts: performance.now(), rtt: this.rtt }), 1000);
        this.send({ t: 'ping', ts: performance.now(), rtt: 0 });
        resolve();
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m: ServerMsg;
        try { m = JSON.parse(e.data) as ServerMsg; } catch { return; }
        if (m.t === 'welcome') this.id = m.id;
        else if (m.t === 'pong') {
          const sample = performance.now() - m.ts;
          this.rtt = this.rtt === 0 ? sample : this.rtt * 0.8 + sample * 0.2;
          return;
        }
        this.onMessage(m);
      };
      ws.onerror = () => { if (!opened) reject(new Error('Could not reach the game server.')); };
      ws.onclose = () => {
        window.clearInterval(this.pingTimer);
        if (!opened) reject(new Error('Could not reach the game server.'));
        else this.onClose();
      };
    });
  }

  send(msg: ClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close(): void {
    window.clearInterval(this.pingTimer);
    this.ws?.close();
  }
}
