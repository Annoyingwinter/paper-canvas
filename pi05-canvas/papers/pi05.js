import { normalizeKey } from '../js/latex.js';

/**
 * Decoupled pre-generated walkthrough pack for π0.5 (arXiv 2504.16054).
 * Contains ONLY original curated commentary, compressed summaries, and formula
 * derivation chains — zero embedded copyrighted paper text or full translations.
 */
export const PI05_PACK = {
  id: 'pi05',
  title: 'π0.5：同一个模型，先想“下一步干嘛”，再出动作',
  shortTitle: 'π0.5',
  subtitle: 'Physical Intelligence · 2025 · arXiv 2504.16054',
  defaultSourceHint: 'arXiv 2504.16054 的 LaTeX 源码包里的 main.tex（下载：https://arxiv.org/e-print/2504.16054）',

  matchTex(src) {
    const s = String(src || '');
    return (
      /\\def\s*\\ModelSymbol\s*\{\$\\pi_\{0\.5\}\$\}|\\pi_\{0\.5\}.*Open-World Generalization/i.test(s) ||
      (s.includes('pi.website/blog/pi05') && s.includes('\\rawtext'))
    );
  },

  overview: {
    lead: '机器人进到训练里从没见过的真实家庭，能把厨房、卧室收拾完，单次长程任务持续 10–15 分钟。',
    takeaways: [
      {
        title: '数据杂着一起训（Co-training）',
        desc: '预训练样本里 97.6% 不是目标移动机器人干家务的数据，而是其他机器人、网页图文、子任务标注。',
      },
      {
        title: '一个模型分两层',
        desc: '同一个网络先像写文字一样说出子任务（“拿起盘子”），再以此为条件生成低层动作块。',
      },
      {
        title: '训练用离散，推理用连续',
        desc: '预训练把动作压成 FAST 离散 token，又快又稳；后训练接上 3 亿参数动作专家，10 步去噪并行出 50 步平滑动作。',
      },
    ],
    pipeline: [
      {
        step: '1',
        title: '看 + 听',
        desc: '4 路相机（前/后/双腕）+ 18–19 维关节状态 + 总指令（如“把碗碟放进水槽”）。',
      },
      {
        step: '2',
        title: '想（高层）',
        desc: '2B PaliGemma VLM 自回归逐字生成当前子任务（如“拿起盘子”）。',
      },
      {
        step: '3',
        title: '做（低层）',
        desc: '同一模型外挂 300M 动作专家，从纯噪声 10 步流匹配去噪出 50×18 动作块。',
      },
      {
        step: '4',
        title: '50 Hz 执行',
        desc: '用简单 PD 控制器跟踪目标位姿（无规划器/碰撞检测），走完一块回到第 1 步重想。',
      },
    ],
    pipelineNote: '2 和 3 是同一个模型：每执行完一个动作块都会重新预测子任务，中途出错也能改主意。',
  },

  sectionSummaries: [
    {
      match: /^abstract$/i,
      badge: '摘要压缩',
      summary: '核心问题：VLA 能否走出实验室，在完全陌生的家里做长程家务？做法：用异构多源数据协同训练（其他机器人 + 网页图文 + 子任务标注 + 专家口头指导），推理时分高层子任务和低层动作两步走。',
    },
    {
      match: /introduction/i,
      badge: '引言压成 3 句',
      summary: '① 目标：让移动操作机器人在未见过的真实家庭完成 10–15 分钟长任务。② 瓶颈：靠堆目标机器人数据穷举所有家庭不现实。③ 破局：97.6% 预训练样本借用其他机器人与网页/高层语义数据，一个模型同时管“想子任务”和“出动作”。',
    },
    {
      match: /related work/i,
      badge: '相关工作压成 1 句',
      summary: '和过去最大的区别：以前“高层规划 + 低层执行”（如 SayCan）通常拼两个独立模型，π0.5 用同一个模型完成两层，且高层比低层运行频率更低。',
    },
    {
      match: /experimental evaluation/i,
      badge: '实验：5 个问题 → 5 句结论',
      summary: '具体数值都在论文柱状图里（正文未给精确表），下表只保留正文明确陈述的定性结论。',
      useExperimentsQA: true,
    },
    {
      match: /discussion|future work/i,
      badge: '讨论与作者承认的局限',
      summary: '作者明确承认 4 个短板：陌生难开的柜门把手仍会失败；机械臂遮挡污渍导致部分可观测；高层偶尔分心（反复开关抽屉）；无长记忆，跨房间找东西做不了。',
    },
    {
      match: /acknowledg/i,
      badge: '致谢（可跳过）',
      summary: '感谢机器人数据采集、评估与工程支持人员。',
    },
    {
      match: /appendix/i,
      badge: '第一遍可跳过 · 含超参与公式细节',
      summary: '包含作者分工、打分细则、单任务拆解，以及网络尺寸（VLM 2048 宽 18 层、动作专家 1024 宽 300M）、H=49、时间步编码 MLP、Beta(1.5, 1) 采样分布和图像增强代码。点目录里的 F6/F7/F9 会自动展开对应位置。',
    },
  ],

  trainingMix: [
    ['MM', '目标移动机器人在约 100 个家干家务，约 400 小时（仅占预训练 2.4%）', '低层'],
    ['ME', '固定式单臂/双臂在大量不同家里采集', '低层'],
    ['CE', '实验室多机器人任务 + 开源 OXE', '低层（仅预训练）'],
    ['HL', '给机器人数据标的子任务文字与目标框', '高层'],
    ['WD', '网页图文：描述、问答、物体定位', '高层 / 语义'],
    ['VI', '专家实时用语言指挥机器人的示范（占高层约 11%）', '高层（仅后训练）'],
  ],

  experimentsQA: [
    ['能在真实新家里干活吗？', '在 3 个训练没见过的真实家里，厨房与卧室多阶段任务（2–5 分钟）都能持续完成，趋势和模拟家庭一致。'],
    ['训练的家越多越好吗？', '是。训练地点从 3 个增到 104 个，成功率和语言跟随率持续上升，104 地点的模型已接近“直接在测试家训练”的对照。'],
    ['每种数据都有用吗？', '去掉 ME 或 CE 都会明显掉点，全去更差；去掉网页数据 WD 对整体任务影响不显著，但遇到未见过类别的物体时语言跟随明显变差。'],
    ['比 π0 强吗？', '明显强于 π0 和加强版 π0-FAST+Flow。π0 即使训到 30 万步也追不上，证明预训练用 FAST 离散 token 更省算力。'],
    ['高层推理重要吗？', '完整 π0.5 最好，甚至超过人类专家当高层；第二好是 implicit HL（训了子任务数据但推理不显式输出）；VI 只占 11% 但去掉掉点明显；零样本 GPT-4 最差。'],
  ],

  actComparison: [
    ['动作块', '100 步（50 Hz 约 2 秒）', '50 步（50 Hz 约 1 秒，H=49）'],
    ['动作生成方式', 'CVAE 解码器一次前向输出', '流匹配，10 步欧拉去噪'],
    ['模型规模', '约 8000 万参数', '2B PaliGemma + 3 亿动作专家'],
    ['语言与高层规划', '没有语言输入', '听总指令，自己先说子任务再做'],
    ['训练数据', '单任务约 50 条遥操作示范', '400h 目标机器人 + 其他机器人 + 网页图文'],
    ['泛化目标', '同一场景把精细操作做稳', '跨到完全没见过的真实新家'],
  ],

  skipFirstPass: [
    'τ 的采样分布：Beta(1.5, 1) 偏向多抽噪声大的低 τ 时刻 [推断：按本文 τ 方向]，沿用 π0 设置。',
    '时间步编码：正弦位置编码 → 两层 swish MLP → adaRMSNorm 注入动作专家每一层（π0 是直接把 τ 拼进动作向量）。',
    '动作归一化：各数据集按每维 1%/99% 分位数线性缩放到 [-1, 1]，低维机器人补零对齐到最大动作维度。',
    '图像增强：95% 随机裁剪 → Resize → ±5° 旋转 → 颜色抖动（亮度 0.3 / 对比度 0.4 / 饱和度 0.5）。',
    '网络尺寸：VLM 宽 2048、深 18 层、18 头（1 KV 头）；动作专家宽 1024、MLP 4096，约 3 亿参数。',
  ],

  pitfalls: [
    {
      title: 'H 一个字母两个意思',
      desc: '公式 (1) 里的 H(·,·) 是交叉熵损失；下标 t:t+H 里的 H 是动作块长度参数（附录写长度 50，两端都算所以 H=49）。',
    },
    {
      title: 'τ 的方向和前作代码可能相反',
      desc: '本文写成 τ=0 是纯噪声、τ=1 是真动作；π0 开源代码里 τ=1 是纯噪声 [推断：凭 openpi 代码印象，看代码时以代码为准]。',
    },
    {
      title: '论文里的“token”含义很宽泛',
      desc: '不只指文字词元，图像块、离散化关节状态、带噪连续动作在架构公式里统称为 token x_i。',
    },
  ],

  limitations: [
    '没见过的特殊门把手、物理上难拉开的柜门依然容易失败。',
    '手臂遮挡住桌面污渍时看不见目标（部分可观测问题）。',
    '高层推理偶尔分心，比如在收东西时反复开关同一个抽屉。',
    '只能听懂较简单指令；上下文窗口短、缺乏长期记忆，无法跨房间找东西。',
  ],

  chains: [
    {
      id: 'F1',
      title: '模仿学习目标 → 交叉熵',
      keys: ['\\max_\\theta\\mathbb{E}'],
      intuition: {
        headline: '先忘掉希腊字母：模仿学习就是「学徒看录像背标准答案」',
        scene: '想象厨房桌上放着一个苹果，人类老师遥操作机器人拍下了正确示范（看画面 + 听「拿起苹果」→ 机械臂先抬手、再伸向苹果、最后合上夹爪）。训练的目标特别朴素：给模型看同样的画面和指令，让它给「老师做过的真动作」打出的把握（概率）越高越好，猜偏了就按偏离程度扣分。',
      },
      symbols: [
        ['\\theta', '神经网络里几十亿个可调旋钮（权重）', '训练的过程，就是不断微调这些旋钮让猜对的概率变高'],
        ['\\mathcal{D}', '人类老师的示范录像库', '例：上万条「厨房画面 + 任务指令 + 老师真动作」配对'],
        ['\\mathbf{o}_t,\\ \\ell', '此刻看到的画面与听到的总指令', '例：4 路相机图 + 当前关节角度 q_t，外加「拿起苹果」'],
        ['\\mathbf{a}_{t:t+H}', '接下来 1 秒的连续动作轨迹（动作块）', '例：50 帧 × 18 个关节/夹爪/底盘目标值'],
        ['\\pi_\\theta(a\\mid o,\\ell)', '模型给出的条件概率（把握有多大）', '竖线右边是已知条件，左边是要猜的动作；范围 0% 到 100%'],
      ],
      steps: [
        {
          title: '先定目标：让人类真动作的得分尽量高',
          why: '为什么非要套个 log（对数）？① log 严格递增，最大化 log p 和最大化 p 等价；② 后面连乘几十个小数（如 0.6 的 50 次方 ≈ 10^-11）会直接下溢成 0，套上 log 乘法就变成安全的加法！',
          kind: 'math',
          tex: '\\begin{aligned}\\max_\\theta\\ \\mathbb{E}_{(\\mathbf{a},\\mathbf{o},\\ell)\\sim\\mathcal{D}}\\ \\log\\pi_\\theta(\\mathbf{a}_{t:t+H}\\mid\\mathbf{o}_t,\\ell)\\end{aligned}',
          desc: '整条公式翻译成大白话就是：遍历录像库 D 里的所有示范，拧动权重 θ，让模型给「老师真实动作」算出的对数概率尽量大（越接近满分 0 越好）。',
          example: '代入「拿苹果」：刚初始化时模型瞎猜，给老师真动作只打了 p = 0.20（ln 0.20 = −1.61）；练熟后打到 p = 0.90（ln 0.90 = −0.11），得分大大提高！',
        },
        {
          title: '录像太多看不过来：期望 𝔼 在代码里就是抽一小批求平均',
          op: '期望 𝔼 → mini-batch 平均',
          kind: 'math',
          tex: '\\approx\\ \\max_\\theta\\ \\frac{1}{B}\\sum_{b=1}^{B}\\log\\pi_\\theta\\big(\\mathbf{a}^{(b)}\\mid\\mathbf{o}^{(b)},\\ell^{(b)}\\big)',
          desc: '数学符号 𝔼 表示「世界上所有可能示范的平均」，现实里根本算不完。实际写代码时，每一步只随机抽 B 条示范（一个 batch，比如 256 条），算这 B 条的平均分就更新一次权重。',
          example: '对应 PyTorch 代码只有半行：score = log_probs.mean()。看到期望 𝔼 别害怕，脑子里直接替换成「抽一批样本求均值」。',
        },
        {
          title: '连续动作怎么像文字一样算概率？先用 FAST 压成几个离散“动作词”',
          op: '50×18 连续曲线 → K 个离散动作 token',
          why: '大语言模型擅长的是“从词表里选下一个词”，直接让它给 900 个连续小数算概率分布不好训。',
          kind: 'design',
          tex: '\\mathbf{a}_{t:t+H}\\in\\mathbb{R}^{50\\times 18}\\ \\xrightarrow{\\text{FAST 压缩}}\\ (u_1,\\ u_2,\\ \\dots,\\ u_K)',
          desc: '预训练阶段，作者用 FAST 算法（类似 MP3 压缩：离散余弦变换 + BPE 编码）把一整秒平滑机械臂轨迹压成一串离散编号 u_1…u_K。这样动作和文字格式完全统一，2B 视觉语言模型不用改骨架就能直接学！',
          example: '代入「拿苹果」：原本 50×18 的密密麻麻关节曲线，被压成 3 个离散动作词：[u_1=抬起机械臂, u_2=伸向苹果, u_3=闭合夹爪]。',
        },
        {
          title: '整段动作概率 = 逐词条件概率连乘，套上 log 瞬间变连加',
          op: '概率链式法则 + log(a·b) = log a + log b',
          kind: 'math',
          tex: '\\begin{aligned}\\log\\pi_\\theta(u_{1:K}\\mid\\mathbf{o},\\ell)&=\\log\\prod_{k=1}^{K}p_\\theta(u_k\\mid u_{<k},\\mathbf{o},\\ell)\\\\&=\\sum_{k=1}^{K}\\log p_\\theta(u_k\\mid u_{<k},\\mathbf{o},\\ell)\\end{aligned}',
          desc: '整套动作做对的概率 = 第 1 词做对的概率 ×（已知第 1 词后）第 2 词做对的概率 × … × 第 K 词做对的概率。多亏第 1 步提前套了 log，连乘 Π 拆成了清清爽爽的连加 Σ，每个动作词都能单独算错题分！',
          example: '实算一遍：若 3 步把握分别是 0.90、0.60、0.80，整段全对概率 = 0.90 × 0.60 × 0.80 = 43.2%，ln(0.432) = −0.839；拆成相加 ln(0.90)+ln(0.60)+ln(0.80) = −0.105−0.511−0.223 = −0.839，丝毫不差！',
        },
        {
          title: '翻个负号变「最小化损失」：这就是大名鼎鼎的交叉熵 H',
          op: 'max 变 min，整体加负号',
          kind: 'math',
          tex: '\\min_\\theta\\ \\sum_{k=1}^{K}\\underbrace{\\big(-\\log p_\\theta(u_k\\mid u_{<k},\\mathbf{o},\\ell)\\big)}_{\\text{单步交叉熵罚分 }H}',
          desc: '深度学习优化器习惯「往山下走（最小化 loss）」。因为概率 p 在 0 到 1 之间，log p 都是负数，加个负号就变成正的「罚分」：猜得越准罚分越接近 0，猜得越离谱罚分呈指数级飙升——这就是交叉熵损失 H，也是后面公式 (1) 的左半边！',
          example: '记住这条曲线直觉：p=0.95 只罚 0.05；p=0.50 罚 0.69；p=0.05 暴罚 3.00！错得最离谱的那一步梯度最大，逼着模型优先把短板补齐。',
        },
      ],
      toy: {
        type: 'pre',
        title: '交互实验室：「拿苹果」3 步动作词的连乘、log 拆解与梯度下降',
        html: `
          <p class="lab-subtitle">拖动每个动作词的猜对概率 p，观察「整段成功率」如何塌陷、交叉熵如何重点暴罚短板，再点「梯度下降练 1 步」看模型如何自己改错：</p>
          <div class="lab-tok-row">
            <div class="lab-tok-name">u1 · 抬起手臂<small>p1 = <b data-r="v1">0.90</b></small></div>
            <input type="range" data-r="p1" min="0.05" max="0.99" step="0.01" value="0.90">
            <span class="lab-pen-pill" data-r="l1">0.11</span>
          </div>
          <div class="lab-tok-row">
            <div class="lab-tok-name">u2 · 伸向苹果<small>p2 = <b data-r="v2">0.60</b></small></div>
            <input type="range" data-r="p2" min="0.05" max="0.99" step="0.01" value="0.60">
            <span class="lab-pen-pill" data-r="l2">0.51</span>
          </div>
          <div class="lab-tok-row">
            <div class="lab-tok-name">u3 · 闭合夹爪<small>p3 = <b data-r="v3">0.80</b></small></div>
            <input type="range" data-r="p3" min="0.05" max="0.99" step="0.01" value="0.80">
            <span class="lab-pen-pill" data-r="l3">0.22</span>
          </div>
          <div class="lab-trace" data-r="trace"></div>
          <div class="big" data-r="v"></div>
          <div class="opts">
            <button class="primary-act" data-r="step">梯度下降练 1 步 ↓</button>
            <button data-r="preset-bad">模拟卡壳：第 2 步只猜对 5%</button>
            <button data-r="preset-init">刚初始化（瞎猜 25%）</button>
          </div>
          <p class="lab-status" data-r="status"></p>
        `,
      },
    },
    {
      id: 'F2',
      title: '两层分解：先想子任务，再出动作',
      keys: [
        '\\pi_\\theta(\\mathbf{a}_{t:t+H}\\vert\\mathbf{o}_t,\\hat{\\ell})\\pi_\\theta(',
        '\\pi_\\theta(\\mathbf{a}_{t:t+H},\\hat{\\ell}\\vert\\mathbf{o}_t,\\ell)',
      ],
      symbols: [
        ['\\ell', '总指令，例如“把碗碟放进水槽”'],
        ['\\hat{\\ell}', '子任务文字：模型自己生成的下一步，例如“拿起盘子”'],
        ['\\mathbf{o}_t', '当前观测：多路图像 + 关节状态 q_t'],
        ['\\mathbf{a}_{t:t+H}', '50 步动作块，形状约 50×18'],
      ],
      steps: [
        {
          kind: 'math',
          tex: 'p(\\mathbf{a},\\hat{\\ell}\\mid\\mathbf{o},\\ell)',
          desc: '联合建模目标：看一眼画面和总指令，同时决定“做什么子任务”和“怎么动”。',
        },
        {
          op: '概率链式法则 p(A,B) = p(A|B)p(B)',
          kind: 'math',
          tex: '=\\ p(\\mathbf{a}\\mid\\hat{\\ell},\\mathbf{o},\\ell)\\;p(\\hat{\\ell}\\mid\\mathbf{o},\\ell)',
          desc: '恒等变形，对任意概率分布都成立，还没做任何近似。',
        },
        {
          op: '作者设计假设：有了子任务就不需要总指令',
          kind: 'design',
          tex: 'p(\\mathbf{a}\\mid\\hat{\\ell},\\mathbf{o},\\ell)\\ \\approx\\ p(\\mathbf{a}\\mid\\hat{\\ell},\\mathbf{o})',
          desc: '这一步不是推出来的，是作者的条件独立设计！好处：低层只看短指令（“拿起盘子”），于是大量只有短指令的其他机器人数据可以直接复用。',
        },
        {
          op: '代回，两项共用同一套模型参数 θ',
          kind: 'design',
          tex: '\\pi_\\theta(\\mathbf{a},\\hat{\\ell}\\mid\\mathbf{o}_t,\\ell)=\\underbrace{\\pi_\\theta(\\mathbf{a}\\mid\\mathbf{o}_t,\\hat{\\ell})}_{\\text{低层出动作}}\\ \\underbrace{\\pi_\\theta(\\hat{\\ell}\\mid\\mathbf{o}_t,\\ell)}_{\\text{高层想子任务}}',
          desc: '得到原文公式：等号两边三个 π_θ 是同一个网络，只是输入上下文不同。',
        },
        {
          op: '推理时按顺序两步采样',
          kind: 'math',
          tex: '\\hat{\\ell}^\\ast\\sim\\pi_\\theta(\\hat{\\ell}\\mid\\mathbf{o}_t,\\ell)\\ \\Longrightarrow\\ \\mathbf{a}\\sim\\pi_\\theta(\\mathbf{a}\\mid\\mathbf{o}_t,\\hat{\\ell}^\\ast)',
          desc: '先逐字生成子任务文本，再以它为条件去噪出 50 步动作。执行完一块就重新来一轮。',
        },
      ],
      toy: {
        type: 'dec',
        title: '玩具例子：切换总指令看两层分工',
        html: `
          <div class="opts" data-r="cmds">
            <button class="on" data-i="0">把碗碟放进水槽</button>
            <button data-i="1">收拾卧室</button>
            <button data-i="2">东西放进抽屉</button>
          </div>
          <div data-r="rows"></div>
          <p class="tag">子任务序列是示意，措辞参照论文图中的例子。</p>
        `,
      },
    },
    {
      id: 'F3',
      title: '一个 Transformer，三种 token',
      keys: [
        'y_{1:N}=f\\big(',
        'x_i^w\\in\\mathbb{N}',
        'A(x_{1:N})\\in[0,1]^{N\\timesN}',
        'y^\\ell_{1:M},y^a_{1:H}',
        'M+H\\leN',
      ],
      symbols: [
        ['x_{1:N}', 'N 个混合输入 token（图像块、文字、带噪动作排成一串）'],
        ['\\rho(x_i)', '类型路由标签：决定走哪个编码器以及 VLM 还是动作专家权重'],
        ['A', 'N×N 的 0/1 注意力掩码表：A_ij=1 表示第 i 个 token 能看见第 j 个'],
        ['f', '混合专家式 Transformer：2B PaliGemma VLM + 300M 动作专家'],
        ['y^\\ell,\\ y^a', '文字输出 logits（M 个）与动作专家输出（H 个）'],
      ],
      steps: [
        {
          kind: 'design',
          tex: 'x_i\\in\\Big\\{\\underbrace{\\mathbb{N}}_{\\text{文字 token}},\\ \\underbrace{\\mathbb{R}^{p\\times p\\times 3}}_{\\text{图像块}},\\ \\underbrace{\\mathbb{R}^{d}}_{\\text{带噪动作}}\\Big\\}',
          desc: '三种模态塞进同一个序列。机器人关节状态 q_t 被离散化后当作文字 token 处理。',
        },
        {
          op: '各自编码成统一维度向量',
          kind: 'design',
          tex: 'e_i=\\begin{cases}E[x_i] & \\text{文字：查词表}\\\\ \\mathrm{ViT}(x_i) & \\text{图像：视觉编码器}\\\\ W x_i & \\text{动作：一层线性投影}\\end{cases}',
          desc: '不同模态经过各自入口，对齐到 Transformer 能做自注意力的隐藏向量。',
        },
        {
          op: '按 ρ 选权重，按 A 决定谁看谁',
          kind: 'design',
          tex: 'h_i^{(l+1)}=\\mathrm{Block}^{(l)}_{\\rho(x_i)}\\big(h_i^{(l)};\\ \\{h_j^{(l)}: A_{ij}=1\\}\\big)',
          desc: '每一层里，各 token 用对应类型的 FFN/投影权重，仅在注意力层跨模态交互 [推断：公式为示意，原文用文字描述]。',
        },
        {
          op: '输出拆成两路计算损失',
          kind: 'math',
          tex: 'y_{1:N}\\ \\to\\ \\big(\\underbrace{y^\\ell_{1:M}}_{\\text{文字 logits}},\\ \\underbrace{y^a_{1:H}}_{\\text{动作输出}}\\big),\\quad M+H\\le N',
          desc: '前缀里的图像块和输入指令不计算预测损失，所以参与算损失的输出数 M+H 不超过总长 N。',
        },
      ],
      toy: {
        type: 'arch',
        title: '注意力掩码表：行能看见列吗？',
        html: `
          <div style="overflow-x:auto"><table data-r="mask"></table></div>
          <p class="tag">深色 ● 表示双向可见，浅色 ◐ 表示只看前面（自回归），空白表示看不见。子任务一行按“动作以子任务为条件”推断 [推断]。</p>
        `,
      },
    },
    {
      id: 'F4',
      title: '流匹配：插值 → 训练目标 → 10 步去噪',
      keys: [
        '^{\\tau,\\omega}=\\tau\\mathbf{a}_{t:t+H}+(1-\\tau)\\omega',
        '\\omega-\\mathbf{a}_{t}',
        '\\omega-\\mathbf{a}_t',
      ],
      symbols: [
        ['\\tau', '流匹配时间，范围 [0, 1]。本文约定 0 是纯噪声，1 是真动作'],
        ['\\omega', '标准高斯噪声 N(0, I)，形状与动作块相同（50×18）'],
        ['\\mathbf{a}^{\\tau,\\omega}', '半成品动作：真动作和噪声按比例 τ 线性混合'],
        ['f^a_\\theta', '3 亿参数动作专家：看半成品与观测，猜测“速度方向”'],
      ],
      steps: [
        {
          kind: 'design',
          tex: '\\mathbf{a}^{\\tau}=\\tau\\,\\mathbf{a}+(1-\\tau)\\,\\omega,\\qquad \\omega\\sim\\mathcal{N}(0,I)',
          desc: '线性插值定义：τ 从 0 走到 1，就是从纯噪声 ω 沿直线走到真实动作 a。',
        },
        {
          op: '对 τ 求导得直线速度',
          kind: 'math',
          tex: '\\frac{d\\mathbf{a}^{\\tau}}{d\\tau}=\\mathbf{a}-\\omega',
          desc: 'τa 求导得 a，(1-τ)ω 求导得 -ω。结果不含 τ，说明理想速度沿整条直线恒定不变。',
        },
        {
          op: '原文符号约定：取负号作为目标',
          kind: 'design',
          tex: 'u=\\omega-\\mathbf{a}=-\\frac{d\\mathbf{a}^{\\tau}}{d\\tau}',
          desc: '作者让网络预测“从真动作指向噪声”的向量 u，与前进速度只差一个负号。',
        },
        {
          op: '训练：平方误差拟合 u',
          kind: 'math',
          tex: '\\min_\\theta\\ \\big\\|\\,u-f^a_\\theta(\\mathbf{a}^{\\tau},\\mathbf{o}_t)\\,\\big\\|^2',
          desc: '随机抽 τ 和 ω 造出半成品，让动作专家猜 u。这就是公式 (1) 的第二项。',
        },
        {
          op: '推理：10 步欧拉积分（δ = 0.1）',
          kind: 'math',
          tex: '\\begin{aligned}x_0&=\\omega,\\\\ x_{k+1}&=x_k-\\delta\\,f^a_\\theta(x_k,\\tau_k),\\quad \\tau_{k+1}=\\tau_k+\\delta\\end{aligned}',
          desc: '从纯噪声出发，每一步逆着网络猜的 u 走 0.1 步，10 步就能还原平滑动作块。',
        },
        {
          op: '理想情况验算',
          kind: 'math',
          tex: 'x_{10}=\\omega-10\\times0.1\\times(\\omega-\\mathbf{a})=\\mathbf{a}',
          desc: '网络若完全猜准，10 步刚好回到真动作 a。多模态示范下网络学到条件平均方向，轨迹会微弯 [推断：流匹配一般性质]。',
        },
      ],
      toy: {
        type: 'flow',
        title: '玩具例子：把动作压成 2 维拖一拖',
        html: `
          <svg data-r="svg" viewBox="0 0 480 270" style="width:100%;height:auto;display:block" role="img" aria-label="噪声到动作的二维插值"></svg>
          <div class="row"><span>τ = <b data-r="tv">0.30</b></span><input type="range" data-r="tau" min="0" max="1" step="0.01" value="0.3"></div>
          <p class="num" data-r="num"></p>
          <div class="opts"><button data-r="run">推理：走 10 步</button><button data-r="reroll">重抽噪声 ω</button></div>
        `,
      },
    },
    {
      id: 'F5',
      title: '公式 (1)：一个损失管两种动作',
      keys: [
        '\\alpha\\left\\|\\omega-\\mathbf{a}_{t:t+H}-f^a_\\theta',
        '\\alpha=0',
        '\\alpha=10.0',
      ],
      intuition: {
        headline: '先忘掉公式：这是一张「同时考大脑和小脑」的两题考卷',
        scene: '想象机器人在厨房准备「拿起陶瓷杯」。它体内装着两部分：① 大脑（2B 语言视觉模型）：擅长做离散选择题（说子任务「拿起杯子」+ 预测 FAST 压缩动作词），训练飞快但推理要逐字慢吐；② 小脑（3 亿参数动作专家）：擅长画连续轨迹（从噪声 10 步去噪，一次性并行吐出 50 步丝滑机械臂动作），推理极快但从零训太慢。公式 (1) 就是把两道题印在同一张考卷上：总罚分 = 大脑选择题罚分 + α × 小脑画图罚分！',
      },
      symbols: [
        ['\\mathbb{E}_{\\mathcal{D},\\tau,\\omega}', '对一批样本 + 随机掺噪比例 τ + 随机噪声 ω 求平均', '代码里就是抽一个 batch 算 loss.mean()'],
        ['H(x_{1:M}, f^\\ell_\\theta)', '第 1 题：大脑的「选择题罚分」（交叉熵）', '正确词/FAST token 猜对概率 p 越低，−ln p 罚得越狠；注意和动作长度 H 不是同一个字母！'],
        ['\\mathbf{a}^{\\tau,\\omega}', '故意掺了噪的「半成品动作」= τ·真动作 + (1−τ)·噪声', '例：τ=0 是纯瞎猜噪声，τ=1 是完美真动作，τ=0.3 是 30% 真动作混 70% 噪声'],
        ['\\omega - \\mathbf{a}_{t:t+H}', '第 2 题的标准答案箭头 u（指向「要擦掉的噪声方向」）', '推理时从纯噪声出发，分 10 步减去它，噪声正好抵消干净落回真动作！'],
        ['f^a_\\theta(\\cdot)', '小脑（300M 动作专家）实际猜出来的箭头', '猜得越靠近标准答案 u，平方距离 ‖u − f^a‖² 越接近 0'],
        ['\\alpha', '第 2 题的权重开关', '预训练 α=0（先只练大脑，省算力）；后训练 α=10（接上小脑重点猛练）'],
      ],
      steps: [
        {
          title: '总览公式 (1)：一张考卷，左右两道大题相加',
          kind: 'math',
          tex: '\\begin{aligned}\\mathcal{L}(\\theta)&=\\underbrace{H\\big(x_{1:M},\\,f^\\ell_\\theta(\\mathbf{o}_t,\\ell)\\big)}_{\\text{第 1 题：大脑猜离散词与 FAST 动作（交叉熵）}}\\\\&\\quad+\\alpha\\,\\underbrace{\\big\\|\\,(\\omega-\\mathbf{a}_{t:t+H})-f^a_\\theta(\\mathbf{a}^{\\tau,\\omega},\\mathbf{o}_t,\\ell)\\,\\big\\|^2}_{\\text{第 2 题：小脑看半成品猜去噪方向（平方误差）}}\\end{aligned}',
          desc: '别被这一长串吓到！整条公式其实就干一件事：算出「大脑错题分」和「小脑错题分」，按权重 α 加起来当总损失 L。训练的目标就是拧参数 θ，把总损失越压越小。',
          example: '代入「拿陶瓷杯」：假设此刻大脑把下一个动作词猜对的概率是 70%（罚分 −ln 0.70 = 0.357），小脑猜的去噪箭头跟标准答案差了一点点（距离平方 0.130）。后训练 α = 10 时，总损失 = 0.357 + 10 × 0.130 = 1.657。',
        },
        {
          title: '拆解左半边 H：大脑怎么靠“做选择题”学会动作？',
          op: '展开第 1 题：交叉熵 H(·,·)',
          why: '怎么让原本只会聊天的视觉语言模型学会控制机械臂？把连续机械臂轨迹用 FAST 算法压成一串离散“动作词”，和子任务文字拼成同一条句子 x_1…x_M！',
          kind: 'math',
          tex: 'H\\big(x_{1:M},\\,f^\\ell_\\theta\\big)=\\sum_{m=1}^{M}\\big(-\\log p_\\theta(x_m\\mid x_{<m},\\mathbf{o}_t,\\ell)\\big)',
          desc: '每一步模型都要从词表里选出下一个正确的文字或 FAST 动作词，给出一个把握概率 p。如果把握很高（p=0.95），−ln 0.95 = 0.05 几乎不罚；如果猜错了（p=0.10），−ln 0.10 = 2.30 立刻重罚，逼着大脑改权重。',
          example: '直观感受：这一项让 2B VLM 复用大语言模型最擅长的“下一个词预测”，在 97.6% 来自网页和其他机器人的杂数据上吸收常识和泛化能力，收敛飞快！',
        },
        {
          title: '拆解右半边 ‖u − f^a‖²：小脑怎么靠“反推噪声”学会连续画轨迹？',
          op: '展开第 2 题：流匹配去噪',
          why: '为什么让小脑猜 u = ω − a（噪声减真动作），而不是直接让它猜真动作 a？因为这样推理时从纯噪声出发，能稳定地分 10 步平滑雕出连续轨迹，避免多模态动作取平均糊成一团！',
          kind: 'math',
          tex: '\\begin{aligned}\\mathbf{a}^{\\tau,\\omega}&=\\tau\\,\\mathbf{a}+(1-\\tau)\\,\\omega,\\qquad u=\\omega-\\mathbf{a}\\\\&\\text{推理 10 步：}\\ x_{10}=\\omega-10\\times0.1\\times(\\omega-\\mathbf{a})=\\mathbf{a}\\end{aligned}',
          desc: '训练时随机抽一个掺水比例 τ ∈ [0, 1]，把真动作 a 和高斯噪声 ω 混成半成品 a^τ 塞给小脑，考它能不能猜出「偏差向量 u = ω − a」。只要小脑猜得准（平方距离 ‖u − f^a‖² ≈ 0），真正上机推理时就从纯噪声 x_0 = ω 起步，逆着小脑指的方向走 10 步（每步减 0.1×f^a），刚好把噪声擦得一干二净，精准停在真动作 a 上！',
          example: '代入 2D 手臂坐标：杯子真动作 a = (+0.8, +0.4)，随机噪声 ω = (−0.6, +1.0)，标准答案箭头 u = ω − a = (−1.4, +0.6)。若小脑猜 f^a = (−1.1, +0.4)，误差是 (−0.3, +0.2)，平方误差 = 0.3² + 0.2² = 0.130。',
        },
        {
          title: '为什么要先 α = 0 训 28 万步，再切 α = 10 训 8 万步？',
          op: '两阶段分工：省算力 + 梯度配平',
          why: '既想要离散词「训练飞快」，又想要流匹配「推理 50 Hz 极快」，还要防止两项损失打架！',
          kind: 'design',
          tex: '\\begin{aligned}\\text{预训练（28 万步, }\\alpha=0\\text{）：}&\\ \\mathcal{L}_{\\text{pre}}=H\\\\\\text{后训练（8 万步, }\\alpha=10\\text{）：}&\\ \\mathcal{L}_{\\text{post}}=H+10\\,\\|u-f^a_\\theta\\|^2\\end{aligned}',
          desc: '前 28 万步设 α=0 关掉小脑，全力用 FAST 离散词把 2B 大脑训懂世界（比前作 π0 从零训流匹配省大量算力）；后 8 万步再接上随机初始化的 3 亿小脑并打开 α=10。为什么乘 10 而不是 1？因为 MSE 数值天生比交叉熵小一个量级（约 0.08 vs 0.8），乘 10 才能把小脑的话语权拉回同一量级，防止被大脑梯度淹没！',
          example: '推理时只用小脑：FAST 需要逐字自回归吐几十个 token，跑 50 Hz 机械臂太慢；练好的小脑一次前向就能并行输出整整 50 步平滑动作！',
        },
        {
          title: '防作弊考场纪律：为什么小脑绝不能偷看 FAST 答案？',
          op: '注意力掩码 A_ij = 0',
          why: '后训练时，同一条样本的序列里同时排着「第 1 题的 FAST 标准答案」和「第 2 题的小脑考卷」……',
          kind: 'design',
          tex: 'A_{ij}=0\\qquad (i\\in\\text{小脑动作专家},\\ j\\in\\text{FAST 离散动作 token})',
          desc: '如果不加限制，小脑通过 Transformer 自注意力一扭头就能看见旁边的 FAST 离散动作 token，直接把答案抄成连续轨迹，训练损失轻松降到 0——但根本没学会看厨房照片和指令！等真上机器人干活时，现场根本没有 FAST 答案可抄，机械臂立刻抓瞎。所以作者在注意力掩码里竖起单向隔板：小脑只能看画面、指令和子任务，绝对看不见 FAST token。',
          example: '考场类比：第 1 题（笔试选择题）和第 2 题（实操画轨迹）同桌考试，中间立一块单向挡板，逼着小脑真正自己看懂杯子在哪！',
        },
      ],
      toy: {
        type: 'loss',
        title: '交互实验室：亲手训练公式 (1)，再跑 10 步去噪抓杯子！',
        html: `
          <p class="lab-subtitle">左图看「大脑交叉熵」，右图看「小脑 2D 去噪抓杯子」。试试先在 α=0 点训练，再切 α=10 点训练，最后点「去噪 10 步」看机械臂能不能抓到杯子！</p>
          <div class="opts" data-r="ph">
            <button data-a="0">预训练 α=0（只练大脑）</button>
            <button data-a="10" class="on">后训练 α=10（联合训练）</button>
          </div>
          <svg class="lab-svg" data-r="svg" viewBox="0 0 430 185" role="img" aria-label="大脑交叉熵与小脑流匹配联合可视化"></svg>
          <div class="row"><span>权重 α = <b data-r="av">10</b></span><input type="range" data-r="alpha" min="0" max="20" step="1" value="10"></div>
          <div class="row"><span>大脑概率 p = <b data-r="pv">0.55</b></span><input type="range" data-r="prob" min="0.05" max="0.99" step="0.01" value="0.55"></div>
          <div class="row"><span>掺噪比例 τ = <b data-r="tv">0.35</b></span><input type="range" data-r="tau" min="0" max="0.95" step="0.05" value="0.35"></div>
          <div class="row"><span>小脑误差 = <b data-r="ev">0.75</b></span><input type="range" data-r="err" min="0" max="1.20" step="0.05" value="0.75"></div>
          <div class="lab-split-wrap">
            <div class="lab-split-label">
              <span data-r="bshare">大脑损失占比</span>
              <span data-r="ashare">小脑加权占比</span>
            </div>
            <div class="lab-split-bar">
              <i data-r="bbar" style="background:#2563eb;width:50%"></i>
              <i data-r="abar" style="background:#e11d48;width:50%"></i>
            </div>
          </div>
          <div class="lab-trace" data-r="trace"></div>
          <div class="big" data-r="v"></div>
          <div class="opts">
            <button class="primary-act" data-r="train">训练一步（梯度下降 ↓）</button>
            <button data-r="denoise">用当前小脑去噪 10 步 ▶</button>
            <button data-r="cheat">演示：撤掉防作弊隔板</button>
            <button data-r="reset">重置</button>
          </div>
          <p class="lab-status" data-r="status"></p>
        `,
      },
    },
    {
      id: 'F6',
      title: '时间步编码：τ 怎么注入每一层',
      keys: ['\\mathrm{swish}(W_2\\cdot', '\\phi:\\mathbb{R}\\to\\mathbb{R}^w'],
      symbols: [
        ['\\phi(\\tau)', '正弦位置编码：把标量时间 τ 展开成 w 维向量'],
        ['W_1,W_2', '两个可学习的 w×w 权重矩阵'],
        ['\\mathrm{swish}', '平滑激活函数 x · sigmoid(x)'],
      ],
      steps: [
        {
          kind: 'math',
          tex: '\\begin{aligned}\\phi(\\tau)=\\big[&\\sin(\\omega_1\\tau),\\cos(\\omega_1\\tau),\\dots,\\\\&\\sin(\\omega_{w/2}\\tau),\\cos(\\omega_{w/2}\\tau)\\big]\\end{aligned}',
          desc: '用不同频率的 sin/cos 展开单个标量 τ，相近时间得到相近向量 [推断：Transformer 正弦编码标准写法]。',
        },
        {
          op: '经过两层 swish MLP',
          kind: 'design',
          tex: 'c=\\mathrm{swish}\\big(W_2\\,\\mathrm{swish}(W_1\\,\\phi(\\tau))\\big)',
          desc: '得到表达“现在处于去噪第几步”的条件向量 c，即附录原文公式。',
        },
        {
          op: 'adaRMSNorm：注入动作专家每一层',
          kind: 'design',
          tex: '\\mathrm{AdaRMSNorm}(h)=\\frac{h}{\\mathrm{RMS}(h)}\\odot\\big(1+\\gamma(c)\\big)+\\beta(c)',
          desc: '用 c 控制每一层归一化的缩放 γ 和平移 β [推断：AdaNorm 常见形式，原文未写展开式]。',
        },
        {
          op: '与 π0 的结构差异',
          kind: 'design',
          tex: '\\begin{aligned}\\pi_0&:\\ \\mathrm{MLP}([W\\mathbf{a}^\\tau;\\,\\phi(\\tau)])\\\\ \\pi_{0.5}&:\\ c\\ \\text{独立注入每一层}\\end{aligned}',
          desc: 'π0 在入口处把 τ 直接拼进动作向量；π0.5 让 τ 单独走支路调制每一层。',
        },
      ],
      toy: {
        type: 'mlp',
        title: '拖动 τ，看 φ(τ) 的 16 个频率分量',
        html: `
          <div class="wave" data-r="w"></div>
          <div class="row"><span>τ = <b data-r="tv">0.30</b></span><input type="range" data-r="tau" min="0" max="1" step="0.01" value="0.3"></div>
          <p class="tag">示意频率 1, 2, 4 … 128；左半为 sin，右半为 cos。</p>
        `,
      },
    },
    {
      id: 'F7',
      title: 'τ 为什么用 Beta(1.5, 1) 分布抽',
      keys: ['\\mathrm{Beta}(\\frac{s-\\tau}{s}', '\\delta>1-s'],
      symbols: [
        ['s', '采样上限 0.999（留出 0.001 边界）'],
        ['\\delta', '推理欧拉步长（10 步去噪时 δ = 0.1）'],
        ['\\mathrm{Beta}(\\alpha,\\beta)', '定义在 [0, 1] 上的连续概率分布'],
      ],
      steps: [
        {
          kind: 'design',
          tex: 'p(\\tau)=\\mathrm{Beta}\\big(\\tfrac{s-\\tau}{s};\\ 1.5,\\ 1\\big),\\quad s=0.999',
          desc: '附录给出的采样分布：不用均匀采样，而是偏向一侧。',
        },
        {
          op: '换元 u = (s − τ) / s',
          kind: 'math',
          tex: 'u\\sim\\mathrm{Beta}(1.5,1),\\qquad p(u)=1.5\\,u^{0.5}',
          desc: 'Beta(α, 1) 密度正比于 u^(α−1)。因此 u 越接近 1，抽到概率越高。',
        },
        {
          op: '换回 τ = s(1 − u)',
          kind: 'math',
          tex: 'u\\uparrow\\ \\Longrightarrow\\ \\tau\\downarrow',
          desc: 'τ 小的时刻抽得更频繁。按本文约定 τ 小 = 噪声大，意味着多练“在很吵时找准方向” [推断]。',
        },
        {
          op: '代码怎么抽：逆变换采样',
          kind: 'math',
          tex: 'F(u)=u^{1.5}\\ \\Rightarrow\\ u=U^{1/1.5},\\quad U\\sim\\mathcal{U}(0,1)',
          desc: '抽一个 [0,1] 均匀随机数再开 1.5 次方根。下面的直方图就是用这行公式抽 5000 次画的。',
        },
        {
          op: '为什么封顶 s = 0.999',
          kind: 'design',
          tex: '\\tau\\le s,\\qquad \\delta>1-s=0.001',
          desc: '推理步长大于 0.001（即 ≤1000 步）时根本到不了 τ > 0.999，不必浪费算力训练。',
        },
      ],
      toy: {
        type: 'tau',
        title: '实抽 5000 次 τ 的分布直方图',
        html: `
          <div class="hist" data-r="h"></div>
          <div style="display:flex;justify-content:space-between" class="tag"><span>τ=0 纯噪声（抽得多）</span><span>τ=1 真动作</span></div>
        `,
      },
    },
    {
      id: 'F8',
      title: '动作分位数归一化到 [-1, 1]',
      keys: ['[-1,1]'],
      symbols: [
        ['q^{01}_j,\\ q^{99}_j', '第 j 个动作维度的 1% 与 99% 分位数（各数据集独立统计）'],
        ['d', '所有机器人数据集对齐后的统一动作维度'],
      ],
      steps: [
        {
          kind: 'design',
          tex: 'q^{01}_j,\\ q^{99}_j\\quad\\text{按数据集与动作维度 }j\\text{ 分别统计}',
          desc: '原文：每个数据集的每个关节/底盘维度用 1% 和 99% 分位数归一化。',
        },
        {
          op: '线性映射到 [-1, 1]',
          kind: 'math',
          tex: '\\tilde a_j=2\\,\\frac{a_j-q^{01}_j}{q^{99}_j-q^{01}_j}-1',
          desc: '把 q01 映到 −1、q99 映到 +1 [推断：原文仅文字说明分位数归一化，未给公式]。',
        },
        {
          op: '为什么不用 min / max',
          kind: 'design',
          tex: '\\text{少数离群点}\\Rightarrow|\\tilde a_j|>1,\\ \\text{但不压扁主体分布}',
          desc: '用极值的话，哪怕 1 帧传感器毛刺也会把其余 99% 正常动作挤成一团 [推断]。',
        },
        {
          op: '不同机器人维度对齐：右侧补零',
          kind: 'design',
          tex: '\\mathbf{a}=[\\,a_1,\\dots,a_{d_r},\\ 0,\\dots,0\\,]\\in\\mathbb{R}^{d}',
          desc: '自由度少的机器人后面补 0，塞进同一个网络里协同训练。',
        },
      ],
      toy: {
        type: 'norm',
        title: '代入数字算一次',
        html: `
          <p class="num">q01 = −0.20, q99 = 0.60, 当前关节目标 a = 0.30<br>ã = 2 × (0.30 − (−0.20)) / (0.60 − (−0.20)) − 1 = <b>0.25</b></p>
          <p class="tag">数值为示意。</p>
        `,
      },
    },
    {
      id: 'F9',
      title: 'H = 49：动作块到底有多长',
      keys: ['H=49'],
      symbols: [
        ['t', '当前控制时刻'],
        ['H', '动作下标跨度参数（注意不是交叉熵 H）'],
      ],
      steps: [
        {
          kind: 'math',
          tex: '\\mathbf{a}_{t:t+H}=(\\mathbf{a}_t,\\ \\mathbf{a}_{t+1},\\ \\dots,\\ \\mathbf{a}_{t+H})',
          desc: '闭区间切片：首尾两帧都算在内。',
        },
        {
          op: '数一共有多少帧',
          kind: 'math',
          tex: '(t+H)-t+1=H+1=50',
          desc: '附录写明动作视野（action horizon）为 50 步。',
        },
        {
          op: '解出 H',
          kind: 'math',
          tex: 'H=49',
          desc: '所以原文里写的是 H = 49。',
        },
        {
          op: '换算成真实物理时间',
          kind: 'math',
          tex: '50\\ \\text{步}\\div 50\\ \\text{Hz}=1\\ \\text{秒}',
          desc: '机器人以 50 Hz 发送目标指令，一块刚好覆盖未来 1 秒。',
        },
        {
          op: '张量形状',
          kind: 'math',
          tex: '\\mathbf{a}_{t:t+H}\\in\\mathbb{R}^{50\\times d},\\qquad d\\in\\{18,19\\}',
          desc: '两款移动操作机器人分别是 18 维和 19 维（双 6-DoF 臂 + 双夹爪 + 3 维底盘速度 + 1/2 维升降）。',
        },
      ],
    },
  ],
};

export const REGISTERED_PACKS = [PI05_PACK];

export function matchPackForTex(src) {
  for (const pack of REGISTERED_PACKS) {
    if (pack.matchTex(src)) return pack;
  }
  return null;
}

export function findChainForTex(pack, tex) {
  if (!pack || !pack.chains) return null;
  const norm = normalizeKey(tex);
  if (!norm) return null;
  for (const ch of pack.chains) {
    if (ch.keys.some((k) => norm.includes(normalizeKey(k)))) {
      return ch;
    }
  }
  return null;
}

export function findSectionSummary(pack, sectionTitle) {
  if (!pack || !pack.sectionSummaries) return null;
  const t = String(sectionTitle || '');
  return pack.sectionSummaries.find((item) => item.match.test(t)) || null;
}
