"""
Can this test fail? Break one line of source, run the tests that should notice, put the line back.

    python .claude/skills/update-cynco/scripts/break_check.py \
        --file engine/vsm/thinkingCap.ts \
        --old "unheld: held === false && onRequest === decision.cap," \
        --new "unheld: held === false," \
        -- npx vitest run engine/__tests__/vsm/thinkingCapGovernance.test.ts -t "not counted against"

Prints CAUGHT when the command fails with the line broken, MISSED when it still passes. The file is restored
whatever happens, from the copy read at the start. Use it for every test that was written after the code it
tests: a test seen failing first needs no such check, and a test written afterwards has proved nothing until
the line under it was broken once.

The old text must occur exactly once in the file. Run it from the repository root, with nothing else running
tests on the same checkout.
"""
import argparse
import io
import subprocess
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--file', required=True, help='the source file to break')
    parser.add_argument('--old', required=True, help='the text to replace; must occur exactly once')
    parser.add_argument('--new', required=True, help='what to put in its place')
    parser.add_argument('command', nargs=argparse.REMAINDER, help='the test command, after --')
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        print('break_check: no test command given after --')
        return 2

    original = io.open(args.file, encoding='utf-8', newline='').read()
    count = original.count(args.old)
    if count != 1:
        print(f'break_check: the old text occurs {count} times in {args.file}; it must occur exactly once')
        return 2

    io.open(args.file, 'w', encoding='utf-8', newline='').write(original.replace(args.old, args.new))
    try:
        run = subprocess.run(' '.join(f'"{part}"' if ' ' in part else part for part in command),
                             shell=True, capture_output=True, text=True, encoding='utf-8', errors='replace')
    finally:
        io.open(args.file, 'w', encoding='utf-8', newline='').write(original)

    caught = run.returncode != 0
    print(('CAUGHT  ' if caught else 'MISSED  ') + f'{args.file}: {args.new.strip()[:80]}')
    if not caught:
        print('         the tests passed with the line broken: they do not pin it')
    print(f'restored {args.file}')
    return 0 if caught else 1


if __name__ == '__main__':
    sys.exit(main())
