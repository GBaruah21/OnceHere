import { createClient } from '@libsql/client';
import fs from 'node:fs';
const token = fs.readFileSync('/home/sandbox/.vault/turso-read-only-token-oncehere-db-1b2d31/password','utf8').trim();
const client = createClient({ url: 'libsql://oncehere-production-gbaruah.aws-ap-south-1.turso.io', authToken: token });
const rows = await client.execute("SELECT id, data, updated_at FROM oncehere_state");
const out = rows.rows.map(r => ({ id: r.id, updated_at: r.updated_at, data: JSON.parse(r.data) }));
fs.writeFileSync('/tmp/harness/state.json', JSON.stringify(out, null, 1));
console.log('rows', out.length, 'ids sample', out.slice(0,6).map(r=>r.id).join(', '));
