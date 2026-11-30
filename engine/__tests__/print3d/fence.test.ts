// F258: a project chat's shell does not run OpenSCAD or Bambu Studio. The commands in `RAN` are the ones the model
// ran in the robot chat of 2026-11-29 (shortened only in their paths); the ones in `NAMES_ONLY` are from the same chat
// and only name the programs, which is not running them.
import { describe, expect, it } from 'vitest'
import { PRINT_FENCE_REASON, runsPrintProgram, scriptRunsPrintProgram } from '../../print3d/fence.js'
import { gradeProjectCall, type Classifier } from '../../projects/binding.js'

const P = 'C:\\Users\\o\\cynco-projects\\zoo'

const RAN = [
  `cd ${P}; & 'C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe' --export-stl='${P}\\models\\benchmate-v6\\fresh-export.stl' '${P}\\models\\benchmate-v6\\benchmate-v6.scad' *>&1; Write-Output "EXIT: $LASTEXITCODE"`,
  `cd ${P}; Remove-Item models\\benchmate-v6\\fresh-export.stl -ErrorAction SilentlyContinue; & 'C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe' -o '${P}\\models\\benchmate-v6\\fresh-export.stl' '${P}\\models\\benchmate-v6\\benchmate-v6.scad'`,
  `cd ${P}; $exe = Get-ChildItem 'C:\\Program Files\\OpenSCAD (Nightly)' -Recurse -Filter 'openscad*.exe' | Select-Object -First 1 -ExpandProperty FullName; Write-Output "EXE: $exe"; if ($exe) { & $exe --export-stl="${P}\\models\\x.stl" "${P}\\models\\x.scad" }`,
  `cd ${P}; Set-Content -Path 'models\\robot\\_test-box.scad' -Value 'cube([10, 20, 30]);' -NoNewline; & 'C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe' -o 'models\\robot\\_test-box.stl' 'models\\robot\\_test-box.scad' *>&1; Start-Sleep -Seconds 2`,
  `cd ${P}; python -c "import re, subprocess, os\nlines = open('models/benchmate-v6/benchmate-v6.scad', encoding='utf-8').read().splitlines()\nsubprocess.run([r'C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe', '-o', 'a.stl', 'a.scad'])"`,
]

const OTHER_FORMS = [
  'openscad -o models/hook/hook.stl models/hook.scad',
  'openscad.com --version',
  '"C:\\Program Files\\OpenSCAD\\openscad.exe" models/hook.scad',
  'Start-Process -FilePath "C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe" -ArgumentList "models\\hook.scad"',
  'start "" "C:\\Program Files\\Bambu Studio\\bambu-studio.exe" models\\hook\\hook.3mf',
  'cmd /c "openscad --version"',
  'powershell -NoProfile -Command "& \'C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe\' --version"',
  'cd models && bambu-studio --slice 0 --export-3mf out.3mf hook.stl',
  '& $studio --load-settings "m.json;p.json" --load-filaments f.json --slice 0 hook.stl',
  'ls; BambuStudio.exe hook.3mf',
  'node -e "require(\'child_process\').execFileSync(\'openscad\', [\'-o\', \'a.stl\', \'a.scad\'])"',
]

const NAMES_ONLY = [
  'Select-String -Path "$env:APPDATA\\BambuStudio\\BambuStudio.conf" -Pattern \'filament\' -SimpleMatch | Select-Object -First 30 LineNumber, Line',
  `cd ${P}; Get-Process openscad* -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, StartTime; Start-Sleep -Seconds 5; Get-ChildItem models\\benchmate-v6\\*.stl -ErrorAction SilentlyContinue | Select-Object Name, Length, LastWriteTime`,
  `cd ${P}; Get-ChildItem 'C:\\Program Files\\OpenSCAD*' -ErrorAction SilentlyContinue | Select-Object FullName; Get-ChildItem 'models\\robot\\_probe.scad' -ErrorAction SilentlyContinue | Select-Object Name,Length`,
  "Get-Process openscad* -ErrorAction SilentlyContinue | Stop-Process -Force; Write-Output 'killed'",
  `cd ${P}; Test-Path 'models\\benchmate-v6\\benchmate-v6.scad'; Get-Command openscad -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source; Test-Path 'C:\\Program Files\\OpenSCAD\\bin\\openscad.exe'`,
  'Get-ChildItem "$env:LOCALAPPDATA\\BambuStudio" -Recurse -File | Select-Object -First 50 FullName',
  'Get-Content models/hook.scad',
  'git log --oneline -- models/hook.scad',
  'python -c "print(open(\'models/hook.scad\').read().count(\'cube\'))"',
  'echo "the owner opens it in Bambu Studio"',
  'ls models',
]

