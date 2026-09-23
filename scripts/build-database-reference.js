import { writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from './lib/migrations.js';

// Documentation generation is offline and never reads DATABASE_URL.
const db = new PGlite();
const cell = (value) => String(value ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ');
try {
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  const tables = (await db.query(`SELECT tablename FROM pg_tables WHERE schemaname='learning' ORDER BY tablename`)).rows;
  const lines = ['# Từ điển dữ liệu vật lý', '',
    'Sinh từ PostgreSQL catalog sau khi chạy toàn bộ migration trong PGlite; không đọc database thật.', '',
    'Xem [thiết kế và quy tắc nghiệp vụ](database-design.md). `NO` ở cột NULL nghĩa là bắt buộc.', '',
    `Có **${tables.length - 1} bảng nghiệp vụ** và bảng lịch sử migration. Kiểu thời gian có timezone lưu thời điểm tuyệt đối; chuyển múi giờ khi hiển thị.`, ''];
  for (const { tablename } of tables) {
    lines.push(`## ${tablename}`, '', '| Cột | Kiểu PostgreSQL | NULL | Mặc định |', '|---|---|---|---|');
    const columns = (await db.query(`SELECT column_name, data_type, character_maximum_length, numeric_precision,
      numeric_scale, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema='learning' AND table_name=$1 ORDER BY ordinal_position`, [tablename])).rows;
    for (const c of columns) {
      const type = c.character_maximum_length ? `${c.data_type}(${c.character_maximum_length})`
        : c.data_type === 'numeric' ? `numeric(${c.numeric_precision},${c.numeric_scale})` : c.data_type;
      lines.push(`| ${c.column_name} | ${type} | ${c.is_nullable} | ${cell(c.column_default)} |`);
    }
    const constraints = (await db.query(`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid=$1::regclass ORDER BY conname`, [`learning.${tablename}`])).rows;
    lines.push('', 'Ràng buộc:', '');
    for (const c of constraints) lines.push('- `' + c.conname + '`: `' + c.definition + '`');
    const indexes = (await db.query('SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2 ORDER BY indexname', ['learning', tablename])).rows;
    lines.push('', 'Chỉ mục:', '');
    for (const index of indexes) lines.push('- `' + index.indexdef + '`');
    lines.push('');
  }
  await writeFile(new URL('../docs/database-dictionary.md', import.meta.url), lines.join('\n') + '\n');
  console.log(`Generated dictionary: ${tables.length - 1} application tables, 1 migration history table.`);
} finally {
  await db.close();
}
