// @ts-check
import { migrate } from './migrate.js';
import { pool } from './pool.js';

try {
  const applied = await migrate();
  console.log(applied.length ? `적용됨: ${applied.join(', ')}` : '적용할 마이그레이션이 없습니다.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