describe('runsPrintProgram', () => {
  it.each(RAN)('a command the robot chat ran is one: %s', (command) => {
    expect(runsPrintProgram(command)).toBe(true)
  })

  it.each(OTHER_FORMS)('another way to run either program is one: %s', (command) => {
    expect(runsPrintProgram(command)).toBe(true)
  })

  it.each(NAMES_ONLY)('a command that only names them, or a design, is not: %s', (command) => {
    expect(runsPrintProgram(command)).toBe(false)
  })
})

describe('scriptRunsPrintProgram: a script about to be written', () => {
  it('a Python or Node script that starts either program is one', () => {
    expect(scriptRunsPrintProgram('tools/build.py', "import subprocess\nsubprocess.run(['openscad', '-o', 'a.stl', 'a.scad'])\n")).toBe(true)
    expect(scriptRunsPrintProgram('tools/slice.mjs', "import { execFileSync } from 'child_process'\nexecFileSync('C:/Program Files/Bambu Studio/bambu-studio.exe', ['--slice', '0'])\n")).toBe(true)
  })

  it('a shell script is read line by line as commands', () => {
    expect(scriptRunsPrintProgram('build.ps1', "$ErrorActionPreference = 'Stop'\n& 'C:\\Program Files\\OpenSCAD (Nightly)\\openscad.exe' -o out.stl models\\hook.scad\n")).toBe(true)
    expect(scriptRunsPrintProgram('build.sh', '#!/bin/sh\nopenscad -o out.stl hook.scad\n')).toBe(true)
    expect(scriptRunsPrintProgram('list.ps1', "Get-Process openscad* | Select-Object Id\n")).toBe(false)
  })

  it('a note, a design and a script that only measures a mesh are not', () => {
    expect(scriptRunsPrintProgram('knowledge/printing.md', 'Run openscad with subprocess to build it.')).toBe(false)
    expect(scriptRunsPrintProgram('models/hook.scad', '// built with OpenSCAD\ncube(10);')).toBe(false)
    expect(scriptRunsPrintProgram('tools/measure.py', "import struct\n# reads the STL that OpenSCAD wrote\nprint(len(open('a.stl','rb').read()))\n")).toBe(false)
  })
})

describe('gradeProjectCall: the fence in a project chat', () => {
  const safe: Classifier = () => 'safe'
  const describeCall = () => 'described'
  const grade = (tool: string, input: Record<string, unknown>) => gradeProjectCall(P, P, safe, describeCall, tool, input)

  it('a shell command that runs OpenSCAD is refused, with MakeModel named as the way', () => {
    const g = grade('Bash', { command: RAN[0] })
    expect(g).toEqual({ level: 'dangerous', reason: PRINT_FENCE_REASON })
    expect(g.reason).toContain('call MakeModel with the .scad file')
  })

  it('a shell command that runs Bambu Studio is refused', () => {
    expect(grade('Bash', { command: OTHER_FORMS[7] }).level).toBe('dangerous')
  })

  it('a command that only names them is graded as before', () => {
    expect(grade('Bash', { command: NAMES_ONLY[3] })).toEqual({ level: 'safe', reason: '' })
  })

  it('a script that would run OpenSCAD is refused before it is written; a design is written', () => {
    expect(grade('Write', { file_path: 'tools/build.py', content: "import subprocess\nsubprocess.run(['openscad', 'a.scad'])\n" })).toEqual({ level: 'dangerous', reason: PRINT_FENCE_REASON })
    expect(grade('Write', { file_path: 'models/hook.scad', content: 'cube(10);' })).toEqual({ level: 'safe', reason: '' })
  })
})
