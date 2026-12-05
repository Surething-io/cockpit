// The foreground Serve rule belongs to this CLI session. The pipe closes even
// if Cockpit is killed, so the rule cannot outlive its loopback backend.
import { spawn } from 'node:child_process';

const [executable, ...args] = process.argv.slice(2);
const child = spawn(executable, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
const stop = () => {
  child.kill();
  setTimeout(() => child.kill('SIGKILL'), 1500).unref();
};
process.stdin.once('end', stop);
process.stdin.once('error', stop);
process.stdin.resume();
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.once('error', (error) => {
  console.error(error.message);
  process.stdin.pause();
  process.exitCode = 1;
});
child.once('exit', (code) => {
  process.stdin.pause();
  process.exitCode = code ?? 1;
});
