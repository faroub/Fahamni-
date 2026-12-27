import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string) {
  if (cond) { passed++; console.log('PASS: ' + msg); }
  else { failed++; console.log('FAIL: ' + msg); }
}

const srcDir = path.resolve(process.cwd(), 'src');
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

let bad = 0;
for (const f of walk(srcDir)) {
  const content = fs.readFileSync(f, 'utf8');
  if (/from ['"][.]{0,2}\/(functions|server)\//.test(content) || /require\(['"][.]{0,2}\/(functions|server)\//.test(content)) {
    bad++;
    console.log('BAD: ' + f);
  }
}
assert(bad === 0, 'no src/ file imports from functions/ or server/');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
