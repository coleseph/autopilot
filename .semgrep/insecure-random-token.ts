function makeSessionToken() {
  // ruleid: autopilot.insecure-random-token
  return Math.random().toString(36);
}
// ruleid: autopilot.insecure-random-token
const resetCode = Math.floor(Math.random() * 1e6);
function shuffle(xs: number[]) {
  // ok: autopilot.insecure-random-token
  return xs.sort(() => Math.random() - 0.5);
}
// ok: autopilot.insecure-random-token
const jitter = Math.random() * 100;
