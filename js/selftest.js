// 画面の自己テスト。?mock=1&selftest=1 で開くと、模擬デバイスを相手にボタンを順に押して確かめる。
// 結果は画面の下と document.title（SELFTEST PASS / FAIL）に出る。
const $ = (s, el = document) => el.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000, what = '') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* まだ */ } await sleep(50); }
  throw new Error(`待ちきれない: ${what}（最後の表示: ${document.querySelector('#toast')?.textContent || ''}）`);
}

export async function run({ entries, getSession, store }) {
  window.confirm = () => true;
  window.prompt = (_m, d) => d;
  const out = document.createElement('pre');
  out.id = 'selftestResult';
  document.body.append(out);
  const results = [];
  const step = async (name, fn) => {
    try { await fn(); results.push(`✔ ${name}`); } catch (e) { results.push(`✖ ${name}: ${e.message}`); }
    out.textContent = results.join('\n');
  };
  const tab = (t) => $(`#tabs button[data-tab="${t}"]`).click();
  const act = (e, a) => e.card.querySelector(`[data-act="${a}"]`).click();
  const toastText = () => $('#toast').textContent;
  let e;

  await step('デバイスを追加して接続', async () => {
    $('#addDevice').click();
    await waitFor(() => entries.size === 1 && [...entries.values()][0].dev.connected && [...entries.values()][0].dev.info.partId, 8000, '接続');
    e = [...entries.values()][0];
    const lab = e.card.querySelector('input.label'); lab.value = 'P99_R'; lab.dispatchEvent(new Event('change'));
    if (!e.card.querySelector('.meta').textContent.includes('MAXM86161')) throw new Error('情報が表示されない');
  });
  await step('設定を書き込む', async () => { act(e, 'apply'); await waitFor(() => e.dev.settings, 5000, '設定'); });
  await step('波形を見る（品質の表が出る）', async () => {
    act(e, 'preview');
    await waitFor(() => e.ppg[0].length > 300 && e.card.querySelector('.quality-table table'), 8000, '波形');
    act(e, 'stop'); await waitFor(() => !e.dev.streaming, 5000, '停止');
  });
  await step('PC に記録して保存', async () => {
    act(e, 'record'); await waitFor(() => e.recorder?.active && e.recorder.frames > 50, 8000, '記録');
    act(e, 'record'); await waitFor(() => !e.recorder && toastText().includes('保存した'), 8000, '保存');
    if (!/抜けたフレーム 0/.test(toastText())) throw new Error(toastText());
  });
  await step('新しい実験を始める', async () => {
    tab('session');
    $('#sParticipant').value = 'P99'; $('#newSession').click();
    await waitFor(() => getSession()?.participant === 'P99', 3000, '実験');
    if (getSession().devices[0]?.label !== 'P99_R') throw new Error('デバイスの割り当てがない');
  });
  await step('同期タップとメモ', async () => {
    $('#syncStart').click(); $('#eventNote').value = 'テスト'; $('#addEvent').click();
    const ev = getSession().events.map((x) => x.type);
    if (!ev.includes('sync_tap') || !ev.includes('note')) throw new Error(ev.join(','));
    if (!$('#eventTable').textContent.includes('sync_tap')) throw new Error('一覧に出ない');
  });
  await step('フラッシュ記録の開始と停止', async () => {
    $('#flashStartAll').click(); await waitFor(() => e.dev.flashLogging, 10000, '開始');
    await sleep(800);
    $('#flashStopAll').click(); await waitFor(() => !e.dev.flashLogging, 10000, '停止');
    const ev = getSession().events.map((x) => x.type);
    if (!ev.includes('flash_start') || !ev.includes('flash_stop')) throw new Error(ev.join(','));
  });
  await step('キャリブレーション（短縮）', async () => {
    $('#calibText').value = '真顔,1\n笑う,1'; $('#calibText').dispatchEvent(new Event('change'));
    $('#calibRun').click();
    await waitFor(() => getSession().events.some((x) => x.type === 'calib_done'), 6000, '終わり');
    if (getSession().events.filter((x) => x.type === 'calib_start').length !== 2) throw new Error('区間の数');
  });
  await step('振り返りシート', async () => {
    tab('reflection');
    await waitFor(() => $('#rStart').value && $('#rEnd').value, 2000, '開始と終了の自動入力');
    $('#makeSlots').click();
    await waitFor(() => getSession().reflection.length >= 1, 2000, '枠');
    const sc = $('#reflectionTable input.score'); sc.value = '7'; sc.dispatchEvent(new Event('change', { bubbles: true }));
    $('#saveReflection').click();
    if (getSession().reflection[0].score !== '7') throw new Error('スコアが入らない');
  });
  await step('取り込み（フラッシュの BIN）', async () => {
    tab('import');
    const mock = window.__mockDevices[0];
    const f = new File([mock.flashFile], 'TEST_LOG.BIN');
    const dt = new DataTransfer(); dt.items.add(f);
    const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    $('#drop').dispatchEvent(ev);
    await waitFor(() => $('#importResult').textContent.includes('サンプル'), 90000, `結果（表示: ${toastText()}）`);
    if ($('#importResult').textContent.includes('サンプルが 0')) throw new Error($('#importResult').textContent);
  });
  await step('設定の画面（周波数を変えると見積もりが変わる）', async () => {
    tab('settings');
    const before = Number($('#flashHours').textContent);
    const sel = $('#f_sampleRate'); sel.value = '64'; sel.dispatchEvent(new Event('change'));
    const after = Number($('#flashHours').textContent);
    if (!(after > before * 1.8)) throw new Error(`${before} → ${after}`);
    sel.value = '128'; sel.dispatchEvent(new Event('change'));
    if (document.querySelectorAll('#form-settings .field, #form-algorithm .field').length < 50) throw new Error('項目が足りない');
    if (!$('#form-settings legend').textContent.includes('PPG Configuration')) throw new Error('公式ソフトの区分になっていない');
    if ($('#tab-settings .dirty').hidden) throw new Error('未書き込みの表示が出ない');
    $('#tab-settings [data-cmd="apply"]').click();
    await waitFor(() => $('#tab-settings .dirty').hidden, 8000, '書き込み後に未書き込みの表示が消える');
  });
  await step('Algorithm のタブ', async () => {
    tab('algorithm');
    if (!$('#form-algorithm').textContent.includes('WHRM')) throw new Error('区分がない');
  });
  await step('Registers: すべて読む、ビットを切り替えて書く、System', async () => {
    tab('registers');
    $('#regDevice').value = e.dev.id;
    $('#regReadAll').click();
    await waitFor(() => $('#regView').textContent.includes('PART_ID=54'), 20000, '部品番号 0x36 が読める');
    const tr = document.querySelector('tr.bits[data-key="4:35"]');   // LED1 PA (0x23)
    tr.querySelector('td.bit[data-bit="0"]').click();
    const mock = window.__mockDevices[0];
    const before = mock.optical[0x23];
    document.querySelector('button[data-act="regWrite"][data-key="4:35"]').click();
    await waitFor(() => mock.optical[0x23] === (before ^ 1), 5000, 'ビットを切り替えて書いた値がデバイスに入る');
    $('#regMap').value = 'sys'; $('#regMap').dispatchEvent(new Event('change'));
    await waitFor(() => $('#regView').textContent.includes('NRF_RTCPRESCALE'), 2000, 'System');
    if ($('#regView .sysval').value !== '31') throw new Error('RTC のプリスケーラが読めていない: ' + $('#regView .sysval').value);
    $('#regMap').value = '0'; $('#regMap').dispatchEvent(new Event('change'));
  });
  await step('LED 電流の自動調整', async () => {
    tab('devices');
    act(e, 'tune');
    await waitFor(() => toastText().includes('LED 電流を調整した'), 60000, '調整');
  });
  await step('2 台を同時に接続して波形を受ける', async () => {
    tab('devices');
    $('#addDevice').click();
    await waitFor(() => entries.size === 2 && [...entries.values()][1].dev.connected, 8000, '2 台目');
    const [a, b] = [...entries.values()];
    const lab = b.card.querySelector('input.label'); lab.value = 'P99_L'; lab.dispatchEvent(new Event('change'));
    a.ppg[0].clear(); b.ppg[0].clear();
    act(a, 'preview'); act(b, 'preview');
    await waitFor(() => a.ppg[0].length > 200 && b.ppg[0].length > 200, 10000, '両方の波形');
    act(a, 'stop'); act(b, 'stop');
    await waitFor(() => !a.dev.streaming && !b.dev.streaming, 6000, '両方の停止');
    if (getSession().devices.length !== 2) throw new Error('実験への割り当てが 2 台にならない');
  });
  if (/Android/i.test(navigator.userAgent)) {
    await step('スマホ: ブラウザの中に保存し、実験を zip で書き出す', async () => {
      if (!store.ready || !['opfs', 'idb'].includes(store.kind)) throw new Error(`保存先が ${store.kind}`);
      await sleep(800);
      tab('session');
      const { blob, count } = await store.zipFolder(getSession() ? `${getSession().created.slice(0, 10).replace(/-/g, '')}_P99` : '');
      const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
      if (count < 3 || head[0] !== 0x50 || head[1] !== 0x4b) throw new Error(`ファイル数 ${count}`);
      $('#exportZip').click();
      await waitFor(() => /zip に書き出した/.test(toastText()), 90000, '書き出しの表示');
      await sleep(3000);
      await waitFor(async () => (await store.folders()).length > 0 && $('#storedSessions').textContent.includes('P99'), 30000, '保存した実験の一覧');
      for (const t of ['devices', 'settings', 'algorithm', 'registers', 'session', 'reflection', 'import', 'log']) {
        tab(t); await sleep(100);
        if (document.documentElement.scrollWidth > window.innerWidth + 2) {
          const wide = [...document.querySelectorAll('#tab-' + t + ' *, header *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 2 && !el.closest('.regsec, .tablewrap, nav'))
            .slice(0, 4).map((el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${[...el.classList].join('.')}(${Math.round(el.getBoundingClientRect().right)})`);
          throw new Error(`${t} の画面が横にはみ出している: ${document.documentElement.scrollWidth} > ${window.innerWidth} ${wide.join(' ')}`);
        }
      }
    });
  }
  const ok = results.every((r) => r.startsWith('✔'));
  document.title = ok ? 'SELFTEST PASS' : 'SELFTEST FAIL';
  out.textContent = `${document.title}\n${results.join('\n')}`;
}
