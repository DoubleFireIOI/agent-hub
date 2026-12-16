// Detached CLI background worker: reads a job JSON, runs delegate() synchronously,
// and writes the manifest/result via core. Invoked only by `agent-bridge delegate --background`.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './util.mjs';
import { delegate, makeLogger } from './core.mjs';

const jobFile = process.argv[2];
if (!jobFile) process.exit(1);
let options;
try {
  options = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
} catch (err) {
  process.stderr.write(`worker: cannot read job: ${err.message}\n`);
  process.exit(1);
}
try {
  const config = loadConfig();
  const log = makeLogger(config, { echo: false });
  options.background = false;
  const res = await delegate(options, { config, log });
  try {
    fs.writeFileSync(path.join(config._paths.tmp, `job-${options.runId || 'unknown'}.result.json`), JSON.stringify(res, null, 2), 'utf8');
  } catch {}
  process.exit(res.status === 'paused' ? 2 : (res.status === 'completed' ? 0 : 3));
} catch (err) {
  try {
    const config = loadConfig();
    const log = makeLogger(config, { echo: false });
    log(`worker fatal: ${err.stack || err.message}`);
    fs.writeFileSync(path.join(config._paths.tmp, `job-${options.runId || 'unknown'}.error.txt`), String(err.stack || err), 'utf8');
  } catch {}
  process.exit(3);
}
