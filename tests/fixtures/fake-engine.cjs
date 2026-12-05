// Stand-in for OrbEngine.exe that speaks the same line-delimited JSON-RPC protocol.
// Modes (argv[2]): "normal" (default) or "exit-immediately".
const readline = require('node:readline');

if (process.argv[2] === 'exit-immediately') process.exit(7);

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  const reply = (body) => process.stdout.write(JSON.stringify({ id: req.id, ...body }) + '\n');
  switch (req.cmd) {
    case 'health':
      reply({ ok: true, result: { version: 'fake', pid: process.pid, hostname: 'fake', os: 'fake', is64Bit: true, uptimeMs: 1 } });
      break;
    case 'ping':
      reply({ ok: true, result: { target: req.params.target, alive: true, rttMs: 1.5, status: 'Success' } });
      break;
    case 'crash':
      process.stderr.write('Unhandled exception: simulated crash\n');
      process.exit(3);
      break;
    case 'hang':
      break;
    default:
      reply({ ok: false, error: `Unknown command: ${req.cmd}` });
  }
});
