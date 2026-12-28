/**
 * A prompt template's arguments are put in as they were typed (F351).
 *
 * `/name some arguments` loads `.cynco/prompts/name.md` and puts the arguments
 * where the template says `$ARGUMENTS`, `$1`, `$2`. Until F351 they were handed
 * to String.replace as replacement strings, which JavaScript reads for `$$`,
 * `$&`, `` $` `` and `$'`, and each `$N` was looked for again in text that had
 * just been put in. Every expected text here is written out by hand.
 */
import { describe, expect, it } from 'bun:test'
import { TemplateLoader } from '../../prompts/templateLoader.js'

const loader = new TemplateLoader(process.cwd())

describe('TemplateLoader.substitute', () => {
  it('puts the arguments where the template names them', () => {
    expect(loader.substitute('Review $1 against $2. All of it: $ARGUMENTS', 'main.ts spec.md'))
      .toBe('Review main.ts against spec.md. All of it: main.ts spec.md')
  })

  it('leaves a number no argument was given for', () => {
    expect(loader.substitute('first $1, third $3', 'only')).toBe('first only, third $3')
  })

  it('leaves $0 and a number written with a leading zero', () => {
    expect(loader.substitute('$0 $01 $007 $1', 'a b c d e f g')).toBe('$0 $01 $007 a')
  })

  it('reads $10 as the tenth argument, not as the first followed by a zero', () => {
    expect(loader.substitute('$10 and $1', 'a b c d e f g h i j')).toBe('j and a')
    expect(loader.substitute('$10 and $1', 'a b')).toBe('$10 and a')
  })

  it("writes arguments that hold $&, $$, $' or $` as they were typed", () => {
    expect(loader.substitute('Run: $ARGUMENTS\nThen stop.', "grep '^a$' x"))
      .toBe("Run: grep '^a$' x\nThen stop.")
    expect(loader.substitute('Run: $ARGUMENTS.', 'echo $$ $& $`')).toBe('Run: echo $$ $& $`.')
    expect(loader.substitute('One: $1. Two: $2.', "'^a$' $&")).toBe("One: '^a$'. Two: $&.")
  })

  it('does not look for $1 again inside arguments it has just put in', () => {
    expect(loader.substitute('Explain: $ARGUMENTS', "awk '{print $1}' file"))
      .toBe("Explain: awk '{print $1}' file")
    expect(loader.substitute('$1 then $2', '$2 x')).toBe('$2 then x')
  })
})
