/**
 * Registry of interactive mini-toys embedded at the end of derivation chains.
 */

export const TOY_REGISTRY = {
  pre(root) {
    const q = (s) => root.querySelector(`[data-r="${s}"]`);
    const names = ['u1(抬手)', 'u2(伸向苹果)', 'u3(合夹爪)'];
    let stepCount = 0;

    const pillStyle = (loss) => {
      if (loss >= 1.4) return { bg: '#fee2e2', fg: '#b91c1c' };
      if (loss >= 0.45) return { bg: '#fef3c7', fg: '#92400e' };
      return { bg: '#dcfce7', fg: '#15803d' };
    };

    const update = (customNote = '') => {
      const ps = [1, 2, 3].map((i) => +q('p' + i).value);
      const losses = ps.map((p) => -Math.log(p));
      ps.forEach((p, i) => {
        q('v' + (i + 1)).textContent = p.toFixed(2);
        const pill = q('l' + (i + 1));
        const st = pillStyle(losses[i]);
        pill.textContent = `罚 ${losses[i].toFixed(2)}`;
        pill.style.background = st.bg;
        pill.style.color = st.fg;
      });
      const joint = ps[0] * ps[1] * ps[2];
      const total = losses[0] + losses[1] + losses[2];
      q('trace').innerHTML =
        `① 整段做对联合概率：${ps[0].toFixed(2)} × ${ps[1].toFixed(2)} × ${ps[2].toFixed(2)} = <b>${(joint * 100).toFixed(1)}%</b><br>` +
        `② 取 ln 拆成加法：ln(${ps[0].toFixed(2)}) + ln(${ps[1].toFixed(2)}) + ln(${ps[2].toFixed(2)}) = <b>${(-total).toFixed(3)}</b><br>` +
        `③ 加负号变交叉熵 H：${losses[0].toFixed(3)} + ${losses[1].toFixed(3)} + ${losses[2].toFixed(3)} = <b>${total.toFixed(3)}</b>`;
      q('v').textContent = `总交叉熵 H = ${total.toFixed(3)}`;

      const worstIdx = losses.indexOf(Math.max(...losses));
      const statusEl = q('status');
      if (customNote) {
        statusEl.className = 'lab-status ok';
        statusEl.textContent = customNote;
      } else if (losses[worstIdx] >= 1.5) {
        statusEl.className = 'lab-status warn';
        statusEl.textContent = `警报：${names[worstIdx]} 概率仅 ${(ps[worstIdx] * 100).toFixed(0)}%，单这一步就贡献了 ${((losses[worstIdx] / total) * 100).toFixed(0)}% 的总罚分！这就是 −log p 专治短板的威力。`;
      } else if (total < 0.35) {
        statusEl.className = 'lab-status ok';
        statusEl.textContent = `学得很好：整段动作一口气做对的概率已达 ${(joint * 100).toFixed(1)}%，交叉熵接近 0！`;
      } else {
        statusEl.className = 'lab-status';
        statusEl.textContent = `当前最大短板是 ${names[worstIdx]}（罚分 ${losses[worstIdx].toFixed(2)}），点「梯度下降练 1 步」看优化器会重点先拉高哪一步。`;
      }
    };

    [1, 2, 3].forEach((i) =>
      q('p' + i).addEventListener('input', () => {
        stepCount = 0;
        update();
      })
    );
    q('step').addEventListener('click', () => {
      // Simulate gradient step: d(-ln p)/dp = -1/p -> weaker token moves much faster!
      const ps = [1, 2, 3].map((i) => +q('p' + i).value);
      const before = ps.slice();
      const next = ps.map((p) => Math.min(0.98, p + Math.min(0.24, (1 - p) * (0.28 + 0.12 / Math.max(0.15, p)))));
      next.forEach((v, i) => {
        q('p' + (i + 1)).value = v.toFixed(2);
      });
      stepCount++;
      const diffs = next.map((v, i) => v - before[i]);
      const biggest = diffs.indexOf(Math.max(...diffs));
      update(`第 ${stepCount} 步梯度下降：${names[biggest]} 原来最差、梯度最陡，涨得最快（+${(diffs[biggest] * 100).toFixed(0)}%），总损失明显下降！`);
    });
    q('preset-bad').addEventListener('click', () => {
      q('p1').value = '0.92';
      q('p2').value = '0.05';
      q('p3').value = '0.88';
      stepCount = 0;
      update();
    });
    q('preset-init').addEventListener('click', () => {
      q('p1').value = '0.25';
      q('p2').value = '0.25';
      q('p3').value = '0.25';
      stepCount = 0;
      update();
    });
    update();
  },

  dec(root) {
    const q = (s) => root.querySelector(`[data-r="${s}"]`);
    const HL = [
      ['拿起杯子', '把杯子放进水槽', '拿起盘子', '把盘子放进水槽'],
      ['拿起枕头', '放到床头', '整理被子', '衣服放进洗衣篮'],
      ['拉开抽屉', '拿起遥控器', '放进抽屉', '推上抽屉'],
    ];
    const render = (idx) => {
      q('rows').innerHTML = HL[idx]
        .map(
          (step, j) =>
            `<div class="row"><span class="tag">第 ${j + 1} 轮</span><div class="bar" style="width:${60 + j * 9}%">“${step}” → 50 步动作</div></div>`
        )
        .join('');
      q('cmds')
        .querySelectorAll('button')
        .forEach((btn) => btn.classList.toggle('on', +btn.dataset.i === idx));
    };
    q('cmds').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (btn) render(+btn.dataset.i);
    });
    render(0);
  },

  arch(root) {
    const names = ['图像', '指令', '状态', '子任务', 'FAST', '专家'];
    const matrix = [
      ['y', 'y', 'y', '', '', ''],
      ['y', 'y', 'y', '', '', ''],
      ['y', 'y', 'y', '', '', ''],
      ['c', 'c', 'c', 'c', '', ''],
      ['c', 'c', 'c', 'c', 'c', ''],
      ['y', 'y', 'y', 'y', '', 'y'],
    ];
    root.querySelector('[data-r="mask"]').innerHTML =
      '<tr><th></th>' +
      names.map((n) => `<th>${n}</th>`).join('') +
      '</tr>' +
      matrix
        .map(
          (row, i) =>
            `<tr><th>${names[i]}</th>${row
              .map((c) => `<td class="${c}">${c === 'y' ? '●' : c === 'c' ? '◐' : ''}</td>`)
              .join('')}</tr>`
        )
        .join('');
  },

  flow(root) {
    const q = (s) => root.querySelector(`[data-r="${s}"]`);
    const A = [0.6, -0.4];
    let O = [-1.2, 0.9];
    let trail = [];
    let timer = null;
    const svg = q('svg');
    const tau = q('tau');
    const X = (x) => 240 + x * 120;
    const Y = (y) => 135 - y * 78;
    const f2 = (n) => (n >= 0 ? ' ' : '') + n.toFixed(2);
    const markerId = 'ah-' + Math.random().toString(36).slice(2, 7);

    const draw = () => {
      const t = +tau.value;
      const P = [t * A[0] + (1 - t) * O[0], t * A[1] + (1 - t) * O[1]];
      const V = [O[0] - A[0], O[1] - A[1]];
      let g = `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#7c3aed"/></marker></defs>`;
      g += `<line x1="20" y1="135" x2="460" y2="135" stroke="#e4e4e7"/>`;
      g += `<line x1="240" y1="10" x2="240" y2="260" stroke="#e4e4e7"/>`;
      g += `<line x1="${X(O[0])}" y1="${Y(O[1])}" x2="${X(A[0])}" y2="${Y(A[1])}" stroke="#a1a1aa" stroke-dasharray="4 5"/>`;
      g += trail.map((p) => `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="3.5" fill="#0d9488" opacity=".6"/>`).join('');
      g += `<line x1="${X(P[0])}" y1="${Y(P[1])}" x2="${X(P[0] + V[0] * 0.22)}" y2="${Y(P[1] + V[1] * 0.22)}" stroke="#7c3aed" stroke-width="3" marker-end="url(#${markerId})"/>`;
      g += `<circle cx="${X(O[0])}" cy="${Y(O[1])}" r="7.5" fill="#2563eb"/><text x="${X(O[0])}" y="${Y(O[1]) - 13}" text-anchor="middle" fill="#2563eb" font-size="13.5" font-weight="600">ω 噪声</text>`;
      g += `<circle cx="${X(A[0])}" cy="${Y(A[1])}" r="7.5" fill="#e11d48"/><text x="${X(A[0])}" y="${Y(A[1]) + 22}" text-anchor="middle" fill="#e11d48" font-size="13.5" font-weight="600">a 真动作</text>`;
      g += `<circle cx="${X(P[0])}" cy="${Y(P[1])}" r="8.5" fill="#0d9488" stroke="#ffffff" stroke-width="2.5"/>`;
      svg.innerHTML = g;
      q('tv').textContent = t.toFixed(2);
      q('num').textContent = `aτ = ${t.toFixed(2)}·a + ${(1 - t).toFixed(2)}·ω = (${f2(P[0])}, ${f2(P[1])})   目标箭头 u = ω − a = (${f2(V[0])}, ${f2(V[1])})`;
    };

    tau.addEventListener('input', () => {
      clearInterval(timer);
      trail = [];
      draw();
    });
    q('run').addEventListener('click', () => {
      clearInterval(timer);
      trail = [];
      let k = 0;
      const step = () => {
        tau.value = (k / 10).toFixed(2);
        trail.push([(k / 10) * A[0] + (1 - k / 10) * O[0], (k / 10) * A[1] + (1 - k / 10) * O[1]]);
        draw();
        if (++k > 10) clearInterval(timer);
      };
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        while (k <= 10) step();
      } else {
        step();
        timer = setInterval(step, 240);
      }
    });
    q('reroll').addEventListener('click', () => {
      clearInterval(timer);
      const gauss = () => {
        const u = 1 - Math.random();
        const v = Math.random();
        return Math.max(-1.55, Math.min(1.55, Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)));
      };
      O = [gauss(), gauss()];
      trail = [];
      tau.value = '0';
      draw();
    });
    draw();
  },

  loss(root) {
    const q = (s) => root.querySelector(`[data-r="${s}"]`);
    const svg = q('svg');
    const alphaIn = q('alpha');
    const probIn = q('prob');
    const tauIn = q('tau');
    const errIn = q('err');

    // Concrete 2D kitchen mug scene: true target action a = (+0.8, +0.4), random noise ω = (-0.6, +1.0)
    const A = [0.8, 0.4];
    const O = [-0.6, 1.0];
    const U = [O[0] - A[0], O[1] - A[1]]; // true target vector u = ω - a = (-1.4, +0.6)
    const ERR_DIR = [0.76, -0.65]; // unit-ish error direction so error vector scales visibly
    const mid = 'f5-' + Math.random().toString(36).slice(2, 7);

    let trail = [];
    let animTimer = null;
    let cheatMode = false;
    let trainSteps = 0;

    // Right panel coordinate mapper (x in [210..420], y in [16..168])
    const RX = (x) => 315 + x * 78;
    const RY = (y) => 116 - y * 68;

    const getPredictedU = (errMag) => {
      if (cheatMode) return [U[0], U[1]]; // cheating: peeks at FAST answer during training!
      return [U[0] + ERR_DIR[0] * errMag, U[1] + ERR_DIR[1] * errMag];
    };

    const drawSvg = (p, t, errMag, a) => {
      const fPred = getPredictedU(errMag);
      const P = [t * A[0] + (1 - t) * O[0], t * A[1] + (1 - t) * O[1]];
      const scaleVec = 0.28;

      // Left panel (0..195): Brain softmax bars for 4 candidate tokens
      const rem = Math.max(0.01, 1 - p);
      const bars = [
        { label: '抓杯', v: p, ok: true },
        { label: '推开', v: rem * 0.5, ok: false },
        { label: '停顿', v: rem * 0.3, ok: false },
        { label: '其他', v: rem * 0.2, ok: false },
      ];

      let g = `<defs>
        <marker id="${mid}-u" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#7c3aed"/></marker>
        <marker id="${mid}-f" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#ea580c"/></marker>
      </defs>`;

      // Divider & headers
      g += `<line x1="196" y1="10" x2="196" y2="175" stroke="#e4e4e7" stroke-dasharray="3 3"/>`;
      g += `<text x="12" y="21" font-size="11.5" font-weight="700" fill="#2563eb">① 大脑 · 离散词概率</text>`;
      g += `<text x="208" y="21" font-size="11.5" font-weight="700" fill="${a === 0 ? '#a1a1aa' : '#e11d48'}">② 小脑 · 2D 去噪抓杯${a === 0 ? '（休眠）' : ''}</text>`;

      // Left panel bars
      bars.forEach((b, i) => {
        const bx = 20 + i * 42;
        const bh = Math.max(3, b.v * 98);
        const by = 142 - bh;
        g += `<rect x="${bx}" y="${by}" width="28" height="${bh}" rx="4" fill="${b.ok ? '#2563eb' : '#d4d4d8'}"/>`;
        g += `<text x="${bx + 14}" y="${by - 4}" text-anchor="middle" font-size="10" font-weight="600" fill="${b.ok ? '#1d4ed8' : '#71717a'}">${Math.round(b.v * 100)}%</text>`;
        g += `<text x="${bx + 14}" y="157" text-anchor="middle" font-size="10.5" fill="${b.ok ? '#18181b' : '#71717a'}">${b.label}</text>`;
      });
      g += `<text x="12" y="175" font-size="10.5" fill="#52525b">正确词越矮，−ln(p) 罚分暴涨</text>`;

      // Right panel: 2D action plane
      g += `<line x1="208" y1="116" x2="420" y2="116" stroke="#ececee"/>`;
      g += `<line x1="315" y1="30" x2="315" y2="172" stroke="#ececee"/>`;
      g += `<line x1="${RX(O[0])}" y1="${RY(O[1])}" x2="${RX(A[0])}" y2="${RY(A[1])}" stroke="#cbd5e1" stroke-dasharray="4 4"/>`;

      // Denoising trail if user clicked "去噪 10 步"
      if (trail.length > 1) {
        const pts = trail.map((pt) => `${RX(pt[0]).toFixed(1)},${RY(pt[1]).toFixed(1)}`).join(' ');
        g += `<polyline points="${pts}" fill="none" stroke="#0d9488" stroke-width="2.2" opacity="0.85"/>`;
        trail.forEach((pt, idx) => {
          const isLast = idx === trail.length - 1;
          g += `<circle cx="${RX(pt[0])}" cy="${RY(pt[1])}" r="${isLast ? 5.5 : 2.8}" fill="${isLast ? '#0d9488' : '#14b8a6'}"/>`;
        });
      }

      // True target arrow u (purple) and predicted arrow f^a (orange) anchored at a^τ
      const uEnd = [P[0] + U[0] * scaleVec, P[1] + U[1] * scaleVec];
      const fEnd = [P[0] + fPred[0] * scaleVec, P[1] + fPred[1] * scaleVec];
      if (!cheatMode && errMag > 0.01) {
        // Red error bridge showing ||u - f^a||
        g += `<line x1="${RX(uEnd[0])}" y1="${RY(uEnd[1])}" x2="${RX(fEnd[0])}" y2="${RY(fEnd[1])}" stroke="#ef4444" stroke-width="2.2" stroke-dasharray="2.5 2"/>`;
      }
      g += `<line x1="${RX(P[0])}" y1="${RY(P[1])}" x2="${RX(uEnd[0])}" y2="${RY(uEnd[1])}" stroke="#7c3aed" stroke-width="2.6" marker-end="url(#${mid}-u)"/>`;
      g += `<line x1="${RX(P[0])}" y1="${RY(P[1])}" x2="${RX(fEnd[0])}" y2="${RY(fEnd[1])}" stroke="#ea580c" stroke-width="2.4" stroke-dasharray="4 2.5" marker-end="url(#${mid}-f)"/>`;

      // Key points: ω noise, a mug target, a^τ current mix
      g += `<circle cx="${RX(O[0])}" cy="${RY(O[1])}" r="5.5" fill="#2563eb"/><text x="${RX(O[0])}" y="${RY(O[1]) - 9}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#2563eb">ω 噪声</text>`;
      g += `<circle cx="${RX(A[0])}" cy="${RY(A[1])}" r="6.5" fill="#e11d48"/><text x="${RX(A[0])}" y="${RY(A[1]) + 17}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#e11d48">a 杯子</text>`;
      g += `<circle cx="${RX(P[0])}" cy="${RY(P[1])}" r="6" fill="#0d9488" stroke="#ffffff" stroke-width="2"/>`;
      g += `<text x="208" y="175" font-size="10.2" fill="#52525b">紫=标准u  橙=小脑猜fᵃ  红=误差</text>`;

      svg.innerHTML = g;
    };

    const render = (note = '', noteKind = '') => {
      const a = +alphaIn.value;
      const p = +probIn.value;
      const t = +tauIn.value;
      const errMag = +errIn.value;

      q('av').textContent = String(a);
      q('pv').textContent = p.toFixed(2);
      q('tv').textContent = t.toFixed(2);
      q('ev').textContent = cheatMode ? '0.00（偷看作弊）' : errMag.toFixed(2);

      q('ph')
        .querySelectorAll('button')
        .forEach((b) => b.classList.toggle('on', +b.dataset.a === a));

      const fPred = getPredictedU(errMag);
      const dx = U[0] - fPred[0];
      const dy = U[1] - fPred[1];
      const hLoss = -Math.log(p);
      const mse = dx * dx + dy * dy;
      const weightedMse = a * mse;
      const total = hLoss + weightedMse;

      const bPct = total > 0 ? Math.round((hLoss / total) * 100) : 100;
      const aPct = 100 - bPct;
      q('bbar').style.width = `${bPct}%`;
      q('abar').style.width = `${aPct}%`;
      q('bshare').textContent = `大脑交叉熵占 ${bPct}%`;
      q('ashare').textContent = `小脑加权 MSE 占 ${aPct}%`;

      q('trace').innerHTML =
        `① 大脑罚分 H = −ln(${p.toFixed(2)}) = <b>${hLoss.toFixed(3)}</b><br>` +
        `② 小脑罚分 MSE = ‖(${U[0].toFixed(2)}, ${U[1].toFixed(2)}) − (${fPred[0].toFixed(2)}, ${fPred[1].toFixed(2)})‖² = <b>${mse.toFixed(3)}</b><br>` +
        `③ 总损失 L = ${hLoss.toFixed(3)} + ${a} × ${mse.toFixed(3)} = <b>${total.toFixed(3)}</b>`;
      q('v').textContent = `总损失 L = ${total.toFixed(3)}`;

      drawSvg(p, t, errMag, a);

      const st = q('status');
      if (note) {
        st.className = `lab-status ${noteKind}`.trim();
        st.textContent = note;
      } else if (cheatMode) {
        st.className = 'lab-status warn';
        st.textContent = '作弊模式：撤掉防作弊隔板后，小脑直接偷看旁边的 FAST 答案，训练 MSE 假装掉到 0！现在点「去噪 10 步」看看真上机没有 FAST 答案时会怎样！';
      } else if (a === 0) {
        st.className = 'lab-status';
        st.textContent = '当前是预训练（α=0）：小脑损失被乘以 0 关掉了，点「训练一步」只会练大脑，小脑误差不会动。';
      } else if (errMag <= 0.12 && p >= 0.85) {
        st.className = 'lab-status ok';
        st.textContent = '大脑和小脑都练得非常准！点「用当前小脑去噪 10 步」看看机械臂如何从纯噪声精准滑到杯子 a！';
      } else {
        st.className = 'lab-status';
        st.textContent = `后训练（α=${a}）把原本较小的 MSE（${mse.toFixed(2)}）放大 ${a} 倍到 ${weightedMse.toFixed(2)}，让小脑和大脑同时拿到充足梯度。`;
      }
    };

    q('ph').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      clearInterval(animTimer);
      trail = [];
      alphaIn.value = b.dataset.a;
      render();
    });

    [alphaIn, probIn, tauIn, errIn].forEach((inp) =>
      inp.addEventListener('input', () => {
        clearInterval(animTimer);
        trail = [];
        cheatMode = false;
        render();
      })
    );

    q('train').addEventListener('click', () => {
      clearInterval(animTimer);
      trail = [];
      const a = +alphaIn.value;
      const p0 = +probIn.value;
      const e0 = +errIn.value;
      const nextP = Math.min(0.97, p0 + (1 - p0) * 0.38);
      probIn.value = nextP.toFixed(2);
      trainSteps++;

      if (cheatMode) {
        render(`第 ${trainSteps} 步训练（作弊中）：大脑在进步，但小脑靠抄 FAST 答案偷懒，真实能力仍是 0！`, 'warn');
        return;
      }
      if (a === 0) {
        render(`第 ${trainSteps} 步预训练（α=0）：大脑概率涨到 ${(nextP * 100).toFixed(0)}%，但因为 α=0，小脑完全没收到梯度（误差仍为 ${e0.toFixed(2)}）！`, '');
      } else {
        const gain = Math.min(0.65, 0.2 + a * 0.03);
        const nextE = Math.max(0, e0 * (1 - gain));
        errIn.value = nextE.toFixed(2);
        render(`第 ${trainSteps} 步联合训练（α=${a}）：大脑概率升到 ${(nextP * 100).toFixed(0)}%，小脑误差同步压到 ${nextE.toFixed(2)}，橙色箭头越来越贴近紫色真方向！`, 'ok');
      }
    });

    q('denoise').addEventListener('click', () => {
      clearInterval(animTimer);
      // At inference time there are NO FAST tokens! If cheated, expert outputs wild unlearned vector.
      const effectiveErr = cheatMode ? 1.35 : +errIn.value;
      const inferVec = [U[0] + ERR_DIR[0] * effectiveErr, U[1] + ERR_DIR[1] * effectiveErr];
      trail = [[O[0], O[1]]];
      let k = 0;
      const step = () => {
        k++;
        const prev = trail[trail.length - 1];
        const next = [prev[0] - 0.1 * inferVec[0], prev[1] - 0.1 * inferVec[1]];
        trail.push(next);
        tauIn.value = Math.min(0.95, k * 0.1).toFixed(2);
        const dist = Math.hypot(next[0] - A[0], next[1] - A[1]);
        if (k >= 10) {
          clearInterval(animTimer);
          if (cheatMode) {
            render(`真机推理翻车！现场没有 FAST 答案可抄，机械臂最终停在离杯子 ${dist.toFixed(2)} 远的地方完全抓空！这就是为什么必须加防作弊掩码 A_ij=0。`, 'warn');
          } else if (dist <= 0.18) {
            render(`10 步去噪精准命中杯子 a（终点偏差仅 ${dist.toFixed(2)}）！一次并行出 50 步平滑动作！`, 'ok');
          } else {
            render(`10 步去噪跑偏了（离杯子还有 ${dist.toFixed(2)}），因为小脑还没练准！切到 α=10 多点几次「训练一步」再试！`, 'warn');
          }
        } else {
          render(`推理去噪第 ${k}/10 步：x_${k} = x_${k - 1} − 0.1 × fᵃ …`, '');
        }
      };
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        while (k < 10) step();
      } else {
        step();
        animTimer = setInterval(step, 170);
      }
    });

    q('cheat').addEventListener('click', () => {
      clearInterval(animTimer);
      trail = [];
      cheatMode = !cheatMode;
      q('cheat').classList.toggle('on', cheatMode);
      q('cheat').textContent = cheatMode ? '恢复防作弊隔板' : '演示：撤掉防作弊隔板';
      render();
    });

    q('reset').addEventListener('click', () => {
      clearInterval(animTimer);
      trail = [];
      cheatMode = false;
      trainSteps = 0;
      q('cheat').classList.remove('on');
      q('cheat').textContent = '演示：撤掉防作弊隔板';
      alphaIn.value = '10';
      probIn.value = '0.55';
      tauIn.value = '0.35';
      errIn.value = '0.75';
      render();
    });

    render();
  },

  mlp(root) {
    const q = (s) => root.querySelector(`[data-r="${s}"]`);
    q('w').innerHTML = Array(16).fill('<div><i></i></div>').join('');
    const update = () => {
      const t = +q('tau').value;
      q('tv').textContent = t.toFixed(2);
      q('w')
        .querySelectorAll('i')
        .forEach((el, i) => {
          const k = i % 8;
          const v = (i < 8 ? Math.sin : Math.cos)(Math.pow(2, k) * t * Math.PI);
          el.style.top = (v > 0 ? 50 - v * 50 : 50) + '%';
          el.style.height = Math.abs(v) * 50 + '%';
          el.style.background = v > 0 ? '#0d9488' : '#7c3aed';
        });
    };
    q('tau').addEventListener('input', update);
    update();
  },

  tau(root) {
    const s = 0.999;
    const bins = Array(10).fill(0);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5000; i++) {
      const u = Math.pow(rnd(), 1 / 1.5);
      const t = s * (1 - u);
      bins[Math.min(9, Math.floor(t * 10))]++;
    }
    const mx = Math.max(...bins);
    root.querySelector('[data-r="h"]').innerHTML = bins
      .map((b) => `<div style="height:${(b / mx) * 100}%" title="${b} 次"></div>`)
      .join('');
  },

  norm() {},
};

export function initToy(type, rootEl) {
  const fn = TOY_REGISTRY[type];
  if (typeof fn === 'function' && rootEl) {
    fn(rootEl);
  }
}
