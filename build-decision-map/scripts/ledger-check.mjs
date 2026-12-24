// 読んだ範囲と、台帳の出どころを機械的に確かめる。コードは読むだけで、変更も実行もしない。
// 使い方: node ledger-check.mjs <survey|find|plan|mark|part|skip|check|gaps|seen|show|blind|phone|review|update> <コードのフォルダ> [業務か理由] [ファイル...] [--ledger 台帳のパス]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

const CODE = new Set('.js .jsx .mjs .cjs .ts .tsx .vue .svelte .java .kt .kts .scala .groovy .cs .vb .cshtml .aspx .py .rb .php .go .rs .swift .c .h .cc .cpp .hpp .m .pl .pm .sql .pls .plsql .pks .pkb .prc .cbl .cob .cpy .jcl .pli .rpg .abap .bas .cls .frm .sh .ps1 .bat .jsp .erb .xml .yml .yaml .json .properties .ini .toml .html .ftl .ftlh .jspf .tag .twig .hbs .mustache .ejs .tpl .xsl .xslt .cbl .dfm .pas .graphql .proto .xsd .wsdl'.split(' '));
const SKIP_DIR = new Set(['node_modules', '.git', '.svn', 'dist', 'build', 'vendor', 'target', 'bin', 'obj', 'coverage', '.venv', 'venv', '__pycache__']);
const GENERATED = /(\.min\.(js|css)|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.map)$/i;

// 数えない種類のうち、決まりが書かれないと分かっているもの
const PLAIN = new Set('.png .jpg .jpeg .gif .svg .ico .webp .bmp .woff .woff2 .ttf .eot .otf .pdf .zip .jar .class .dll .exe .css .scss .less .map .md .adoc .txt .rst .lock .mp3 .mp4 .gitignore .gitattributes .editorconfig'.split(' '));
const other = new Map();
function listFiles(root) {
  let all;
  try {
    all = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch { // Git の管理下にないときは、フォルダをたどる
    all = [];
    const walk = dir => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(join(dir, e.name)); }
        else if (e.isFile()) all.push(relative(root, join(dir, e.name)));
      }
    };
    walk(root);
  }
  for (const f of all) {
    const e = extname(f).toLowerCase() || basename(f);
    if (!CODE.has(e) && !PLAIN.has(e) && !basename(f).startsWith('.')) other.set(e, (other.get(e) ?? 0) + 1);
  }
  return [...new Set(all.map(f => f.replaceAll('\\', '/')))]
    .filter(f => CODE.has(extname(f).toLowerCase()) && !GENERATED.test(f) && !f.split('/').some(p => SKIP_DIR.has(p)) && existsSync(join(root, f))).sort();
}
const read = (root, f) => readFileSync(join(root, f), 'utf8');
const lineCount = s => s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0);
const hash = s => createHash('sha256').update(s.replaceAll('\r\n', '\n')).digest('hex').slice(0, 12);
const group = f => f.split('/').slice(0, -1).slice(0, 3).join('/') || '（直下）';

