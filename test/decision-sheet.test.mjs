// 画面を Edge で開き、人がするように選んだり書いたりして、送る文を確かめる
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const EDGE = process.env.EDGE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const option = (label, more) => ({ label, effect: `${label}の結果`, send: `${label}にします。`, ...more });
const data = {
  title: 't', sendTitle: '次の形で進めます。', summary: 's',
  questions: [
    { question: '作る？', options: [option('作る'), option('作らない', { stop: true })], why: 'w', weak: 'k' },
    { question: 'どれを載せる？', options: [option('全部'), option('一部'), option('なし')], why: 'w', weak: 'k' },
    { question: 'だれが残す？', options: [option('利用者'), option('アプリ')], why: 'w', weak: 'k' },
  ],
  fixed: ['PDFで出す'], terms: {},
};

const cases = [];
const results = [];

// 起動が遅いので Edge は1回だけ開き、試しごとに別の枠（iframe）へ同じ画面を入れる
function openAll() {
  const template = readFileSync(new URL('../decision-sheet/template.html', import.meta.url), 'utf8');
  const tools = `
    const pick = (q, n) => document.getElementsByName('q' + q)[n].click();
    const last = q => document.getElementsByName('q' + q).length - 1;
    const write = (q, text) => { const t = document.getElementById('other' + q); t.value = text; t.dispatchEvent(new Event('input', { bubbles: true })); };
    const chosen = q => [...document.getElementsByName('q' + q)].findIndex(r => r.checked);
    const text = () => document.getElementById('text').textContent, left = () => document.getElementById('left').textContent;`;
  const frames = cases.map((steps, i) => template
    .replace(/(id="data">)[\s\S]*?(<\/script>)/, (_, a, b) => a + JSON.stringify(data) + b)
    .replace('</body>', () => `<script>{${tools}
      let out; try { out = (() => {${steps}})(); } catch (e) { out = { error: String(e) }; }
      parent.document.getElementById('out${i}').textContent = encodeURIComponent(JSON.stringify(out));
    }</script></body>`));
  const attr = html => html.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const dir = mkdtempSync(join(tmpdir(), 'sheet-'));
  try {
    const page = join(dir, 'page.html');
    writeFileSync(page, '<!DOCTYPE html><meta charset="utf-8">' + frames.map((_, i) => `<pre id="out${i}"></pre>`).join('') + frames.map(f => `<iframe srcdoc="${attr(f)}"></iframe>`).join(''));
    const dom = execFileSync(EDGE, ['--headless', '--disable-gpu', `--user-data-dir=${join(dir, 'p')}`, '--dump-dom', pathToFileURL(page).href], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000, maxBuffer: 1e8 });
    cases.forEach((_, i) => { results[i] = JSON.parse(decodeURIComponent(new RegExp(`<pre id="out${i}">([^<]*)<`).exec(dom)[1])); });
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
}

function sheet(name, steps, check) {
  const i = cases.push(steps) - 1;
  test(name, () => { assert.equal(results[i].error, undefined); check(results[i]); });
}

describe('決めることの画面', () => {
  before(openAll);

  sheet('どの問いにも「どれも違う」が付き、書き始めると選ばれて、問いと一緒に送る文に入る', `const n = [last(0), last(1), last(2)]; write(1, '前提が違う。先に対象を決めたい'); return { n, chosen: chosen(1), text: text(), left: left() };`, r => {
    assert.deepEqual(r.n, [2, 3, 2]);
    assert.equal(r.chosen, 3);
    assert.match(r.text, /どれを載せる？[^\n]*前提が違う。先に対象を決めたい/);
    assert.match(r.left, /2/);
  });

  sheet('「どれも違う」を選んでも、書くまでは答えていない問いとして数える', `pick(0, 0); pick(1, last(1)); pick(2, 0); const empty = left(); write(1, '  '); const blank = left(); write(1, '対象が違う'); return { empty, blank, done: left() };`, r => {
    assert.match(r.empty, /1/);
    assert.match(r.blank, /1/);
    assert.match(r.done, /全部決まりました/);
  });

  sheet('ほかの答えに選び直すと、書いた文は送る文に入らない', `write(1, '前提が違う'); pick(1, 1); return { text: text() };`, r => {
    assert.match(r.text, /一部にします。/);
    assert.doesNotMatch(r.text, /前提が違う/);
  });

  sheet('残りを推す答えにしても、選んだ答えと書いた文は残る', `pick(2, 1); write(1, '前提が違う'); document.getElementById('all').click(); return { c: [chosen(0), chosen(1), chosen(2)], text: text(), left: left() };`, r => {
    assert.deepEqual(r.c, [0, 3, 1]);
    assert.match(r.text, /作るにします。[\s\S]*前提が違う[\s\S]*アプリにします。/);
    assert.match(r.left, /全部決まりました/);
  });

  sheet('聞かずに進めることは画面と送る文に残り、後で決めることの欄はない', `const page = document.querySelector('main').textContent; document.getElementById('all').click(); return { page, text: text() };`, r => {
    assert.match(r.page, /聞かずに、こう進める/);
    assert.match(r.text, /PDFで出す/);
    assert.doesNotMatch(r.page, /後で決めること/);
  });

  sheet('「やらない」を選ぶと、ほかの問いは要らなくなる', `write(1, '前提が違う'); pick(0, 1); return { text: text(), left: left() };`, r => {
    assert.match(r.left, /決まりました/);
    assert.match(r.text, /作らないにします。/);
    assert.doesNotMatch(r.text, /前提が違う/);
  });
});
