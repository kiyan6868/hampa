import { randomUUID } from "node:crypto";
import { after } from "node:test";
import pg from "pg";

const schemas: string[] = [];

export async function testPool() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is required");
  const catalog = new pg.Client({ connectionString: url });
  const schema = `hampa_case_${randomUUID().replaceAll("-", "")}`;
  await catalog.connect();
  try {
    await catalog.query(`CREATE SCHEMA "${schema}"`);
    schemas.push(schema);
    return new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 5 });
  } finally {
    await catalog.end();
  }
}

after(async () => {
  if (!schemas.length) return;
  const catalog = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await catalog.connect();
  try {
    for (const schema of schemas) {
      if (/^hampa_case_[a-f0-9]{32}$/.test(schema)) await catalog.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  } finally {
    await catalog.end();
  }
});
