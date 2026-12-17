// Discovery-only POSIX group anchor. Never accept a PID or group number from
// the parent. The guardian remains a member until its final group signal.
import { spawn } from 'node:child_process';
let started = false;
let stopping = false;
let deadline;
const send = (message) => {
  if (process.connected) process.send(message, () => {});
};
process.on('SIGTERM', () => {});
function cleanup() {
  if (stopping) return;
  stopping = true;
  clearTimeout(deadline);
  try {
    process.kill(0, 'SIGTERM');
    setTimeout(() => process.kill(0, 'SIGKILL'), 300);
  } catch (error) {
    send({ type: 'control_error', code: error.code });
    process.exit(1);
  }
}
process.on('disconnect', cleanup);
process.on('message', (message) => {
  if (message?.type === 'cleanup') return cleanup();
  if (message?.type !== 'start' || started || stopping) return;
  started = true;
  clearTimeout(deadline);
  try {
    const child = spawn(message.command, message.args, { stdio: [0, 1, 2] });
    child.once('spawn', () => send({ type: 'root_spawn' }));
    child.once('error', (error) => send({ type: 'root_error', code: error.code, message: error.message }));
    child.once('exit', (code, signal) => send({ type: 'root_exit', code, signal }));
  } catch (error) {
    send({ type: 'root_error', code: error.code, message: error.message });
  }
});
// No provider is launched before the parent has established the channel.
deadline = setTimeout(cleanup, 5000);
send({ type: 'ready' });
