// 試しの記録の最後の2回を見て、合格かどうかを決める。
// 使い方: node tools/accept.mjs [記録の TSV]
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = process.argv[2] ?? fileURLToPath(new URL('../docs/build-decision-map/試しの記録.tsv', import.meta.url));
const NUMBERS = ['決定', '高', '要確認', '重い間違い', '重い漏れ'];

const [head = [], ...rows] = (existsSync(path) ? readFileSync(path, 'utf8') : '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim()).map(l => l.split('\t').map(c => c.trim()));
const last = rows.slice(-2).map(c => Object.fromEntries(head.map((h, i) => [h, c[i] ?? '']))), [a, b] = last, why = [];

if (last.length < 2) why.push(`試しが2回分ない（${last.length}回）: ${path}`);
else {
  if (a.版 && b.版 && a.版 !== b.版) why.push(`版が違う: ${a.版} と ${b.版}`);
  if (a.業務 && a.業務 === b.業務) why.push(`業務が同じ: ${a.業務}`);
}
for (const [i, r] of last.entries()) {
  const say = s => why.push(`最後の${last.length}回の${i + 1}つ目（${r.業務 || '業務なし'}）: ${s}`);
  for (const k of ['版', '業務']) if (!r[k]) say(`${k}が書かれていない`);
  const broken = NUMBERS.filter(k => !/^\d+$/.test(r[k] ?? ''));
  for (const k of broken) say(`${k}が0以上の整数でない「${r[k] ?? ''}」`);
  if (broken.length) continue;
  const [, heavy, unsure, wrong, missed] = NUMBERS.map(k => Number(r[k]));
  if (heavy < 1) say('高が1件もない');
  if (unsure * 5 > heavy) say(`要確認が高の2割を超える: ${heavy}件のうち${unsure}件`);
  if (wrong) say(`重い間違いが${wrong}件`);
  if (missed) say(`重い漏れが${missed}件`);
}
console.log(why.length ? ['不合格', ...why.map(w => `  ${w}`)].join('\n') : `合格: ${a.業務} と ${b.業務}（版 ${a.版}）`);
process.exitCode = why.length ? 1 : 0;
