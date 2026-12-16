#!/bin/bash
set -euo pipefail
prefix=${1:?Pass a compiler-enabled image tools prefix}
tree=${2:?Pass the matching Julia checkout}
out=${3:?Pass a new output directory}
here=$(cd "$(dirname "$0")" && pwd)
python3 -B "$here/setup.py" "$prefix" "$tree"
"$prefix/bin/julia-wasm-repl-image" "$here" "$out" --compiler=yes --browser --precompile "$here/precompile.jl"
