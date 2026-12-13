/* AYRIKDESIGN CLOUD — live panel client.
   Reads only from /api/state (same origin). Never stores data or credentials. */
(function () {
  'use strict';

  var buttons = Array.prototype.slice.call(document.querySelectorAll('.nav button'));
  var views = Array.prototype.slice.call(document.querySelectorAll('.view'));
  var titles = {
    overview: ['نمای کلی', 'وضعیت واقعی زیرساخت و تیم — خوانده‌شده از OpenMausBot.'],
    agents: ['عامل‌ها', 'پنج عامل AYRIK CORE؛ نام، وضعیت و آمار هرکدام از دادهٔ واقعی.'],
    tasks: ['وظایف', 'وظایف واگذارشده به عامل‌ها و نتیجهٔ هر اجرا.'],
    memory: ['حافظه', 'شمار فایل‌ها و حجم حافظهٔ هر عامل؛ متن خصوصی نمایش داده نمی‌شود.'],
    connections: ['اتصالات', 'پل دادهٔ زنده، سرور، تلگرام، اینستاگرام و حفاظت پنل.'],
    monitor: ['نظارت', 'سلامت منبع داده، وظایف در جریان و خطاهای ۲۴ ساعت گذشته.'],
    reports: ['گزارش‌ها', 'گزارش‌های واقعی عامل‌ها و نتیجهٔ اجراها.']
  };

  var STATUS = {
    active: { label: 'در حال اجرا', cls: 'ready' },
    ready: { label: 'آماده', cls: 'info' },
    idle: { label: 'آماده', cls: 'info' },
    error: { label: 'نیازمند بررسی', cls: 'warn' }
  };

  var KIND = {
    done: 'پایان کار',
    incident: 'مشکل',
    'routine-failed': 'خطای روتین',
    brief: 'خلاصهٔ روز',
    notice: 'اطلاع',
    task: 'نتیجهٔ وظیفه'
  };

  var last = null;
  var modeNow = 'live';

  function byId(id) { return document.getElementById(id); }

  function fa(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'.charAt(Number(d)); });
  }

  function setText(id, text) {
    var node = byId(id);
    if (node) node.textContent = text;
  }

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function fmtDate(value) {
    if (!value) return '—';
    try {
      return new Intl.DateTimeFormat('fa-IR', {
        dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Tehran'
      }).format(new Date(value));
    } catch (err) { return '—'; }
  }

  function fmtBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return fa(n) + ' بایت';
    if (n < 1024 * 1024) return fa((n / 1024).toFixed(1)) + ' کیلوبایت';
    return fa((n / (1024 * 1024)).toFixed(1)) + ' مگابایت';
  }

  function pill(text, cls) {
    var node = make('span', 'pill ' + (cls || ''));
    node.appendChild(make('span', 'dot'));
    node.appendChild(document.createTextNode(text));
    return node;
  }

  function setLive(mode, text) {
    var chip = byId('live-chip');
    if (!chip) return;
    chip.classList.remove('live', 'down');
    if (mode === 'live') chip.classList.add('live');
    if (mode === 'down') chip.classList.add('down');
    setText('live-text', text);
  }

  function setRowPill(rowId, label, cls) {
    var row = byId(rowId);
    if (!row) return;
    var end = row.querySelector('.r-end');
    if (!end) return;
    clear(end);
    end.className = 'r-end';
    end.appendChild(pill(label, cls));
  }

  function agentName(id) {
    if (!last) return '—';
    for (var i = 0; i < last.agents.length; i++) {
      if (last.agents[i].id === id) return last.agents[i].name;
    }
    return '—';
  }

  function renderAgents(state) {
    var grid = byId('agents-grid');
    if (!grid) return;
    clear(grid);
    state.agents.forEach(function (agent) {
      var card = make('div', 'card');
      var top = make('div', 'card-top');
      var avatar = make('div', 'avatar', (agent.name || '?').charAt(0).toUpperCase());
      var st = STATUS[agent.status] || STATUS.idle;
      top.appendChild(avatar);
      top.appendChild(pill(st.label, st.cls));
      card.appendChild(top);
      card.appendChild(make('h3', '', agent.name || 'بدون نام'));
      card.appendChild(make('p', '', agent.description || agent.title || ''));
      if (agent.currentTask) {
        var current = make('p', 'sub-inline', 'در حال اجرا: ' + agent.currentTask);
        current.style.marginTop = '7px';
        current.style.color = 'var(--amber)';
        card.appendChild(current);
      }
      var meta = make('div', 'agent-meta');
      var parts = [
        ['وظیفه', fa(agent.openTasks || 0) + ' / ' + fa(agent.tasksTotal || 0)],
        ['گفتگو', fa(agent.threadCount || 0)],
        ['گزارش', fa((agent.doneTasks || 0) + (agent.failedTasks || 0))],
        ['حافظه', fa(agent.memoryFiles || 0)]
      ];
      parts.forEach(function (part) {
        var chip = make('span');
        chip.appendChild(make('b', '', part[1] + ' '));
        chip.appendChild(document.createTextNode(part[0]));
        meta.appendChild(chip);
      });
      card.appendChild(meta);
      grid.appendChild(card);
    });
    setText('agents-foot', 'آخرین خواندن دادهٔ واقعی: ' + fmtDate(state.generatedAt) + ' · تیم ' + state.team);
  }

  function renderTasks(state) {
    var box = byId('tasks-live');
    if (!box) return;
    clear(box);
    var tasks = state.tasks || [];
    setText('tasks-sub', fa(tasks.length) + ' وظیفه · ' + fa(state.totals.openTasks || 0) + ' در جریان');
    if (!tasks.length) {
      var empty = make('div', 'empty');
      empty.appendChild(make('div', 'empty-ico', '☑'));
      empty.appendChild(make('b', '', 'هیچ وظیفه‌ای ثبت نشده است'));
      empty.appendChild(make('p', '', 'وقتی کاری به یکی از پنج عامل واگذار شود، وضعیت و نتیجهٔ آن همین‌جا نمایش داده می‌شود.'));
      box.appendChild(empty);
      return;
    }
    var rows = make('div', 'rows');
    tasks.slice(0, 30).forEach(function (task) {
      var st = task.status === 'running' ? STATUS.active
        : task.status === 'completed' ? { label: 'تمام‌شده', cls: 'ready' }
        : task.status === 'failed' ? { label: 'ناموفق', cls: 'warn' }
        : { label: task.status, cls: 'off' };
      var row = make('div', 'row');
      row.appendChild(make('span', 'r-icon', task.status === 'failed' ? '✕' : task.status === 'running' ? '▶' : '☑'));
      var main = make('span', 'r-main');
      main.appendChild(make('span', 'r-title truncate', task.title || 'بدون عنوان'));
      var sub = make('span', 'r-sub');
      sub.textContent = agentName(task.assigneeBotId) + ' · ' + fmtDate(task.createdAt);
      main.appendChild(sub);
      if (task.result) {
        var result = make('span', 'r-sub truncate', task.result);
        result.style.marginTop = '3px';
        main.appendChild(result);
      }
      row.appendChild(main);
      var end = make('span', 'r-end');
      end.appendChild(pill(st.label, st.cls));
      row.appendChild(end);
      rows.appendChild(row);
    });
    box.appendChild(rows);
  }

  function renderReports(state) {
    var box = byId('reports-live');
    if (!box) return;
    clear(box);

    var items = (state.reports || []).map(function (report) {
      return {
        at: report.at,
        kind: report.kind,
        by: report.botName || 'عامل',
        title: report.title || 'گزارش',
        body: report.body || ''
      };
    });

    (state.tasks || []).forEach(function (task) {
      if (task.status !== 'completed' && task.status !== 'failed') return;
      items.push({
        at: task.finishedAt || task.createdAt,
        kind: 'task',
        by: agentName(task.assigneeBotId),
        title: task.status === 'completed' ? 'وظیفه انجام شد' : 'وظیفه ناموفق بود',
        body: task.title + (task.result ? ' — ' + task.result : '')
      });
    });

    items.sort(function (a, b) {
      return new Date(b.at || 0) - new Date(a.at || 0);
    });

    setText('reports-sub', fa(items.length) + ' گزارش');
    if (!items.length) {
      var empty = make('div', 'empty');
      empty.appendChild(make('div', 'empty-ico', '▤'));
      empty.appendChild(make('b', '', 'گزارشی وجود ندارد'));
      empty.appendChild(make('p', '', 'گزارش‌های عامل‌ها و نتیجهٔ وظایف، به‌محض ثبت در OpenMausBot، همین‌جا نمایش داده می‌شوند.'));
      box.appendChild(empty);
      return;
    }

    var rows = make('div', 'rows');
    items.slice(0, 30).forEach(function (item) {
      var row = make('div', 'row');
      row.appendChild(make('span', 'r-icon', '▤'));
      var main = make('span', 'r-main');
      var head = make('div', 'report-title');
      head.appendChild(make('span', 'r-title', item.title));
      head.appendChild(make('span', 'sub-inline', (KIND[item.kind] || item.kind) + ' · ' + fmtDate(item.at)));
      main.appendChild(head);
      main.appendChild(make('div', 'report-body', item.body || 'بدون متن'));
      var sub = make('div', 'r-sub', 'توسط ' + item.by);
      main.appendChild(sub);
      row.appendChild(main);
      rows.appendChild(row);
    });
    box.appendChild(rows);
  }

  function renderMemory(state) {
    var box = byId('memory-list');
    if (!box) return;
    clear(box);
    var totalFiles = state.totals.memoryFiles || 0;
    setText('memory-sub', fa(totalFiles) + ' فایل حافظه · ' + fmtBytes(state.agents.reduce(function (sum, a) { return sum + (a.memoryBytes || 0); }, 0)));

    state.agents.forEach(function (agent) {
      var row = make('div', 'row');
      row.appendChild(make('span', 'r-icon', '◍'));
      var main = make('span', 'r-main');
      main.appendChild(make('span', 'r-title', agent.name));
      main.appendChild(make('span', 'r-sub', agent.memoryFiles ? ('آخرین به‌روزرسانی: ' + fmtDate(agent.memoryUpdatedAt)) : 'هنوز فایل حافظه‌ای برای این عامل ساخته نشده'));
      row.appendChild(main);
      var end = make('span', 'r-end');
      end.appendChild(pill(fa(agent.memoryFiles) + ' فایل · ' + fmtBytes(agent.memoryBytes), agent.memoryFiles ? 'info' : 'off'));
      row.appendChild(end);
      box.appendChild(row);
    });

    if (!state.agents.length) {
      var empty = make('div', 'empty');
      empty.appendChild(make('b', '', 'عاملی برای خواندن حافظه نیست'));
      box.appendChild(empty);
    }
  }

  function renderMonitor(state) {
    var box = byId('monitor-box');
    if (!box) return;
    clear(box);
    var inner = make('div');
    var ok = state.health && state.health.databases;
    inner.appendChild(make('b', '', ok ? 'منبع داده سالم است' : 'خواندن داده با خطا روبه‌رو شد'));
    if (modeNow === 'snapshot') {
      inner.appendChild(make('p', '', 'این نسخه روی میزبان استاتیک از آخرین وضعیت ثبت‌شده می‌خواند؛ برای دادهٔ زنده، پنل باید روی سرور اجرا شود. زمان ثبت: ' + fmtDate(state.generatedAt) + '.'));
    } else {
      inner.appendChild(make('p', '', ok
        ? 'وضعیت از پایگاه‌دادهٔ OpenMausBot خوانده شد؛ زمان پاسخ ' + fa(state.latencyMs || 0) + ' میلی‌ثانیه. سرور ابری هنوز متصل نیست.'
        : ((state.health && state.health.errors && state.health.errors.join(' · ')) || 'دسترسی به پایگاه‌داده برقرار نشد.')));
    }
    box.appendChild(inner);

    var db = byId('mon-db');
    if (db) { clear(db); db.className = 'r-end'; db.appendChild(pill(ok ? 'سالم' : 'خطا', ok ? 'ready' : 'warn')); }

    var open = byId('mon-open');
    if (open) { clear(open); open.className = 'r-end'; open.appendChild(pill(fa(state.totals.openTasks || 0), state.totals.openTasks ? 'info' : 'off')); }

    var failed = byId('mon-failed');
    if (failed) { clear(failed); failed.className = 'r-end'; failed.appendChild(pill(fa(state.totals.failed24h || 0), state.totals.failed24h ? 'warn' : 'off')); }

    var sync = byId('mon-sync');
    if (sync) { clear(sync); sync.className = 'r-end'; sync.appendChild(pill(fmtDate(state.generatedAt), 'info')); }

    setText('monitor-sub', ok
      ? (modeNow === 'snapshot' ? 'آخرین وضعیت ثبت‌شده' : 'دادهٔ زنده · ' + fa(state.latencyMs) + 'ms')
      : 'خطا در خواندن داده');
  }

  function renderOverview(state) {
    setText('stat-agents', fa(state.totals.agents || 0));
    setText('stat-agents-hint', 'ساخته‌شده در ' + state.team);
    setText('stat-tasks', fa(state.totals.openTasks || 0));
    setText('stat-tasks-hint', state.totals.openTasks ? 'در حال اجرا روی عامل‌ها' : 'بدون اجرای در جریان');
    setText('stat-connections', '۱');
    setText('stat-reports', fa(state.totals.reports24h || 0));
    setText('stat-reports-hint', state.totals.reports24h ? 'از دادهٔ واقعی تیم' : 'بدون گزارش در ۲۴ ساعت');

    setRowPill('conn-api', modeNow === 'snapshot' ? 'ثبت‌شده' : 'متصل', modeNow === 'snapshot' ? 'info' : 'ready');
    setText('connections-sub', modeNow === 'snapshot' ? 'آخرین وضعیت ثبت‌شده' : '۱ فعال · ۴ در انتظار');

    var progress = byId('progress');
    if (progress) progress.style.width = '57%';
  }

  function apply(state, mode) {
    last = state;
    modeNow = mode === 'snapshot' ? 'snapshot' : 'live';
    if (modeNow === 'snapshot') {
      setLive('live', 'وضعیت ثبت‌شده');
      setText('sync-chip', 'آخرین ثبت: ' + fmtDate(state.generatedAt));
      setText('footer-source', 'پنل خصوصی · آخرین وضعیت ثبت‌شده از OpenMausBot');
    } else {
      setLive('live', 'دادهٔ زنده متصل');
      setText('sync-chip', 'آخرین همگام‌سازی: ' + fmtDate(state.generatedAt));
      setText('footer-source', 'پنل خصوصی · منبع دادهٔ زنده: OpenMausBot');
    }
    renderOverview(state);
    renderAgents(state);
    renderTasks(state);
    renderReports(state);
    renderMemory(state);
    renderMonitor(state);
  }

  function offline() {
    setLive('down', 'منبع داده قطع است');
    setText('sync-chip', 'آخرین همگام‌سازی: —');
    setRowPill('conn-api', 'قطع', 'warn');
    setText('connections-sub', '۰ فعال · ۵ در انتظار');
    setText('footer-source', 'پنل خصوصی · منتظر اتصال به منبع داده');
    setText('tasks-sub', 'منبع داده در دسترس نیست');
    setText('reports-sub', 'منبع داده در دسترس نیست');
    setText('memory-sub', 'منبع داده در دسترس نیست');
    setText('monitor-sub', 'منبع داده در دسترس نیست');
    var box = byId('monitor-box');
    if (box) {
      clear(box);
      var inner = make('div');
      inner.appendChild(make('b', '', 'پنل به منبع داده وصل نیست'));
      inner.appendChild(make('p', '', 'سرور پنل را روی همین کامپیوتر اجرا کن تا وضعیت واقعی عامل‌ها خوانده شود. پنل منتشرشده روی میزبان استاتیک بدون این سرور فقط رابط است.'));
      var retry = make('button', 'hero-btn secondary', 'تلاش دوباره');
      retry.type = 'button';
      retry.style.marginTop = '12px';
      retry.style.border = '1px solid var(--line)';
      retry.style.background = 'rgba(255,255,255,.05)';
      retry.style.color = 'var(--text)';
      retry.style.padding = '8px 14px';
      retry.style.borderRadius = '9px';
      retry.addEventListener('click', refresh);
      inner.appendChild(retry);
      box.appendChild(inner);
    }
    setRowPill('mon-db', 'قطع', 'warn');
    setRowPill('mon-open', '—', 'off');
    setRowPill('mon-failed', '—', 'off');
    setRowPill('mon-sync', '—', 'off');
  }

  function fetchState(path) {
    return fetch(path, { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (data) {
        if (!data || !data.ok) throw new Error((data && data.error) || 'bad payload');
        return data;
      });
  }

  function refresh() {
    if (!window.fetch) { offline(); return; }
    fetchState('api/state')
      .then(function (data) { apply(data, 'live'); })
      .catch(function () {
        fetchState('api/state.json')
          .then(function (data) { apply(data, 'snapshot'); })
          .catch(offline);
      });
  }

  function show(id, push) {
    if (!titles[id]) id = 'overview';
    buttons.forEach(function (button) {
      var on = button.dataset.view === id;
      button.classList.toggle('active', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    views.forEach(function (view) {
      view.classList.toggle('active', view.id === 'view-' + id);
    });
    setText('page-title', titles[id][0]);
    setText('page-sub', titles[id][1]);
    if (push && location.hash !== '#' + id) {
      try { history.replaceState(null, '', '#' + id); } catch (err) { /* file:// */ }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  buttons.forEach(function (button) {
    button.addEventListener('click', function () { show(button.dataset.view, true); });
  });

  var start = (location.hash || '').replace('#', '');
  show(titles[start] ? start : 'overview', false);

  requestAnimationFrame(function () {
    var bar = byId('progress');
    if (bar) bar.style.width = '57%';
  });

  refresh();
  setInterval(function () {
    if (!document.hidden) refresh();
  }, 30000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refresh();
  });
})();
