/** Children that misbehave, chosen by what comes in. */
const chunks: Buffer[] = [];
process.stdin.on('data', (d: Buffer) => chunks.push(d));
process.stdin.on('end', () => {
  const how = Buffer.concat(chunks).toString();
  if (how === 'spin') for (;;) Math.random();
  if (how === 'flood') {
    const write = () => process.stdout.write('x'.repeat(1024 * 1024), write);
    write();
  }
  if (how === 'heap') {
    const kept: number[][] = [];
    for (;;) kept.push(new Array<number>(100_000).fill(Math.random()));
  }
  if (how === 'other') process.stdout.write('{"from":null,"subject":"s","role":"admin"}');
});
