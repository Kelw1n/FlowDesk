'use strict';
// One ordered WebRTC channel, one consented job, bounded in-flight data.
function fileTransfer({ api, active, show }) {
  let link,
    job,
    timer,
    lastOffer = 0,
    queue = Promise.resolve(),
    queued = 0;
  const ready = () => link?.readyState === 'open' && active();
  const control = (message) => {
    if (link?.readyState === 'open') link.send(JSON.stringify(message));
  };
  function touch(task) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (task === job) cancel('Другая сторона не отвечает');
    }, 90000);
  }
  function finish(text) {
    if (!job) return;
    const old = job;
    job = null;
    clearTimeout(timer);
    void api.file('cancel', old.id).catch(() => {});
    show(old, text, true);
  }
  function cancel(text = 'Передача отменена') {
    if (!job) return;
    const id = job.id;
    finish(text);
    try {
      control({ t: 'cancel', id });
    } catch {}
  }
  function progress(task) {
    touch(task);
    const now = Date.now();
    if (now - task.last < 160 && task.done !== task.size) return;
    task.last = now;
    show(
      task,
      Math.floor((task.done / Math.max(1, task.size)) * 100) +
        ' % · ' +
        (task.done / 1048576).toFixed(1) +
        ' из ' +
        (task.size / 1048576).toFixed(1) +
        ' МиБ',
    );
  }
  async function send() {
    if (!ready() || job) return;
    const task = (job = {
      id: crypto.randomUUID().replaceAll('-', ''),
      state: 'pick',
      done: 0,
      name: 'Выбор файла',
    });
    try {
      const meta = await api.file('pick', task.id);
      if (task !== job) return;
      if (!meta || meta.error) return finish(meta?.error || 'Отправка отменена');
      if (!ready()) return cancel();
      Object.assign(task, meta, { state: 'offered' });
      control({ t: 'offer', id: task.id, name: task.name, size: task.size });
      touch(task);
      show(task, 'Ожидаю согласия получателя…');
    } catch {
      if (job === task) cancel('Не удалось отправить файл');
    }
  }
  async function pump(task) {
    try {
      while (task === job && ready()) {
        if (link.bufferedAmount > 131072 || task.done - (task.confirmed || 0) >= 524288) {
          await new Promise((resolve) => setTimeout(resolve, 16));
          continue;
        }
        const block = await api.file('read', task.id);
        if (task !== job) return;
        if (!block || !ready()) return cancel('Чтение прервано');
        if (block.digest) {
          task.state = 'confirm';
          control({ t: 'end', id: task.id, digest: block.digest });
          show(task, 'Проверка у получателя…');
          return;
        }
        link.send(block.data);
        task.done += block.data.byteLength;
        progress(task);
      }
    } catch {
      if (job === task) cancel('Канал передачи прерван');
    }
  }
  async function receive(data) {
    if (!ready()) return;
    if (typeof data !== 'string') {
      const task = job;
      if (
        !task ||
        task.state !== 'receiving' ||
        !data.byteLength ||
        data.byteLength > 16384 ||
        task.done + data.byteLength > task.size
      )
        return cancel('Некорректный блок файла');
      const ok = await api.file('write', task.id, new Uint8Array(data));
      if (task !== job) return;
      if (!ok) return cancel('Не удалось записать файл');
      task.done += data.byteLength;
      progress(task);
      if (task.done - (task.acked || 0) >= 262144) {
        task.acked = task.done;
        control({ t: 'ack', id: task.id, done: task.done });
      }
      return;
    }
    if (data.length > 2048) return;
    const m = JSON.parse(data);
    if (!m || typeof m.id !== 'string' || !/^[a-f0-9]{32}$/.test(m.id)) return;
    if (m.t === 'offer') {
      if (job || Date.now() - lastOffer < 2000) return control({ t: 'cancel', id: m.id });
      lastOffer = Date.now();
      const task = (job = { id: m.id, state: 'asking', name: 'Входящий файл', done: 0 });
      touch(task);
      const meta = await api.file('accept', m.id, { name: m.name, size: m.size });
      if (task !== job) return;
      if (!meta || meta.error || !ready()) return cancel(meta?.error || 'Приём отменён');
      Object.assign(task, meta, { state: 'receiving' });
      control({ t: 'accept', id: task.id });
      progress(task);
      return;
    }
    if (!job || job.id !== m.id) return;
    if (m.t === 'cancel') return finish('Собеседник отменил передачу');
    if (
      m.t === 'ack' &&
      job.state === 'sending' &&
      Number.isSafeInteger(m.done) &&
      m.done > (job.confirmed || 0) &&
      m.done <= job.done
    ) {
      job.confirmed = m.done;
      return;
    }
    if (m.t === 'accept' && job.state === 'offered') {
      job.state = 'sending';
      void pump(job);
    } else if (m.t === 'end' && job.state === 'receiving') {
      const task = job;
      if (typeof m.digest !== 'string' || !/^[0-9a-f]{64}$/.test(m.digest))
        return cancel('Ошибка проверки');
      const ok = await api.file('finish', m.id, m.digest);
      if (job !== task) return;
      if (!ok) return cancel('Не удалось проверить и сохранить файл');
      finish('Файл проверен и сохранён');
      control({ t: 'saved', id: m.id });
    } else if (m.t === 'saved' && job.state === 'confirm') finish('Получатель сохранил файл');
  }
  function bind(channel, changed) {
    if (link === channel) return;
    cancel();
    link?.close();
    link = channel;
    queue = Promise.resolve();
    queued = 0;
    if (!link) return;
    link.binaryType = 'arraybuffer';
    link.onopen = changed;
    link.onclose = () => {
      if (channel === link) {
        finish('Канал передачи закрыт');
        changed();
      }
    };
    link.onmessage = (e) => {
      if (link !== channel || !ready()) return;
      if (++queued > 128) {
        cancel('Передача остановлена');
        channel.close();
        return;
      }
      queue = queue
        .then(() => channel === link && receive(e.data))
        .catch(() => {
          if (channel === link) cancel('Ошибка передачи');
        })
        .finally(() => {
          if (channel === link) queued--;
        });
    };
  }
  return { bind, send, cancel, ready };
}
if (typeof module !== 'undefined') module.exports = { fileTransfer };
