"""Add the REPL workload to a private installed image toolchain."""
from pathlib import Path
import shutil
import sys


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Unexpected image launcher at {old}')
    return text.replace(old, new)


prefix, source = map(Path, sys.argv[1:])
recipe = Path(__file__).resolve().parent
tools = prefix / 'share/julia/wasi/wasm-image'
for name in ('held.jl', 'pkg-workload.jl', 'repl-workload.jl'):
    shutil.copyfile(source / 'contrib/wasm-image' / name, tools / name)
shutil.copyfile(recipe / 'workload.jl', tools / 'revise-workload.jl')
project = (source / 'contrib/wasm-image/project.jl').read_text()
(tools / 'repl-project.jl').write_text(
    project + '\nBase.include(Main, joinpath(@__DIR__, "revise-workload.jl"))\n'
)

launcher = prefix / 'bin/julia-wasm-image'
text = launcher.read_text()
for old, new in [
    ('"$program/project.jl"', '"$program/repl-project.jl"'),
    ('--env=JULIA_NUM_THREADS=1', '--env=WASI_IMAGE_HELD=1 --env=JULIA_NUM_THREADS=1'),
    ('--compress-sysimage=no', '--heap-size-hint=9G --compress-sysimage=no'),
    ('run_stage emit "$wasi_emitter"', 'cp "$stage/guest.log" "$out.guest.log"\nrun_stage emit "$wasi_emitter"'),
]:
    text = replace_once(text, old, new)
repl_launcher = launcher.with_name('julia-wasm-repl-image')
repl_launcher.write_text(text)
shutil.copymode(launcher, repl_launcher)
