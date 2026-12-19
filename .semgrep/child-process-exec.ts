// ruleid: autopilot.child-process-exec
cp.exec('ls');
// ruleid: autopilot.child-process-exec
execSync('ls');
// ruleid: autopilot.child-process-exec
spawn('ls', [], { shell: true });
// ok: autopilot.child-process-exec
execFile('ls', ['-l']);
// ok: autopilot.child-process-exec
spawn('ls', [], {});
// ok: autopilot.child-process-exec
const m = /boundary=(.+)/i.exec(contentType);
