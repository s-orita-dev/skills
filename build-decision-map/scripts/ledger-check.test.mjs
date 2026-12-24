import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const tool = fileURLToPath(new URL('./ledger-check.mjs', import.meta.url));
const run = (...a) => { const r = spawnSync(process.execPath, [tool, ...a], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
function project(t) {
  const d = mkdtempSync(join(tmpdir(), 'ledger-')); t.after(() => rmSync(d, { recursive: true, force: true }));
  mkdirSync(join(d, 'src/a'), { recursive: true }); mkdirSync(join(d, 'src/b')); mkdirSync(join(d, 'node_modules/x'), { recursive: true });
  writeFileSync(join(d, 'src/a/fare.js'), 'const x = 1;\nif (w > 60) {\n}\n\n\n\nif (h >= 22) {\n}\n');
  writeFileSync(join(d, 'src/b/fare.js'), 'a\nb\n'); writeFileSync(join(d, 'src/b/bill.js'), 'a\n'); writeFileSync(join(d, 'node_modules/x/i.js'), 'a\n');
  return d;
}
test('外部の部品を除いて数え、読んだ分だけを割合に入れる', t => {
  const d = project(t);
  assert.match(run('survey', d).out, /3ファイル、11行/);
  assert.equal(run('mark', d, '運賃', 'src/a/fare.js').code, 0);
  const r = run('check', d); assert.match(r.out, /読んだ: 1ファイル、8行（対象の72%）/); assert.match(r.out, /まだ: 2ファイル/);
});
test('読んでいないファイルや、ない行を出どころにすると失敗する', t => {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js');
  const at = s => { writeFileSync(join(d, '要件台帳.md'), `| D1 | | 運賃 | x | 仮 | | ${s} |\n`); return run('check', d); };
  assert.equal(at('src/a/fare.js:2').code, 0);
  for (const [s, m] of [['src/a/fare.js:99', /行がない/], ['nai.js:1', /がない/], ['fare.js:1', /複数ある/], ['bill.js:1', /「読んだ」になっていない/]]) { const r = at(s); assert.equal(r.code, 1); assert.match(r.out, m); }
});
test('読んだ後の変更と、決定に入っていない条件を知らせる', t => {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js');
  writeFileSync(join(d, '要件台帳.md'), '| D1 | | 運賃 | x | 仮 | | src/a/fare.js:2 |\n');
  const g = run('gaps', d).out; assert.match(g, /fare\.js:7/); assert.doesNotMatch(g, /fare\.js:2\t/);
  writeFileSync(join(d, 'src/a/fare.js'), 'x\ny\n'); const r = run('check', d); assert.equal(r.code, 1); assert.match(r.out, /読んだ後に変わった: src\/a\/fare\.js/);
});
test('フォルダごとの「読んだ」は受け付けず、「対象外」は受け付ける', t => {
  const d = project(t);
  assert.equal(run('mark', d, '運賃', 'src/b/').code, 1);
  assert.equal(run('skip', d, 'テスト', 'src/b/').code, 0); assert.match(run('check', d).out, /対象外: 2ファイル/);
});
test('呼ばれているのに見つからないファイルを知らせる', t => {
  const d = project(t);
  writeFileSync(join(d, 'src/a/main.ts'), "import x from './fare.js';\nconst b = require('../b/bill');\nconst c = require('./nai');\nimport './style.css';\n// require('./old')\n");
  const r = run('check', d).out; assert.match(r, /見つからない: 1ファイル/); assert.match(r, /src\/a\/nai（src\/a\/main\.ts から）/);
});
test('Java の見つからないクラスと、数えていない種類を知らせる', t => {
  const d = project(t);
  writeFileSync(join(d, 'src/a/A.java'), 'package jp.x.a;\nimport jp.x.a.B;\nimport jp.x.a.Nai;\nimport java.util.List;\n');
  writeFileSync(join(d, 'src/a/B.java'), 'package jp.x.a;\n'); writeFileSync(join(d, 'src/a/rule.xyz'), 'x');
  assert.match(run('check', d).out, /見つからない: 1ファイル[^]*jp\.x\.a\.Nai/); assert.match(run('survey', d).out, /数えていない種類[^\n]*\.xyz 1/);
});
test('変わったファイルから、見直す決定と、その先の決定だけを出す', t => {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js', 'src/b/bill.js');
  writeFileSync(join(d, '要件台帳.md'), '| 番号 | 日付 | 業務 | 決定 | 状態 | 前提（決定の番号や条件） | 理由・出どころ |\n|---|---|---|---|---|---|---|\n| D1 | | 運賃 | a | 仮 | | src/a/fare.js:2 |\n| D2 | | 請求 | b | 仮 | D1 | src/b/bill.js:1 |\n| D3 | | 請求 | c | 仮 | | src/b/bill.js:1 |\n');
  writeFileSync(join(d, 'src/a/fare.js'), "const h = require('./holiday');\nif (w > 70) {\n}\n"); writeFileSync(join(d, 'src/a/holiday.js'), 'x\n');
  const r = run('update', d).out;
  assert.match(r, /変わった: src\/a\/fare\.js\t運賃\tD1/); assert.match(r, /変わった決定: D1\n/); assert.match(r, /前提にしている決定: D2\n/);
  assert.match(r, /まだ読んでいない: src\/a\/holiday\.js/); assert.doesNotMatch(r, /src\/b\/fare\.js\t/ && /D3/);
});
test('変更済みの決定の出どころは確かめない', t => {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js');
  writeFileSync(join(d, '要件台帳.md'), '| 番号 | 決定 | 状態 | 前提 | 理由 |\n|---|---|---|---|---|\n| D1 | a | 変更済み（D2へ） | | src/a/fare.js:99 |\n| D2 | b | 仮 | | src/a/fare.js:2 |\n');
  const r = run('check', d); assert.equal(r.code, 0); assert.match(r.out, /出どころ: 1か所/);
});
test('業務の中で読んだ割合と、一部だけ読んだ範囲を出す', t => {
  const d = project(t); run('plan', d, '運賃', 'src/a/fare.js', 'src/b/bill.js'); assert.match(run('check', d).out, /業務「運賃」: 2ファイル、9行のうち 0%/);
  run('part', d, '運賃', 'src/a/fare.js:1-2'); run('part', d, '運賃', 'src/a/fare.js:3-4'); run('mark', d, '運賃', 'src/b/bill.js');
  const r = run('check', d).out; assert.match(r, /のうち 55%（最後まで 1、一部 1、まだ 0）/); assert.match(r, /fare\.js\t1-4（全8行）/);
  const at = n => { writeFileSync(join(d, '要件台帳.md'), `| D1 | x | 仮 | src/a/fare.js:${n} |\n`); return run('check', d).code; };
  assert.equal(at(2), 0); assert.equal(at(7), 1); assert.equal(run('part', d, '運賃', 'src/a/fare.js:5-99').code, 1);
  run('plan', d, '運賃', 'src/b/bill.js'); assert.match(run('check', d).out, /最後まで 1/); // 予定を足しても、読んだ記録は消えない
  run('part', d, '運賃', 'src/a/fare.js:5-8'); assert.match(run('check', d).out, /最後まで 2/);
});
test('候補を絞り、見た印を付け、決定とコードを並べて出す', t => {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js');
  assert.match(run('gaps', d, 'w').out, /候補: 1か所/); assert.equal(run('seen', d, '表示', 'src/a/fare.js').code, 0); assert.match(run('gaps', d).out, /候補: 0か所/);
  writeFileSync(join(d, '要件台帳.md'), '| D1 | 60より重い | 仮 | src/a/fare.js:2 |\n'); assert.match(run('show', d, 'D1-D3').out, />2\tif \(w > 60\)/);
});
test('前提が輪になっている決定と、台帳にない前提を知らせる', t => {
  const d = project(t), write = (a, b) => writeFileSync(join(d, '要件台帳.md'), `| 番号 | 決定 | 状態 | 前提（決定の番号や条件） |\n|---|---|---|---|\n| D1 | 元の決まり | 仮 | ${a} |\n| D2 | 例外 | 仮 | D1 |\n| D3 | 例外の例外 | 仮 | ${b} |\n`);
  write('', 'D2'); assert.equal(run('check', d).code, 0); assert.match(run('check', d).out, /輪になっている: 0組/);
  write('D3', 'D2'); const r = run('check', d); assert.equal(r.code, 1); assert.match(r.out, /輪になっている: 1組/); assert.match(r.out, /D1、D2、D3\tD1→D3  D2→D1  D3→D2/);
  write('', 'D9'); assert.match(run('check', d).out, /台帳にない番号: D3 の前提の D9/);
  writeFileSync(join(d, '要件台帳.md'), '| 番号 | 決定 | 状態 | 前提 | 理由 |\n|---|---|---|---|---|\n| D1 | a \\| b | 仮 | | あわせて見る: D2、D8 |\n| D2 | c | 仮 | D1 | |\n');
  const s = run('check', d); assert.equal(s.code, 1); assert.match(s.out, /相手の D8/); assert.doesNotMatch(s.out, /相手の D2/);
});
test('「未確認」に書いた場所も、行があるかを確かめる', t => {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js');
  const w = n => writeFileSync(join(d, '要件台帳.md'), `## 決定\n| D1 | a | 仮 | src/a/fare.js:2 |\n\n## 未確認\n| 内容 | 誰に聞くか |\n|---|---|\n| src/b/bill.js:${n} は直し忘れか | 開発者 |\n`);
  w(1); let r = run('check', d); assert.equal(r.code, 0); assert.match(r.out, /出どころ: 1か所（ほかに「未確認」の中に1か所）/);
  w(99); r = run('check', d); assert.equal(r.code, 1); assert.match(r.out, /未確認（7行目）: src\/b\/bill\.js:99 の行がない/);
});
test('読む範囲を決めた大きなファイルは、その範囲を読めば読み終えたことにする', t => {
  const d = project(t); run('plan', d, '運賃', 'src/a/fare.js:1-3', 'src/b/bill.js');
  run('part', d, '運賃', 'src/a/fare.js:1-2'); let r = run('check', d).out;
  assert.match(r, /2ファイル、4行のうち 50%（最後まで 0、一部 1、まだ 1）/); assert.match(r, /読み終えていない: src\/a\/fare\.js:1-3、src\/b\/bill\.js/);
  run('part', d, '運賃', 'src/a/fare.js:3-3'); run('mark', d, '運賃', 'src/b/bill.js'); r = run('check', d).out;
  assert.match(r, /100%（最後まで 2、一部 0、まだ 0）/); assert.doesNotMatch(r, /plan で決めていない|読み終えていない/);
});
test('読む範囲を決めていなければ知らせ、同じファイルを2つの業務で数える', t => {
  const d = project(t); run('part', d, '運賃', 'src/a/fare.js:1-2'); assert.match(run('check', d).out, /plan で決めていない/);
  run('part', d, '請求', 'src/a/fare.js:3-4'); const r = run('check', d).out; assert.match(r, /業務「運賃」: 1ファイル/); assert.match(r, /業務「請求」: 1ファイル/); assert.match(r, /1-4（全8行）/);
});
test('間違った範囲があっても、正しい範囲は記録し、行数を知らせる', t => {
  const d = project(t), r = run('part', d, '運賃', 'src/a/fare.js:1-2', 'src/a/fare.js:5-99');
  assert.equal(r.code, 1); assert.match(r.out, /1か所を「一部」/); assert.match(r.out, /fare\.js:5-99（全8行）/); assert.match(run('check', d).out, /fare\.js\t1-2（全8行）/);
});
test('空の確かめは候補から外して数だけ出し、業務の設定の分かれ道は残す', t => {
  const d = project(t); writeFileSync(join(d, 'src/a/x.js'), 'if (order == null) {\n}\nif (isEmpty(items)) {\n}\nif (splitShipment) {\n}\nif (qty > 0) {\n}\n'); run('mark', d, '出荷', 'src/a/x.js');
  const r = run('gaps', d).out; assert.match(r, /候補: 2か所/); assert.match(r, /x\.js:5\t/); assert.match(r, /エラー処理など 2か所/); assert.match(run('gaps', d, '--all').out, /候補: 4か所/);
  run('seen', d, '数の確かめ', 'src/a/x.js:7-8'); const s = run('gaps', d).out; assert.match(s, /候補: 1か所/); assert.match(s, /x\.js:5\t/); // 範囲の外は残る
});
test('名前が出てくる所を、設定とコードに分けて並べる', t => {
  const d = project(t); writeFileSync(join(d, 'src/a/eca.xml'), '<action service="calcFare"/>\n'); writeFileSync(join(d, 'src/a/c.js'), 'run("calcFare")\n'); run('mark', d, '運賃', 'src/a/c.js');
  const r = run('find', d, 'calcFare').out; assert.match(r, /2か所、2ファイル/); assert.match(r, /設定 1か所\n {2}まだ　\tsrc\/a\/eca\.xml:1/); assert.match(r, /コード 1か所\n {2}読んだ\tsrc\/a\/c\.js:1/);
});
test('長くなる見比べは途中で区切り、続きの番号を出す', t => {
  const d = project(t); writeFileSync(join(d, 'src/a/long.js'), ('x'.repeat(150) + '\n').repeat(60)); run('mark', d, '運賃', 'src/a/long.js');
  writeFileSync(join(d, '要件台帳.md'), Array.from({ length: 9 }, (_, i) => `| D${i + 1} | a | 仮 | src/a/long.js:1-50 |\n`).join(''));
  const r = run('show', d, 'D1-D9').out, next = r.match(/(D\d) から続けてください/)[1]; assert.ok(r.length < 40000); assert.doesNotMatch(r, new RegExp(`=== 印 \\w+　\\| ${next} `));
  assert.match(run('show', d, `${next}-D9`).out, new RegExp(`=== 印 \\w+　\\| ${next} `));
});
test('文を抜いた台帳を作り、それだけでコードを見られる', t => {
  const d = project(t), out = join(d, '文なし.md'); run('mark', d, '運賃', 'src/a/fare.js');
  writeFileSync(join(d, '要件台帳.md'), '# 秘密\n## 用語\n| 割増 | x |\n## 決定\n| 番号 | 業務 | 決定 | 重要度 | 状態 | 前提 | 理由 |\n|---|---|---|---|---|---|---|\n| D1 | 運賃 | 60より重いと割増 | 高 | 仮 | | 割増の説明。a/fare.js:2 |\n');
  assert.equal(run('blind', d, out).code, 0); const r = run('show', d, 'D1', '--ledger', out).out;
  assert.match(r, /D1 \| 運賃/); assert.match(r, />2\tif \(w > 60\)/); assert.doesNotMatch(readFileSync(out, 'utf8'), /割増|秘密/);
  assert.equal(run('blind', d, join(d, '要件台帳.md')).code, 1); // 本物の台帳は上書きしない
});
// 番号ごとに [重要度, 状態, 文] を渡して台帳を書き、判定のファイルを作る
function book(t) {
  const d = project(t); run('mark', d, '運賃', 'src/a/fare.js');
  const write = (rows, scope = '途中') => writeFileSync(join(d, '要件台帳.md'), `## 読んだ範囲\n| 業務 | 状態 | 読んだ場所 | 残り |\n|---|---|---|---|\n| 運賃 | ${scope} | src/a | |\n\n## 決定\n| 番号 | 業務 | 決定 | 重要度 | 状態 | 前提 | 理由 |\n|---|---|---|---|---|---|---|\n` + rows.map(([w, state, text], i) => `| D${i + 1} | 運賃 | ${text} | ${w} | ${state} | | src/a/fare.js:2 |\n`).join(''));
  const row = (id, v, at = 'src/a/fare.js:7', note = '例外を探した') => [id, run('show', d, id).out.match(/印 (\w+)/)[1], v, at, note].join('\t');
  const save = (n, ...rows) => { const p = join(d, `要件台帳_確かめ_${n}.tsv`); writeFileSync(p, ['番号\t印\t判定\t開いた場所\t探したことと結果', ...rows, ''].join('\n')); return p; };
  return { d, write, row, save, review: (...p) => run('review', d, ...p) };
}
test('重要なものは2人、ほかは1人が確かめて、初めて関門を通る', t => {
  const { d, write, row, save, review } = book(t); write([['高', '仮', 'a'], ['高', '仮', 'b'], ['', '仮', 'c'], ['', '仮', 'd']]);
  const a = save('突き合わせ1', row('D1', '正しい'), row('D2', '正しい', 'src/a/fare.js:2'), row('D3', '正しい', 'src/a/fare.js:2')), b = save('逆引き1', row('D1', '間違い'));
  let r = review(a, b); assert.equal(r.code, 1);
  for (const m of [/2人が確かめていない: 1件 D2/, /だれも確かめていない: 1件 D4/, /証拠が足りない「正しい」: 1件 D2（突き合わせ1）/, /判定が割れた: 1件 D1/, /裁定がまだの指摘: 1件 D1/, /1人目が 0件、2人目が 1件を見つけ、重なりは 0件/, /関門: まだ/]) assert.match(r.out, m);
  const c = save('裁定', row('D1', '間違い')); assert.match(review(a, b, c).out, /まだ直していない: 1件 D1/); assert.match(review(a, b, c).out, /突き合わせ1 は、本当に直しが要る 1件のうち 0件/);
  assert.match(review(a, b, save('裁定', row('D1', '正しい'))).out, /まだ直していない: 0件/); // 指摘のほうが外れていた
  assert.match(review(save('変', 'D8\tx\t正しい', row('D1', 'たぶん'), row('D2', '間違い', 'nai.js:1'))).out, /D8 は台帳にない.*「たぶん」が読めない.*nai\.js:1 がない/);
});
test('文を直すと、重要なものは2人が見直すまで通らず、ほかは裁定があれば通る', t => {
  const { d, write, row, save, review } = book(t); write([['高', '仮', 'a'], ['', '仮', 'b']]);
  const ng = save('突き合わせ1', row('D1', '間違い'), row('D2', '不正確')), c = save('裁定', row('D1', '間違い'), row('D2', '不正確')); write([['高', '仮', 'a2'], ['', '仮', 'b2']]);
  assert.match(review(ng, c).out, /効かなくなった判定: 4件/); assert.match(review(ng, c).out, /2人が確かめていない: 1件 D1/); assert.match(review(ng, c).out, /だれも確かめていない: 0件/);
  const x = save('突き合わせ2', row('D1', '正しい')); assert.equal(review(ng, c, x).code, 1);
  const r = review(ng, c, x, save('逆引き2', row('D1', '正しい'))); assert.equal(r.code, 0); assert.match(r.out, /関門: 通過/);
});
test('言い切れないものは、「要確認」と書けば先へ進める。重要度の付け忘れは止める', t => {
  const { d, write, row, save, review } = book(t); write([['高', '仮', 'a'], ['', '仮', 'b']]);
  const a = save('突き合わせ1', row('D1', '言い切れない'), row('D2', '正しい')), c = save('裁定', row('D1', '言い切れない')); assert.equal(review(a, c).code, 1);
  write([['高', '仮（要確認）', 'a'], ['', '仮', 'b']]); assert.equal(review(a, c).code, 0); assert.match(review(a, c).out, /「要確認」として残したもの: 1件 D1/);
  const r = review(save('突き合わせ1', row('D2', '正しい', 'src/a/fare.js:7', '重要度は高。客への請求が変わる')), c); assert.equal(r.code, 1); assert.match(r.out, /高にすべきと言われたもの: 1件 D2/);
});
test('関門を通っていない業務を「済み」にすると失敗する', t => {
  const { d, write, row, save } = book(t); write([['高', '仮', 'a']]); assert.equal(run('check', d).code, 0);
  write([['高', '仮', 'a']], '済み'); const r = run('check', d); assert.equal(r.code, 1); assert.match(r.out, /関門3を通っていない決定: 1件 D1/);
  save('突き合わせ1', row('D1', '正しい')); save('逆引き1', row('D1', '正しい')); assert.equal(run('check', d).code, 0);
  write([['高', '仮', 'b']], '済み'); assert.equal(run('check', d).code, 1); // 文を直したら、「済み」のままにはできない
});
test('1つの操作で起きることが散らばっていれば、まとめを作らせ、つながりの抜けを知らせる', t => {
  const { d, write } = book(t), L = join(d, '要件台帳.md'), op = n => ['', '仮', `「更新」をすると${n}`]; write([op('単価が変わる'), op('割引が外れる'), op('送料が変わる')]);
  assert.match(run('check', d).out, /「更新」\tD1、D2、D3/);
  write([op('単価が変わる'), op('割引が外れる'), ['', '仮', '「更新」をすると、次のことが一度に起きる。単価と割引が変わる']]); writeFileSync(L, readFileSync(L, 'utf8').replace(/(\| D3 .*?)\s*\|\s*$/m, '$1。あわせて見る: D1 |') + '\n## 未確認\n| 内容 | 誰に聞くか | 答えで変わること |\n|---|---|---|\n| 戻るか | 開発 | D1 |\n');
  const r = run('check', d).out; assert.doesNotMatch(r, /「更新」\t/); assert.match(r, /D3 のまとめにつながっていない「更新」の決定: D2/); assert.match(r, /D3 は操作のまとめなので/);
  const blind = join(d, '文なし.md'); run('blind', d, blind); assert.match(readFileSync(blind, 'utf8'), /「更新」をすると、何が一度に起きるか/);
});
test('要確認は、何を確かめるかがなければ失敗し、軽いものや多すぎるときは知らせる', t => {
  const { d, write } = book(t), L = join(d, '要件台帳.md'); write([['高', '仮（要確認）', 'a'], ['', '仮（要確認）', 'b']]);
  let r = run('check', d); assert.equal(r.code, 1); assert.match(r.out, /「未確認」にない: D1、D2/); assert.match(r.out, /疑いは文に書く）: D2/);
  writeFileSync(L, readFileSync(L, 'utf8') + '\n## 未確認\n| 内容 | 誰に聞くか | 答えで変わること |\n|---|---|---|\n| 動くか | 開発 | D1、D2 |\n'); r = run('check', d); assert.doesNotMatch(r.out, /「未確認」にない/);
  write(Array.from({ length: 10 }, (_, i) => ['高', i < 3 ? '仮（要確認）' : '仮', 'a'])); assert.match(run('check', d).out, /要確認が多い: 重要度が高い 10件のうち 3件/);
});
test('軽いずれでは関門を止めず、一覧に残す。裁定で軽くはできない', t => {
  const { write, row, save, review } = book(t); write([['高', '仮', 'a']]);
  const a = save('突き合わせ1', row('D1', '軽いずれ')), r = review(a, save('逆引き1', row('D1', '正しい'))); assert.equal(r.code, 0); assert.match(r.out, /軽いずれ[^\n]*: 1件 D1/);
  const b = save('逆引き1', row('D1', '不正確')); assert.equal(review(a, b).code, 1); // 1人でも重いと言えば止まる
  const c = review(a, b, save('裁定', row('D1', '軽いずれ'))); assert.equal(c.code, 1); assert.match(c.out, /裁定で「軽いずれ」にはできない/);
  assert.match(review(save('突き合わせ1', row('D1', '軽いずれ', 'src/a/fare.js:2'))).out, /証拠が足りない「正しい」: 1件 D1/);
});
test('分けて「変更済み」にした決定の、前の判定では止まらない。行を消したら止まる', t => {
  const { d, write, row, save, review } = book(t); write([['高', '仮', 'a'], ['', '仮', 'b']]); const a = save('突き合わせ1', row('D1', '不正確'), row('D2', '正しい'));
  write([['高', '変更済み（D3へ）', 'a'], ['', '仮', 'b']]); assert.equal(review(a).code, 0);
  const L = join(d, '要件台帳.md'); writeFileSync(L, readFileSync(L, 'utf8').replace(/^\| D1 .*\n/m, '')); const r = review(a); assert.equal(r.code, 1); assert.match(r.out, /D1 は台帳にない/);
});
test('業務の名前を書き忘れると、記録しない', t => {
  const d = project(t), r = run('plan', d, 'src/a/fare.js:1-2', 'src/b/bill.js'); assert.equal(r.code, 1); assert.match(r.out, /最初に業務の名前/); assert.doesNotMatch(run('check', d).out, /業務「/);
});
test('直した重要な決定にまた重い指摘が出たら、要確認にするよう知らせる。そうすれば通る', t => {
  const { write, row, save, review } = book(t); write([['高', '仮', 'a'], ['', '仮', 'b']]);
  const first = [save('突き合わせ1', row('D1', '不正確'), row('D2', '不正確')), save('裁定', row('D1', '不正確'), row('D2', '不正確'))]; assert.doesNotMatch(review(...first).out, /見直しても通らない/);
  write([['高', '仮', 'a2'], ['', '仮', 'b2']]); assert.doesNotMatch(review(...first).out, /見直しても通らない/); // 直しただけで、まだ見直していない
  const all = [...first, save('突き合わせ2', row('D1', '不正確'), row('D2', '不正確')), save('裁定2', row('D1', '不正確'), row('D2', '不正確'))];
  const r = review(...all); assert.equal(r.code, 1); assert.match(r.out, /見直しても通らない[^\n]*要確認[^\n]*: 1件 D1$/m); // 重要度が空欄のものは要確認にしない
  write([['高', '仮（要確認）', 'a2'], ['', '仮', 'b3']]); const ok = review(...all); assert.equal(ok.code, 0, ok.out); assert.doesNotMatch(ok.out, /見直しても通らない/);
});
test('直した重要な決定を、別の2人が見直して正しければ通る', t => {
  const { write, row, save, review } = book(t); write([['高', '仮', 'a']]); const first = [save('突き合わせ1', row('D1', '不正確')), save('裁定', row('D1', '不正確'))];
  write([['高', '仮', 'a2']]); const r = review(...first, save('突き合わせ2', row('D1', '正しい')), save('逆引き2', row('D1', '正しい'))); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /見直しても通らない/);
});
test('裁定で重いと決まった指摘だけを、見直しても通らない回数に数える', t => {
  const { write, row, save, review } = book(t); write([['高', '仮', 'a']]); const first = [save('突き合わせ1', row('D1', '不正確')), save('裁定', row('D1', '不正確'))];
  write([['高', '仮', 'a2']]); const second = [...first, save('突き合わせ2', row('D1', '不正確')), save('逆引き2', row('D1', '正しい'))];
  assert.doesNotMatch(review(...second).out, /見直しても通らない/); // 裁定がまだ
  const r = review(...second, save('裁定2', row('D1', '正しい'))); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /見直しても通らない/); // 指摘のほうが外れていた
});
test('1件に詰め込みすぎた決定があると失敗する。例の文と、人が確定した文は数えない', t => {
  const { d, write } = book(t), at = (text, state = '仮') => { write([['高', state, text]]); return run('check', d); };
  assert.equal(at('一。二。三。例: 100なら90。').code, 0);
  for (const s of ['一。二。三。四。', 'あ'.repeat(201)]) { const r = at(s); assert.equal(r.code, 1); assert.match(r.out, /詰め込みすぎ[^\n]*: 1件 D1/); }
  assert.equal(at('一。二。三。四。', '確定').code, 0);
  const hub = '「取消」をすると、次のことが一度に起きる。①一。②二。③三。④四。'; assert.equal(at(hub).code, 0); assert.equal(at(hub + 'あ'.repeat(400)).code, 1);
});
test('重要度が高いものが多すぎるときと、土台なのに高くないときに知らせる', t => {
  const { d, write } = book(t); write(Array.from({ length: 10 }, () => ['高', '仮', 'a'])); assert.match(run('check', d).out, /重要度が高いものが多い: 10件のうち 10件/);
  writeFileSync(join(d, '要件台帳.md'), '| 番号 | 決定 | 重要度 | 状態 | 前提 |\n|---|---|---|---|---|\n| D1 | a | | 仮 | |\n' + [2, 3, 4, 5, 6].map(i => `| D${i} | a | | 仮 | D1 |\n`).join('')); assert.match(run('check', d).out, /重要度が高になっていない: D1/);
});
