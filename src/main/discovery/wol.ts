import dgram from 'node:dgram';

export async function sendWakeOnLan(mac: string, broadcastAddress = '255.255.255.255', port = 9): Promise<{ ok: boolean; error?: string }> {
  const clean = mac.replace(/[^a-fA-F0-9]/g, '');
  if (clean.length !== 12) {
    return { ok: false, error: 'Invalid MAC address format' };
  }

  const macBytes = Buffer.from(clean, 'hex');
  const magic = Buffer.alloc(102);
  magic.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(magic, 6 + i * 6);
  }

  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.on('error', (err) => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve({ ok: false, error: err.message });
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        socket.send(magic, 0, magic.length, port, broadcastAddress, (err) => {
          // Send a second packet to 255.255.255.255 as fallback
          if (!err && broadcastAddress !== '255.255.255.255') {
            socket.send(magic, 0, magic.length, port, '255.255.255.255', () => {
              socket.close();
              resolve({ ok: true });
            });
          } else {
            socket.close();
            resolve(err ? { ok: false, error: err.message } : { ok: true });
          }
        });
      } catch (e) {
        socket.close();
        resolve({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    });
  });
}
