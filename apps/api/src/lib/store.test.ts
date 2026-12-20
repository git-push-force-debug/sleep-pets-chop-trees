import { expect, it } from 'vitest';
import { allRows } from './store.ts';

it('loads every row, not only the first 1,000', async () => {
  const table = Array.from({ length: 2500 }, (_, i) => i);
  expect(await allRows(async (first, last) => table.slice(first, last + 1))).toEqual(table);
  expect(await allRows(async () => [])).toEqual([]);
});
