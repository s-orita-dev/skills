import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const tool = fileURLToPath(new URL('./accept.mjs', import.meta.url));
const HEAD = '日付\t版\tコード\t業務\t決定\t高\t要確認\t重い間違い\t重い漏れ';
const trial = (over = {}) => Object.values({ day: '2026-12-24', skill: 'aaa', code: 'x', area: '運賃', all: 50, heavy: 10, unsure: 2, wrong: 0, missed: 0, ...over }).join('\t');
function accept(t, ...rows) {
  const d = mkdtempSync(join(tmpdir(), 'accept-')); t.after(() => rmSync(d, { recursive: true, force: true }));
  const p = join(d, '記録.tsv'); writeFileSync(p, [HEAD, ...rows, ''].join('\n'));
  const r = spawnSync(process.execPath, [tool, p], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr };
}
test('同じ版で、違う業務を続けて2回通れば合格', t => {
  const r = accept(t, trial(), trial({ area: '請求' })); assert.equal(r.code, 0, r.out); assert.match(r.out, /^合格/m);
});
test('前に落ちていても、最後の2回が通れば合格', t => {
  assert.equal(accept(t, trial({ area: '在庫', wrong: 3 }), trial(), trial({ area: '請求' })).code, 0);
});
test('2回に足りなければ不合格', t => {
  for (const rows of [[], [trial()]]) { const r = accept(t, ...rows); assert.equal(r.code, 1); assert.match(r.out, /^不合格/m); }
});
test('最後の2回のどちらかに、重い間違いか重い漏れがあれば不合格', t => {
  for (const bad of [{ wrong: 1 }, { missed: 1 }]) {
    assert.equal(accept(t, trial(bad), trial({ area: '請求' })).code, 1);
    assert.equal(accept(t, trial(), trial({ area: '請求', ...bad })).code, 1);
  }
});
test('要確認が、重要な決定の2割を超えたら不合格', t => {
  assert.equal(accept(t, trial(), trial({ area: '請求', unsure: 3 })).code, 1);
});
test('同じ業務か、違う版なら不合格', t => {
  assert.equal(accept(t, trial(), trial()).code, 1);
  assert.equal(accept(t, trial(), trial({ area: '請求', skill: 'bbb' })).code, 1);
});
test('数や版が書かれていなければ、0件とみなさず不合格', t => {
  for (const blank of [{ wrong: '' }, { missed: '?' }, { unsure: '' }, { heavy: 0, unsure: 0 }, { skill: '' }]) assert.equal(accept(t, trial(blank), trial({ area: '請求', ...blank })).code, 1, JSON.stringify(blank));
});
