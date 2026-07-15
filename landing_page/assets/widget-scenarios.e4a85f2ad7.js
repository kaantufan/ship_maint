/* NERYTH v6.1 — authored-DOM widget scenario engine. */
(() => {
  'use strict';

  const runs = new WeakMap();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function motionConstrained() {
    return document.documentElement.dataset.anim === 'off'
      || reducedMotion.matches
      || navigator.connection?.saveData === true;
  }

  function nextRun(panel) {
    const id = (runs.get(panel) ?? 0) + 1;
    runs.set(panel, id);
    return id;
  }

  function alive(panel, id) {
    return runs.get(panel) === id;
  }

  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function widget(panel, key) {
    return panel.querySelector(`.w-${key}`);
  }

  function setPhase(panel, phase) {
    panel.dataset.scenarioPhase = phase;
  }

  function numericNodes(root) {
    return [...root.querySelectorAll('.kpi .v')];
  }

  function prepareNumber(node) {
    if (node.dataset.t) return;
    const match = node.textContent.trim().match(/^(-?\d+(?:\.\d+)?)(.*)$/);
    if (!match) return;
    node.dataset.t = match[1];
    node.dataset.dec = match[1].includes('.') ? String(match[1].split('.')[1].length) : '0';
    node.dataset.suffix = match[2];
  }

  function prepareNumbers(root) {
    numericNodes(root).forEach(prepareNumber);
  }

  function finalNumber(node) {
    const target = Number.parseFloat(node.dataset.t ?? '0');
    const decimals = Number.parseInt(node.dataset.dec ?? '0', 10);
    return `${target.toFixed(decimals)}${node.dataset.suffix ?? ''}`;
  }

  function resetNumbers(root) {
    numericNodes(root).forEach((node) => {
      node.textContent = '0';
    });
  }

  function finishNumbers(root) {
    numericNodes(root).forEach((node) => {
      node.textContent = finalNumber(node);
    });
  }

  function countUp(node, panel, id) {
    const target = Number.parseFloat(node.dataset.t ?? '0');
    const decimals = Number.parseInt(node.dataset.dec ?? '0', 10);
    const suffix = node.dataset.suffix ?? '';
    const startedAt = performance.now();

    function tick(now) {
      if (!alive(panel, id)) return;
      const progress = Math.min(1, (now - startedAt) / 900);
      const value = target * (1 - ((1 - progress) ** 3));
      node.textContent = `${value.toFixed(decimals)}${suffix}`;
      if (progress < 1) requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
  }

  function localizedText(node) {
    const locale = document.documentElement.dataset.lang === 'en' ? 'en' : 'tr';
    const key = locale === 'en' ? 'twEn' : 'twTr';
    if (!node.dataset[key]) node.dataset[key] = node.textContent.trim();
    return node.dataset[key];
  }

  function chatTextNode(bubble) {
    const locale = document.documentElement.dataset.lang === 'en' ? 'en' : 'tr';
    return bubble.querySelector('.tw') ?? bubble.querySelector(`:scope > .L-${locale}`);
  }

  function prepareChecklist(root) {
    root.querySelectorAll('.item').forEach((item) => {
      if (!item.dataset.state) item.dataset.state = item.classList.contains('warn') ? 'warn' : 'done';
      const icon = item.querySelector('.ic');
      const result = item.querySelector('.pf');
      if (icon && !item.dataset.ic) item.dataset.ic = icon.textContent.trim();
      if (result && !item.dataset.pfTr) item.dataset.pfTr = result.querySelector('.L-tr')?.textContent.trim() ?? result.textContent.trim();
      if (result && !item.dataset.pfEn) item.dataset.pfEn = result.querySelector('.L-en')?.textContent.trim() ?? result.textContent.trim();
    });
  }

  function prepareMobile(root) {
    const task = root.querySelector('[data-scenario-task]') ?? root.querySelector('.ptask.prog');
    if (!task) return;
    task.dataset.scenarioTask = 'true';
    if (!task.dataset.startIcon) task.dataset.startIcon = task.querySelector('.ic')?.textContent.trim() ?? '→';
  }

  async function typewrite(node, panel, id) {
    if (!node) return;
    const value = localizedText(node);
    node.textContent = '';
    for (let index = 1; index <= value.length; index += 1) {
      if (!alive(panel, id)) return;
      node.textContent = value.slice(0, index);
      await wait(24);
    }
  }

  function reset(panel, key) {
    const root = widget(panel, key);
    if (!root) return null;
    setPhase(panel, 'idle');

    if (key === 'wo') {
      prepareNumbers(root);
      root.classList.remove('go');
      resetNumbers(root);
      root.querySelector('.row.crit')?.classList.remove('tint', 'pulse');
      root.querySelectorAll('.row.crit .prog .d')[2]?.classList.remove('on');
      root.querySelector('.cta')?.classList.remove('glow');
    } else if (key === 'chat') {
      root.classList.remove('thinking');
      root.querySelectorAll('.b').forEach((node) => node.classList.remove('show'));
      root.querySelectorAll('.src').forEach((node) => node.classList.remove('show'));
      root.querySelector('.typing')?.classList.remove('on');
      root.querySelectorAll('.b.bot').forEach((bubble) => {
        const node = chatTextNode(bubble);
        if (node) {
          localizedText(node);
          node.textContent = '';
        }
      });
    } else if (key === 'check') {
      prepareChecklist(root);
      root.querySelectorAll('.item').forEach((item) => {
        item.classList.remove('done', 'warn');
        const icon = item.querySelector('.ic');
        const result = item.querySelector('.pf');
        if (icon) icon.textContent = '○';
        if (result) result.textContent = '•';
      });
      root.querySelector('.photos')?.classList.remove('show');
      root.querySelector('.export')?.classList.remove('glow');
    } else if (key === 'parts') {
      root.classList.remove('go');
      root.querySelector('tr.low')?.classList.remove('flash');
      root.querySelector('.low .num.v')?.classList.remove('pop');
      root.querySelector('.reorder')?.classList.remove('glow');
    } else if (key === 'mobile') {
      prepareMobile(root);
      root.classList.remove('go');
      const task = root.querySelector('[data-scenario-task]');
      task?.classList.remove('done', 'flip');
      task?.classList.add('prog');
      const icon = task?.querySelector('.ic');
      if (icon) icon.textContent = task.dataset.startIcon ?? '→';
      root.querySelector('.psync')?.classList.remove('show');
    } else if (key === 'cert') {
      root.classList.remove('go');
      root.querySelector('.crow.soon')?.classList.remove('pulse');
      root.querySelectorAll('.nudge span').forEach((node) => node.classList.remove('on'));
    } else if (key === 'rep') {
      prepareNumbers(root);
      root.classList.remove('go');
      resetNumbers(root);
    }

    return root;
  }

  function finish(panel, key) {
    const root = widget(panel, key);
    if (!root) return;

    if (key === 'wo') {
      finishNumbers(root);
      root.classList.add('go');
      root.querySelector('.row.crit')?.classList.add('tint');
      root.querySelectorAll('.row.crit .prog .d')[2]?.classList.add('on');
      root.querySelector('.cta')?.classList.add('glow');
    } else if (key === 'chat') {
      root.querySelectorAll('.b').forEach((node) => node.classList.add('show'));
      root.querySelectorAll('.b.bot').forEach((bubble) => {
        const node = chatTextNode(bubble);
        if (node) node.textContent = localizedText(node);
      });
      root.querySelectorAll('.src').forEach((node) => node.classList.add('show'));
    } else if (key === 'check') {
      root.querySelectorAll('.item').forEach((item) => {
        item.classList.add(item.dataset.state ?? 'done');
        const icon = item.querySelector('.ic');
        const result = item.querySelector('.pf');
        if (icon) icon.textContent = item.dataset.ic ?? '✓';
        if (result) {
          const locale = document.documentElement.dataset.lang === 'en' ? 'en' : 'tr';
          result.textContent = item.dataset[locale === 'en' ? 'pfEn' : 'pfTr'] ?? '';
        }
      });
      root.querySelector('.photos')?.classList.add('show');
      root.querySelector('.export')?.classList.add('glow');
    } else if (key === 'parts') {
      root.classList.add('go');
      root.querySelector('tr.low')?.classList.add('flash');
      root.querySelector('.low .num.v')?.classList.add('pop');
      root.querySelector('.reorder')?.classList.add('glow');
    } else if (key === 'mobile') {
      root.classList.add('go');
      const task = root.querySelector('[data-scenario-task]');
      task?.classList.remove('prog');
      task?.classList.add('done');
      const icon = task?.querySelector('.ic');
      if (icon) icon.textContent = '✓';
      root.querySelector('.psync')?.classList.add('show');
    } else if (key === 'cert') {
      root.classList.add('go');
      root.querySelector('.crow.soon')?.classList.add('pulse');
      root.querySelectorAll('.nudge span')[1]?.classList.add('on');
    } else if (key === 'rep') {
      finishNumbers(root);
      root.classList.add('go');
    }

    setPhase(panel, 'complete');
  }

  const players = {
    async wo(panel, root, id) {
      numericNodes(root).forEach((node) => countUp(node, panel, id));
      await wait(420); if (!alive(panel, id)) return;
      root.classList.add('go'); setPhase(panel, 'rows');
      await wait(1200); if (!alive(panel, id)) return;
      root.querySelector('.row.crit')?.classList.add('tint', 'pulse'); setPhase(panel, 'critical');
      await wait(1000); if (!alive(panel, id)) return;
      root.querySelectorAll('.row.crit .prog .d')[2]?.classList.add('on'); setPhase(panel, 'progress');
      await wait(900); if (!alive(panel, id)) return;
      root.querySelector('.cta')?.classList.add('glow'); setPhase(panel, 'complete');
    },
    async chat(panel, root, id) {
      const bubbles = [...root.querySelectorAll('.b')];
      for (const bubble of bubbles) {
        if (!alive(panel, id)) return;
        if (bubble.classList.contains('u')) {
          bubble.classList.add('show'); setPhase(panel, 'question');
          await wait(620);
        } else {
          root.classList.add('thinking');
          root.querySelector('.typing')?.classList.add('on'); setPhase(panel, 'thinking');
          await wait(900); if (!alive(panel, id)) return;
          root.classList.remove('thinking');
          root.querySelector('.typing')?.classList.remove('on');
          bubble.classList.add('show'); setPhase(panel, 'answer');
          await typewrite(chatTextNode(bubble), panel, id); if (!alive(panel, id)) return;
          bubble.querySelector('.src')?.classList.add('show'); setPhase(panel, 'source');
          await wait(700);
        }
      }
      if (alive(panel, id)) setPhase(panel, 'complete');
    },
    async check(panel, root, id) {
      const locale = document.documentElement.dataset.lang === 'en' ? 'en' : 'tr';
      for (const item of root.querySelectorAll('.item')) {
        await wait(520); if (!alive(panel, id)) return;
        item.classList.add(item.dataset.state ?? 'done');
        const icon = item.querySelector('.ic');
        const result = item.querySelector('.pf');
        if (icon) icon.textContent = item.dataset.ic ?? '✓';
        if (result) result.textContent = item.dataset[locale === 'en' ? 'pfEn' : 'pfTr'] ?? '';
        setPhase(panel, 'checking');
      }
      await wait(400); if (!alive(panel, id)) return;
      root.querySelector('.photos')?.classList.add('show'); setPhase(panel, 'evidence');
      await wait(600); if (!alive(panel, id)) return;
      root.querySelector('.export')?.classList.add('glow'); setPhase(panel, 'complete');
    },
    async parts(panel, root, id) {
      await wait(300); if (!alive(panel, id)) return;
      root.classList.add('go'); setPhase(panel, 'inventory');
      await wait(1300); if (!alive(panel, id)) return;
      root.querySelector('tr.low')?.classList.add('flash');
      root.querySelector('.low .num.v')?.classList.add('pop'); setPhase(panel, 'low-stock');
      await wait(900); if (!alive(panel, id)) return;
      root.querySelector('.reorder')?.classList.add('glow'); setPhase(panel, 'complete');
    },
    async mobile(panel, root, id) {
      await wait(300); if (!alive(panel, id)) return;
      root.classList.add('go'); setPhase(panel, 'tasks');
      await wait(1600); if (!alive(panel, id)) return;
      const task = root.querySelector('[data-scenario-task]');
      task?.classList.remove('prog'); task?.classList.add('done', 'flip');
      const icon = task?.querySelector('.ic');
      if (icon) icon.textContent = '✓';
      setPhase(panel, 'task-complete');
      await wait(700); if (!alive(panel, id)) return;
      root.querySelector('.psync')?.classList.add('show'); setPhase(panel, 'complete');
    },
    async cert(panel, root, id) {
      await wait(300); if (!alive(panel, id)) return;
      root.classList.add('go'); setPhase(panel, 'certificates');
      await wait(1400); if (!alive(panel, id)) return;
      root.querySelector('.crow.soon')?.classList.add('pulse'); setPhase(panel, 'due-soon');
      await wait(900); if (!alive(panel, id)) return;
      root.querySelectorAll('.nudge span')[1]?.classList.add('on'); setPhase(panel, 'complete');
    },
    async rep(panel, root, id) {
      numericNodes(root).forEach((node) => countUp(node, panel, id));
      await wait(350); if (!alive(panel, id)) return;
      root.classList.add('go'); setPhase(panel, 'complete');
    },
  };

  function play(panel, key) {
    const id = nextRun(panel);
    const root = reset(panel, key);
    if (!root) return;
    panel.dataset.scenario = key;
    if (motionConstrained()) {
      finish(panel, key);
      return;
    }
    players[key]?.(panel, root, id);
  }

  function cancel(panel) {
    nextRun(panel);
    panel.querySelector('.w-chat')?.classList.remove('thinking');
    panel.querySelector('.typing')?.classList.remove('on');
  }

  window.NerythWidgetScenarios = Object.freeze({ cancel, motionConstrained, play });
})();
