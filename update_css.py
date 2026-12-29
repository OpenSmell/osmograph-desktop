with open('index.html', 'r') as f:
    lines = f.readlines()

old_start = None
old_end = None
for i, line in enumerate(lines):
    if ':root {' in line and i > 10:
        old_start = i
    if old_start is not None and line.strip() == '}':
        old_end = i
        break

print(f'Replacing lines {old_start+1} to {old_end+1}')

new_css_block = '''    :root {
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
    }
'''

new_lines = lines[:old_start] + [new_css_block] + lines[old_end+1:]

with open('index.html', 'w') as f:
    f.writelines(new_lines)

print('SUCCESS: CSS updated to dark tech aesthetic')