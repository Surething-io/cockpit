import type { Locale } from '@/lib/i18n';

export const messages = {
  en: {
    nav: {
      home: 'Home',
      product: 'Features',
      engines: 'Engines',
      faq: 'FAQ',
      install: 'Install',
      back: 'Back home',
      docs: 'Docs',
      blog: 'Blog',
      changelog: 'Changelog',
      github: 'GitHub',
    },
    hero: {
      headline: 'OpenCockpit',
      // Page <title>. Kept separate from `headline` because the root layout's
      // title template appends ' · OpenCockpit'; using `headline` here rendered
      // the tab as "OpenCockpit · OpenCockpit".
      metaTitle: 'OpenCockpit — Open-Source AI Coding Cockpit for Claude & Any Model',
      subheadline: 'One seat. One AI. Everything under control.',
      // Short, punchy lead shown in the Hero. `description` below stays long for
      // JSON-LD / structured data — don't merge them.
      lead:
        'The open-source, self-hosted AI coding Cockpit. Any model, an agent that drives your browser, databases and code graph, and every change reviewable. Runs on your machine; open it from the desktop or your phone.',
      pronounce: '/ˈkɒkpɪt/ — like an aircraft cockpit',
      description:
        'OpenCockpit is an open-source, self-hosted AI coding Cockpit. Run any model in its own tab — Claude, Codex, Antigravity (Gemini), Grok, DeepSeek, GLM, Kimi, Ark, Bailian or local Ollama — natively, with an API key or a coding plan instead of a CLI per vendor. The agent can drive your logged-in Chrome, PostgreSQL, MySQL, Redis and Neo4j, and query the code graph; every tool call is snapshotted, so each change, Bash included, can be reviewed as a diff. Built-in commands carry the work from requirements to review. Runs on your machine; open it from the desktop app, a browser or your phone.',
      // SEO ≤160 chars — used by metadata only, not visible on the page. Don't merge with description.
      metaDescription:
        'Self-hosted AI coding Cockpit: Claude, Codex, DeepSeek or local Ollama per tab, an agent that drives your browser and databases, every change reviewable. MIT.',
      installLabel: 'Install',
      tryOnline: 'Try Online',
      githubStar: 'Star on GitHub',
      videoNotice: 'Watch the 24-second tour',
      badge: 'Claude · Codex · DeepSeek · GLM · Kimi · Ollama',
    },
    home: {
      headline: 'Your AI coding cockpit',
      lead: 'Run Claude, Codex and local models side by side.',
      detail: 'Review code, test and browse in one window.',
      install: 'Install now',
      watch: 'Watch tour',
      close: 'Close tour',
      zoom: 'Enlarge workspace preview',
      workspace: 'From first task to passing tests',
      read: 'Read the guide',
      more: 'More troubleshooting tips',
      features: [
        {
          panel: 'Agent' as const,
          doc: 'agent/sessions',
          frame: 'engines',
          title: 'Parallel sessions',
          body: 'Ask Claude to check a payment endpoint while Codex adds tests. Each session keeps its context when you switch projects.',
        },
        {
          panel: 'Explorer' as const,
          doc: 'agent/snapshots',
          frame: 'diff',
          title: 'Review each change',
          body: 'Inspect the diff for a single tool call. Select a line to send feedback directly to the agent.',
        },
        {
          panel: 'Console' as const,
          doc: 'console/terminal',
          frame: 'console',
          title: 'Run and verify',
          body: 'Run tests in a terminal, check the page in an authorized Chrome tab and verify the database writes. Keep each view open as you work.',
        },
      ],
      faq: [
        {
          question: 'Is OpenCockpit free?',
          answer: 'OpenCockpit is free under the MIT license. Online providers charge for subscriptions or API usage. You can also run Ollama locally.',
          doc: '',
          link: '',
        },
        {
          question: 'Can I use an existing coding plan?',
          answer: 'Choose GLM, Kimi, Ark, Bailian or DeepSeek in a new session and enter the API key for your plan.',
          doc: 'agent/engines',
          link: 'Engine setup',
        },
        {
          question: 'Does my code leave my machine?',
          answer: 'The workspace runs locally. Online models receive the code and context needed for the task. Use a local Ollama model for offline work.',
          doc: '',
          link: '',
        },
        {
          question: 'How do I give an agent access to Chrome?',
          answer: 'Install the OpenCockpit Bridge extension and approve the tab you want the agent to use.',
          doc: 'console/chrome-extension',
          link: 'Install the extension',
        },
        {
          question: 'Can I follow tasks on my phone?',
          answer: 'Yes. Set up remote access, then check progress and reply in the Android app or your phone’s browser.',
          doc: 'get-started/phone-app',
          link: 'Phone app',
        },
      ],
      tour: {
        label: 'Product tour',
        play: 'Play tour',
        pause: 'Pause tour',
        previous: 'Previous chapter',
        next: 'Next chapter',
        chapters: [
          {
            title: 'Parallel',
            caption: 'Start as many sessions as you like, in any project. A session number spins while its agent is working.',
            alt: 'Six Claude sessions running at once across two projects, each session number ringed by an orange spinner',
          },
          {
            title: 'Results',
            caption: 'Finished sessions turn solid orange. Open one to read the answer and every tool call behind it.',
            alt: 'A finished session showing its answer and the Grep and Read calls behind it, next to the other finished sessions',
          },
          {
            title: 'Engines',
            caption: 'Pick the engine per session: Claude, Codex, Grok, DeepSeek, GLM, Kimi, or a local Ollama model.',
            alt: 'The new-session menu listing Claude, Codex, DeepSeek, GLM, Grok, Kimi and Ollama',
          },
          {
            title: 'Review',
            caption: 'Review what the agent changed as a diff in Explorer, file by file, before you commit.',
            alt: 'Explorer showing the uncommitted diff of payments.ts next to the list of changed files',
          },
          {
            title: 'Console',
            caption: 'Run tests, preview files and keep terminals open in Console, without leaving the workspace.',
            alt: 'Console with a passing npm test run, a README preview and two git commands',
          },
        ],
      },
      copy: {
        idle: 'Copy',
        copied: 'Copied',
        // Shown when the clipboard API is unavailable (any non-secure origin —
        // including the shared-dev-box HTTP deployment this product advertises).
        // Mirrors the zh string: the recovery is "copy it yourself", not
        // "select it" — the component has already done the selecting.
        failed: 'Copy manually',
      },
      engines: {
        headline: 'Keep using your favorite engines',
        desc: 'Choose an engine for each session. Select one below to see how to connect.',
        guide: 'Setup guide',
        items: [
          { name: 'Claude', hint: 'Run claude in your terminal to sign in with Claude Code.' },
          { name: 'Codex', hint: 'Sign in to the Codex CLI, then choose Codex in a new session.' },
          { name: 'Antigravity', id: 'agy', hint: 'Run agy in your terminal to sign in with Google, then choose Antigravity in a new session.' },
          { name: 'Grok', hint: 'Run grok login, then start a Grok session.' },
          { name: 'DeepSeek', hint: 'Enter your DeepSeek API key in a new session.' },
          { name: 'GLM', hint: 'Enter the API key for your GLM Coding Plan.' },
          { name: 'Kimi', hint: 'Enter your Kimi Code API key.' },
          { name: 'Ark', hint: 'Enter your Ark Coding Plan API key.' },
          { name: 'Bailian', hint: 'Enter your Bailian API key.' },
          { name: 'Ollama', hint: 'Start Ollama and choose a downloaded model to run offline.' },
        ],
      },
      local: {
        headline: 'Run it on your machine',
        platforms: 'macOS, Windows and Linux',
        requires: 'Requires Node.js 22.19 or later',
        guide: 'Installation guide',
        phone: 'Android app for your phone',
        browser: 'Browser',
        desktop: 'Desktop app',
        start: 'Run this in your terminal. Your browser opens after installation.',
        appPlatforms: 'macOS and Windows only',
        packageStep: '1. Install OpenCockpit in your terminal.',
        appStep: '2. Install the desktop app.',
      },
    },
    valueProp: {
      headline: 'Spend less time driving the tools',
      points: [
        {
          title: 'See every task at a glance',
          desc: 'Run work across projects at once and know when each task is ready for you.',
        },
        {
          title: 'Keep context together',
          desc: 'Conversation, code, commands, and previews stay in the same workspace.',
        },
        {
          title: 'Review with confidence',
          desc: 'Understand what changed and keep feedback connected to the work that produced it.',
        },
      ],
    },
    panels: {
      agent: {
        tag: 'Panel 1',
        name: 'Agent',
        title: 'AI chat that scales with you',
        bullets: [
          'Claude out of the box via the official Agent SDK; Codex / Grok / DeepSeek / GLM / Kimi / Ark / Bailian / Ollama via per-tab BYOK',
          'Multi-project concurrent sessions with desktop notifications',
          'Session favourites, forking, cross-project session browser',
          'Per-tool-call snapshots — review each reply as git history, real disk diffs incl. Bash',
          '!command runs shell from chat, output piped back as context',
        ],
      },
      explorer: {
        tag: 'Panel 2',
        name: 'Explorer',
        title: 'Code & files, all-in-one',
        bullets: [
          'Directory / Recent / Git Changes / Git History in one tree',
          'Shiki syntax highlighting with Vi-mode editing',
          'Git blame, diff, branch switching, worktree',
          'LSP go-to-definition + Code Map call graph (TS/JS/Python/Go/Rust)',
        ],
      },
      console: {
        tag: 'Panel 3',
        name: 'Console',
        title: 'Terminal & smart Bubbles',
        bullets: [
          'Full terminal emulator (xterm.js) with shell integration',
          'Browser Bubble — control Chrome via accessibility tree',
          'Database Bubbles — PostgreSQL, MySQL, Redis',
          'Drag-to-reorder bubbles, grid / maximized layout',
        ],
      },
    },
    bubbles: {
      headline: 'Smart Bubbles in Console',
      desc: 'Floating panes that connect to anything — controlled by AI or by you.',
      items: [
        { name: 'Browser', desc: 'Click, type, navigate, screenshot, network inspection.' },
        { name: 'PostgreSQL', desc: 'Browse schema, run queries, export data.' },
        { name: 'MySQL', desc: 'Browse databases & tables, run queries.' },
        { name: 'Redis', desc: 'Browse keys, inspect values, execute commands.' },
      ],
    },
    engines: {
      tag: '⚙ Engines',
      headline: 'Claude by default — bring any LLM you want',
      desc: 'Each engine runs in its own tab, with its own session history. Pick from the new-tab dropdown.',
      items: [
        {
          name: 'Claude',
          badge: 'default',
          tagline: 'The default',
          desc: 'Full Claude Agent SDK — tools, plans, slash modes. Zero setup if `claude` is already configured.',
        },
        {
          name: 'Codex',
          tagline: 'Bring your account',
          desc: 'Reuses your `~/.codex` config — same chat, shell and bubbles, different tab.',
        },
        {
          name: 'DeepSeek',
          tagline: 'Long sessions on a budget',
          desc: 'Paste a DeepSeek key — live model list (`deepseek-v4-pro` by default) and a balance check.',
        },
        {
          name: 'GLM',
          tagline: 'Zhipu, BYOK',
          desc: 'Paste a BigModel key per tab — live GLM model list, a mainland/international region switch, plus a Coding Plan quota readout.',
        },
        {
          name: 'Kimi',
          tagline: 'Tool calls, visible',
          desc: "Tool calls render in chat like Claude's — see calls and results inline.",
        },
        {
          name: 'Ark',
          tagline: 'One plan, four vendors',
          desc: 'Paste a Volcengine Ark key — DeepSeek, GLM, Kimi and Doubao on one Coding Plan, never billed pay-as-you-go.',
        },
        {
          name: 'Bailian',
          tagline: 'Qwen and more',
          desc: 'Paste a Bailian Token Plan key — Qwen, DeepSeek and GLM models on one subscription.',
        },
        {
          name: 'Ollama',
          tagline: 'Fully offline',
          desc: 'Pick any pulled model. No key, no internet.',
        },
      ],
      footnote: 'Everything runs locally.',
    },
    codeMap: {
      tag: 'Explorer · Code Map',
      headline: 'Read the codebase like a map, not a tree',
      desc: 'Get oriented in any unfamiliar codebase. Every function shows its body in the middle, who calls it on the left, what it calls on the right — click a pin to jump.',
      bullets: [
        'New to a repo? See every function and its connections at a glance.',
        'Click a caller / callee pin to follow the trail — no more grep-and-pray.',
        'Trace a bug from entry point to root cause without losing your place.',
        'Works across TypeScript / JavaScript, Python, Go, Rust — no setup.',
      ],
      footnote: 'Open any file in Explorer → switch to Code Map view.',
    },
    codeGraph: {
      tag: 'Agent · /cg Mode',
      headline: 'Give the AI a query graph, not a grep',
      desc: 'The missing layer between your AI agent and your codebase. The same tree-sitter index behind Code Map, exposed as 9 HTTP endpoints — so the agent queries coordinates instead of grepping text and reading whole files.',
      bullets: [
        '9 endpoints: definitions, full symbol export, callers, callees, impact, file symbols, co-edit, related code, and affected tests.',
        'Returns coordinates only (file / line / qname) — the agent Reads exact ranges, never whole files.',
        'Co-edit catches must-edit-together file pairs no static analysis sees — parallel registries, double-writes, sibling configs.',
        'Incrementally synced by a file watcher — no rebuild; current across mid-PR and bulk AI edits.',
      ],
      footnote: 'Type /cg in any chat to enter graph-exploration mode.',
    },
    modes: {
      headline: 'One slash, one AI mindset',
      desc: 'Slash commands flip the agent into a specific posture — talk first, debug only, never touch code.',
      items: [
        {
          cmd: '/qa',
          name: 'Clarify',
          desc: 'Restate the requirement, ask back on anything ambiguous, follow KISS — talk first, never code.',
        },
        {
          cmd: '/fx',
          name: 'Diagnose',
          desc: 'Evidence-chain bug analysis — reason through the failure end-to-end, never edit a file.',
        },
        {
          cmd: '/ex',
          name: 'Explore',
          desc: 'Structured 6-step discussion: study → diverge → converge → verify → summarize. No mid-flow interruptions.',
        },
        {
          cmd: '/go',
          name: 'Land',
          desc: 'Take a converged plan, slice into MVP stages, code + self-verify each, recap at the end.',
        },
        {
          cmd: '/cg',
          name: 'CodeGraph',
          desc: 'Graph-first exploration — 9 endpoints answer symbol / callers / impact / related-code questions. Precise where grep is fuzzy.',
        },
        {
          cmd: '/cc',
          name: 'Cockpit CLI',
          desc: 'Drive the cockpit CLI — codegraph, terminal, browser subcommands, each self-documenting via --help.',
        },
      ],
      customHint: 'Custom: drop any SKILL.md and add it via the Skills sidebar — it auto-appears in the autocomplete menu.',
      workflow: {
        tag: 'New · chain them',
        headline: 'Stack commands into one workflow',
        desc: 'Start several lines with / or /@ and OpenCockpit reads them as one workflow — the AI decides order and parallelism after seeing the whole message.',
        mainText: 'runs in the main session',
        subText: 'delegates the step to a sub-agent',
        example: '/fx\nfind why retries double-charge the card\n/@cr\naudit the fix for race conditions',
        link: 'How workflows work →',
      },
    },
    extras: {
      schedule: {
        title: 'Scheduled Tasks',
        desc: 'One-time, interval, or cron-based scheduling. Pause, resume, reorder, track results across projects.',
      },
      skills: {
        title: 'Skills',
        desc: 'Drop in any SKILL.md to teach the agent a new trick — invoke with /skill-name from chat. Manage everything from a single Skills panel.',
        tag: '🧩 Extensibility',
      },
    },
    builtOn: {
      headline: 'Built on the official Claude Agent SDK',
      desc: 'OpenCockpit\u2019s core uses Anthropic\u2019s official Claude Agent SDK. If your `claude` CLI is configured, Cockpit works — no extra setup. The other engines run on the embedded Pi coding agent. All local.',
    },
    finalCta: {
      headline: 'Ready to fly?',
      desc: 'Install once, then `cockpit` from any directory.',
    },
    compare: {
      headline: 'How OpenCockpit compares',
      sub: 'An honest snapshot as of July 2026 — each tool wins somewhere. Spotted an error? PRs welcome.',
      columns: ['OpenCockpit', 'Claude Code Desktop (official)', 'Opcode'],
      rows: [
        {
          dim: 'Positioning',
          us: 'Open-source AI coding Cockpit for any model',
          official: 'Agent session companion',
          opcode: 'Session manager for Claude Code',
        },
        {
          dim: 'Architecture',
          us: '✅ Web client–server — runs on your machine, open it from any browser',
          official: 'Single-user desktop app',
          opcode: 'Single-user desktop app',
        },
        {
          dim: 'Open source',
          us: '✅ MIT',
          official: '❌ Closed source',
          opcode: '✅ AGPL-3.0',
        },
        {
          dim: 'Engines',
          us: '✅ Claude + Codex / Grok / DeepSeek / GLM / Kimi / Ark / Bailian / Ollama (BYOK)',
          official: 'Claude only',
          opcode: 'Claude only',
        },
        {
          dim: 'Parallel multi-project sessions',
          us: '✅',
          official: '✅',
          opcode: '✅',
        },
        {
          dim: 'Agent-drivable browser & DB',
          us: '✅ Smart Bubbles: Chrome / Postgres / MySQL / Redis',
          official: '❌ Preview pane only',
          opcode: '❌',
        },
        {
          dim: 'Fully offline / air-gapped',
          us: '✅ via Ollama',
          official: '❌',
          opcode: '❌',
        },
        {
          dim: 'Phone / tablet access',
          us: '✅ Any LAN browser — code runs on your machine',
          official: '✅ Via cloud sandbox (Claude Code on the web)',
          opcode: '❌ Desktop only',
        },
        {
          dim: 'Native desktop app',
          us: '✅ macOS & Windows, a window onto your local server (Node ≥ 22.19)',
          official: '✅',
          opcode: '✅ Tauri',
        },
        {
          dim: 'Newest Claude Code features on day one',
          us: '⏳ Tracks Agent SDK releases with a lag',
          official: '✅ First party',
          opcode: '❌',
        },
        {
          dim: 'Automation triggers',
          us: 'One-time / interval / cron',
          official: '✅ Routines: cron + API + GitHub events',
          opcode: 'Background agents',
        },
        {
          dim: 'Session checkpoints / rewind',
          us: 'Favourites & forking only',
          official: '✅',
          opcode: '✅ Checkpoint timeline',
        },
        {
          dim: 'Per-tool-call change snapshots (real disk diff incl. Bash)',
          us: '✅ 7-day local shadow-git history',
          official: '❌',
          opcode: '❌ Per-prompt checkpoints only',
        },
        {
          dim: 'Usage / cost analytics',
          us: 'Basic token counts',
          official: 'n/a (plan-based)',
          opcode: '✅ Full dashboard',
        },
        {
          dim: 'Cost',
          us: 'GUI free (MIT); AI billed by whichever engine you bring — $0 with local Ollama',
          official: 'App free; needs a paid Claude plan or API billing',
          opcode: 'GUI free (AGPL); needs a paid Claude plan or API billing',
        },
        {
          dim: 'Actively maintained',
          us: '✅',
          official: '✅',
          opcode: '⚠️ Last release Aug 2025',
        },
      ],
      picks: [
        'Pick Claude Code Desktop if you live inside the Anthropic ecosystem and want first-party polish.',
        'Pick Opcode if you want a native desktop feel with checkpoints and cost analytics.',
        'Pick OpenCockpit if you want more than a chat window — an open-source, IDE-like cockpit for the whole dev loop, with any engine you bring, even from your phone.',
      ],
    },
    footer: {
      tagline: 'The open-source AI coding Cockpit for any model.',
      product: 'Product',
      resources: 'Resources',
      community: 'Community',
      license: 'MIT License',
    },
    docs: {
      title: 'Documentation',
      // SEO description: ≤160 chars, used by docs page metadata + OG.
      description:
        'OpenCockpit docs — install with one npm command, run anywhere. Cockpit CLI: codegraph, terminal, browser subcommands, each self-documenting via --help.',
      // Lead paragraph on the docs index (`/[locale]/docs/`). Distinct from
      // `description`, which is written for the SERP snippet.
      indexLead:
        'Everything about running OpenCockpit — the open-source, self-hosted AI coding Cockpit. Start with the introduction, or jump straight to a panel.',
      indexStart: 'New here? Start with the introduction →',
      // Search-facing <title> per page, keyed like `sidebar.pages`. Phrased as
      // the problem a searcher has, not the feature name; pages without an
      // entry fall back to "<sidebar label> · Documentation".
      seoTitles: {
        // Exception to the rule above: phrased as a reference title matching
        // the page's H1. The problem-shaped title duplicated the intent of the
        // claude-code-with-glm-kimi-deepseek post, and Google dropped this page
        // from the index (crawled, not indexed) in favour of the post.
        engines: 'AI Engines: Claude, Codex, Antigravity, Grok and more',
        workflows: 'Chain Slash Commands into Multi-Step AI Workflows',
        skills: 'Turn Chats into Reusable Claude Code Skills (SKILL.md)',
        snapshots: 'Review and Undo Every AI Agent Change, Per Tool Call',
        htmlApps: 'HTML Apps That Run Bash: No CORS, No Server',
        terminalBubble: 'Web Terminal for AI Coding Sessions',
        desktopApp: 'Desktop App for AI Coding Agents on macOS and Windows',
        phoneApp: 'Android App for Your AI Coding Agents',
        // Not "Self-Host …": that phrasing belongs to the self-host-claude-code-gui-for-your-team post.
        serverDeployment: 'Linux Server Setup with systemd and Tailscale',
        remoteAccess: 'Tailscale Remote Access from Your Computer',
      },
      readOnGithub: 'Read on GitHub',
      comingSoon: 'Coming soon',
      onThisPage: 'On this page',
      prevPage: 'Previous',
      nextPage: 'Next',
      editOnGithub: 'Edit this page on GitHub',
      sidebar: {
        // Five top-level sections: Get Started → the three swipeable panels
        // (Agent / Explorer / Console) → Reference. The "Workspace shell"
        // section is folded into Agent now that its members (notes, skills,
        // sessions, scheduled tasks) were all really chat-adjacent.
        sections: {
          getStarted: 'Get Started',
          agent: 'Agent',
          explorer: 'Explorer',
          console: 'Console',
          reference: 'Reference',
        },
        // Sub-group headings — currently no section uses groups (after the
        // big sidebar flattening pass), but the type/render path is left
        // in place for future growth.
        groups: {},
        pages: {
          // Get Started
          introduction: 'Introduction',
          quickstart: 'Quickstart',
          remoteAccess: 'Remote Access from Your Computer',
          desktopApp: 'Desktop App',
          phoneApp: 'Phone App',

          // Agent panel (chat)
          messageInput: 'Message Input',
          sessions: 'Sessions',
          snapshots: 'Tool Snapshots',
          skills: 'Skills',
          bots: 'Bots',
          workflows: 'Workflows',
          htmlApps: 'HTML Apps',
          engines: 'AI Engines',
          scheduledTasks: 'Scheduled Tasks',
          notes: 'Notes',

          // Explorer panel (5 modules mirroring the panel's top tabs)
          fileTree: 'File Tree',
          search: 'Search',
          recent: 'Recent',
          changes: 'Changes',
          history: 'History',

          // Console panel
          inputBar: 'Command Input',
          terminalBubble: 'Terminal',
          browserBubble: 'Browser',
          databases: 'Database Bubbles',
          aliasesEnv: 'Aliases & Env Vars',

          // Reference
          serverDeployment: 'Server Deployment',
          cli: 'Cockpit CLI',
          chromeExtension: 'Chrome Extension',
          keyboardShortcuts: 'Keyboard Shortcuts',
          faq: 'FAQ & Troubleshooting',
        },
      },
    },
    changelog: {
      title: 'Changelog',
      desc: 'Release notes pulled from GitHub Releases.',
      empty: 'No releases yet.',
      viewOnGithub: 'View on GitHub',
    },
    blog: {
      title: 'Blog',
      desc: 'Notes on Claude Code, the Agent SDK, and shipping AI software.',
      readMore: 'Read more →',
      backToBlog: '← Back to blog',
      publishedOn: 'Published',
      updatedOn: 'Updated',
      empty: 'No posts yet.',
    },
  },
  zh: {
    nav: {
      home: '首页',
      product: '产品功能',
      engines: '支持引擎',
      faq: '常见问题',
      install: '安装方式',
      back: '返回首页',
      docs: '文档',
      blog: '博客',
      changelog: '更新日志',
      github: 'GitHub',
    },
    hero: {
      headline: 'OpenCockpit',
      // 页面 <title>。与 headline 分开：根 layout 的 title 模板会追加
      // ' · OpenCockpit'，直接用 headline 会渲染成 "OpenCockpit · OpenCockpit"。
      metaTitle: 'OpenCockpit —— 开源自托管 AI 编程驾驶舱，国内 Coding Plan 一站接入',
      subheadline: 'One seat. One AI. Everything under control.',
      // 页面展示用的精简 lead；下方 description 保持长文本供 JSON-LD 使用，勿合并。
      lead:
        '开源、自托管的 AI 编程驾驶舱。国内 Coding Plan 粘 Key 即用，agent 能操作浏览器、数据库和代码调用图，每一处改动都能审。跑在你自己的机器上，桌面和手机都能打开。',
      pronounce: '/ˈkɒkpɪt/ —— 像飞机驾驶舱',
      description:
        'OpenCockpit 是开源、自托管的 AI 编程驾驶舱。GLM、Kimi、火山方舟、阿里云百炼、DeepSeek 的 Coding Plan 粘一个 Key 就能用，原生接入，不用为每家装一个 CLI；Claude、Codex、Antigravity（Gemini）、Grok 和本地 Ollama 也都支持，每个 tab 一个引擎。agent 能操作你已登录的 Chrome、PostgreSQL、MySQL、Redis、Neo4j，能查代码调用图；每次工具调用都有快照，包括 Bash 在内的每一处改动都能按 diff 审查。内置命令覆盖从需求到审查的全流程。跑在你自己的机器上，桌面 App、浏览器、手机都能打开。',
      // SEO ≤160 字符（CJK 计为 1.5×）—— 仅用于 metadata，不在页面展示。勿与 description 合并。
      metaDescription:
        '开源、自托管的 AI 编程驾驶舱：GLM、Kimi、火山方舟、百炼、DeepSeek 粘 Key 即用，也能跑 Claude、Codex、本地 Ollama；agent 能操作浏览器和数据库，每一步改动可审。',
      badge: 'Claude · Codex · DeepSeek · GLM · Kimi · Ollama',
      installLabel: '安装',
      tryOnline: '在线体验',
      githubStar: '去 GitHub 点 Star',
      videoNotice: '观看 24 秒演示',
    },
    home: {
      headline: '你的 AI 编程驾驶舱',
      lead: '让 Claude、Codex 和国产模型并行开发。',
      detail: '在同一窗口审阅代码、运行测试、操作浏览器。',
      install: '立即安装',
      watch: '观看演示',
      close: '关闭演示',
      zoom: '放大查看工作区截图',
      workspace: '从分配任务到验证结果',
      read: '查看面板文档',
      more: '更多问题与排查',
      features: [
        {
          panel: 'Agent' as const,
          doc: 'agent/sessions',
          frame: 'engines',
          title: '多任务并行',
          body: '让 Claude 排查支付接口，同时让 Codex 补测试。每个会话独立保留上下文，跨项目切换也能接着做。',
        },
        {
          panel: 'Explorer' as const,
          doc: 'agent/snapshots',
          frame: 'diff',
          title: '逐行审阅',
          body: '展开一次工具调用的前后差异，选中有疑问的代码，直接把批注发回给 Agent。',
        },
        {
          panel: 'Console' as const,
          doc: 'console/terminal',
          frame: 'console',
          title: '运行与验证',
          body: '在终端跑测试，用已授权的 Chrome 检查页面，再到数据库核对写入结果。各个窗口都能保留现场。',
        },
      ],
      faq: [
        {
          question: 'OpenCockpit 收费吗？',
          answer: 'OpenCockpit 使用 MIT 开源协议，可免费安装和使用。在线模型按各自的订阅或 API 用量计费，也可以选择本地 Ollama。',
          doc: '',
          link: '',
        },
        {
          question: '已经订阅了国内 Coding Plan，怎么接入？',
          answer: '新建会话时选择 GLM、Kimi、火山方舟、阿里云百炼或 DeepSeek，填入对应的 API Key。',
          doc: 'agent/engines',
          link: '查看引擎配置',
        },
        {
          question: '代码会离开我的电脑吗？',
          answer: '工作区在本机运行。使用在线模型时，任务所需的代码和上下文会发送给你选择的服务商。希望离线运行时，可以配置本地 Ollama。',
          doc: '',
          link: '',
        },
        {
          question: '如何让 Agent 操作浏览器？',
          answer: '安装 OpenCockpit Bridge 扩展后，在 Chrome 中授权要操作的标签页。',
          doc: 'console/chrome-extension',
          link: '安装扩展',
        },
        {
          question: '手机上也能跟进任务吗？',
          answer: '可以。配置好远程访问后，用 Android App 或手机浏览器查看进度、回复消息。',
          doc: 'get-started/phone-app',
          link: '安装手机 App',
        },
      ],
      tour: {
        label: '产品导览',
        play: '播放导览',
        pause: '暂停导览',
        previous: '上一节',
        next: '下一节',
        chapters: [
          {
            title: '并行',
            caption: '想开几个会话就开几个，跨项目也行。Agent 在干活时，会话编号一直转圈。',
            alt: '两个项目里六个 Claude 会话同时运行，每个会话编号外都有橙色转圈',
          },
          {
            title: '结果',
            caption: '跑完的会话编号变成实心橙色。点开就能看结论，以及背后的每一次工具调用。',
            alt: '一个已完成的会话：结论和背后的 Grep、Read 调用，旁边是其他已完成的会话',
          },
          {
            title: '引擎',
            caption: '每个会话自选引擎：Claude、Codex、Grok、DeepSeek、GLM、Kimi，或本地 Ollama 模型。',
            alt: '新建会话菜单，列出 Claude、Codex、DeepSeek、GLM、Grok、Kimi 和 Ollama',
          },
          {
            title: '审阅',
            caption: '提交之前，在 Explorer 里逐个文件看 Agent 改动的 diff。',
            alt: 'Explorer 中 payments.ts 未提交的 diff，旁边是改动文件列表',
          },
          {
            title: 'Console',
            caption: '在 Console 里跑测试、预览文件、开终端，不用离开工作区。',
            alt: 'Console 里通过的 npm test、README 预览和两条 git 命令',
          },
        ],
      },
      copy: {
        idle: '复制',
        copied: '已复制',
        // 剪贴板 API 不可用时显示（任何非安全源——包括本产品主推的
        // 共享开发机 HTTP 部署）。
        failed: '请手动复制',
      },
      engines: {
        headline: '继续用你熟悉的引擎',
        desc: '每个会话都可以选择不同的引擎。点选下方引擎，查看接入方式。',
        guide: '接入指南',
        items: [
          { name: 'Claude', hint: '在终端运行 claude 登录后，直接复用 Claude Code 的登录状态。' },
          { name: 'Codex', hint: '登录 Codex CLI 后，在新会话中选择 Codex。' },
          { name: 'Antigravity', id: 'agy', hint: '在终端运行 agy，用 Google 账号登录后，在新会话中选择 Antigravity 使用 Gemini。' },
          { name: 'Grok', hint: '运行 grok login 登录，再新建 Grok 会话。' },
          { name: 'DeepSeek', hint: '在新会话中填入 DeepSeek API Key。' },
          { name: 'GLM', hint: '填入智谱 Coding Plan 的 API Key。' },
          { name: 'Kimi', hint: '填入 Kimi Code 的 API Key。' },
          { name: 'Ark', hint: '填入火山方舟 Coding Plan 的 API Key。' },
          { name: 'Bailian', hint: '填入阿里云百炼的 API Key。' },
          { name: 'Ollama', hint: '启动本地 Ollama，选择已下载的模型即可离线运行。' },
        ],
      },
      local: {
        headline: '在你的电脑上启动',
        platforms: '支持 macOS、Windows 和 Linux',
        requires: '需要 Node.js 22.19 或更高版本',
        guide: '查看安装指南',
        phone: '在手机上用：Android App',
        browser: '浏览器',
        desktop: '桌面 App',
        start: '在终端执行，安装完成后会自动打开浏览器。',
        appPlatforms: '仅支持 macOS 和 Windows',
        packageStep: '1. 在终端安装 OpenCockpit',
        appStep: '2. 安装桌面 App',
      },
    },
    valueProp: {
      headline: '少花时间驾驭工具',
      points: [
        {
          title: '任务进度一眼看清',
          desc: '让多个项目同时推进，哪个任务完成了，随时都能知道。',
        },
        {
          title: '上下文始终连贯',
          desc: '对话、代码、命令和预览都留在同一个工作台里。',
        },
        {
          title: '交付之前心里有数',
          desc: '看懂每一步改动，让反馈始终跟产生它的工作保持关联。',
        },
      ],
    },
    panels: {
      agent: {
        tag: '面板 1',
        name: 'Agent',
        title: '可扩展的 AI 对话',
        bullets: [
          '默认走官方 Claude Agent SDK；Codex / Grok / DeepSeek / GLM / Kimi / Ark / Bailian / Ollama 各 tab 独立 BYOK',
          '多项目并发会话，桌面通知提醒',
          '会话收藏、分叉、跨项目浏览',
          '工具调用级快照 —— 像读 git 历史一样审每条回复的真实磁盘 diff，含 Bash',
          '!command 前缀直接执行 shell，输出回流为对话上下文',
        ],
      },
      explorer: {
        tag: '面板 2',
        name: 'Explorer',
        title: '代码与文件一站直达',
        bullets: [
          '目录树 / 最近 / Git 变更 / Git 历史 —— 4 标签页',
          'Git blame、Diff 视图、分支切换、Worktree',
          'LSP 集成 —— 跳转定义、查找引用',
          '代码地图 —— 一眼看清函数被谁调用、又调用了谁，点击即跳（TS/JS/Python/Go/Rust）',
        ],
      },
      console: {
        tag: '面板 3',
        name: 'Console',
        title: '终端与智能气泡',
        bullets: [
          '完整终端模拟器 (xterm.js)，Shell 集成',
          '浏览器气泡 —— 通过无障碍树控制 Chrome',
          '数据库气泡 —— PostgreSQL / MySQL / Redis',
          '气泡拖拽排序、网格 / 放大布局',
        ],
      },
    },
    bubbles: {
      headline: 'Console 中的智能气泡',
      desc: '可悬浮、可拖拽的子面板 —— 让 AI 或你自己来驾驭。',
      items: [
        { name: '浏览器', desc: '点击、输入、导航、截图、网络检查。' },
        { name: 'PostgreSQL', desc: '浏览 Schema、执行查询、导出数据。' },
        { name: 'MySQL', desc: '浏览数据库与表、执行查询。' },
        { name: 'Redis', desc: '浏览键值、查看数据、执行命令。' },
      ],
    },
    engines: {
      tag: '⚙ 引擎',
      headline: '默认 Claude —— 任意大模型都接得住',
      desc: '每个引擎跑在独立 tab，会话历史互不串。新建 tab 时下拉切换。',
      items: [
        {
          name: 'Claude',
          badge: '默认',
          tagline: '默认引擎',
          desc: '完整的 Claude Agent SDK —— 工具、计划、斜杠模式。`claude` CLI 已配好则零额外设置。',
        },
        {
          name: 'Codex',
          tagline: '复用你的账号',
          desc: '直接读 `~/.codex` 配置。聊天、Shell、气泡都不变 —— 只是换了个 tab。',
        },
        {
          name: 'DeepSeek',
          tagline: '便宜的长会话',
          desc: '粘一个 DeepSeek Key —— 模型列表实时拉取（默认 `deepseek-v4-pro`），还能一键查余额。',
        },
        {
          name: 'GLM',
          tagline: '智谱，粘 Key 即用',
          desc: '每个 tab 粘一个 BigModel 的 Key —— GLM 模型列表实时拉取，大陆 / 国际站随手切，还能查 Coding Plan 额度。',
        },
        {
          name: 'Kimi',
          tagline: '工具调用可见',
          desc: '函数调用和 Claude 一样在聊天里渲染 —— 调用与返回一目了然。',
        },
        {
          name: 'Ark',
          tagline: '一个套餐，四家模型',
          desc: '粘一个火山方舟 Key —— 一个 Coding Plan 用 DeepSeek、GLM、Kimi、豆包，永远不走按量计费。',
        },
        {
          name: 'Bailian',
          tagline: '千问及更多',
          desc: '粘一个百炼 Token Plan Key —— 一个订阅用通义千问、DeepSeek、GLM。',
        },
        {
          name: 'Ollama',
          tagline: '完全离线',
          desc: '下拉任意已 pull 的模型。无需 Key、无需联网。',
        },
      ],
      footnote: '一切都在本地完成。',
    },
    codeMap: {
      tag: 'Explorer · 代码地图',
      headline: '把代码读成「地图」，而不是树',
      desc: '面对陌生代码库不再无从下手：每个函数中间是函数体、左侧是「谁调用了它」、右侧是「它调用了谁」，点击 pin 即可跳转。',
      bullets: [
        '刚接手新仓库？一眼看清所有函数及其调用关系 —— 上手时间从「几天」变「几分钟」。',
        '点击两侧的 caller / callee pin 顺藤摸瓜 —— 不用再 grep 大海捞针。',
        '追 bug 时，沿着调用图从入口走到根因，不会迷失在文件之间。',
        '支持 TypeScript / JavaScript、Python、Go、Rust —— 打开即用，无需项目配置。',
      ],
      footnote: '在 Explorer 中打开任意文件 → 切换到 Code Map 视图即可使用。',
    },
    codeGraph: {
      tag: 'Agent · /cg 模式',
      headline: '给 AI 一张查询图谱，而不是 grep',
      desc: '代码图谱是 AI Agent 和你代码库之间缺失的那一层。同一份 tree-sitter 索引（Code Map 背后那份）开放为 10 个 HTTP 接口 —— Agent 直接按坐标精确查询，而不是 grep 字面 + Read 全文。',
      bullets: [
        '10 个接口分两层：基础 6 类（X 在哪定义、谁调用 X、影响什么、协同编辑…）+ 分析 4 类（语义上下文、相关符号、风险、受影响测试）。',
        '只返坐标（file / line range / qname）——Agent 用 Read 按 offset + limit 精读符号本身，不读整文件。',
        'coedit 接口抓住任何静态分析都看不见的「必须一起改」的文件对：平行注册表、双写、同名 .md 配置。',
        'file watcher 增量同步——无须 rebuild；PR 半途的修改和 AI 批量改动都能保持索引新鲜。',
      ],
      footnote: '在任意 chat 里输入 /cg 进入图谱探索模式。',
    },
    modes: {
      headline: '一行斜杠，切换 AI 的思考姿态',
      desc: '斜杠指令把 Agent 切到指定模式——只问不写、只查不改、只评不动。',
      items: [
        {
          cmd: '/qa',
          name: '澄清',
          desc: '复述需求、对模糊点反问、遵循 KISS——先讨论清楚，绝不动代码。',
        },
        {
          cmd: '/fx',
          name: '诊断',
          desc: 'Bug 证据链分析。Agent 从头到尾推理失败原因，不改任何文件。',
        },
        {
          cmd: '/ex',
          name: '探讨',
          desc: '结构化 6 步讨论：研究 → 发散 → 收敛 → 验证 → 总结，不中途反问。',
        },
        {
          cmd: '/go',
          name: '落地',
          desc: '把收敛后的方案切成 MVP 小阶段，逐阶段写码 + 自验证，最后端到端回看。',
        },
        {
          cmd: '/cg',
          name: 'CodeGraph',
          desc: '图谱优先探索 —— 10 个接口回答符号 / 调用 / 影响 / 风险问题，比 grep 精确。',
        },
        {
          cmd: '/cc',
          name: 'Cockpit CLI',
          desc: '驾驭 cockpit 命令行 —— codegraph、terminal、browser 子命令，各自 --help 自说明。',
        },
      ],
      customHint: '自定义：丢入任意 SKILL.md 并通过 Skills 侧边栏添加——自动出现在补全菜单。',
      workflow: {
        tag: '新 · 串起来',
        headline: '把命令叠成一条工作流',
        desc: '让多行分别以 / 或 /@ 开头，OpenCockpit 就把它们作为一条工作流交给 AI；AI 读完整条消息后自行决定顺序与并行。',
        mainText: '这步在主会话执行',
        subText: '这步委派给子代理',
        example: '/fx\n查清楚为什么重试会重复扣款\n/@cr\n审一下这个修复有没有竞态',
        link: '工作流怎么用 →',
      },
    },
    extras: {
      schedule: {
        title: '定时任务',
        desc: '一次性、间隔、Cron 三种调度。暂停、恢复、拖拽排序，跨项目追踪执行结果。',
      },
      skills: {
        title: 'Skill',
        desc: '任意一个 SKILL.md 都能教会 Agent 新本领 —— 在对话中用 /skill-name 直接调用，所有 Skill 在统一面板集中管理。',
        tag: '🧩 可扩展性',
      },
    },
    builtOn: {
      headline: '基于官方 Claude Agent SDK',
      desc: 'OpenCockpit 核心基于 Anthropic 官方 Claude Agent SDK —— 本机 `claude` CLI 配好即用。其他引擎跑在内嵌的 Pi 编程 agent 上。全部本地。',
    },
    finalCta: {
      headline: '起飞吧',
      desc: '一次安装，任意目录 `cockpit` 一键启动。',
    },
    compare: {
      headline: 'OpenCockpit 横向对比',
      sub: '截至 2026 年 7 月的实事求是快照 —— 每个工具都有赢的地方。发现错误？欢迎 PR 指正。',
      columns: ['OpenCockpit', 'Claude Code Desktop（官方）', 'Opcode'],
      rows: [
        {
          dim: '定位',
          us: '开源、自托管的 AI 编程驾驶舱',
          official: 'Agent 会话伴侣',
          opcode: 'Claude Code 会话管理器',
        },
        {
          dim: '架构',
          us: '✅ Web client-server —— 跑在你自己的机器上，任意浏览器打开',
          official: '单机桌面应用',
          opcode: '单机桌面应用',
        },
        {
          dim: '开源',
          us: '✅ MIT',
          official: '❌ 闭源',
          opcode: '✅ AGPL-3.0',
        },
        {
          dim: '引擎',
          us: '✅ Claude + Codex / Grok / DeepSeek / GLM / Kimi / Ark / Bailian / Ollama（BYOK）',
          official: '仅 Claude',
          opcode: '仅 Claude',
        },
        {
          dim: '多项目并行会话',
          us: '✅',
          official: '✅',
          opcode: '✅',
        },
        {
          dim: 'Agent 可驱动浏览器 & 数据库',
          us: '✅ 智能气泡：Chrome / Postgres / MySQL / Redis',
          official: '❌ 仅只读预览面板',
          opcode: '❌',
        },
        {
          dim: '全离线 / 内网隔离',
          us: '✅ 走 Ollama',
          official: '❌',
          opcode: '❌',
        },
        {
          dim: '手机 / 平板可用',
          us: '✅ 局域网任意浏览器 —— 代码跑在你自己的机器上',
          official: '✅ 走云端沙箱（Claude Code on the web）',
          opcode: '❌ 仅桌面',
        },
        {
          dim: '原生桌面应用',
          us: '✅ macOS / Windows，连本机服务的窗口（需 Node ≥ 22.19）',
          official: '✅',
          opcode: '✅ Tauri',
        },
        {
          dim: '第一时间跟进 Claude Code 新特性',
          us: '⏳ 跟随 Agent SDK 发版，有滞后',
          official: '✅ 官方第一方',
          opcode: '❌',
        },
        {
          dim: '自动化触发',
          us: '一次性 / 间隔 / cron',
          official: '✅ Routines：cron + API + GitHub 事件',
          opcode: '后台 Agent',
        },
        {
          dim: '会话检查点 / 回滚',
          us: '仅收藏 & 分叉',
          official: '✅',
          opcode: '✅ 检查点时间线',
        },
        {
          dim: '工具调用级变更快照（真实磁盘 diff，含 Bash）',
          us: '✅ 影子 git 本地保留 7 天',
          official: '❌',
          opcode: '❌ 仅按轮次检查点',
        },
        {
          dim: '用量 / 成本分析',
          us: '仅基础 token 计数',
          official: '不适用（订阅制）',
          opcode: '✅ 完整仪表盘',
        },
        {
          dim: '费用',
          us: 'GUI 免费（MIT）；AI 按所带引擎计费 —— 本地 Ollama 可 ¥0',
          official: '应用免费；需付费 Claude 订阅或 API 计费',
          opcode: 'GUI 免费（AGPL）；需付费 Claude 订阅或 API 计费',
        },
        {
          dim: '持续维护',
          us: '✅',
          official: '✅',
          opcode: '⚠️ 最后发版 2025-08',
        },
      ],
      picks: [
        '选官方 Desktop：深度绑定 Anthropic 生态、要第一方打磨体验。',
        '选 Opcode：要原生桌面手感 + 检查点 + 成本分析。',
        '选 OpenCockpit：你要的不只是一个聊天窗 —— 开源、IDE 式、贴合研发全流程的驾驶舱，引擎随你带，手机也能开。',
      ],
    },
    footer: {
      tagline: '开源、自托管的 AI 编程驾驶舱。',
      product: '产品',
      resources: '资源',
      community: '社区',
      license: 'MIT 协议',
    },
    docs: {
      title: '文档',
      // SEO description：≤160 字符，用于 docs 页 metadata + OG。
      description:
        'OpenCockpit 文档 —— 一行 npm 命令安装，任意目录启动。Cockpit CLI 参考：codegraph / terminal / browser 子命令，均通过 --help 自我说明。',
      // 文档索引页（`/[locale]/docs/`）的导语。与 `description` 分开：后者是写给
      // 搜索结果摘要的。
      indexLead:
        'OpenCockpit 的完整使用文档 —— 开源、自托管的 AI 编程驾驶舱。第一次来就从「介绍」开始，或者直接跳到某个面板。',
      indexStart: '第一次使用？从「介绍」开始 →',
      // Search-facing <title> per page; see the en entry.
      seoTitles: {
        engines: 'AI 引擎：Claude、Codex、Antigravity、Grok 等',
        workflows: '把斜杠命令串成多步骤 AI 工作流',
        skills: '把对话沉淀成可复用的 Claude Code Skill（SKILL.md）',
        snapshots: '逐个工具调用回看、回滚 AI Agent 的每一处改动',
        htmlApps: '能直接调用 bash 的 HTML 应用：无 CORS、无需后端',
        terminalBubble: 'AI 编程会话里的 Web 终端',
        desktopApp: 'macOS、Windows 桌面 App：AI 编程 Agent 的独立窗口',
        phoneApp: 'Android 手机 App：随时跟进你的 AI 编程 Agent',
        serverDeployment: '用 systemd 和 Tailscale 部署 Cockpit 服务器',
        remoteAccess: '用 Tailscale 访问本机 Cockpit',
      },
      readOnGithub: '在 GitHub 阅读',
      comingSoon: '即将上线',
      onThisPage: '本页内容',
      prevPage: '上一页',
      nextPage: '下一页',
      editOnGithub: '在 GitHub 编辑此页',
      sidebar: {
        // 五个一级 section：入门 → 三个左右滑动的面板 → 参考。原本的"工作区"
        // section 已经折叠进 Agent —— notes/skills/sessions/scheduled-tasks 本质都是
        // 对话邻近功能。
        sections: {
          getStarted: '开始使用',
          agent: 'Agent 面板',
          explorer: 'Explorer 面板',
          console: 'Console 面板',
          reference: '参考',
        },
        // 二级分组标题 —— 大扁平化之后已无 group 使用，但类型与渲染保留以备未来扩展。
        groups: {},
        pages: {
          // Get Started
          introduction: '简介',
          quickstart: '快速开始',
          remoteAccess: '本机远程访问',
          desktopApp: '桌面 App',
          phoneApp: '手机 App',

          // Agent 面板（对话）
          messageInput: '消息输入',
          sessions: '会话管理',
          snapshots: '工具快照',
          skills: 'Skills',
          bots: 'Bots',
          workflows: '工作流',
          htmlApps: 'HTML 应用',
          engines: 'AI 引擎',
          scheduledTasks: '定时任务',
          notes: '笔记',

          // Explorer 面板（5 个模块对应面板顶栏的 5 个 tab）
          fileTree: '目录树',
          search: '搜索',
          recent: '最近',
          changes: '变更',
          history: '历史',

          // Console 面板
          inputBar: '命令输入',
          terminalBubble: '终端气泡',
          browserBubble: '浏览器气泡',
          databases: '数据库气泡',
          aliasesEnv: '别名与环境变量',

          // Reference
          serverDeployment: '服务端部署',
          cli: 'Cockpit CLI',
          chromeExtension: 'Chrome 扩展',
          keyboardShortcuts: '键盘快捷键',
          faq: '常见问题与排查',
        },
      },
    },
    changelog: {
      title: '更新日志',
      desc: '从 GitHub Releases 拉取的版本说明。',
      empty: '暂无发布记录。',
      viewOnGithub: '在 GitHub 查看',
    },
    blog: {
      title: '博客',
      desc: '关于 Claude Code、Agent SDK 与 AI 软件交付的实战笔记。',
      readMore: '阅读全文 →',
      backToBlog: '← 返回博客',
      publishedOn: '发布于',
      updatedOn: '更新于',
      empty: '暂无文章。',
    },
  },
};

export type Messages = typeof messages.en;

export function getMessages(locale: Locale): Messages {
  return messages[locale];
}