function loadLog(path) {
  if (!existsSync(path)) return new Map();
  return new Map(readFileSync(path, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(l => {
    const [file, state, note, h, range, plan] = l.split('\t');
    return [file, { state, note, h, range: range ?? '', plan: plan ?? '' }];
  }));
}
function saveLog(path, log) {
  const rows = [...log].sort(([a], [b]) => a < b ? -1 : 1).map(([f, r]) => [f, r.state, r.note, r.h, r.range ?? '', r.plan ?? ''].join('\t'));
  writeFileSync(path, ['ファイル\t扱い\t業務か理由\t読んだ時の印\t読んだ行\t読むと決めた行', ...rows, ''].join('\n'));
}
// 「1-200,350-400」のような行の範囲
const ranges = s => (s || '').split(',').filter(x => /^\d/.test(x)).map(x => { const [a, b] = x.split('-').map(Number); return [a, b ?? a]; });
const covers = (r, from, to) => r?.state === '読んだ' || (r?.state === '一部' && ranges(r.range).some(([a, b]) => a <= from && to <= b));
function merge(list) {
  const out = [];
  for (const [a, b] of list.sort((x, y) => x[0] - y[0])) { const last = out.at(-1); if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  return out;
}
// 台帳の「src/fare.js:12-15」のような出どころを取り出す
function citations(ledger, files) {
  const out = []; let part = '';
  for (const [i, row] of ledger.split(/\r?\n/).entries()) {
    if (/^##\s/.test(row)) part = row;
    const own = /^\|\s*(D\d+)\s*\|/.exec(row)?.[1], open = !own && /未確認/.test(part) && row.startsWith('|');
    if (!own && !open || /\|\s*変更済み/.test(row)) continue; // 変更済みの決定は、前のコードを指しているので見ない
    const id = own ?? `未確認（${i + 1}行目）`;
    for (const m of row.matchAll(/([^\s|:「」、。（）()]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/g)) {
      const hits = files.filter(f => f === m[1] || f.endsWith('/' + m[1]));
      out.push({ id, open, row: i + 1, name: m[1], hits, from: +m[2], to: +(m[3] ?? m[2]) });
    }
  }
  return out;
}
// 決定の文に付ける印。文を直すと印が変わるので、直す前の「正しい」は効かなくなる
function stamps(ledger) {
  const bar = /(?<!\\)\|/, rows = ledger.split(/\r?\n/), at = (rows.find(l => /^\|.*番号.*決定/.test(l)) ?? '| 番号 | 決定 |').split(bar).findIndex(c => c.trim() === '決定');
  return new Map(rows.filter(l => /^\|\s*D\d+\s*\|/.test(l)).map(l => { const c = l.split(bar); return [c[1].trim(), hash((c[at] ?? '').trim()).slice(0, 5)]; }));
}
// 決定の表を、見出しの名前で読む。「重要度」の欄がない古い台帳は、すべて重要なものとして扱う
function table(ledger) {
  const rows = ledger.split(/\r?\n/).map(l => l.split(/(?<!\\)\|/).map(c => c.trim())), head = rows.find(c => c.includes('番号') && c.includes('決定')) ?? [], at = n => head.indexOf(n), stamp = stamps(ledger);
  return rows.filter(c => /^D\d+$/.test(c[1])).map(c => ({ id: c[1], area: c[at('業務')] ?? '', heavy: at('重要度') < 0 || c[at('重要度')] === '高', stamp: stamp.get(c[1]), old: c.some(x => x.startsWith('変更済み')), unsure: /要確認/.test(c[at('状態')] ?? '') }));
}
// 決定の文と、一緒に見る相手を読む。相手は片方に書けば両側から見える（地図と同じ）
function texts(ledger) {
  const rows = ledger.split(/\r?\n/).map(l => l.split(/(?<!\\)\|/).map(c => c.trim())), head = rows.find(c => c.includes('番号') && c.includes('決定')) ?? [], col = n => head.findIndex(h => h.startsWith(n)), out = new Map();
  for (const c of rows.filter(c => /^D\d+$/.test(c[1]))) out.set(c[1], { id: c[1], text: c[col('決定')] ?? '', state: c[col('状態')] ?? '', pre: c[col('前提')] ?? '', see: new Set([...(c.join('|').match(/あわせて見る[:：][^。|]*/g) ?? []), ...(c.join('|').match(/D\d+(?:[\s、,]*D\d+)*\s*と食い違/g) ?? [])].join(' ').match(/D\d+/g) ?? []) });
  for (const d of out.values()) for (const x of d.see) out.get(x)?.see.add(d.id);
  return out;
}
// 「〇〇」をすると、次のことが一度に起きる。操作ごとのまとめの決定
const hubOf = t => /^「([^」]+)」.*一度に起きる/.exec(t)?.[1];
// 別々の担当の判定から、関門を通っていない決定を出す。重要度が高いものは2人、ほかは1人が、いまの文のまま確かめていること
// 「軽いずれ」は、文のとおりに話しても客や会社が困らないもの。関門は止めず、一覧に残す
const VERDICTS = ['正しい', '軽いずれ', '不正確', '間違い', '言い切れない'], fine = v => v === '正しい' || v === '軽いずれ';
// 1件に詰め込むと、直すたびに指摘される所が増えて終わらない。例の文は数えない。操作のまとめは項目が並ぶので長めに見る
const crammed = t => { const s = t.replace(/（[^）]*）/g, '').split('。').filter(x => x.trim() && !/^\s*例[:：]/.test(x)); return hubOf(t) ? t.length > 400 : t.length > 200 || s.length > 3; };
function gate(ledger, paths, files, lines) {
  const every = table(ledger), live = every.filter(d => !d.old), old = new Set(every.filter(d => d.old).map(d => d.id)), by = new Map(live.map(d => [d.id, { ...d, seen: [], past: false, final: '', fails: new Set() }])), cs = citations(ledger, files), out = { by, people: [], bad: [], shallow: [], stale: 0, raise: [] };
  for (const path of paths) {
    if (!existsSync(path)) { out.bad.push(`${path} がない`); continue; }
    const who = basename(path).replace(/\.tsv$/, '').replace(/^.*確かめ_/, ''), judge = who.includes('裁定'), count = Object.fromEntries(VERDICTS.map(v => [v, 0])), done = new Set();
    for (const l of readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => /^D\d+\t/.test(l))) {
      const [id, seal, verdict, places = '', note = ''] = l.split('\t').map(x => x.trim()), d = by.get(id);
      if (old.has(id)) continue; // 分けて「変更済み」にした決定の、前の判定
      if (!d) { out.bad.push(`${who}: ${id} は台帳にない（決定をやめるときは、行を消さず「変更済み」にする）`); continue; }
      if (!(verdict in count)) { out.bad.push(`${who}: ${id} の判定「${verdict}」が読めない`); continue; }
      if (done.has(id)) { out.bad.push(`${who}: ${id} が2回ある`); continue; }
      done.add(id); count[verdict]++;
      if (!d.heavy && /重要度は高/.test(note)) out.raise.push(`${id}（${who}）`);
      if (judge && verdict === '軽いずれ') { out.bad.push(`${who}: ${id} を裁定で「軽いずれ」にはできない。重さは、見た担当が決める`); continue; }
      if (!judge && !fine(verdict)) d.fails.add(seal);
      if (seal !== d.stamp) { out.stale++; if (judge) d.past = true; continue; } // 見た後に文が変わった
      if (judge) { d.final = verdict; continue; }
      d.seen.push({ who, verdict });
      const own = cs.filter(c => c.id === id), opened = citations(`| D0 | ${places} |`, files);
      for (const c of opened) if (c.hits.length !== 1 || c.to > lines.get(c.hits[0]) || c.from < 1 || c.to < c.from) out.bad.push(`${who}: ${id} の開いた場所 ${c.name}:${c.from} がないか、複数ある`);
      // 出どころと同じ所しか開いていない「正しい」は、呼び出し元も例外も見ていない
      if (fine(verdict) && d.heavy && (!note || !opened.some(c => c.hits.length === 1 && !own.some(o => o.hits[0] === c.hits[0] && o.from <= c.from && c.to <= o.to)))) out.shallow.push({ id, who });
    }
    out.people.push(`${who}: ${done.size}件（${VERDICTS.map(v => `${v} ${count[v]}`).join('、')}）`);
  }
  const all = [...by.values()], ids = f => all.filter(f).map(d => d.id), ng = d => d.seen.some(x => !fine(x.verdict));
  out.lack = ids(d => d.heavy && !d.unsure && d.seen.length < 2);
  out.none = ids(d => !d.heavy && !d.unsure && !d.seen.length && !d.past);
  out.split = ids(d => ng(d) && d.seen.some(x => fine(x.verdict)));
  out.wait = ids(d => ng(d) && !d.final && !d.unsure);
  out.todo = ids(d => ng(d) && d.final && d.final !== '正しい' && !d.unsure);
  out.unsure = ids(d => d.unsure);
  out.minor = ids(d => !ng(d) && d.seen.some(x => x.verdict === '軽いずれ'));
  out.churn = ids(d => d.fails.size >= 3 && !d.unsure && (ng(d) || d.seen.length < (d.heavy ? 2 : 1)));
  out.stop = new Set([...out.lack, ...out.none, ...out.wait, ...out.todo, ...out.shallow.map(x => x.id)]);
  return out;
}
// 決定ごとの前提の番号。見出しは「前提（決定の番号や条件）」のように補足が付く。「D1〜D3」は間の番号も含める
function premises(ledger) {
  const bar = /(?<!\\)\|/, rows = ledger.split(/\r?\n/), head = rows.find(l => /^\|.*決定.*前提/.test(l))?.split(bar).map(c => c.trim()) ?? [], at = head.findIndex(c => c.startsWith('前提'));
  if (at < 0) return null;
  const ids = s => { const out = s.match(/D\d+/g) ?? []; for (const m of s.matchAll(/D(\d+)\s*[〜～~]\s*D(\d+)/g)) for (let i = +m[1]; i <= +m[2]; i++) out.push(`D${i}`); return [...new Set(out)]; };
  return new Map(rows.filter(l => /^\|\s*D\d+\s*\|/.test(l)).map(l => { const c = l.split(bar); return [c[1].trim(), ids(c[at] ?? '')]; }));
}
// 前提をたどると自分に戻る決定の組。どちらが元の決まりか分からず、影響の範囲も広がりすぎる
function loops(deps) {
  const reach = new Map([...deps.keys()].map(id => { const seen = new Set(), queue = [id]; for (const x of queue) for (const d of deps.get(x) ?? []) if (!seen.has(d)) { seen.add(d); queue.push(d); } return [id, seen]; }));
  const out = [], used = new Set();
  for (const [id, seen] of reach) { if (used.has(id) || !seen.has(id)) continue; const group = [...seen].filter(x => reach.get(x)?.has(id)); group.forEach(x => used.add(x)); out.push(group.sort((a, b) => a.slice(1) - b.slice(1))); }
  return out;
}
// 呼ばれているのにフォルダにないファイル。相対パスで書かれた JavaScript と TypeScript だけを見る
function missingRefs(files, text) {
  const all = new Set(files), out = new Map();
  for (const f of files.filter(f => /\.([cm]?js|jsx|tsx?|vue|svelte)$/.test(f))) {
    const code = text.get(f).replace(/^\s*\/\/.*$/gm, '');
    for (const m of code.matchAll(/(?:require\(|import\(|from|import)\s*['"](\.{1,2}\/[^'"?]+)['"]/g)) {
      const p = join(dirname(f), m[1]).replaceAll('\\', '/').replace(/\/$/, '');
      if (/\.(css|scss|less|svg|png|jpe?g|gif|woff2?|md|txt)$/i.test(p)) continue;
      const stem = p.replace(/\.[cm]?jsx?$/, ''), exts = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.vue', '.svelte', '.json'];
      if (all.has(p) || [p, stem].some(x => exts.some(e => all.has(x + e) || all.has(`${x}/index${e}`)))) continue;
      out.set(p, [...(out.get(p) ?? []), f]);
    }
  }
  // Java などは、このコードの中にあるパッケージを import しているのに、そのクラスのファイルがないものを挙げる
  const jvm = files.filter(f => /\.(java|kt|groovy|scala)$/.test(f)), own = new Set();
  for (const f of jvm) { const m = text.get(f).match(/^\s*package\s+([\w.]+)/m); if (m) own.add(m[1]); }
  const classes = new Set(jvm.map(f => f.replace(/\.\w+$/, '').split('/').pop()));
  for (const f of jvm) for (const m of text.get(f).matchAll(/^\s*import\s+([a-z][\w.]*)\.([A-Z]\w*)/gm)) {
    if (own.has(m[1]) && !classes.has(m[2])) { const p = `${m[1]}.${m[2]}`; out.set(p, [...(out.get(p) ?? []), f]); }
  }
  return out;
}
function byGroup(files, lines) {
  const g = new Map();
  for (const f of files) { const r = g.get(group(f)) ?? { n: 0, l: 0 }; r.n++; r.l += lines.get(f); g.set(group(f), r); }
  return [...g].sort((a, b) => b[1].l - a[1].l);
}
function showGroups(files, lines, max = 40) {
  const g = byGroup(files, lines);
  for (const [k, r] of g.slice(0, max)) console.log(`  ${k}\t${r.n}ファイル\t${r.l}行`);
  if (g.length > max) console.log(`  ほか${g.length - max}か所`);
}

const args = process.argv.slice(2), at = args.indexOf('--ledger');
const given = at >= 0 ? args.splice(at, 2)[1] : null;
const [cmd, rootArg, ...rest] = args;
if (!['survey', 'find', 'plan', 'mark', 'part', 'skip', 'check', 'gaps', 'seen', 'show', 'blind', 'phone', 'review', 'update'].includes(cmd) || !rootArg || !existsSync(rootArg)) {
  console.error('使い方: node ledger-check.mjs <survey|find|plan|mark|part|skip|check|gaps|seen|show|blind|phone|review|update> <コードのフォルダ> [業務か理由] [ファイル...] [--ledger 台帳のパス]');
  process.exit(2);
}
const root = resolve(rootArg), ledgerPath = resolve(given ?? join(root, '要件台帳.md'));
const logPath = join(dirname(ledgerPath), basename(ledgerPath, '.md') + '_読んだファイル.tsv');
const files = listFiles(root), log = loadLog(logPath);

// 同じファイルを複数の業務で読むことがあるので、業務は足していく
const joinNote = (old, note) => old && old.state !== '対象外' ? [...new Set([...old.note.split(' ＋ '), note])].join(' ＋ ') : note;
if (['part', 'mark', 'skip', 'plan'].includes(cmd)) {
  const [note, ...names] = rest, bad = [], word = { mark: '読んだ', skip: '対象外', plan: '予定', part: '一部' }[cmd]; let n = 0;
  if (!note || !names.length) { console.error('業務か理由と、ファイルを指定してください'); process.exit(1); }
  if (files.includes(note.replaceAll('\\', '/').replace(/:\d+-\d+$/, ''))) { console.error(`最初に業務の名前を書いてください。「${note}」はファイルです`); process.exit(1); }
  for (const raw of names) {
    const name = raw.replaceAll('\\', '/').replace(/^\.\//, ''), m = ['part', 'plan'].includes(cmd) && name.match(/^(.+):(\d+)-(\d+)$/), f = m ? m[1] : name;
    // 末尾が / ならフォルダごと。読んだ印はファイル単位だけにして、まとめて「読んだ」にさせない
    if (cmd === 'skip' && f.endsWith('/') && files.some(x => x.startsWith(f))) { for (const x of files.filter(x => x.startsWith(f))) { log.set(x, { state: word, note, h: hash(read(root, x)), range: '', plan: '' }); n++; } continue; }
    if (!files.includes(f)) { bad.push(`${raw}（対象にない）`); continue; }
    if (cmd === 'part' && !m) { bad.push(`${raw}（「ファイル:始め-終わり」で書く）`); continue; }
    const body = read(root, f), total = lineCount(body), h = hash(body), old = log.get(f), kept = old && old.state !== '対象外' ? old : null, want = m && [+m[2], +m[3]];
    if (want && (want[0] < 1 || want[1] < want[0] || want[1] > total)) { bad.push(`${raw}（全${total}行）`); continue; }
    n++;
    if (cmd === 'skip') log.set(f, { state: word, note, h, range: '', plan: '' });
    else if (cmd === 'plan') { // これから読むと決めただけなので、読んだ記録は消さない
      const plan = !want || kept?.plan === '全部' ? '全部' : merge([...ranges(kept?.plan), want]).map(r => r.join('-')).join(',');
      log.set(f, { ...(kept ?? { state: word, h, range: '' }), note: joinNote(old, note), plan });
    } else if (cmd === 'mark' || (kept?.state === '読んだ' && kept.h === h)) log.set(f, { state: '読んだ', note: joinNote(old, note), h, range: '', plan: kept?.plan ?? '' });
    else {
      const all = merge([...(kept?.state === '一部' && kept.h === h ? ranges(kept.range) : []), want]), whole = all.length === 1 && all[0][0] === 1 && all[0][1] >= total;
      log.set(f, { state: whole ? '読んだ' : '一部', note: joinNote(old, note), h, range: whole ? '' : all.map(r => r.join('-')).join(','), plan: kept?.plan ?? '' });
    }
  }
  saveLog(logPath, log);
  console.log(`${n}${cmd === 'part' ? 'か所' : 'ファイル'}を「${word}」にしました（${note}）`);
  if (bad.length) { console.error(`記録できなかったもの: ${bad.join('、')}`); process.exit(1); }
  process.exit(0);
}

const text = new Map(files.map(f => [f, read(root, f)])), lines = new Map(files.map(f => [f, lineCount(text.get(f))]));
const sum = fs => fs.reduce((s, f) => s + lines.get(f), 0);
const ledger = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8') : '';

if (cmd === 'survey') {
  console.log(`対象: ${files.length}ファイル、${sum(files)}行`);
  showGroups(files, lines);
  if (other.size) console.log(`数えていない種類（決まりが書かれていないか確かめる）: ${[...other].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([e, n]) => `${e} ${n}`).join('、')}`);
  console.log('大きいファイル:');
  for (const f of [...files].sort((a, b) => lines.get(b) - lines.get(a)).slice(0, 10)) console.log(`  ${f}\t${lines.get(f)}行`);
} else if (cmd === 'find') {
  // 設定ファイルの名前でつながる処理をたどるため、名前が出てくる所を、設定とコードに分けて並べる
  if (!rest.length) { console.error('探す名前を指定してください'); process.exit(1); }
  for (const w of rest) {
    const hits = files.filter(f => log.get(f)?.state !== '対象外').flatMap(f => text.get(f).includes(w) ? text.get(f).split('\n').flatMap((l, i) => l.includes(w) ? [{ f, i: i + 1, l: l.trim().slice(0, 140) }] : []) : []);
    const conf = hits.filter(h => /\.(xml|ya?ml|json|properties|ini|toml)$/i.test(h.f)), code = hits.filter(h => !conf.includes(h));
    console.log(`「${w}」: ${hits.length}か所、${new Set(hits.map(h => h.f)).size}ファイル`);
    for (const [head, list] of [['設定', conf], ['コード', code]]) { if (list.length) console.log(` ${head} ${list.length}か所`); for (const h of list.slice(0, 40)) console.log(`  ${covers(log.get(h.f), h.i, h.i) ? '読んだ' : 'まだ　'}\t${h.f}:${h.i}\t${h.l}`); if (list.length > 40) console.log(`  ほか${list.length - 40}か所: ${[...new Set(list.slice(40).map(h => h.f))].slice(0, 20).join('、')}`); }
  }
} else if (cmd === 'check') {
  const of = s => files.filter(f => log.get(f)?.state === s), done = of('読んだ'), out = of('対象外'), part = of('一部'), left = files.filter(f => !log.has(f) || log.get(f).state === '予定');
  const target = sum(files) - sum(out);
  // 大きなファイルは必要な所だけ読むので、読むと決めた行を分母にする
  const goal = f => { const p = ranges(log.get(f).plan); return p.length ? p : [[1, lines.get(f)]]; }, size = rs => rs.reduce((n, [a, b]) => n + b - a + 1, 0);
  const got = f => log.get(f).state === '読んだ' ? size(goal(f)) : log.get(f).state === '一部' ? size(goal(f).flatMap(([a, b]) => ranges(log.get(f).range).map(([c, d]) => [Math.max(a, c), Math.min(b, d)]).filter(([x, y]) => y >= x))) : 0;
  // 使う人が知りたいのは、コード全体ではなく、その業務をどこまで読んだか
  for (const w of new Set([...log.values()].filter(r => r.state !== '対象外').flatMap(r => r.note.split(' ＋ ')))) {
    const mine = files.filter(f => log.get(f) && log.get(f).state !== '対象外' && log.get(f).note.split(' ＋ ').includes(w)), all = mine.reduce((s, f) => s + size(goal(f)), 0), n = mine.reduce((s, f) => s + got(f), 0), full = mine.filter(f => got(f) >= size(goal(f))), some = mine.filter(f => got(f) > 0 && !full.includes(f));
    console.log(`業務「${w}」: ${mine.length}ファイル、${all}行のうち ${all ? Math.floor(n / all * 100) : 100}%（最後まで ${full.length}、一部 ${some.length}、まだ ${mine.length - full.length - some.length}）`);
    const loose = mine.filter(f => !log.get(f).plan); if (loose.length) console.log(loose.length === mine.length ? '  読む範囲を plan で決めていない。読み残しがないとは言えない' : `  plan に入れずに読んだもの: ${loose.length}ファイル`);
    const rest = mine.filter(f => !full.includes(f)); if (rest.length) console.log(`  読み終えていない: ${rest.slice(0, 15).map(f => `${f}${log.get(f).plan && log.get(f).plan !== '全部' ? ':' + log.get(f).plan : ''}`).join('、')}${rest.length > 15 ? `、ほか${rest.length - 15}` : ''}`);
  }
  console.log(`コード全体では、読んだ: ${done.length}ファイル、${sum(done)}行（対象の${target ? Math.floor(sum(done) / target * 100) : 100}%）`);
  if (part.length) console.log(`一部だけ読んだ: ${part.length}ファイル\n${part.slice(0, 30).map(f => `  ${f}\t${log.get(f).range}（全${lines.get(f)}行）`).join('\n')}`);
  console.log(`対象外: ${out.length}ファイル、${sum(out)}行`);
  for (const r of new Set(out.map(f => log.get(f).note))) console.log(`  ${r}: ${out.filter(f => log.get(f).note === r).length}ファイル`);
  console.log(`まだ: ${left.length}ファイル、${sum(left)}行`);
  showGroups(left, lines, 20);
  const changed = [...done, ...part, ...out].filter(f => log.get(f).h !== hash(text.get(f))), gone = [...log.keys()].filter(f => !files.includes(f));
  if (changed.length) console.log(`読んだ後に変わった: ${changed.join('、')}`);
  if (gone.length) console.log(`なくなった: ${gone.join('、')}`);
  const lost = missingRefs(files, text);
  if (lost.size) console.log(`呼ばれているのに見つからない: ${lost.size}ファイル（割合には入っていない）`);
  for (const [p, from] of [...lost].slice(0, 20)) console.log(`  ${p}（${from[0]} から）`);
  const cs = citations(ledger, files), errs = [];
  for (const c of cs) {
    if (!c.hits.length) errs.push(`${c.id}: ${c.name} がない`);
    else if (c.hits.length > 1) errs.push(`${c.id}: ${c.name} が複数ある（${c.hits.slice(0, 3).join('、')}）。フォルダから書く`);
    else if (c.from < 1 || c.to < c.from || c.to > lines.get(c.hits[0])) errs.push(`${c.id}: ${c.name}:${c.from} の行がない（全${lines.get(c.hits[0])}行）`);
    else if (!c.open && !covers(log.get(c.hits[0]), c.from, c.to)) errs.push(`${c.id}: ${c.name} が「読んだ」になっていない`);
  }
  console.log(`出どころ: ${cs.filter(c => !c.open).length}か所（ほかに「未確認」の中に${cs.filter(c => c.open).length}か所）、問題${errs.length}件`);
  errs.forEach(e => console.log('  ' + e));
  const deps = premises(ledger) ?? new Map(), round = loops(deps), lost2 = [...deps].flatMap(([id, ds]) => ds.filter(d => !deps.has(d)).map(d => `${id} の前提の ${d}`));
  // 「あわせて見る」と「と食い違う」の相手も、台帳にあるかを見る
  if (deps.size) for (const l of ledger.split(/\r?\n/)) { const id = /^\|\s*(D\d+)\s*\|/.exec(l)?.[1]; if (id) for (const d of new Set([...(l.match(/あわせて見る[:：][^。|]*/g) ?? []), ...(l.match(/D\d+(?:[\s、,]*D\d+)*\s*と食い違/g) ?? [])].join(' ').match(/D\d+/g) ?? [])) if (!deps.has(d)) lost2.push(`${id} の「あわせて見る」か食い違いの相手の ${d}`); }
  // 「済み」は、関門3を通った業務だけが名乗れる
  const dir = dirname(ledgerPath), base = basename(ledgerPath, '.md') + '_確かめ_', named = new Set(ledger.split(/\r?\n/).filter(l => /^\|[^|]*\|\s*済み\s*\|/.test(l) && !l.includes('別の目では確かめていない')).map(l => l.split('|')[1].trim()));
  const pass = gate(ledger, readdirSync(dir).filter(f => f.startsWith(base) && f.endsWith('.tsv')).map(f => join(dir, f)), files, lines), claim = [...pass.by.values()].filter(d => named.has(d.area) && pass.stop.has(d.id)).map(d => d.id);
  if (claim.length) console.log(`「済み」の業務にあるが、関門3を通っていない決定: ${claim.length}件 ${claim.slice(0, 30).join('、')}${claim.length > 30 ? ' ほか' : ''}`);
  const tops = table(ledger).filter(d => !d.old), heavy = tops.filter(d => d.heavy), base5 = tops.filter(d => !d.heavy && [...deps.values()].filter(x => x.includes(d.id)).length >= 5).map(d => d.id);
  if (base5.length) console.log(`5件以上の決定が前提にしているのに、重要度が高になっていない: ${base5.join('、')}`);
  if (tops.length >= 10 && !/^\|.*重要度/m.test(ledger)) console.log('決定の表に「重要度」の欄がない。すべて重要なものとして扱う');
  else if (tops.length >= 10 && heavy.length > tops.length * .4) console.log(`重要度が高いものが多い: ${tops.length}件のうち ${heavy.length}件。すべてを重要にすると、本当に重い所の確かめが薄くなる`);
  // 1つの操作で起きることが離れた決定に散ると、片方だけを読んで答えてしまう。操作ごとのまとめを作らせる
  const all = [...texts(ledger).values()].filter(d => !d.state.startsWith('変更済み')), hubs = new Map(all.filter(d => hubOf(d.text)).map(d => [hubOf(d.text), d])), said = new Map();
  for (const d of all) for (const q of new Set([...d.text.matchAll(/「([^」]{2,30})」/g)].map(m => m[1]))) said.set(q, [...(said.get(q) ?? []), d]);
  const scattered = [...said].filter(([q, ds]) => ds.length >= 3 && !hubs.has(q) && !/(済み|済|中|待ち)$/.test(q)).sort((a, b) => b[1].length - a[1].length).slice(0, 15);
  if (scattered.length) { console.log('3件以上の決定に出てくる名前。操作なら、一度に起きることのまとめを作る'); for (const [q, ds] of scattered) console.log(`  「${q}」\t${ds.map(d => d.id).join('、')}`); }
  for (const [q, h] of hubs) {
    const miss = (said.get(q) ?? []).filter(d => d !== h && !h.see.has(d.id)).map(d => d.id); if (miss.length) console.log(`${h.id} のまとめにつながっていない「${q}」の決定: ${miss.join('、')}`);
    if (!heavy.some(d => d.id === h.id)) console.log(`${h.id} は操作のまとめなので、重要度を高にする`);
  }
  // 「要確認」は間違いを避ける逃げ道にもなる。何を確かめればよいかが書かれ、重要なものだけに付いていること
  const open = ledger.split(/\r?\n(?=##\s)/).filter(s => /^##\s*未確認/.test(s)).join('\n').match(/D\d+/g) ?? [], unsure = tops.filter(d => d.unsure), bare = unsure.filter(d => !open.includes(d.id)).map(d => d.id), light = unsure.filter(d => !d.heavy).map(d => d.id), vague = unsure.filter(d => d.heavy).length;
  if (bare.length) console.log(`要確認なのに、何を確かめるかが「未確認」にない: ${bare.join('、')}`);
  if (light.length) console.log(`重要度が高くないのに要確認にしている（「仮」に戻し、疑いは文に書く）: ${light.join('、')}`);
  if (heavy.length >= 10 && vague > heavy.length * .2) console.log(`要確認が多い: 重要度が高い ${heavy.length}件のうち ${vague}件。案内に使えない地図になる。言い切れる部分を別の決定に分ける`);
  const long = all.filter(d => !d.state.startsWith('確定') && crammed(d.text)).map(d => d.id); // 人が確定した文は直させない
  if (long.length) console.log(`1件に詰め込みすぎ（1〜2文に分け、「あわせて見る」でつなぐ）: ${long.length}件 ${long.join('、')}`);
  if (lost2.length) console.log(`台帳にない番号: ${lost2.join('、')}`);
  console.log(`前提が輪になっている: ${round.length}組${round.length ? '（例外のほうが、元の決まりを前提にする。互いに書いていたら、元の決まりの側から消す）' : ''}`);
  for (const g of round) { const inside = g.flatMap(id => deps.get(id).filter(d => g.includes(d)).map(d => `${id}→${d}`)); console.log(`  ${g.join('、')}\t${inside.slice(0, 30).join('  ')}`); }
  process.exitCode = errs.length || round.length || lost2.length || claim.length || bare.length || long.length || changed.length || gone.length ? 1 : 0;
} else if (cmd === 'show') {
  // 決定の文と、出どころのコードを並べる。文と中身が合っているかを見るため
  const want = new Set(rest.flatMap(x => { const m = x.match(/^D(\d+)(?:-D?(\d+))?$/); if (!m) return []; const r = []; for (let i = +m[1]; i <= +(m[2] ?? m[1]); i++) r.push(`D${i}`); return r; }));
  const cs = citations(ledger, files), LIMIT = 24000; let used = 0, stop = ''; // 長い出力は途中で切られるので、手前で区切って続きを案内する
  const say = t => { used += t.length + 1; console.log(t); };
  const stamp = stamps(ledger);
  for (const l of ledger.split(/\r?\n/).filter(l => want.has(l.match(/^\|\s*(D\d+)\s*\|/)?.[1]))) {
    const id = l.match(/D\d+/)[0]; if (used > LIMIT) { stop ||= id; continue; }
    say(`\n=== 印 ${stamp.get(id)}　${l}`);
    for (const c of cs.filter(c => c.id === id)) {
      if (c.hits.length !== 1) { say(`--- ${c.name}: 見つからないか、複数ある`); continue; }
      const all = text.get(c.hits[0]).split('\n'), a = Math.max(1, c.from - 4), b = Math.min(all.length, c.to + 4, a + 120);
      say(`--- ${c.hits[0]}:${c.from}-${c.to}`); for (let i = a; i <= b; i++) say(`${i >= c.from && i <= c.to ? '>' : ' '}${i}\t${all[i - 1].slice(0, 200)}`);
      if (c.to + 4 > b && b < all.length) say(`  （長いので ${b}行目まで。残りは直接開く）`);
    }
  }
  if (stop) console.log(`\n長くなるので、ここで区切りました。${stop} から続けてください`);
} else if (cmd === 'blind') {
  // 決定の文を抜いた台帳を作る。先に文を見ると合っていると思い込むので、逆引き役にはこれだけを渡す
  const out = rest[0] && resolve(rest[0]); if (!out || out === ledgerPath) { console.error('書き出すファイルを、台帳とは別の名前で指定してください'); process.exit(1); }
  const places = new Map(); for (const c of citations(ledger, files)) if (!c.open) places.set(c.id, [...(places.get(c.id) ?? []), `${c.hits.length === 1 ? c.hits[0] : c.name}:${c.from}-${c.to}`]);
  const words = texts(ledger), ask = id => { const op = hubOf(words.get(id).text); return op ? `「${op}」をすると、何が一度に起きるか。起きることをすべて書き出す` : '（隠してある）'; };
  const rows = table(ledger).filter(d => !d.old); writeFileSync(out, ['# 文を抜いた台帳', '', '## 決定', '| 番号 | 業務 | 決定 | 重要度 | 状態 | 理由・出どころ |', '|---|---|---|---|---|---|', ...rows.map(d => `| ${d.id} | ${d.area} | ${ask(d.id)} | ${d.heavy ? '高' : ''} | 仮 | ${(places.get(d.id) ?? []).join('、')} |`), ''].join('\n'));
  console.log(`${rows.length}件の文を抜いて、${rest[0]} に書きました`);
} else if (cmd === 'phone') {
  // 地図と同じように、決定ごとに一緒に見る相手を両側から出す。コードの場所は載せない。電話役に渡す
  const out = rest[0] && resolve(rest[0]); if (!out || out === ledgerPath) { console.error('書き出すファイルを、台帳とは別の名前で指定してください'); process.exit(1); }
  const words = texts(ledger), live = table(ledger).filter(d => !d.old), waits = ledger.split(/\r?\n(?=##\s)/).filter(s => /^##\s*未確認/.test(s)).join('\n').split(/\r?\n/).filter(l => l.startsWith('|')), show = id => `  - ${id}: ${words.get(id)?.text ?? '（台帳にない）'}`;
  const rows = live.flatMap(d => { const w = words.get(d.id), pre = [...new Set(w.pre.match(/D\d+/g) ?? [])]; return [`### ${d.id}（${d.area}）${w.text}`, ...(d.unsure ? ['まだ言い切れない。担当の人に確かめるまで、案内には使わない。'] : []), ...(w.see.size ? ['答える前に、あわせて見るもの:', ...[...w.see].map(show)] : []), ...(pre.length ? ['前提にしていること:', ...pre.map(show)] : []), ...waits.filter(l => new RegExp(`${d.id}(?!\\d)`).test(l)).map(l => `まだ確かめていないこと: ${l.split(/(?<!\\)\|/)[1].trim()}`), '']; });
  const part = n => ledger.split(/\r?\n(?=##\s)/).filter(s => s.startsWith(`## ${n}`)).join('\n').replace(/[^\s|、。（）()]+\.[A-Za-z0-9]+:\d+(?:-\d+)?/g, '');
  writeFileSync(out, ['# 電話で使う台帳', '', part('用語'), '', '## 仕様', '', ...rows, part('未確認'), ''].join('\n')); console.log(`${live.length}件を、${rest[0]} に書きました`);
} else if (cmd === 'review') {
  // 別々の担当の判定を並べ、割れた所、証拠のない「正しい」、残っていそうな数を出す
  if (!rest.length) { console.error('判定を書いたファイルを指定してください'); process.exit(1); }
  const g = gate(ledger, rest, files, lines), all = [...g.by.values()], real = d => d.final !== '正しい', bad = (d, k) => !fine(d.seen[k].verdict), list = xs => xs.length ? `${xs.length}件 ${xs.join('、')}` : '0件';
  console.log(g.people.join('\n'));
  console.log(`重要度が高いのに、2人が確かめていない: ${list(g.lack)}\nほかの決定で、だれも確かめていない: ${list(g.none)}\n証拠が足りない「正しい」: ${list(g.shallow.map(x => `${x.id}（${x.who}）`))}\n判定が割れた: ${list(g.split)}\n裁定がまだの指摘: ${list(g.wait)}\n直すと決めたのに、まだ直していない: ${list(g.todo)}\n「要確認」として残したもの: ${list(g.unsure)}\n重要度を高にすべきと言われたもの: ${list(g.raise)}\n見た後に文が変わったので、効かなくなった判定: ${g.stale}件`);
  // 重要なものについて、2人が別々に見つけた数と重なった数から、2人とも見逃した数を見積もる（池の魚の数を、印を付けて数える方法と同じ）
  const two = all.filter(d => d.heavy && d.seen.length > 1), a = two.filter(d => bad(d, 0) && real(d)).length, b = two.filter(d => bad(d, 1) && real(d)).length, m = two.filter(d => bad(d, 0) && bad(d, 1) && real(d)).length;
  if (two.length) console.log(`重要度が高い ${two.length}件を2人が見て、1人目が ${a}件、2人目が ${b}件を見つけ、重なりは ${m}件。2人とも見逃したのは、およそ ${Math.max(0, Math.round((a + 1) * (b + 1) / (m + 1) - 1 - (a + b - m)))}件の見込み（見つけにくい間違いは入らないので、少なめに出る）`);
  const light = all.filter(d => !d.heavy && d.seen.length), off = light.filter(d => d.seen.some((x, k) => bad(d, k)) && real(d)); if (light.length) console.log(`ほかの ${light.length}件のうち、直しが要るもの: ${off.length}件（${Math.round(off.length / light.length * 100)}%）`);
  for (const who of new Set(all.flatMap(d => d.seen.map(x => x.who)))) { const mine = all.filter(d => d.final && real(d) && d.seen.some(x => x.who === who)), got = mine.filter(d => d.seen.some(x => x.who === who && !fine(x.verdict))); if (mine.length) console.log(`${who} は、本当に直しが要る ${mine.length}件のうち ${got.length}件を見つけた`); }
  console.log(`軽いずれ（関門は止めない。文は直さず「未確認」に書く）: ${list(g.minor)}`);
  if (g.churn.length) console.log(`3回直しても通らない（書き足さず、分けて新しい番号にする。分けても通らなければ「要確認」にする）: ${list(g.churn)}`);
  if (g.bad.length) console.log(`読めなかった所: ${g.bad.join('、')}`);
  const ok = !g.stop.size && !g.bad.length && !g.raise.length; console.log(ok ? '関門: 通過（重要度が高い決定は2人、ほかは1人が確かめた）' : '関門: まだ通っていない'); if (!ok) process.exitCode = 1;
} else if (cmd === 'update') {
  // 前に読んだ後の変化から、見直す決定だけを出す
  const changed = files.filter(f => ['読んだ', '一部'].includes(log.get(f)?.state) && log.get(f).h !== hash(text.get(f))), gone = [...log.keys()].filter(f => !files.includes(f) && ['読んだ', '一部'].includes(log.get(f).state));
  const fresh = files.filter(f => !log.has(f)), deps = premises(ledger) ?? new Map();
  if (ledger && !premises(ledger)) { console.error('台帳の決定の表に「前提」の欄が見つからないため、影響を調べられません'); process.exit(1); }
  const cites = citations(ledger, [...files, ...gone]), direct = new Set();
  for (const f of [...changed, ...gone]) {
    const ids = [...new Set(cites.filter(c => c.hits.includes(f)).map(c => c.id))]; ids.forEach(i => direct.add(i));
    console.log(`${gone.includes(f) ? 'なくなった' : '変わった'}: ${f}\t${log.get(f).note}\t${ids.length ? ids.join('、') : '出どころにしている決定はない（新しい決まりが増えていないか見る）'}`);
  }
  const later = new Set(direct);
  for (let grew = true; grew;) { grew = false; for (const [id, ds] of deps) if (!later.has(id) && ds.some(d => later.has(d))) { later.add(id); grew = true; } }
  // 増えたファイルは、すでに読んだファイルから呼ばれているものを先に出す
  const said = [...log].filter(([f, r]) => r.state === '読んだ' && text.has(f)).map(([f, r]) => [f, r.note, text.get(f)]);
  const near = fresh.map(f => [f, said.find(([, , s]) => new RegExp(`\\b${basename(f).replace(/\.\w+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(s))]).filter(x => x[1]);
  for (const [f, by] of near.slice(0, 40)) console.log(`まだ読んでいない: ${f}\t${by[1]}の ${by[0]} に名前が出てくる`);
  console.log(`読み直すファイル: ${changed.length}、なくなったファイル: ${gone.length}、まだ読んでいないファイル: ${fresh.length}（うち、読んだファイルに名前が出てくるもの ${near.length}）`);
  console.log(`出どころが変わった決定: ${[...direct].join('、') || 'なし'}`);
  console.log(`その決定を前提にしている決定: ${[...later].filter(i => !direct.has(i)).join('、') || 'なし'}`);
} else {
  // 「見た」と記録した候補は、行がずれても分かるように、行の中身で覚える
  const seenPath = logPath.replace('_読んだファイル', '_見た候補'), seen = new Set(existsSync(seenPath) ? readFileSync(seenPath, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(l => l.split('\t').slice(0, 2).join('\t')) : []);
  const wide = rest.includes('--all'), spans = new Map();
  const only = (cmd === 'seen' ? rest.slice(1) : rest).filter(x => x !== '--all').map(x => { const m = x.replaceAll('\\', '/').match(/^(.+):(\d+)-(\d+)$/); if (!m) return x.replaceAll('\\', '/'); spans.set(m[1], [...(spans.get(m[1]) ?? []), [+m[2], +m[3]]]); return m[1]; });
  if (cmd === 'seen' && (!rest[0] || !only.length || only.some(x => !files.includes(x)))) { console.error('決まりではない理由と、候補を見終えたファイルを指定してください'); process.exit(1); }
  const inFile = f => !only.length || only.some(x => f === x || (x.endsWith('/') && f.startsWith(x)) || !/[\/.]/.test(x)), words = only.filter(x => !/[\/.]/.test(x)).map(x => x.toLowerCase());
  const count = new Map(), marks = [];
  // 読んだファイルの条件分岐と決まった数値のうち、どの決定の出どころにも近くないものを並べる
  const near = new Map();
  for (const c of citations(ledger, files)) if (c.hits.length === 1) near.set(c.hits[0], [...(near.get(c.hits[0]) ?? []), c]);
  const rule = /\b(if|elif|elsif|unless|case|when|switch|check|where|having|evaluate)\b|\?[^.?].*:|[<>]=?\s*\d|=\s*\d*[2-9]\d*\b|\d+\.\d+/i, note = /^\s*(\/\/|#(?!if)|\*|--|<!--)/;
  // 決まりであることが少ない行。数だけ出し、--all を付けたときに並べる
  const weak = l => /^(<\/?(and|or|not|then|else|conditions?|choose|check-errors)\b[^>]*>\s*)+$/i.test(l) || /\b(isError|isFailure|verboseOn|infoOn|warningOn|isDebugEnabled)\b|\b(Debug|log|logger|LOG|console)\.\w+\(/.test(l)
    || /^[}\s]*(else\s+)?(if|unless)\s*\(?\s*!?\s*[\w.]*(isEmpty|isNotEmpty|isBlank|isNotBlank|isset|empty)\s*\([^()]*(\([^()]*\))?[^()]*\)\s*\)?\s*[{:]?\s*$/i.test(l) || /^[}\s]*(else\s+)?if\s*\(?\s*[\w.]+\s*(===?|!==?|is|is not)\s*(null|undefined|None|nil)\s*\)?\s*[{:]?\s*$/.test(l);
  let n = 0, faint = 0; const rows = [];
  for (const f of files.filter(f => ['読んだ', '一部'].includes(log.get(f)?.state) && inFile(f) && !/\.(json|html|ya?ml)$/i.test(f))) {
    const pattern = /\.xml$/i.test(f) ? /<(if|else-if|condition|when|choose|check|assert|not|or|and)\b/i : rule;
    text.get(f).split('\n').forEach((l, i) => {
      if (!pattern.test(l) || note.test(l) || (near.get(f) ?? []).some(c => i + 1 >= c.from - 1 && i + 1 <= c.to + 1)) return;
      if (!covers(log.get(f), i + 1, i + 1) || (words.length && !words.some(w => l.toLowerCase().includes(w)))) return;
      if (spans.has(f) && !spans.get(f).some(([a, b]) => a <= i + 1 && i + 1 <= b)) return;
      const k = `${f}\t${hash(l.trim())}`; if (seen.has(k)) return;
      if (cmd !== 'seen' && !wide && weak(l.trim())) { faint++; return; }
      marks.push(`${k}\t${rest[0]}`); count.set(f, (count.get(f) ?? 0) + 1);
      n++; if (rows.length < (only.length ? 400 : 100)) rows.push(`  ${f}:${i + 1}\t${l.trim().slice(0, 100)}`);
    });
  }
  if (cmd === 'seen') {
    writeFileSync(seenPath, [existsSync(seenPath) ? readFileSync(seenPath, 'utf8').trimEnd() : 'ファイル\t行の印\t決まりではない理由', ...new Set(marks), ''].join('\n'));
    console.log(`${n}か所を「見た」にしました（${rest[0]}）`); process.exit(0);
  }
  console.log(`決定に入っていない条件や数値の候補: ${n}か所（「見た」にしたもの ${seen.size}種類を除く）${faint ? `。ほかに、空の確かめやエラー処理など ${faint}か所（--all を付けると出る）` : ''}`);
  if (n > 100 && !only.length) { console.log('ファイルごとの数（ファイル、/で終わるフォルダ、言葉を付けると絞れる）:'); [...count].sort((a, b) => b[1] - a[1]).slice(0, 60).forEach(([f, c]) => console.log(`  ${f}\t${c}`)); process.exit(0); }
  rows.forEach(r => console.log(r));
  if (n > rows.length) console.log(`  ほか${n - rows.length}か所`);
}
