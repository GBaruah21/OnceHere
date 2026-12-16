import { createClient } from '@libsql/client';
import fs from 'node:fs';
const token = fs.readFileSync('/home/sandbox/.vault/turso-read-only-token-oncehere-db-1b2d31/password','utf8').trim();
const client = createClient({ url: 'libsql://oncehere-production-gbaruah.aws-ap-south-1.turso.io', authToken: token });
const cols = await client.execute("PRAGMA table_info(oncehere_state)");
console.log(cols.rows.map(r=>`${r.name}:${r.type}`).join(', '));
const rows = await client.execute("SELECT * FROM oncehere_state LIMIT 20");
for (const r of rows.rows) {
  const keys = Object.keys(r);
  const summary = keys.map(k => `${k}=${typeof r[k]==='string' ? String(r[k]).length+'ch' : r[k]}`).join(' ');
  console.log(summary.slice(0, 200));
}
