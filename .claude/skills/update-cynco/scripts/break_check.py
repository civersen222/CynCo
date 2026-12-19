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

The command is run once first with nothing broken, and must pass: a test that fails anyway (a file that does
not parse, an unrelated failure) would read CAUGHT for any break (2026-12-18: an unparseable test file read
CAUGHT and was taken for proof). Line ends in --old and --new are written as \n; in a file whose lines end in
\r\n they are matched as that (the working tree is CRLF: a two-line --old used to find nothing there).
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
    old, new = args.old, args.new
    if '\r\n' in original:
        old, new = old.replace('\r\n', '\n').replace('\n', '\r\n'), new.replace('\r\n', '\n').replace('\n', '\r\n')
    count = original.count(old)
    if count != 1:
        print(f'break_check: the old text occurs {count} times in {args.file}; it must occur exactly once')
        return 2

    shell_command = ' '.join(f'"{part}"' if ' ' in part else part for part in command)

    def run_tests():
        return subprocess.run(shell_command, shell=True, capture_output=True, text=True, encoding='utf-8', errors='replace')

    baseline = run_tests()
    if baseline.returncode != 0:
        print(f'BASELINE FAILS  the command fails with nothing broken (exit {baseline.returncode}); nothing was broken')
        print('         fix that first: a failing command would read CAUGHT for any break')
        return 2

    io.open(args.file, 'w', encoding='utf-8', newline='').write(original.replace(old, new))
    try:
        run = run_tests()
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
