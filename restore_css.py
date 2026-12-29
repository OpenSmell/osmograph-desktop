with open('index.html', 'r') as f:
    content = f.read()

old_css = '''    :root {
      color-scheme: dark;
      /* ============================================================
         OSMOGRAPH — "DECK" DESIGN SYSTEM
         ============================================================
         Minimalist laboratory rig aesthetic: deep charcoal canvas,
         crisp cyan accents, monospace typography, hairline borders.
         Colour discipline:
           - INK (#0a0a0a) = primary chrome / backgrounds
           - PAPER (#0a0a0a to #1e293b) = elevated surfaces
           - CYAN (#0ea5e9) = LIVE DATA / primary actions ONLY
           - AMBER (#f59e0b) = WARNINGS / thresholds ONLY
           - RED (#ef4444) = CRITICAL / refuses ONLY
           - Muted slate (#64748b) = secondary text / disabled
          Precision is the rule: every colour has a job.
          ============================================================ */
      --bg-0: #0a0a0a;      /* deep charcoal canvas */
      --bg-1: #0f172a;      /* elevated surface */
      --bg-2: #1e293b;      /* raised panel */
      --bg-3: #334155;      /* active / hover state */
      --bg-4: #475569;      /* hover / active */
      --border: #334155;
      --border-strong: #94a3b8;
      --border-focus: #0ea5e9;
      --text-0: #f8fafc;
      --text-1: #e2e8f0;
      --text-2: #94a3b8;
      --text-3: #64748b;

      /* primary = cyan on dark */
      --cyan: #0ea5e9;      /* PRIMARY ACTION / LIVE DATA */
      --cyan-dim: rgba(14, 165, 233, 0.15);
      --cyan-glow: rgba(14, 165, 233, 0.4);
      --cyan-glass: rgba(14, 165, 233, 0.05);

      --red: #ef4444;       /* CRITICAL / refuse */
      --red-dim: rgba(239, 68, 68, 0.15);
      --red-glow: rgba(239, 68, 68, 0.3);

      --amber: #f59e0b;     /* WARNING / threshold */
      --amber-dim: rgba(245, 158, 11, 0.15);
      --amber-glow: rgba(245, 158, 11, 0.4);

      --green: #22c55e;     /* SUCCESS / go */
      --green-dim: rgba(34, 197, 94, 0.15);

      /* Techy mono-first type */
      --font: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "JetBrains Mono", "SF Mono", "Cascadia Code", ui-monospace, monospace;

      --radius: 4px;
      --radius-sm: 2px;
      --hairline: 1px;
      --shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5), 0 8px 10px -6px rgba(0, 0, 0, 0.4);
      --glow: 0 0 20px rgba(14, 165, 233, 0.3);
    }'''

new_css = '''    :root {
      color-scheme: light;
      /* ============================================================
         OSMOGRAPH — "PAPER & INK" LABORATORY DESIGN SYSTEM
         ============================================================
         A light adaptation of the Psycho-Pass / Cyberpunk HUD language:
         a clinical white "paper" field, hairline ink vector frames, and
         strict semantic colour discipline:
           - INK (near-black)  = the brand / primary / UI chrome
           - PAPER (white)     = the field / background
           - CYAN              = RESERVED for live monitoring data only
           - MAGENTA           = RESERVED for alarms / thresholds only
           - AMBER             = warnings (between normal and alarm)
          Restraint is the rule: colour is a signal, never decoration.
          ============================================================ */
      --bg-0: #fbf8f2;      /* warm paper field */
      --bg-1: #f6f1e7;
      --bg-2: #efe8dc;
      --bg-3: #e7dfd0;
      --bg-4: #dcd2c0;
      --border: #d7cdba;
      --border-strong: #1a1a17;
      --border-focus: #1a1a17;
      --text-0: #141412;
      --text-1: #201f1c;
      --text-2: #5a5750;
      --text-3: #9a9484;

      /* primary = ink on paper (mirrors opensmell-web) */
      --green: #1a1a17;      /* primary action / active underline */
      --green-dim: rgba(26,26,23,0.08);
      --blue: #1a1a17;       /* selection / links == ink */
      --blue-dim: rgba(26,26,23,0.10);
      --cyan: #0e7490;       /* LIVE MONITORING DATA ONLY */
      --cyan-dim: rgba(14,116,144,0.12);
      --red: #e11d48;        /* ALARM / critical ONLY */
      --red-dim: rgba(225,29,72,0.10);
      --yellow: #a16207;     /* warning ONLY */
      --yellow-dim: rgba(161,98,7,0.12);
      --purple: #6d28d9;
      --pink: #db2777;
      --orange: #ea580c;

      /* Techy mono-first type (matches opensmell-web Geist Mono) */
      --font: "Geist", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "Geist Mono", "JetBrains Mono", "SF Mono", "Cascadia Code", ui-monospace, monospace;

      --radius: 0px;
      --radius-sm: 0px;
      --hairline: 1px;
    }'''

if old in content:
    content = content.replace(old, new_css)
    with open('index.html', 'w') as f:
        f.write(content)
    print('SUCCESS: CSS reverted to original light aesthetic')
else:
    print('ERROR: Could not find the dark CSS block')
    # Debug: show what we found around line 12-62
    lines = content.split('\\n')
    for i, line in enumerate(lines[11:63], 12):
        print(f'{i}: {repr(line)}')