import { createClient } from '@libsql/client';
import fs from 'node:fs';
const token = fs.readFileSync('/home/sandbox/.vault/turso-read-only-token-oncehere-db-1b2d31/password','utf8').trim();
const client = createClient({ url: 'libsql://oncehere-production-gbaruah.aws-ap-south-1.turso.io', authToken: token });
const tables = await client.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
console.log('tables:', tables.rows.map(r=>r.name).join(', '));
const counts = {};
for (const t of tables.rows.map(r=>r.name)) {
  if (t.startsWith('sqlite_')) continue;
  const c = await client.execute(`SELECT count(*) AS n FROM "${t}"`);
  counts[t] = Number(c.rows[0].n);
}
console.log(JSON.stringify(counts));
const arch = await client.execute('SELECT id, title, updatedAt FROM archives ORDER BY updatedAt DESC LIMIT 8');
console.log(arch.rows.map(r=>`${r.id} | ${String(r.title).slice(0,40)} | ${r.updatedAt}`).join('\n'));
