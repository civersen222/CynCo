"""
Move the file:line references of the package documents after source edits.

usage: python shift_pins.py <base-sha> [--write]

For every .ts/.mjs source file that differs between <base-sha> and the working tree, build the
old-line -> new-line map from `git diff -U0`, then rewrite `name.ts:N` and `name.ts:N-M` in
engine/*/CLAUDE.md, scripts/doorman/CLAUDE.md and AGENTS.md. A bare name resolves in the
document's own package, a name with a slash from the repository root: the rule of
engine/__tests__/guards/packageDocs.test.ts. Run from the repository root.
"""
import io, os, re, subprocess, sys, glob

base = sys.argv[1]
write = '--write' in sys.argv

def git(*args):
    return subprocess.run(['git', *args], capture_output=True, text=True, encoding='utf-8', check=True).stdout

changed = [f for f in git('diff', '--name-only', base, '--', 'engine', 'scripts').splitlines()
           if re.search(r'\.(ts|mjs)$', f) and '__tests__' not in f]

def line_map(path):
    hunks = []
    for line in git('diff', '-U0', base, '--', path).splitlines():
        m = re.match(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@', line)
        if m:
            a = int(m.group(1)); b = int(m.group(2)) if m.group(2) is not None else 1
            c = int(m.group(3)); d = int(m.group(4)) if m.group(4) is not None else 1
            hunks.append((a, b, c, d))
    def f(old):
        offset = 0
        for a, b, c, d in hunks:
            if b == 0:
                # pure insertion after old line a
                if old <= a: break
                offset += d
            else:
                if old < a: break
                if old <= a + b - 1:
                    return c + min(old - a, max(d - 1, 0))
                offset += d - b
        return old + offset
    return f

maps = {p.replace('\\', '/'): line_map(p) for p in changed}
docs = sorted(glob.glob('engine/*/CLAUDE.md')) + ['scripts/doorman/CLAUDE.md', 'AGENTS.md']
ref = re.compile(r'([A-Za-z0-9_./-]+\.(?:ts|mjs)):(\d+)(?:-(\d+))?')
total = 0
for doc in docs:
    if not os.path.exists(doc): continue
    doc = doc.replace('\\', '/')
    text = io.open(doc, encoding='utf-8', newline='').read()
    pkg = os.path.dirname(doc)
    moved = []
    def sub(m):
        name, n1, n2 = m.group(1), int(m.group(2)), m.group(3)
        path = name if '/' in name else (pkg + '/' + name)
        path = os.path.normpath(path).replace('\\', '/')
        f = maps.get(path)
        if not f: return m.group(0)
        new1 = f(n1)
        out = f'{name}:{new1}'
        if n2 is not None:
            out += f'-{f(int(n2))}'
        if out != m.group(0): moved.append(f'{m.group(0)} -> {out}')
        return out
    new_text = ref.sub(sub, text)
    if moved:
        total += len(moved)
        print(f'{doc}: {len(moved)} moved')
        for line in moved[:4]: print('   ', line)
        if write: io.open(doc, 'w', encoding='utf-8', newline='').write(new_text)
print(f'{total} references {"moved" if write else "would move"} across {len(maps)} changed source files: {", ".join(sorted(maps))}')
