window.setTimeout(function () {
  'use strict';

  const timeout = 10000;
  const started = new Date().toISOString();
  const rows = new Map();
  const report = document.getElementById('report');
  const phase = document.getElementById('phase');
  const copy = document.getElementById('copy');
  phase.setAttribute('data-running','');
  const details = [];
  const assets = [
    ['Telegram SDK', 'https://telegram.org/js/telegram-web-app.js'],
    ['Supabase SDK', 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js',
      'sha384-uteMfOloLDGt042uDz+xHGF3ym63/WQ6rFq7murQRG8Ih7QrXGEGNtWd8688sb4O'],
    ['Синхронизация комнат', '/assets/room-watch-reliability.js'],
    ['Аккаунты', '/assets/account-continuity.js'],
    ['Хранилище прогресса', '/assets/resume-storage.js'],
    ['Сообщения', '/assets/direct-messages.js?v=stable-inbox'],
    ['YouTube API', 'https://www.youtube.com/iframe_api'],
    ['VK Видео API', 'https://vkvideo.ru/js/api/videoplayer.js'],
  ];

  function nav() {
    const n = performance.getEntriesByType('navigation')[0];
    if (!n) return 'Тайминги диагностики недоступны.';
    const fields = [];
    if (n.responseStart > 0) fields.push('TTFB ' + Math.round(n.responseStart - n.startTime) + ' мс');
    if (n.responseEnd > 0) fields.push('до конца документа ' + Math.round(n.responseEnd - n.startTime) + ' мс');
    if (n.decodedBodySize > 0) fields.push('декодировано ' + n.decodedBodySize + ' Б');
    if (/^[a-z0-9./-]{1,24}$/i.test(n.nextHopProtocol)) fields.push(n.nextHopProtocol);
    return 'Навигация диагностики: ' + (fields.join(' · ') || 'метрики скрыты');
  }

  function render() {
    const pending = [...rows.values()].filter(row => !row.done).length;
    phase.textContent = pending ? 'Осталось проверок: ' + pending : 'Проверки завершены.';
    report.textContent = ['LOOPA · диагностика', 'UTC ' + started, nav(), '',
      ...[...rows].map(([name, row]) => name + ': ' + (row.text || 'проверяем…')),
      ...(details.length ? ['', ...details] : [])].join('\n');
  }

  function probe(name, fn) {
    const row = {done:false, text:''};
    rows.set(name, row);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    return Promise.resolve().then(() => fn(ctrl.signal, progress => {
      row.text = progress;
      render();
    })).then(text => { row.text = text; }).catch(() => {
      row.text = (row.text ? row.text + ' · ' : '') +
        (ctrl.signal.aborted ? 'тайм-аут ' + timeout / 1000 + ' с' : 'сетевая ошибка, CORS или блокировка');
    }).finally(() => {
      clearTimeout(timer);
      row.done = true;
      render();
    });
  }

  function responseFacts(res, url) {
    const fields = ['HTTP ' + res.status];
    const ray = res.headers.get('cf-ray');
    const encoding = res.headers.get('content-encoding');
    const length = res.headers.get('content-length');
    if (/^[a-f0-9]{12,32}-[A-Z0-9]{3,6}$/i.test(ray || '')) fields.push('CF-Ray ' + ray);
    if (/^(gzip|br|zstd|deflate|identity)$/i.test(encoding || '')) fields.push(encoding);
    if (/^\d{1,12}$/.test(length || '')) fields.push('Content-Length ' + length + ' Б');
    const timings = performance.getEntriesByName(new URL(url, location.href).href, 'resource');
    const timing = timings[timings.length - 1];
    if (timing) {
      if (/^[a-z0-9./-]{1,24}$/i.test(timing.nextHopProtocol)) fields.push(timing.nextHopProtocol);
      if (timing.responseStart > 0 && timing.startTime <= timing.responseStart) {
        fields.push('TTFB ' + Math.round(timing.responseStart - timing.startTime) + ' мс');
      }
      if (timing.encodedBodySize > 0) fields.push('сжатое тело ' + timing.encodedBodySize + ' Б');
    }
    return fields.join(' · ');
  }

  let resolveMain;
  const main = new Promise(resolve => { resolveMain = resolve; });

  async function fetchProbe(url, signal, progress, options = {}) {
    const start = performance.now();
    const res = await fetch(url, { cache:'no-store', credentials:'omit', signal, method:options.method || 'GET' });
    const headers = Math.round(performance.now() - start);
    let size = 0;
    let body = '';
    let lastProgress = 0;
    const decoder = options.keep ? new TextDecoder() : null;
    const receivedHeaders = responseFacts(res, url) + ' · до заголовков ' + headers + ' мс';
    progress(receivedHeaders);
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 4000000) {
          void reader.cancel();
          return 'ответ превышает лимит диагностики · прочитано ' + size + ' Б';
        }
        if (decoder) body += decoder.decode(chunk.value, {stream:true});
        if (performance.now() - lastProgress > 180) {
          progress(receivedHeaders + ' · получено ' + size + ' Б');
          lastProgress = performance.now();
        }
      }
      if (decoder) body += decoder.decode();
    } else {
      const bytes = await res.arrayBuffer();
      size = bytes.byteLength;
      if (decoder && size <= 4000000) body = decoder.decode(bytes);
    }
    const end = Math.round(performance.now() - start);
    const facts = responseFacts(res, url) + ' · до заголовков ' + headers + ' мс · полностью ' + end +
      ' мс · декодировано ' + size + ' Б';
    return options.finish ? facts + options.finish(res, body) : facts;
  }

  // Both frame modes are opaque sandboxes. They have no access to this page's storage.
  function isolated(html, signal, accept, progress) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.setAttribute('sandbox', 'allow-scripts');
      function finish(error, value) {
        window.removeEventListener('message', message);
        signal.removeEventListener('abort', stop);
        frame.remove();
        if (error) reject(error);
        else resolve(value);
      }
      function stop() { finish(new Error('timeout')); }
      function message(event) {
        if (event.source !== frame.contentWindow || typeof event.data !== 'string') return;
        const result = accept(event.data);
        if (result && result.progress) progress(result.progress);
        else if (result) finish(null, result.text);
      }
      if (signal.aborted) return stop();
      window.addEventListener('message', message);
      signal.addEventListener('abort', stop, {once:true});
      frame.srcdoc = html;
      document.body.append(frame);
    });
  }

  const sdkMessages = {
    loaded:'скрипт загрузился и выполнился',
    blocked:'скрипт не загрузился',
    exception:'была ошибка выполнения JavaScript',
    missing:'скрипт загрузился, ожидаемый объект SDK отсутствует',
  };

  function sdk(url, integrity, signal, progress) {
    const script = '<!doctype html><scr'+'ipt>var failed=false;'+
      'onerror=function(){failed=true;};onunhandledrejection=function(){failed=true;};'+
      'var s=document.createElement("script");s.src='+JSON.stringify(url)+';'+
      (integrity ? 's.integrity='+JSON.stringify(integrity)+';s.crossOrigin="anonymous";' : '')+
      's.onerror=function(){parent.postMessage("blocked","*");};'+
      's.onload=function(){setTimeout(function(){parent.postMessage(failed?"exception":('+
      (url.includes('telegram.org') ? '!!window.Telegram&&!!Telegram.WebApp' :
        integrity ? '!!window.supabase&&typeof supabase.createClient==="function"' : 'true')+
      ')?"loaded":"missing","*");},120);};document.head.appendChild(s);</scr'+'ipt>';
    const start = performance.now();
    return isolated(script, signal, value => Object.prototype.hasOwnProperty.call(sdkMessages, value) ? {
      text:sdkMessages[value] + (integrity && value === 'blocked' ? ' или не прошёл SRI' : '') +
        ' · ' + Math.round(performance.now() - start) + ' мс'
    } : null, progress);
  }

  const runtimeMessages = {
    'runtime:loaded':'основной JS дошёл до app-ready',
    'runtime:error':'ошибка выполнения JS',
    'runtime:promise':'необработанная ошибка Promise',
    'runtime:csp':'CSP заблокировала скрипт',
    'runtime:dependency':'ошибка загрузки обязательного скрипта',
    'runtime:no-hook':'страница загрузилась, отметка app-ready отсутствует',
  };

  function runtime(html, signal, progress) {
    const observer = '<scr'+'ipt>(function(){'+
      'var send=function(s){parent.postMessage("runtime:"+s,"*");};'+
      'var faults={};var done=function(key){if(!faults[key]){faults[key]=1;send(key);}};'+
      'addEventListener("error",function(e){if(e.target&&e.target.tagName==="SCRIPT")done("dependency");'+
      'else if(e instanceof ErrorEvent)done("error");},true);'+
      'addEventListener("unhandledrejection",function(){done("promise");});'+
      'document.addEventListener("securitypolicyviolation",function(e){if(/^script-src/.test(e.effectiveDirective))done("csp");});'+
      'var timer=setInterval(function(){var state=window.loopaLaunch&&window.loopaLaunch.snapshot();'+
      'if(state&&state.events.some(function(e){return e.event==="app-ready";})){clearInterval(timer);send("loaded");}},60);'+
      'addEventListener("load",function(){setTimeout(function(){if(!window.loopaLaunch)send("no-hook");},250);});'+
      '})();</scr'+'ipt>';
    // Preview only the trusted same-origin source. Do not allow API calls or load player scripts here.
    if (!/<meta http-equiv="Content-Security-Policy" content="[^"]+"/i.test(html)) {
      return Promise.resolve('пропущено: у HTML отсутствует ожидаемая политика CSP');
    }
    const scoped = html.replace(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i, (tag, policy) => {
      const local = policy.replace(/(script-src )'self'/, '$1' + location.origin)
        .replace(/connect-src [^;]+/, "connect-src 'none'");
      return tag.replace(policy, local);
    }).replace(/<script async src="https:\/\/(www\.youtube\.com\/iframe_api|vkvideo\.ru\/js\/api\/videoplayer\.js)"><\/script>/g, '');
    const source = scoped.replace(/<head\b[^>]*>/i, tag => tag + observer);
    const errors = new Set();
    return isolated(source, signal, value => {
      if (!Object.prototype.hasOwnProperty.call(runtimeMessages, value)) return null;
      if (value !== 'runtime:loaded' && value !== 'runtime:no-hook') {
        errors.add(runtimeMessages[value]);
        return {progress:[...errors].join(' · ')};
      }
      return {text:[runtimeMessages[value], ...errors].join(' · ') + ' · изолированный запуск без входа'};
    }, progress);
  }

  window.addEventListener('error', event => {
    if (!(event instanceof ErrorEvent) || details.includes('Страница диагностики: ошибка JavaScript')) return;
    details.push('Страница диагностики: ошибка JavaScript');
    render();
  });
  window.addEventListener('unhandledrejection', () => {
    if (details.includes('Страница диагностики: необработанная ошибка Promise')) return;
    details.push('Страница диагностики: необработанная ошибка Promise');
    render();
  });

  void probe('Cloudflare /cdn-cgi/trace', (signal, progress) => fetchProbe('/cdn-cgi/trace', signal, progress, {
    keep:true, finish(res, body) {
      const keys = [['colo',/^[A-Z0-9]{3,6}$/], ['http',/^(http\/[\d.]+|h[23])$/i], ['tls',/^TLSv[\d.]+$/i]];
      const found = keys.flatMap(([key, pattern]) => {
        const match = body.match(new RegExp('^' + key + '=([^\\r\\n]+)', 'm'));
        return match && pattern.test(match[1]) ? [key + '=' + match[1]] : [];
      });
      return found.length ? ' · ' + found.join(' · ') : ' · данные узла недоступны';
    },
  }));
  void probe('Полная загрузка index.html без исполнения', (signal, progress) => fetchProbe('/index.html', signal, progress, {
    keep:true, finish(res, html) {
      const complete = /<\/body>\s*<\/html>\s*$/i.test(html);
      const build = /<meta name="loopa-build" content="([a-z0-9-]{1,60})">/i.exec(html);
      const rocket = /rocket-loader\.min\.js|text\/rocketscript|[a-f0-9]+-text\/javascript/i.test(html);
      resolveMain(res.ok && complete ? html : null);
      return (complete ? ' · конец HTML прочитан' : ' · конец HTML не найден') +
        (build ? ' · ' + build[1] : '') + (rocket ? ' · обнаружен Rocket Loader' : '');
    },
  }).finally(() => resolveMain(null)));

  void probe('Сервер авторизации (OPTIONS без данных пользователя)', (signal, progress) => fetchProbe(
    'https://wnubqzwsvclvcvozibtc.supabase.co/functions/v1/telegram-miniapp-auth', signal, progress, {method:'OPTIONS'}));

  for (const [name, url, integrity] of assets) {
    void probe(name + ' / HTTP', async (signal, progress) => {
      try { return await fetchProbe(url, signal, progress); }
      catch (error) {
        if (signal.aborted || url[0] === '/') throw error;
        const start = performance.now();
        await fetch(url, {mode:'no-cors',credentials:'omit',cache:'no-store',signal});
        return 'непрозрачный ответ · ' + Math.round(performance.now()-start) +
          ' мс · HTTP-статус и размер скрыты браузером (CORS)';
      }
    });
    if (url[0] !== '/') {
      void probe(name + ' / выполнение', (signal, progress) => sdk(url, integrity, signal, progress));
    }
  }

  const runtimeName = 'JavaScript основного LOOPA';
  rows.set(runtimeName, {done:false, text:'ожидаем полный HTML'});
  void main.then(html => probe(runtimeName, (signal, progress) => html
    ? runtime(html, signal, progress) : 'проверка без полного HTML невозможна'));

  copy.disabled = false;
  copy.addEventListener('click', async () => {
    const target = document.getElementById('manual');
    const state = document.getElementById('copy-state');
    const text = report.textContent;
    try {
      await navigator.clipboard.writeText(text);
      target.hidden = true;
      state.textContent = 'Отчёт скопирован.';
    } catch (_) {
      target.hidden = false;
      target.value = text;
      target.focus();
      target.select();
      state.textContent = 'Скопируйте выделенный отчёт вручную.';
    }
  });
  window.addEventListener('load', render, {once:true});
  render();
}, 80);
