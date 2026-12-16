import { createClient } from '@libsql/client';
import fs from 'node:fs';
const token = fs.readFileSync('/home/sandbox/.vault/turso-read-only-token-oncehere-db-1b2d31/password','utf8').trim();
const client = createClient({ url: 'libsql://oncehere-production-gbaruah.aws-ap-south-1.turso.io', authToken: token });
const tables = await client.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
const names = tables.rows.map(r=>r.name).filter(n=>!n.startsWith('sqlite_'));
console.log('tables:', names.join(', '));
for (const t of names) {
  const c = await client.execute(`SELECT count(*) AS n FROM "${t}"`);
  console.log(t, Number(c.rows[0].n));
}
