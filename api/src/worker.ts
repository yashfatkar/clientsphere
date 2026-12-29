import { startWorker } from './automation.js';
import { pool } from './db.js';

console.log(JSON.stringify({ level: 'info', msg: 'Automation worker started' }));
const stop = startWorker();
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, async () => { await stop(); await pool.end(); process.exit(0); });
